import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import type { ChangePosition } from '@iobroker/db-base';
import type { Heartbeat } from '@/lib/redundancy/election.js';
import type { RedundancyConfig } from '@/lib/redundancy/config.js';
import { EndedPair, createEndHeartbeat } from './endedPair.js';
import { HeartbeatSocket, decodeHeartbeat, encodeHeartbeat } from './heartbeatSocket.js';
import { PAIR_STATE_FILE, type PairState } from '@iobroker/js-controller-common-db/constants';
import { receiveMessages, sendMessage, type AgentMessage } from './messages.js';
import type { Network } from './network.js';
import { ProcessWatcher } from './processes.js';
import { RedundancyAgent, describeWaiting, getHostId } from './redundancyAgent.js';

const KEY = randomBytes(32);

describe('Heartbeat', () => {
    const heartbeat = { hostId: 'A', sentAt: 1 } as Heartbeat;

    it('can only be sent by a host with the same key', () => {
        const message = encodeHeartbeat(heartbeat, KEY);
        assert.deepEqual(decodeHeartbeat(message, KEY), heartbeat);
        assert.equal(decodeHeartbeat(message, randomBytes(32)), null);
        message[message.length - 1] ^= 1;
        assert.equal(decodeHeartbeat(message, KEY), null);
        assert.equal(decodeHeartbeat(Buffer.alloc(0), KEY), null);
    });
});

