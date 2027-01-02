import assert from 'node:assert/strict';
import sinon from 'sinon';
import type { PairStatus } from './agent/messages.js';
import type { PairDetails, PairEvent, SlaveProgress } from './progress.js';
import { PairStatusReporter, getPairObjects, type ReportedPair } from './pairStatusReporter.js';

const HOST = 'system.host.pair';
const MINUTE = 60_000;

/**
 * Build what the agent says about a healthy pair
 *
 * @param change what is different
 */
function createStatus(change: Partial<PairStatus> = {}): PairStatus {
    const position = { epoch: 1, epochId: 'a', seq: 1 };
    return {
        role: 'master',
        isSynchronized: false,
        canPartnerTakeOver: true,
        isRouterVisible: true,
        missingPrograms: [],
        partner: {
            role: 'slave',
            isRouterVisible: true,
            position: { objects: position, states: position, files: position },
        },
        paths: { main: true, direct: true },
        ...change,
    };
}

describe('Status of a redundant pair', () => {
    let clock: sinon.SinonFakeTimers;
    let states: Record<string, ioBroker.StateValue>;
    let writes: number;
    let messages: string[];
    let moves: number;
    let restarts: number;
    let pair: ReportedPair;
    let reporter: PairStatusReporter;

    beforeEach(() => {
        clock = sinon.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'performance'] });
        states = {};
        writes = 0;
        messages = [];
        moves = 0;
        restarts = 0;
        pair = {
            version: '8.1.0',
            status: createStatus(),
            slaveInfo: { version: '8.1.0', problems: {}, devices: ['/dev/ttyUSB7'] },
            behind: 0,
            takeoverReason: null,
            instancesOfPartner: [],
            foldersNotCopied: [],
            folderProblems: {},
            replacedData: null,
            roleReason: 'The user moves the role',
            progress: null,
            takeCopies: () => [],
            getDetails: () => Promise.resolve({ master: '192.168.1.11' } as PairDetails),
            systemRestart: { bootId: 'a1', isRequired: false, packages: [] },
            checkMayRestart: () => Promise.resolve(),
            restartSlave: () => Promise.resolve(void restarts++),
            restartOwnSystem: () => {},
        };
        reporter = new PairStatusReporter({
            pair,
            settings: {
                main: { address: '192.168.1.11', partner: '192.168.1.12' },
                direct: { address: '10.10.10.1', partner: '10.10.10.2' },
                router: '192.168.1.1',
                sharedAddress: '192.168.1.10/24',
            },
            hostObjectPrefix: HOST,
            states: {
                setState: (id: string, { val }: ioBroker.SettableState) => {
                    states[id.substring(`${HOST}.redundancy.`.length)] = val!;
                    writes++;
                    return Promise.resolve(id);
                },
                getState: (id: string) => {
                    const val = states[id.substring(`${HOST}.redundancy.`.length)];
                    return Promise.resolve(val === undefined ? null : ({ val } as ioBroker.State));
                },
                subscribe: () => Promise.resolve(),
            },
            notificationHandler: {
                addMessage: ({ message }: { message: string }) => Promise.resolve(void messages.push(message)),
                clearNotifications: () => Promise.resolve(void messages.push('cleared')),
            },
            move: () => Promise.resolve(void moves++),
            logger: { info() {}, warn() {}, error() {} },
            logPrefix: 'host.pair',
        });
    });

    afterEach(() => {
        reporter.stop();
        clock.restore();
    });

    it('shows how far the restart of the hosts is, and does not warn meanwhile', async () => {
        const restart = { bootId: 'b1', isRequired: true, packages: [] };
        pair.slaveInfo = { version: '8.1.0', problems: {}, devices: [], host: { restart } as any };
        reporter.start();
        await reporter.restart('slave');
        assert.equal(restarts, 1);
        pair.slaveInfo = null;
        pair.status = createStatus({ partner: undefined, canPartnerTakeOver: false });
        await clock.tickAsync(10 * MINUTE);
        assert.deepEqual(messages, []);
        assert.equal(JSON.parse(states.restart as string).hosts[0].state, 'restarting');

        await clock.tickAsync(11 * MINUTE);
        assert.deepEqual(
            messages[0],
            'The restart of the hosts has ended: 192.168.1.12 has not come back after the restart of its system',
        );
        assert.ok(JSON.parse(states.restart as string).end);
        const [event] = JSON.parse(states.events as string) as PairEvent[];
        assert.equal(event.type, 'restart');
        assert.equal(event.ok, false);
    });

    it('goes on with the restart the former master has started', async () => {
        const status = { start: 1, hosts: [{ address: '192.168.1.12', state: 'restarting', bootId: 'b1' }] };
        states.restart = JSON.stringify(status);
        const restart = { bootId: 'b2', isRequired: false, packages: [] };
        pair.slaveInfo = { version: '8.1.0', problems: {}, devices: [], host: { restart } as any };
        pair.progress = { copies: {}, folders: {}, packages: { state: 'same', adapters: {} } as any, running: [] };
        reporter.start();
        await new Promise(resolve => setImmediate(resolve));
        await clock.tickAsync(15_000);
        assert.equal(JSON.parse(states.restart).hosts[0].state, 'done');
    });

    it('is written if it changes, and every state has an object', () => {
        reporter.start();
        const expected = {
            master: '192.168.1.11',
            slave: '192.168.1.12',
            sharedAddress: '192.168.1.10',
            synchronized: true,
            partner: true,
            mainNetwork: true,
            directLine: true,
            router: true,
            partnerRouter: true,
            behind: 0,
            copying: '',
            progress: null,
            devices: '{"192.168.1.11":[],"192.168.1.12":["/dev/ttyUSB7"]}',
            problems: '{}',
            notCopied: '[]',
        };
        assert.deepEqual(states, expected);
        const ids = getPairObjects(HOST).map(({ _id }) => _id!.substring(`${HOST}.redundancy.`.length));
        assert.deepEqual(ids.sort(), [...Object.keys(expected), 'events', 'move', 'restart'].sort());

        writes = 0;
        clock.tick(3_000);
        assert.equal(writes, 0);

        pair.status = createStatus({ paths: { main: true, direct: false } });
        pair.behind = 5;
        clock.tick(1_000);
        assert.deepEqual(states, { ...expected, directLine: false, behind: 5 });
        assert.equal(writes, 2);
    });

    it('shows what does not work on the slave', () => {
        pair.slaveInfo = { version: '8.0.0', problems: { 'system.adapter.mqtt.0': 'no memory' }, devices: [] };
        reporter.start();
        assert.deepEqual(JSON.parse(states.problems as string), {
            'js-controller': 'the slave has version 8.0.0, the master 8.1.0',
            'system.adapter.mqtt.0': 'no memory',
        });
    });

    it('warns once if there is no slave for some time, but not after a restart', () => {
        reporter.start();
        pair.status = createStatus({ canPartnerTakeOver: false, partner: undefined });
        clock.tick(4 * MINUTE);
        pair.status = createStatus();
        clock.tick(MINUTE);
        assert.deepEqual(messages, []);

        pair.status = createStatus({ canPartnerTakeOver: false, partner: undefined });
        clock.tick(20 * MINUTE);
        assert.deepEqual(messages, [
            'The other host 192.168.1.12 cannot take over if this one fails: It does not answer',
        ]);
        pair.status = createStatus();
        clock.tick(MINUTE);
        assert.equal(messages.at(-1), 'cleared');
    });

    it('warns about everything that would only be noticed when the master fails', () => {
        reporter.start();
        pair.status = createStatus({ paths: { main: true, direct: false } });
        clock.tick(6 * MINUTE);
        pair.status = createStatus();
        pair.slaveInfo = {
            version: '8.1.0',
            problems: { 'system.adapter.zigbee.0': 'the stick is missing' },
            devices: [],
        };
        clock.tick(6 * MINUTE);
        assert.deepEqual(messages, [
            'The direct line to the other host 192.168.1.12 does not work',
            'Not everything works on the other host 192.168.1.12: system.adapter.zigbee.0: the stick is missing',
        ]);
    });

    it('knows that nobody can take over if the router does not answer', async () => {
        const status = createStatus({ isRouterVisible: false });
        status.partner!.isRouterVisible = false;
        pair.status = status;
        reporter.start();
        assert.equal(states.synchronized, false);
        clock.tick(6 * MINUTE);
        assert.equal(messages.length, 1);
        assert.match(messages[0], /No host sees the router 192\.168\.1\.1/);
        // both hosts hear each other, so this does not need the router
        await reporter.move();
        assert.equal(moves, 1);
    });

    it('knows that the other host cannot take over without its programs', () => {
        pair.slaveInfo!.missingPrograms = ['iputils-arping'];
        reporter.start();
        assert.equal(states.synchronized, false);
        clock.tick(6 * MINUTE);
        assert.deepEqual(messages, [
            'The other host 192.168.1.12 cannot take over if this one fails: Please install iputils-arping there',
        ]);
    });

    it('explains a host that cannot be found, as another device has its address', () => {
        const conflict = { address: '192.168.1.12', device: '24:24:b7:2f:5a:f0' };
        pair.slaveInfo!.addressConflicts = [conflict];
        pair.status!.paths.main = false;
        reporter.start();
        clock.tick(6 * MINUTE);
        assert.equal(messages.length, 1);
        assert.match(
            messages[0],
            /^Another device .* 24:24:b7:2f:5a:f0 uses the address 192\.168\.1\.12 of the pair too/,
        );

        pair.slaveInfo!.addressConflicts = [];
        pair.status!.addressConflicts = [{ ...conflict, address: '192.168.1.10' }];
        pair.status!.partner = undefined;
        clock.tick(6 * MINUTE);
        assert.match(
            messages[1],
            /cannot take over .* It does not answer\. Another device .* 192\.168\.1\.10 of the pair/,
        );
        assert.match(JSON.parse(states.problems as string)['192.168.1.10'], /uses this address too/);
    });

    it('warns once if the clocks differ, also while one of them is corrected slowly', () => {
        pair.status!.clockDifference = -26_000;
        reporter.start();
        assert.equal(states.synchronized, true);
        assert.deepEqual(JSON.parse(states.problems as string), {
            clock: 'the clock of the slave is 26 s behind the one of the master',
        });
        clock.tick(4 * MINUTE);
        assert.deepEqual(messages, []);
        clock.tick(2 * MINUTE);
        pair.status!.clockDifference = -20_000;
        clock.tick(6 * MINUTE);
        assert.match(JSON.parse(states.problems as string).clock, /20 s behind/);
        assert.equal(messages.length, 1);
        assert.match(messages[0], /^The clocks of 192\.168\.1\.11 and 192\.168\.1\.12 show a different time/);

        pair.status!.clockDifference = null;
        clock.tick(2_000);
        assert.equal(states.problems, '{}');
    });

    it('works with an agent of an older version, and shows what is not copied', () => {
        delete pair.status!.missingPrograms;
        delete pair.status!.clockDifference;
        delete pair.status!.addressConflicts;
        pair.foldersNotCopied = ['/mnt/disk/history, it is not in the data directory'];
        reporter.start();
        clock.tick(6 * MINUTE);
        assert.equal(states.synchronized, true);
        assert.equal(states.notCopied, '["/mnt/disk/history, it is not in the data directory"]');
        assert.deepEqual(messages, []);
    });

    it('shows the instances that only work on the slave, but does not warn as the user wants it', () => {
        pair.instancesOfPartner = ['system.adapter.zigbee.0'];
        reporter.start();
        assert.match(JSON.parse(states.problems as string)['system.adapter.zigbee.0'], /only works on 192\.168\.1\.12/);
        clock.tick(6 * MINUTE);
        assert.deepEqual(messages, []);
    });

    it('tells the user once that changes of the other host were replaced', () => {
        reporter.start();
        pair.replacedData = 'objects';
        clock.tick(3_000);
        assert.equal(messages.length, 1);
        assert.match(messages[0], /192\.168\.1\.12 had changes of objects/);
    });

    it('tells the user that this host has replaced the other one', () => {
        pair.takeoverReason = 'The master does not answer';
        reporter.start();
        assert.deepEqual(messages, [
            '192.168.1.11 has replaced 192.168.1.12 as the master: The master does not answer',
        ]);
    });

    it('only gives the role away if the other host is ready', async () => {
        const press = (ack = false): Promise<void> =>
            reporter.handleMoveState({ val: true, ack, ts: 0, lc: 0, from: '' });
        await press(true);
        assert.equal(moves, 0);
        await press();
        assert.equal(moves, 1);

        pair.status = createStatus({ canPartnerTakeOver: false });
        await press();
        assert.equal(moves, 1);
        await assert.rejects(reporter.move(), /192\.168\.1\.12 is not ready/);
    });

    describe('Events', () => {
        const getEvents = (): PairEvent[] => JSON.parse((states.events as string) || '[]');
        /** The events without the time */
        const listEvents = (): string[] =>
            getEvents().map(({ ts: _ts, ...event }) => Object.values(event).map(String).join(' '));
        const settle = async (): Promise<void> => {
            for (let i = 0; i < 5; i++) {
                await Promise.resolve();
            }
        };

        it('go on where the former master has ended', async () => {
            states.events = JSON.stringify([{ ts: 1, type: 'master', ok: true, host: '192.168.1.12' }]);
            reporter.start();
            await settle();
            assert.deepEqual(listEvents(), [
                'master true 192.168.1.11 The user moves the role',
                'master true 192.168.1.12',
            ]);
        });

        it('say what does not work anymore, and what works again', async () => {
            reporter.start();
            await settle();
            const former = pair.status;
            pair.status = createStatus({ partner: undefined, paths: { main: false, direct: false } });
            clock.tick(1_000);
            pair.status = former;
            pair.slaveInfo!.problems = { 'system.adapter.zigbee.0': 'the device is not connected' };
            clock.tick(1_000);
            pair.slaveInfo!.problems = {};
            clock.tick(1_000);
            // nothing new
            clock.tick(5_000);
            assert.deepEqual(listEvents(), [
                'problem true 192.168.1.12 zigbee.0 the device is not connected',
                'problem false 192.168.1.12 zigbee.0 the device is not connected',
                'synchronized true 192.168.1.12',
                'partner true 192.168.1.12',
                'synchronized false 192.168.1.12',
                'partner false 192.168.1.12',
                'master true 192.168.1.11 The user moves the role',
            ]);
        });

        it('say what the slave has copied', async () => {
            const createProgress = (version: string, replacedAt?: number): SlaveProgress => ({
                copies: {},
                folders: null,
                running: [],
                packages: {
                    state: 'same',
                    total: 1,
                    different: 0,
                    adapters: { mqtt: { version, installed: version, state: 'same', replacedAt } },
                },
            });
            pair.progress = createProgress('1.0.0');
            reporter.start();
            await settle();
            pair.progress = createProgress('2.0.0');
            pair.takeCopies = () => {
                pair.takeCopies = () => [];
                return [{ name: 'files', time: 1200, ts: 5 }];
            };
            clock.tick(1_000);
            const [adapter, copy] = getEvents();
            assert.deepEqual(
                { ...adapter, ts: 0 },
                {
                    ts: 0,
                    type: 'adapter',
                    ok: true,
                    host: '192.168.1.12',
                    name: 'mqtt',
                    text: '2.0.0',
                },
            );
            assert.deepEqual(copy, {
                ts: 5,
                type: 'copied',
                ok: true,
                host: '192.168.1.12',
                name: 'files',
                time: 1200,
            });

            // other code with the same version, e.g. from GitHub
            pair.progress = createProgress('2.0.0', 1_000);
            clock.tick(1_000);
            pair.progress = createProgress('2.0.0', 2_000);
            clock.tick(1_000);
            // the slave does not know it anymore after a restart
            pair.progress = createProgress('2.0.0');
            clock.tick(5_000);
            const adapters = getEvents().filter(({ type }) => type === 'adapter');
            assert.deepEqual(
                adapters.map(({ name, text }) => `${name}@${text}`),
                ['mqtt@2.0.0', 'mqtt@2.0.0', 'mqtt@2.0.0'],
            );
        });

        it('are limited', async () => {
            states.events = JSON.stringify(Array(100).fill({ ts: 1, type: 'partner', ok: true }));
            reporter.start();
            await settle();
            assert.equal(getEvents().length, 100);
            assert.equal(getEvents()[0].type, 'master');
        });
    });

    it('says what is copied right now', () => {
        const progress: SlaveProgress = { copies: {}, folders: null, packages: null, running: [] };
        reporter.start();
        const expected: [Partial<SlaveProgress>, string, number | null][] = [
            [{ copies: { files: { done: 1, total: 3, unit: 'files' } } }, 'files', 33],
            [{ copies: { objects: { done: 1, total: null, unit: 'entries' } } }, 'objects', null],
            [
                {
                    folders: { history: { files: 4, size: 100e6, missingFiles: 1, missingSize: 10e6 } },
                },
                'folders',
                90,
            ],
            [
                {
                    folders: { history: { files: 4, size: 100e6, missingFiles: 1, missingSize: 100 } },
                },
                'folders',
                99,
            ],
            [{}, '', null],
            [
                {
                    // a file that has changed, this happens all the time
                    folders: { history: { files: 4, size: 100e6, missingFiles: 1, missingSize: 100 } },
                },
                '',
                null,
            ],
            [{}, '', null],
            [{ backups: { files: 2, size: 200, missingFiles: 1, missingSize: 100 } }, 'backups', 50],
            [{ backups: { files: 2, size: 200, missingFiles: 0, missingSize: 0 } }, '', null],
        ];
        for (const [change, copying, percent] of expected) {
            pair.progress = { ...progress, ...change };
            clock.tick(1_000);
            assert.deepEqual([states.copying, states.progress], [copying, percent]);
        }
    });
});
