import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { Pair, type Command, type HostName } from './pair.js';

/** Every test is repeated, e.g. for a whole night on a host of its own */
const REPEAT = Number(process.env.REPEAT) || 1;
const KEEP_PAIR = !!process.env.KEEP_PAIR;
/** Whether the objects are in Redis */
const IS_REDIS = process.env.DATABASE === 'redis';
/** Changes of this time can get lost with Redis if the master fails, in ms */
const REDIS_LOSS = 1_000;
/** A host that works alone writes its databases to the disk this often, in ms. What is newer is lost if it fails */
const DISK_INTERVAL = 60_000;

/**
 * Get the longest pause between two events
 *
 * @param events the events
 */
function getLongestGap(events: { time: number }[]): number {
    return events.reduce((max, { time }, i) => (i ? Math.max(max, time - events[i - 1].time) : 0), 0);
}

/**
 * Get how long the former master still sent commands after the first one of the new master
 *
 * @param commands all commands
 * @param former the former master
 * @param key which time counts
 */
function getConflict(commands: Command[], former: HostName, key: 'time' | 'checkedAt'): number {
    const getTimes = (isFormer: boolean): number[] =>
        commands.filter(({ host }) => (host === former) === isFormer).map(command => command[key]);
    const start = Math.min(...getTimes(false));
    const end = Math.max(...getTimes(true));
    return Math.max(0, end - start);
}