// other systems have neither /proc nor more than one loopback address
(process.platform === 'linux' ? describe : describe.skip)('Redundancy agent', function () {
    this.timeout(20_000);

    /** Who has the shared address */
    let owner: string | null;
    /** Every time a host told all devices that it has the shared address */
    let announcements: string[];
    /** Hosts that forget what killed instances wanted to send */
    const forgetful = new Set<string>();
    /** Hosts that have the shared address in their own settings */
    const permanent = new Set<string>();
    /** Both controllers have the same data, if not something else is said */
    let position: ChangePosition;
    let dir: string;
    let port = 19_800;
    let stops: (() => Promise<void>)[];

    beforeEach(() => {
        owner = null;
        announcements = [];
        position = { epoch: 0, epochId: 'first', seq: 1 };
        stops = [];
        port++;
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iobroker-agent-'));
    });

    afterEach(async () => {
        await Promise.all(stops.map(stop => stop()));
        fs.rmSync(dir, { recursive: true, force: true });
    });

    /**
     * The network of a host
     *
     * @param address address of the host
     */
    function getNetwork(address: string): Network {
        return {
            holdAddress: () => Promise.resolve(void (owner = address)),
            dropAddress: () => Promise.resolve(void (owner = owner === address ? null : owner)),
            announceAddress: () => Promise.resolve(void announcements.push(address)),
            forgetUnsentData: isForgotten =>
                Promise.resolve(void (isForgotten ? forgetful.add(address) : forgetful.delete(address))),
            findMissingPrograms: () => Promise.resolve([]),
            isAddressInUse: () => Promise.resolve(owner !== null && owner !== address),
            isAddressPermanent: () => Promise.resolve(permanent.has(address)),
            findOtherOwners: () => Promise.resolve([]),
            watchRouter: onAnswer => {
                const timer = setInterval(onAnswer, 100);
                return () => clearInterval(timer);
            },
        };
    }

    /**
     * The settings of a host
     *
     * @param address address of the host
     * @param partner address of the other host
     * @param options what else is different
     */
    function getConfig(address: string, partner: string, options: Partial<RedundancyConfig> = {}): RedundancyConfig {
        return {
            key: KEY,
            sharedAddress: '127.0.0.10',
            prefixLength: 8,
            router: '127.0.0.1',
            main: { address, partner },
            direct: null,
            serial: null,
            isCopy: false,
            hasBackups: true,
            port,
            priority: 0,
            startWaitTime: 1_000,
            outdatedWaitTime: 600_000,
            ...options,
        };
    }

    /**
     * Start an agent and a controller that uses it
     *
     * @param address address of the host
     * @param partner address of the other host
     * @param startWaitTime how long it waits for the other host
     * @param options what else is different
     * @param options.isCopy whether it has joined an existing system
     * @param options.state what it knows about its data
     * @param options.epoch epoch of its data
     * @param options.restartIfUpdated see {@link RedundancyAgentOptions}
     * @param options.restart see {@link RedundancyAgentOptions}
     */
    async function startHost(
        address: string,
        partner: string,
        startWaitTime = 1_000,
        {
            isCopy = false,
            state,
            epoch,
            restartIfUpdated,
            restart,
        }: {
            isCopy?: boolean;
            state?: PairState;
            epoch?: number;
            restartIfUpdated?: () => boolean;
            restart?: () => void;
        } = {},
    ): Promise<{ roles: string[]; controller: net.Socket; agent: RedundancyAgent; messages: AgentMessage[] }> {
        const network = getNetwork(address);
        const socketPath = path.join(dir, `${address}.sock`);
        fs.mkdirSync(path.join(dir, address), { recursive: true });
        if (state) {
            fs.writeFileSync(path.join(dir, address, PAIR_STATE_FILE), JSON.stringify(state));
        }
        const ignore = (): void => {};
        const agent = new RedundancyAgent({
            config: getConfig(address, partner, { isCopy, startWaitTime }),
            dataDir: path.join(dir, address),
            network,
            logger: { info: ignore, warn: ignore, error: ignore },
            socketPath,
            leasePath: path.join(dir, `${address}.lease`),
            restartIfUpdated,
            restart,
        });
        await agent.start();
        stops.push(() => agent.stop());

        const controller = net.connect(socketPath);
        await once(controller, 'connect');
        // the agent can end while something is written
        controller.on('error', ignore);
        const roles: string[] = [];
        const messages: AgentMessage[] = [];
        // until one of them is the master and the other one has its data
        let own = epoch === undefined ? null : { epoch, epochId: `data ${epoch}`, seq: 1 };
        const report = (): void =>
            sendMessage(controller, {
                type: 'report',
                // it has no other processes
                pid: 2 ** 30,
                position: { objects: own ?? position, states: own ?? position, files: own ?? position },
            });
        receiveMessages<AgentMessage>(controller, message => {
            if (message.type !== 'status') {
                messages.push(message);
            }
            if (message.type === 'role') {
                roles.push(message.role);
                own = null;
                if (message.role === 'master') {
                    position = { epoch: message.epoch, epochId: message.epochId, seq: 2 };
                }
            }
        });
        const timer = setInterval(report, 50);
        controller.on('close', () => clearInterval(timer));
        report();
        return { roles, controller, agent, messages };
    }

    const until = async (condition: () => boolean): Promise<void> => {
        for (const end = Date.now() + 10_000; !condition(); await wait(20)) {
            assert.ok(Date.now() < end, `did not happen: ${condition.toString()}`);
        }
    };

    it('makes one host the master, and the other one if its controller stops', async () => {
        const a = await startHost('127.0.0.11', '127.0.0.12', 30_000);
        const b = await startHost('127.0.0.12', '127.0.0.11', 30_000);
        // the same data and priority: the higher address decides
        await until(() => b.roles[0] === 'master' && a.roles[0] === 'slave');
        await until(() => owner === '127.0.0.12');
        assert.deepEqual([...forgetful], ['127.0.0.11'], 'only the master delivers everything');
        await wait(1_000);

        const start = Date.now();
        b.controller.destroy();
        await until(() => a.roles[1] === 'master' && owner === '127.0.0.11');
        // the agent of the other host has told it, so there was no need to wait
        assert.ok(Date.now() - start < 1_000);
    });

    it('announces the shared address again if the other host comes back', async () => {
        const a = await startHost('127.0.0.11', '127.0.0.12');
        await until(() => a.roles[0] === 'master');
        // after the start it does this three times in the first two seconds
        await until(() => announcements.length === 3);

        const b = await startHost('127.0.0.12', '127.0.0.11');
        await until(() => b.roles[0] === 'slave');
        await until(() => announcements.length === 6);
        assert.deepEqual([...new Set(announcements)], ['127.0.0.11']);
    });

    it('knows what the data of a host is worth, whatever its epoch says', async () => {
        const [newer, older] = [{ epoch: 8 }, { epoch: 3 }];
        // the newer data is from a former pair
        let a = await startHost('127.0.0.11', '127.0.0.12', 30_000, older);
        let b = await startHost('127.0.0.12', '127.0.0.11', 30_000, {
            ...newer,
            isCopy: true,
            state: { mayBeOutdated: false, hasCopy: false },
        });
        await until(() => a.roles[0] === 'master' && b.roles[0] === 'slave');
        await Promise.all([a.agent.stop(), b.agent.stop()]);
        const readState = (address: string): PairState =>
            JSON.parse(fs.readFileSync(path.join(dir, address, PAIR_STATE_FILE), 'utf8'));
        assert.equal(readState('127.0.0.12').mayBeOutdated, true);

        // and here the older data is a restored backup
        const state = { mayBeOutdated: false, hasCopy: true, isRestored: true };
        a = await startHost('127.0.0.11', '127.0.0.12', 30_000, { ...older, state });
        b = await startHost('127.0.0.12', '127.0.0.11', 30_000, newer);
        await until(() => a.roles[0] === 'master' && b.roles[0] === 'slave');
        await until(() => !readState('127.0.0.11').isRestored);
    });

    it('makes a host the master alone, and takes the address away when the agent stops', async () => {
        const { roles, agent } = await startHost('127.0.0.11', '127.0.0.12');
        await until(() => roles[0] === 'master' && owner === '127.0.0.11');
        await agent.stop();
        assert.equal(owner, null);
    });

    it('does nothing if someone else has the shared address', async () => {
        owner = '127.0.0.20';
        const { roles } = await startHost('127.0.0.11', '127.0.0.12');
        await wait(4_000);
        assert.deepEqual(roles, []);
        assert.equal(owner, '127.0.0.20');
    });

    it('says what the host waits for, also without a controller', async () => {
        const getState = async (address: string): Promise<Extract<AgentMessage, { type: 'state' }>> => {
            const socket = net.connect(path.join(dir, `${address}.sock`));
            const answer = new Promise<AgentMessage>(resolve => receiveMessages<AgentMessage>(socket, resolve));
            sendMessage(socket, { type: 'getState' });
            const message = await answer;
            socket.destroy();
            assert.ok(message.type === 'state');
            return message;
        };
        const { controller, roles } = await startHost('127.0.0.11', '127.0.0.12', 1_000, {
            state: { mayBeOutdated: true },
        });
        assert.deepEqual(await getState('127.0.0.11'), { type: 'state', role: 'starting', waiting: null });
        await wait(2_500);
        const { waiting } = await getState('127.0.0.11');
        assert.match(waiting!, /can have newer data, so this one waits for it and starts alone in 10 minutes/);

        sendMessage(controller, { type: 'force' });
        await until(() => roles[0] === 'master');
        assert.deepEqual(await getState('127.0.0.11'), { type: 'state', role: 'master', waiting: null });
        controller.destroy();
        await wait(100);
        assert.deepEqual(await getState('127.0.0.11'), { type: 'state', role: null, waiting: null });
    });

    it('explains every reason to wait', () => {
        const waiting = {
            hasData: true,
            seesRouter: true,
            mayBeOutdated: false,
            rest: 25_100,
            isAddressInUse: false,
        };
        assert.match(describeWaiting(waiting), /does not answer, so this one waits for it and starts alone in 26 s\./);
        assert.match(describeWaiting({ ...waiting, rest: Infinity }), /so this one waits for it\. `iobroker/);
        assert.match(describeWaiting({ ...waiting, rest: null }), /does not have all of its data/);
        assert.match(describeWaiting({ ...waiting, seesRouter: false }), /nor the router/);
        const inUse = describeWaiting({ ...waiting, isAddressInUse: true });
        assert.match(inUse, /Another host has the shared address.*redundancy disable/);
        assert.doesNotMatch(inUse, /takeover/);
        assert.doesNotMatch(describeWaiting({ ...waiting, hasData: false }), /takeover/);
    });

    it('starts again if js-controller was updated', async () => {
        let isUpdated = true;
        const { roles, controller } = await startHost('127.0.0.11', '127.0.0.12', 1_000, {
            restartIfUpdated: () => isUpdated,
        });
        await wait(4_000);
        assert.deepEqual(roles, []);
        isUpdated = false;
        await until(() => roles[0] === 'master');
        // not while the controller works
        isUpdated = true;
        await wait(500);
        assert.ok(!controller.destroyed);
        assert.deepEqual(roles, ['master']);
    });

    describe('after the end of a pair', () => {
        const readState = (address: string): PairState =>
            JSON.parse(fs.readFileSync(path.join(dir, address, PAIR_STATE_FILE), 'utf8'));
        const startEndedPair = (address: string, partner: string): EndedPair => {
            const config = getConfig(address, partner);
            const logger = { info: () => {}, warn: () => {}, error: () => {} };
            const pair = new EndedPair({ config, network: getNetwork(address), logger }, getHostId(config));
            pair.start();
            stops.push(() => pair.stop());
            return pair;
        };

        it('the slave does not take over anymore', async () => {
            let restarts = 0;
            const a = await startHost('127.0.0.11', '127.0.0.12', 30_000, { restart: () => restarts++ });
            const b = await startHost('127.0.0.12', '127.0.0.11', 30_000, { restart: () => restarts++ });
            await until(() => b.roles[0] === 'master' && a.roles[0] === 'slave');
            await wait(1_000);

            sendMessage(a.controller, { type: 'end' });
            await until(() => a.messages.at(-1)!.type === 'error');
            assert.equal(owner, '127.0.0.12');

            sendMessage(b.controller, { type: 'end' });
            await until(() => b.messages.at(-1)!.type === 'ended');
            assert.deepEqual(b.messages.at(-1), { type: 'ended', isPartnerInformed: true });
            assert.equal(readState('127.0.0.11').hasEnded, true);
            await until(() => a.controller.destroyed);
            assert.equal(restarts, 0, 'the master works until it is restarted');
            assert.deepEqual([b.roles, owner], [['master'], '127.0.0.12']);

            b.controller.destroy();
            await until(() => restarts === 1);
            await b.agent.stop();
            await wait(3_000);
            assert.deepEqual([a.roles, owner], [['slave'], null]);
        });

        it('a host that was off is told later, and says why it does not start', async () => {
            startEndedPair('127.0.0.11', '127.0.0.12');
            await until(() => owner === '127.0.0.11');
            const { roles, controller, agent } = await startHost('127.0.0.12', '127.0.0.11', 30_000);
            await until(() => controller.destroyed);
            assert.deepEqual(roles, []);
            await agent.stop();

            const { messages } = await startHost('127.0.0.12', '127.0.0.11', 100);
            await wait(1_500);
            assert.deepEqual(
                messages.map(({ type }) => type),
                ['refused'],
            );
            assert.match((messages[0] as { message: string }).message, /127\.0\.0\.11 goes on alone/);
            const socket = net.connect(path.join(dir, '127.0.0.12.sock'));
            const answers: AgentMessage[] = [];
            receiveMessages<AgentMessage>(socket, answer => answers.push(answer));
            sendMessage(socket, { type: 'getState' });
            sendMessage(socket, { type: 'force' });
            await until(() => answers.length === 2);
            assert.match(JSON.stringify(answers[0]), /"role":null,"waiting":"The pair has ended/);
            assert.match(JSON.stringify(answers[1]), /"error","message":"The pair has ended/);
            socket.destroy();
            assert.equal(owner, '127.0.0.11');
        });

        it('a host that has become the master meanwhile gives the address back', async () => {
            const { roles, controller } = await startHost('127.0.0.12', '127.0.0.11', 500);
            await until(() => roles[0] === 'master' && owner === '127.0.0.12');
            startEndedPair('127.0.0.11', '127.0.0.12');
            await until(() => controller.destroyed);
            await until(() => owner === '127.0.0.11');
        });

        it('a host that waits for a broken one can go on alone', async () => {
            const { roles, controller, messages } = await startHost('127.0.0.12', '127.0.0.11', 60_000);
            await wait(500);
            owner = '127.0.0.11';
            sendMessage(controller, { type: 'end' });
            await until(() => messages.at(-1)?.type === 'error');
            assert.match((messages.at(-1) as { message: string }).message, /has the shared address/);
            owner = null;
            sendMessage(controller, { type: 'end' });
            await until(() => messages.at(-1)!.type === 'ended');
            assert.deepEqual(messages.at(-1), { type: 'ended', isPartnerInformed: false });
            assert.deepEqual(roles, []);
        });

        it('nobody can end it with an old message', async () => {
            const { roles, controller } = await startHost('127.0.0.12', '127.0.0.11', 500);
            await until(() => roles[0] === 'master');
            const attacker = new HeartbeatSocket({ address: '127.0.0.11', partner: '127.0.0.12' }, port, () => {});
            stops.push(() => Promise.resolve(attacker.close()));
            for (let i = 0; i < 5; i++) {
                await wait(100);
                const echo = { session: 'former', sentAt: 1 };
                attacker.send(encodeHeartbeat(createEndHeartbeat('127.000.000.011', 'active', echo), KEY));
            }
            await wait(500);
            assert.ok(!controller.destroyed);
            assert.equal(owner, '127.0.0.12');
        });

        it('leaves the address alone if the host has it in its own settings', async () => {
            permanent.add('127.0.0.11');
            const pair = startEndedPair('127.0.0.11', '127.0.0.12');
            await wait(1_000);
            assert.equal(owner, null, 'it is not renewed with a short lifetime');
            owner = '127.0.0.11';
            await pair.stop();
            assert.equal(owner, '127.0.0.11', 'and it is not removed');
            permanent.clear();
        });
    });

    it('knows the processes of a controller that has ended', async () => {
        // a shell that starts another shell with a child, and ends itself
        const parent = spawn('sh', ['-c', 'sh -c "sleep 60; true" & echo ready; read -r line'], {
            stdio: ['pipe', 'pipe', 'ignore'],
        });
        await once(parent.stdout, 'data');
        await wait(100);
        const watcher = new ProcessWatcher(parent.pid!);
        parent.stdin.end();
        await once(parent, 'exit');
        watcher.update();

        assert.deepEqual(watcher.kill(), { killed: 2, left: [] });
        await wait(100);
        assert.deepEqual(watcher.kill(), { killed: 0, left: [] });
    });
});
