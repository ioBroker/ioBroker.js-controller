import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { Pair, type Command, type HostName } from './pair.js';

/** Every test is repeated, e.g. for a whole night on a host of its own */
const REPEAT = Number(process.env.REPEAT) || 1;
const KEEP_PAIR = !!process.env.KEEP_PAIR;
/** Whether the objects are in Redis */
const IS_REDIS = process.env.DATABASE === 'redis';
/** Whether the direct line is a serial one, which only transports heartbeats */
const IS_SERIAL = process.env.LINE === 'serial';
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
 * Count how often one host has sent commands in between while the other one was the master. A change of the role takes
 * longer than a second, whatever happens
 *
 * @param commands all commands
 * @param key which time counts
 */
function countConflicts(commands: Command[], key: 'time' | 'checkedAt'): number {
    const runs: { host: HostName; start: number; end: number }[] = [];
    for (const { host, [key]: time } of commands.toSorted((x, y) => x[key] - y[key])) {
        const last = runs.at(-1);
        if (last?.host === host) {
            last.end = time;
        } else {
            runs.push({ host, start: time, end: time });
        }
    }
    return runs.slice(1, -1).filter(({ start, end }) => end - start < 1_000).length;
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
     * @param options.mayConflict whether the device may get commands of both hosts from an instance that is not prepared
     * @param options.mayLoseData whether objects may get lost that only one host has got
     * @param options.maxLoss objects of so many milliseconds before the failure may get lost
     * @param options.isPairEnded whether a host works without a pair in between, then it runs everything with the normal settings
     * @param options.isLong whether nobody is the master for so long that the instance on the ordinary host gives up
     */
    function check(
        title: string,
        test: () => Promise<void>,
        expected?: 'same' | 'other',
        {
            mayConflict = false,
            mayLoseData = false,
            maxLoss = IS_REDIS ? REDIS_LOSS : 0,
            isLong = false,
            isPairEnded = false,
        } = {},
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

                const { objects } = await pair.getDump(next);
                // e.g. Redis confirms an object before the slave has it, so the last ones can get lost
                const end = seen.commands.findLast(({ host }) => host === master)?.time ?? 0;
                const missing = seen.objects.filter(({ id }) => !objects[`cfg.o.${id}`] && !acceptedLosses.has(id));
                const isTooLate = (time: number): boolean => mayLoseData || Math.abs(time - end) < maxLoss;
                missing.filter(({ time }) => isTooLate(time)).forEach(({ id }) => acceptedLosses.add(id));

                assert.deepEqual(await pair.getAddressOwners(), [next], 'one host has the shared address');
                if (!mayConflict) {
                    assert.equal(countConflicts(seen.commands, 'time'), 0, 'the device only gets commands of one host');
                }
                // a command that is under way when its host hangs arrives late, the instance cannot do anything about it
                const conflicts = countConflicts(seen.prepared, 'checkedAt');
                assert.equal(conflicts, 0, 'a prepared instance is only active on one host');
                assert.ok(
                    isPairEnded || seen.prepared.every(({ host, place }) => host === place),
                    'every host uses its own settings',
                );
                assert.ok(
                    isPairEnded || seen.bound.every(({ host }) => host === 'a'),
                    'an instance without redundancy only runs on its host',
                );
                if (!isLong) {
                    const processes = new Set(seen.ordinary.map(({ pid }) => pid));
                    assert.equal(processes.size, 1, 'the instance on the ordinary host goes on');
                }
                if (expected) {
                    assert.equal(next, expected === 'same' ? master : slave);
                }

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
            await pair.waitUntil(
                'the user can see it',
                async () => {
                    const status = await pair.runCli(master, 'redundancy', 'status');
                    return /can take over: +NO[^]*master sees the router: +NO[^]*slave sees the router: +NO/.test(
                        status,
                    );
                },
                10_000,
            );
            await wait(8_000);
        },
        'same',
    );

    check(
        'another device has the address of the slave',
        async () => {
            const address = slave === 'a' ? '172.30.0.11' : '172.30.0.12';
            const change = async (command: 'add' | 'del'): Promise<void> => {
                const card = /^\d+: (\S+) .*172\.30\.0\.254/m.exec(
                    await pair.exec('router', 'ip', '-o', '-4', 'addr'),
                )![1];
                await pair.exec('router', 'ip', 'addr', command, `${address}/24`, 'dev', card);
            };
            await pair.powerOff(slave);
            await change('add');
            try {
                await pair.powerOn(slave);
                const problem = `Problem on the slave: +${address}: another device with the hardware address [0-9a-f:]{17} uses`;
                await pair.waitUntil(
                    'the user can see it',
                    async () => new RegExp(problem).test(await pair.runCli(master, 'redundancy', 'status')),
                    90_000,
                );
            } finally {
                await change('del');
            }
        },
        'same',
    );

    check(
        'router does not answer to ping, and the master fails',
        async () => {
            const rule = 'pref 1 ipproto 1 to 172.30.0.254 prohibit'.split(' ');
            const isRedundant = async (): Promise<boolean> =>
                /The slave can take over: +yes/.test(await pair.runCli(slave, 'redundancy', 'status'));
            // the router was off in the test before
            await pair.waitUntil('the slave can take over', isRedundant, 10_000);
            await Promise.all([master, slave].map(host => pair.exec(host, 'ip', 'rule', 'add', ...rule)));
            // in between it has just enough time to read some messages, and then it hangs again
            const kill = (signal: string): string => `pkill -${signal} -f '^iobroker.js-controller'`;
            const script = `for i in $(seq 8); do ${kill('STOP')}; sleep 1.7; ${kill('CONT')}; sleep 0.03; done`;
            await pair.exec(master, 'sh', '-c', script);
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
            const status = await pair.runCli(slave, 'redundancy', 'status').catch(e => e.stdout);
            assert.match(status, /can have newer data, so this one waits for it and starts alone in \d+ minutes/);
            await pair.powerOn(master);
        },
        'same',
        { isLong: true, maxLoss: DISK_INTERVAL + 1_000 },
    );

    const redis = (host: HostName, ...args: string[]): Promise<string> =>
        pair.exec(host, 'redis-cli', '--no-auth-warning', '-a', 'secret', ...args);

    if (process.env.DATABASE === 'mixed') {
        check(
            'power fails after a move, and only one of the databases has stored the new epoch',
            async () => {
                for (const host of [master, slave]) {
                    await redis(host, 'save');
                    // with the default settings of Redis it can take minutes
                    await redis(host, 'config', 'set', 'save', '');
                }
                await pair.runCli(master, 'redundancy', 'move');
                await waitForSlave();
                await wait(DISK_INTERVAL + 1_000);
                await Promise.all([pair.powerOff(master), pair.powerOff(slave)]);
                await Promise.all([pair.powerOn(master), pair.powerOn(slave)]);
            },
            undefined,
            { isLong: true, mayLoseData: true },
        );
    }

    /**
     * Restart ioBroker and the agent
     *
     * @param host the host
     */
    async function restart(host: HostName): Promise<void> {
        await pair.kill(host, 'TERM', 'redundancy-agent').catch(() => {});
        await pair.kill(host, 'TERM', '^iobroker.js-controller').catch(() => {});
    }

    /**
     * Set up the pair
     *
     * @param host the host
     * @param args additional arguments
     */
    function setup(host: HostName, ...args: string[]): Promise<string> {
        const [own, other] = host === 'a' ? [11, 12] : [12, 11];
        const line = IS_SERIAL
            ? '--serial /dev/ttyPair'
            : `--direct 172.31.0.${own} --direct-partner 172.31.0.${other}`;
        const options = `--shared 172.30.0.10 --router 172.30.0.254 --hostname pair --partner 172.30.0.${other} ${line}`;
        return pair.runCli(host, 'redundancy', 'setup', ...options.split(/\s+/), ...args);
    }

    /**
     * Get the key of the pair
     *
     * @param host the host
     */
    async function getKey(host: HostName): Promise<string> {
        return JSON.parse(await pair.exec(host, 'cat', '/opt/iobroker/iobroker-data/iobroker.json')).redundancy.key;
    }

    check(
        'pair is ended, one host works alone, and the pair is set up again',
        async () => {
            // the other host has the newer epoch then
            await pair.powerOff(master);
            await waitForSlave();
            await wait(DISK_INTERVAL + 1_000);
            await pair.powerOff(slave);
            await pair.powerOn(master);
            await wait(5_000);
            await pair.runCli(master, 'redundancy', 'disable');
            await restart(master);
            const isAlone = async (): Promise<boolean> => String(await pair.getAddressOwners()) === master;
            await pair.waitUntil('it has the shared address', isAlone, 30_000);
            const id = '0_userdata.0.alone';
            await pair.runCli(master, 'object', 'set', id, '{"type":"state","common":{"name":"alone"},"native":{}}');

            const formerKey = await getKey(master);
            await setup(master);
            const key = await getKey(master);
            assert.notEqual(key, formerKey, 'the former partner must not understand this host');
            await restart(master);
            await pair.waitUntil('it is the master', async () => (await pair.getRole(master)) === 'master', 60_000);
            await pair.powerOn(slave);
            await wait(15_000);
            assert.deepEqual(await pair.getAddressOwners(), [master], 'the former partner does nothing');

            await setup(slave, '--join', '--key', key);
            await restart(slave);
            assert.equal(await pair.waitUntilHealthy(120_000), master);
            assert.ok((await pair.getDump(slave)).objects[`cfg.o.${id}`], 'both have the data of the host that worked');
        },
        'same',
        { isLong: true, mayLoseData: true, isPairEnded: true },
    );

    check(
        'user ends the pair, and the former slave never starts by itself',
        async () => {
            await assert.rejects(pair.runCli(slave, 'redundancy', 'disable'), ({ stderr }) =>
                /This host is the slave/.test(stderr),
            );
            assert.match(await pair.runCli(master, 'redundancy', 'disable'), /does not start on the other host/);
            // later the slave could replace the newer data of the master
            await assert.rejects(setup(slave), ({ stderr }) => /is running and still belongs to a pair/.test(stderr));
            // the user restarts ioBroker, the agent follows by itself
            await pair.kill(master, 'TERM', '^iobroker.js-controller');
            const isAlone = async (): Promise<boolean> => String(await pair.getAddressOwners()) === master;
            const isWorking = async (): Promise<boolean> =>
                (await pair.getReport(Date.now() - 1_000)).commands.at(-1)?.host === master;
            await pair.waitUntil('the former master works alone', isWorking, 60_000);
            assert.ok(await isAlone());

            await pair.powerOff(slave);
            await pair.powerOn(slave);
            await wait(15_000);
            assert.ok(await isAlone());
            const status = pair.runCli(slave, 'redundancy', 'status');
            await assert.rejects(status, ({ stderr }) => /The pair has ended, and .* goes on alone/.test(stderr));
            // nobody is there anymore who could tell it
            await pair.powerOff(master);
            await pair.powerOff(slave);
            await pair.powerOn(slave);
            await wait(45_000);
            assert.deepEqual(await pair.getAddressOwners(), []);
            await pair.powerOn(master);
            await pair.waitUntil('the former master works after its start', isWorking, 60_000);
            assert.ok(await isAlone());

            await setup(master);
            await restart(master);
            await setup(slave, '--join', '--key', await getKey(master));
            await restart(slave);
        },
        'same',
        // a host without a partner loses what was not on its disk yet when it is switched off
        { isLong: true, mayLoseData: true, isPairEnded: true },
    );

    if (IS_REDIS) {
        check(
            'Redis of the master crashes and comes back with old data',
            async () => {
                await redis(master, 'config', 'set', 'save', '');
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
        { mayConflict: true },
    );

    check(
        'agent of the slave restarts',
        async () => {
            await pair.waitUntil('its instance runs', () => pair.isStandbyRunning(slave), 30_000);
            await pair.kill(slave, 'TERM', 'redundancy-agent');
            await wait(3_000);
            await pair.waitUntil('it runs again', () => pair.isStandbyRunning(slave), 30_000);
        },
        'same',
    );

    // e.g. if there is no memory left. The agent goes on, so this host stays the master
    check(
        'controller of the master hangs for some seconds',
        async () => {
            for (let i = 0; i < 5; i++) {
                await pair.kill(master, 'STOP', '^iobroker.js-controller');
                await wait(3_000);
                await pair.kill(master, 'CONT', '^iobroker.js-controller');
                await wait(500);
            }
        },
        'same',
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
            // it would install the adapter only here, and fail with the first change of the databases
            await assert.rejects(pair.runCli(slave, 'url', url, 'pairtest'), /This host is the slave/);
            const output = await pair.runCli(master, 'url', url, 'pairtest');
            // before the master uses the new version
            assert.match(output, /The other host has them after/);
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
        'adapter is missing on the slave, and there is no internet',
        async () => {
            // the content of the adapter, and what npm knows about it
            const list = 'cat iobroker.pairtest/*.js* && grep -A 4 node_modules/iobroker.pairtest .package-lock.json';
            const read = (host: HostName): Promise<string> =>
                pair.exec(host, 'sh', '-c', `cd /opt/iobroker/node_modules && ${list}`).catch(() => '');
            const expected = await read(master);
            assert.match(expected, /integrity/);
            await pair.exec(slave, 'rm', '-r', '/opt/iobroker/node_modules/iobroker.pairtest');
            await pair.kill(slave, 'TERM', '^iobroker.js-controller');
            await pair.waitUntil('the slave has it again', async () => (await read(slave)) === expected, 60_000);
        },
        'same',
    );

    check(
        'master loses power while the slave copies a large backup',
        async () => {
            const dir = '/opt/iobroker/backups';
            const list = async (host: HostName): Promise<string[]> => {
                const text = await pair.exec(
                    host,
                    'sh',
                    '-c',
                    `[ ! -d ${dir} ] || (cd ${dir} && ls -A | xargs -r sha1sum)`,
                );
                return text.split('\n').filter(Boolean).sort();
            };
            const before = await list(master);
            await pair.runCli(master, 'backup', `test_${Date.now()}`);
            const after = await list(master);
            assert.equal(after.length, before.length + 1);
            // it has to be old enough to be complete
            await pair.waitUntil(
                'the slave has the backup',
                async () => isDeepStrictEqual(await list(slave), after),
                100_000,
            );

            const large = `large_${Date.now()}.tar.gz`;
            const create = `head -c 2G /dev/zero > ${large} && touch -d '1 hour ago' ${large}`;
            await pair.exec(master, 'sh', '-c', `cd ${dir} && ${create}`);
            const getNames = (): Promise<string> => pair.exec(slave, 'ls', '-A', dir);
            await pair.waitUntil('it is being copied', async () => (await getNames()).includes('.redundancy'), 40_000);
            await pair.powerOff(master);
            await waitForSlave();
            assert.deepEqual(await list(slave), after, 'nothing is left of the incomplete one');
            await pair.powerOn(master);
            await pair.waitUntilHealthy();
            // both hosts would need a lot of space
            await pair.exec(master, 'rm', `${dir}/${large}`);
        },
        'other',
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