describe('Redundant pair in containers', function () {
    this.timeout(420_000);

    const pair = new Pair();
    /** Objects that may be lost, e.g. in the last moment with Redis */
    const acceptedLosses = new Set<string>();
    let master: HostName;
    let slave: HostName;
    /**
     * Test a failure and check the rules afterwards
     *
     * @param title what happens
     * @param test causes the failure and repairs it
     * @param expected the master afterwards
     * @param options what else is allowed
     * @param options.maxConflict how long the device may get commands of both hosts from an instance that is not
     *   prepared, in ms
     * @param options.mayLoseData whether objects may get lost that only one host has got
     * @param options.maxLoss objects of so many milliseconds before the failure may get lost
     * @param options.isLong whether nobody is the master for so long that the instance on the ordinary host gives up
     */
    function check(
        title: string,
        test: () => Promise<void>,
        expected?: 'same' | 'other',
        { maxConflict = 0, mayLoseData = false, maxLoss = IS_REDIS ? REDIS_LOSS : 0, isLong = false } = {},
    ): void {
        for (let i = 1; i <= REPEAT; i++) {
            it(REPEAT > 1 ? `${title} (${i})` : title, async function () {
                master = await pair.waitUntilHealthy();
                slave = Pair.partnerOf(master);
                const start = Date.now();

                await test();
                await pair.plugAll();
                const next = await pair.waitUntilHealthy();
                const seen = await pair.getReport(start);

                assert.deepEqual(await pair.getAddressOwners(), [next], 'one host has the shared address');
                const conflict = getConflict(seen.commands, master, 'time');
                assert.ok(conflict <= maxConflict, `the device got commands of both hosts for ${conflict} ms`);
                // a command that is under way when its host hangs arrives late, the instance cannot do anything about it
                const preparedConflict = getConflict(seen.prepared, master, 'checkedAt');
                assert.equal(preparedConflict, 0, 'a prepared instance is only active on one host');
                assert.ok(
                    [...seen.prepared].every(({ host, place }) => host === place),
                    'every host uses its own settings',
                );
                assert.ok(
                    seen.bound.every(({ host }) => host === 'a'),
                    'an instance without redundancy only runs on its host',
                );
                if (!isLong) {
                    const processes = new Set(seen.ordinary.map(({ pid }) => pid));
                    assert.equal(processes.size, 1, 'the instance on the ordinary host goes on');
                }
                if (expected) {
                    assert.equal(next, expected === 'same' ? master : slave);
                }

                const { objects } = await pair.getDump(next);
                // e.g. Redis confirms an object before the slave has it, so the last ones can get lost
                const end = seen.commands.findLast(({ host }) => host === master)?.time ?? 0;
                const missing = seen.objects.filter(({ id }) => !objects[`cfg.o.${id}`] && !acceptedLosses.has(id));
                const isTooLate = (time: number): boolean => mayLoseData || Math.abs(time - end) < maxLoss;
                missing.filter(({ time }) => isTooLate(time)).forEach(({ id }) => acceptedLosses.add(id));
                const lost = missing.filter(({ id }) => !acceptedLosses.has(id));
                assert.deepEqual(lost, [], 'no confirmed object is lost');

                const [cold, hot, other] = [seen.commands, seen.prepared, seen.ordinary].map(commands =>
                    getLongestGap([{ time: start }, ...commands]),
                );
                this.test!.title += `, ${next === master ? 'same' : 'other'} master, ms without a command: ${cold} cold, ${hot} hot, ${other} on the ordinary host`;
            });
        }
    }

    /**
     * Wait until the other host controls the device
     */
    async function waitForSlave(): Promise<void> {
        await pair.waitUntil(
            'the slave controls the device',
            async () => (await pair.getReport(Date.now() - 1_000)).commands.at(-1)?.host === slave,
            30_000,
        );
    }

    before(async () => {
        await pair.start().catch(async e => {
            console.log(await pair.getLogs());
            throw e;
        });
    });

    after(async () => {
        if (!KEEP_PAIR) {
            await pair.stop();
        }
    });

    afterEach(async function () {
        if (this.currentTest?.state === 'failed') {
            console.log(await pair.getLogs());
        }
    });

    check(
        'master is switched off',
        async () => {
            await pair.powerOff(master);
            await waitForSlave();
            await pair.powerOn(master);
        },
        'other',
    );

    check(
        'slave is switched off',
        async () => {
            await pair.powerOff(slave);
            await wait(5_000);
            await pair.powerOn(slave);
        },
        'same',
    );

    check(
        'js-controller of the slave is restarted',
        async () => {
            const log = '/opt/iobroker/log/iobroker.current.log';
            const getCopies = async (): Promise<number> =>
                (await pair.exec(slave, 'cat', log)).split('getting a whole copy').length;
            const before = await getCopies();
            await pair.kill(slave, 'TERM', '^iobroker.js-controller');
            await wait(3_000);
            await pair.waitUntilHealthy();
            assert.equal(await getCopies(), before, 'it only gets what it has missed');
        },
        'same',
    );

    check(
        'network cable of the master is pulled',
        async () => {
            await pair.pull(master, 'main');
            await waitForSlave();
            await pair.plugAll();
            // the kernel would still deliver old commands of the instances that were killed
            await wait(8_000);
        },
        'other',
    );

    check(
        'network cable of the slave is pulled',
        async () => {
            await pair.pull(slave, 'main');
            await wait(8_000);
        },
        'same',
    );

    check(
        'direct line is pulled',
        async () => {
            await pair.pull(master, 'direct');
            await wait(8_000);
        },
        'same',
    );

    check(
        'all cables of the master are pulled',
        async () => {
            await pair.pull(master, 'direct');
            await pair.pull(master, 'main');
            await waitForSlave();
        },
        'other',
    );

    check(
        'router is off for some time',
        async () => {
            await pair.pull('router', 'main');
            await wait(8_000);
        },
        'same',
    );

    check(
        'router does not answer to ping',
        async () => {
            const rule = 'pref 1 ipproto 1 to 172.30.0.254 prohibit'.split(' ');
            const isRedundant = async (): Promise<boolean> =>
                /The slave can take over: +yes/.test(await pair.runCli(master, 'redundancy', 'status'));
            // the router was off in the test before
            await pair.waitUntil('the slave can take over', isRedundant, 10_000);
            await Promise.all([master, slave].map(host => pair.exec(host, 'ip', 'rule', 'add', ...rule)));
            await pair.waitUntil('the user can see it', async () => !(await isRedundant()), 10_000);
            await Promise.all([master, slave].map(host => pair.exec(host, 'ip', 'rule', 'del', ...rule)));
        },
        'same',
    );

    check(
        'slave is off, and the master has a second card in the same network',
        async () => {
            await pair.addCard(master);
            await pair.powerOff(slave);
            // it asks for the shared address every few seconds now
            await wait(25_000);
            assert.equal(await pair.getRole(master), 'master');
            await pair.powerOn(slave);
            await pair.removeCard(master);
        },
        'same',
    );

    check(
        'host with old data starts long before the other one after a power failure',
        async () => {
            await pair.powerOff(slave);
            await wait(DISK_INTERVAL + 15_000);
            await pair.powerOff(master);
            await pair.powerOn(slave);
            await wait(45_000);
            assert.equal(await pair.getRole(slave), null, 'it waits, as the other one can have newer data');
            await pair.powerOn(master);
        },
        'same',
        { isLong: true, maxLoss: DISK_INTERVAL + 1_000 },
    );

    if (IS_REDIS) {
        check(
            'Redis of the master crashes and comes back with old data',
            async () => {
                const redis = (...args: string[]): Promise<string> =>
                    pair.exec(master, 'redis-cli', '--no-auth-warning', '-a', 'secret', ...args);
                await redis('config', 'set', 'save', '');
                await wait(5_000);
                await pair.kill(master, 'KILL', '^redis-server');
                await waitForSlave();
            },
            'other',
        );
    }

    // The instances do not know that they were hanging. They go on for a moment, until the agent has heard the new master
    check(
        'master hangs and goes on',
        async () => {
            await pair.freeze(master);
            await waitForSlave();
            await pair.unfreeze(master);
        },
        'other',
        { maxConflict: 1_000_000 },
    );

    check(
        'agent of the master hangs',
        async () => {
            await pair.kill(master, 'STOP', 'redundancy-agent');
            await waitForSlave();
            await pair.kill(master, 'CONT', 'redundancy-agent');
        },
        'other',
    );

    check('controller of the master is killed', async () => {
        await pair.kill(master, 'KILL', '^iobroker.js-controller');
        await wait(5_000);
    });

    check(
        'user moves the role',
        async () => {
            const status = await pair.runCli(master, 'redundancy', 'status');
            assert.match(status, /The slave can take over: +yes/);
            assert.match(status, new RegExp(`This host: +172\\.30\\.0\\.1[12], master`));
            assert.match(await pair.runCli(slave, 'redundancy', 'status'), /This host: +172\.30\.0\.1[12], slave/);
            await assert.rejects(pair.runCli(slave, 'redundancy', 'move'), /Run this command on the master/);

            // the last thing an instance writes before it ends
            const file = '/opt/iobroker/iobroker-data/pairtest.0/last.txt';
            const content = `${Date.now()}`;
            await pair.exec(master, 'sh', '-c', `mkdir -p $(dirname ${file}) && echo ${content} > ${file}`);
            await pair.runCli(master, 'redundancy', 'move');
            await waitForSlave();
            assert.equal(await pair.exec(slave, 'cat', file), content);
        },
        'other',
    );

    check(
        'master fails before the slave has all data, and the user takes over',
        async () => {
            // the heartbeats still work, but the copy does not
            await pair.exec(slave, ...'ip rule add pref 1 ipproto 6 dport 9002 prohibit'.split(' '));
            await wait(8_000);
            await pair.powerOff(master);
            await wait(5_000);
            assert.equal(await pair.getRole(slave), 'slave', 'it knows that it does not have all data');
            await pair.runCli(slave, 'redundancy', 'takeover');
            await waitForSlave();
            await assert.rejects(pair.runCli(slave, 'redundancy', 'takeover'), /is the master already/);
            await pair.exec(slave, 'ip', 'rule', 'del', 'pref', '1');
            await pair.powerOn(master);
        },
        'other',
        { mayLoseData: true },
    );

    check(
        'prepared instance gets a message',
        async () => {
            const message = `${Date.now()}`;
            await pair.runCli(master, 'message', 'pairtest.1', 'test', message);
            await wait(1_000);
            const getMessages = (host: HostName): Promise<string> =>
                pair.exec(host, 'sh', '-c', 'cat /tmp/messages.txt || true');
            assert.equal((await getMessages(master)).split('\n').at(-1), message);
            assert.ok(!(await getMessages(slave)).includes(message), 'the slave does not execute it');
        },
        'same',
    );

    check(
        'js-controller of the slave is newer',
        async () => {
            // what the master writes as its version
            const change = JSON.stringify({ common: { installedVersion: '1.0.0' } });
            await pair.runCli(master, 'object', 'extend', 'system.host.pair', change);
            await pair.runCli(master, 'redundancy', 'move');
            await waitForSlave();
            const log = await pair.exec(slave, 'cat', '/opt/iobroker/log/iobroker.current.log');
            assert.match(log, /setup first" done/);
        },
        'other',
    );

    check(
        'adapter is updated',
        async () => {
            const getVersion = async (host: HostName): Promise<string> =>
                JSON.parse(await pair.exec(host, 'cat', '/opt/iobroker/node_modules/iobroker.pairtest/io-package.json'))
                    .common.version;
            const version = (await getVersion(master)) === '1.1.0' ? '1.2.0' : '1.1.0';
            const url = `http://172.30.0.20:8080/packages/iobroker.pairtest-${version}.tgz`;
            await pair.runCli(master, 'url', url, 'pairtest');
            await pair.waitUntil(
                'the slave has it too',
                // npm may just replace the directory
                async () => (await getVersion(slave).catch(() => null)) === version,
                60_000,
            );
        },
        'same',
    );

    check(
        'controller of the master is stopped, e.g. for an update',
        async () => {
            await pair.kill(master, 'TERM', '^iobroker.js-controller');
            await waitForSlave();
        },
        'other',
    );
});
