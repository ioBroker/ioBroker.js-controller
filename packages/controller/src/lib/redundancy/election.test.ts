import assert from 'node:assert/strict';
import type { ChangePosition as Position } from '@iobroker/db-base';
import { Election, type Heartbeat } from './election.js';
import {
    MAX_CONFLICT,
    MAX_UNHEARD_CONFLICT,
    Simulation,
    type Fault,
    type SimulatedHost,
} from './simulation.test-utils.js';

/** Every simulation is repeated with other times of all events */
const SEEDS = Number(process.env.REDUNDANCY_SEEDS) || 20;
const FIRST_SEED = Number(process.env.REDUNDANCY_FIRST_SEED) || 1;
/** Number of events to show if a test fails */
const HISTORY = Number(process.env.REDUNDANCY_HISTORY) || 50;
const MINUTE = 60_000;

/**
 * Whether one host is the master and the other one has everything it has
 *
 * @param sim the simulation
 */
function isHealthy(sim: Simulation): boolean {
    const { master } = sim;
    const election = master && sim.partnerOf(master).process?.election;
    return election?.role === 'slave' && election.synchronized;
}

/**
 * Check the rules that apply after every failure, once everything works again
 *
 * @param sim the simulation
 */
function checkHealthy(sim: Simulation): void {
    sim.runUntil(() => isHealthy(sim), MINUTE);
    sim.run(5_000);
    assert.ok(isHealthy(sim), 'the pair stays healthy');
    sim.isQuiet = true;
    sim.run(1_000);
    sim.checkData();
    sim.isQuiet = false;

    const { A, B } = sim.hosts;
    assert.notEqual(A.addressUntil > sim.time, B.addressUntil > sim.time, 'exactly one host has the shared address');
    assert.deepEqual(sim.errors, []);
}

/**
 * Start a pair with A as the master
 *
 * @param sim the simulation
 */
function startPair(sim: Simulation): void {
    const { A, B } = sim.hosts;
    sim.powerOn(A);
    sim.run(sim.random() * 3_000);
    sim.powerOn(B);
    sim.runUntil(() => isHealthy(sim), 10_000);
    assert.equal(sim.master?.name, 'A');
    sim.run(3_000 + sim.random() * 3_000);
    sim.roles.length = 0;
    sim.longestGap = 0;
}

/**
 * Run a test with different times of all events, and show what happened if it fails
 *
 * @param title what is tested
 * @param test the test
 */
function simulate(title: string, test: (sim: Simulation, A: SimulatedHost, B: SimulatedHost) => void): void {
    it(title, function () {
        this.timeout(30 * MINUTE);
        for (let seed = FIRST_SEED; seed < FIRST_SEED + SEEDS; seed++) {
            for (const isSerial of [false, true]) {
                const sim = new Simulation({ seed, priority: { A: 1, B: 0 }, isSerial });
                try {
                    test(sim, sim.hosts.A, sim.hosts.B);
                } catch (e) {
                    const history = sim.history.slice(-HISTORY).join('\n');
                    const line = isSerial ? ', serial line' : '';
                    throw new Error(`Seed ${seed}${line}: ${e.message}\n${history}`, { cause: e });
                }
            }
        }
    });
}

describe('Election of the master', () => {
    it('refuses times with which the slave could take over before the master stops', () => {
        const position = { epoch: 0, epochId: '', seq: 0 };
        const options = {
            hostId: 'A',
            session: '1',
            getPosition: () => ({ objects: position, states: position, files: position }),
            onRole: () => {},
        };
        assert.throws(() => new Election(0, { ...options, leaseTime: 2_000 }), /later than the master stops/);
        assert.throws(() => new Election(0, { ...options, heartbeatInterval: 500 }), /later than the master stops/);
    });

    it('ignores recorded heartbeats', () => {
        const position = { epoch: 0, epochId: '', seq: 0 };
        const roles: string[] = [];
        const election = new Election(0, {
            hostId: 'A',
            session: 'new',
            getPosition: () => ({ objects: position, states: position, files: position }),
            onRole: role => roles.push(role),
        });
        const recorded: Heartbeat = {
            ...election.tick(0).heartbeat,
            hostId: 'B',
            session: 'recorded',
            role: 'master',
            echo: { session: 'old', sentAt: 5 },
        };
        for (let now = 100; now < 5_000; now += 100) {
            election.receive(now, { ...recorded, sentAt: now });
            election.tick(now);
        }
        assert.deepEqual(roles, []);

        election.receive(5_000, { ...recorded, sentAt: 5_000, echo: { session: 'new', sentAt: 4_900 } });
        election.tick(5_000);
        assert.deepEqual(roles, ['slave']);
    });

    it('starts an epoch that is newer than the ones of all databases', () => {
        // e.g. the states are in Redis, and the power has failed before it has stored the last epoch
        const create = (epoch: number): Position => ({ epoch, epochId: `epoch ${epoch}`, seq: 1 });
        const epochs: number[] = [];
        const election = new Election(0, {
            hostId: 'A',
            session: 'A',
            startWaitTime: 0,
            getPosition: () => ({ objects: create(2), states: create(1), files: create(2) }),
            onRole: (role, _reason, epoch) => role === 'master' && epochs.push(epoch),
        });
        let now = 0;
        for (; now < 5_000 && election.role !== 'master'; now += 200) {
            election.routerSeen(now);
            if (election.tick(now).checkAddress) {
                election.addressChecked(now, false);
            }
        }
        assert.deepEqual(epochs, [3]);

        // the same with the other host
        const { heartbeat } = election.tick(now);
        const position = { objects: create(7), states: create(5), files: create(7) };
        const partner = { ...heartbeat, hostId: 'B', session: 'B', role: 'starting' as const, position };
        election.receive(now, { ...partner, echo: { session: 'A', sentAt: now } });
        election.tick(now + 100);
        assert.deepEqual(epochs, [3, 8]);
    });

    describe('start', () => {
        simulate('never makes a new host without data the master', (sim, A, B) => {
            // it would win otherwise, as it has the higher priority
            A.isCopy = true;
            sim.powerOn(A);
            sim.run(sim.random() * 2 * MINUTE);
            assert.equal(sim.master, null);
            sim.powerOn(B);
            sim.runUntil(() => isHealthy(sim), MINUTE);
            assert.equal(sim.master, B);
            sim.run(5_000);

            // from now on it is a host like the other one
            sim.powerOff(B);
            sim.runUntil(() => sim.master === A, 5_000);
        });

        simulate('makes one of two hosts the master if both start together', sim => {
            startPair(sim);
            assert.equal(sim.longestOverlap, 0);
            checkHealthy(sim);
        });

        simulate('decides without a priority too', (_, { clockOffset }) => {
            const sim = new Simulation({ seed: clockOffset });
            sim.powerOn(sim.hosts.A);
            sim.powerOn(sim.hosts.B);
            sim.runUntil(() => isHealthy(sim), 10_000);
            assert.equal(sim.master?.name, 'B');
            checkHealthy(sim);
        });

        simulate('works without a router if the hosts see each other', sim => {
            sim.break('router');
            startPair(sim);
            sim.run(MINUTE);
            assert.deepEqual(sim.roles, []);
        });

        simulate('starts alone after some time', (sim, A, B) => {
            sim.powerOn(A);
            sim.run(29_000);
            assert.equal(sim.master?.name, undefined);
            sim.runUntil(() => sim.master === A, 5_000);

            // and stays the master, although it has no router or gets a partner
            sim.run(10_000);
            sim.break('router');
            sim.run(MINUTE);
            assert.equal(sim.master?.name, 'A');
            sim.powerOn(B);
            sim.runUntil(() => isHealthy(sim), 10_000);
            sim.repair('router');
            assert.equal(sim.master?.name, 'A');
            checkHealthy(sim);
        });

        simulate('does not start alone without a router', (sim, A) => {
            sim.break('router');
            sim.powerOn(A);
            sim.run(5 * MINUTE);
            assert.equal(sim.master?.name, undefined);
            sim.repair('router');
            sim.runUntil(() => sim.master === A, 5_000);
        });

        simulate('takes the host with the newer data after a power failure', (sim, A, B) => {
            startPair(sim);
            sim.powerOff(A);
            sim.runUntil(() => sim.master === B, 5_000);
            sim.run(20_000);
            sim.powerOff(B);
            sim.break('router');
            sim.run(MINUTE);
            for (const host of sim.random() < 0.5 ? [A, B] : [B, A]) {
                sim.powerOn(host);
                sim.run(sim.random() * 10_000);
            }
            sim.runUntil(() => isHealthy(sim), 20_000);
            assert.equal(sim.master?.name, 'B');
            sim.repair('router');
            checkHealthy(sim);
        });

        for (const old of ['slave', 'master'] as const) {
            simulate(`a former ${old} with old data waits longer for the other host`, (sim, A, B) => {
                startPair(sim);
                const [outdated, current] = old === 'slave' ? [B, A] : [A, B];
                sim.powerOff(outdated);
                sim.runUntil(() => sim.master === current, 5_000);
                sim.run(20_000 + sim.random() * MINUTE);
                sim.powerOff(current);
                sim.run(sim.random() * MINUTE);

                // after a power failure one host can start much faster than the other one
                sim.powerOn(outdated);
                sim.run(31_000 + sim.random() * 8 * MINUTE);
                assert.equal(sim.master, null);
                sim.powerOn(current);
                sim.runUntil(() => sim.master === current, 10_000);
                // this also checks that no confirmed object is lost
                checkHealthy(sim);
            });
        }

        simulate('starts with data that may be old, if the other host does not come back', (sim, A, B) => {
            startPair(sim);
            sim.powerOff(B);
            sim.run(MINUTE);
            sim.powerOff(A);
            sim.powerOn(B);
            const isForced = sim.random() < 0.5;
            if (isForced) {
                sim.run(5_000);
                B.process!.election.force(B.now(sim.time));
            }
            const time = sim.runUntil(() => sim.master === B, 11 * MINUTE);
            assert.ok(isForced ? time < 5_000 : time >= 10 * MINUTE, `became the master after ${time} ms`);
            assert.equal(sim.roles.at(-1)?.reason, 'No other host found, it may have newer data');

            // nobody has newer data now
            sim.run(10_000);
            sim.restartProcess(B, 1_000);
            sim.runUntil(() => sim.master === null, 1_000);
            sim.runUntil(() => sim.master === B, 40_000);
        });
    });

    describe('failures', () => {
        simulate('master is switched off: the slave takes over and keeps the role', (sim, A, B) => {
            startPair(sim);
            sim.powerOff(A);
            sim.runUntil(() => sim.master === B, 3_000);

            sim.run(sim.random() * MINUTE);
            sim.powerOn(A);
            checkHealthy(sim);
            assert.equal(sim.master?.name, 'B');
            assert.equal(sim.longestOverlap, 0);
        });

        simulate('process of the master restarts: one of them goes on with all data', sim => {
            startPair(sim);
            sim.restartProcess(sim.master!, sim.random() * 5_000);
            sim.run(5_000);
            checkHealthy(sim);
            assert.equal(sim.longestOverlap, 0);
            assert.ok(sim.longestGap < 4_000, `${sim.longestGap} ms without a master`);
        });

        simulate('master is stopped: the slave takes over without waiting', (sim, A, B) => {
            startPair(sim);
            sim.restartProcess(A, 20_000, false);
            sim.runUntil(() => sim.master === B, 1_000);
            checkHealthy(sim);
            assert.equal(sim.master?.name, 'B');
            assert.equal(sim.longestOverlap, 0);
        });

        for (const fault of [
            'direct line',
            'main cable B',
            'router',
            'router for B',
            'heartbeats on main',
        ] as Fault[]) {
            simulate(`${fault} is broken: the master stays`, sim => {
                startPair(sim);
                sim.break(fault);
                sim.run(sim.random() * 3 * MINUTE);
                sim.repair(fault);
                checkHealthy(sim);
                assert.equal(sim.master?.name, 'A');
                assert.deepEqual(sim.roles, []);
            });
        }

        simulate('router does not answer to the master for some time: the role only moves if it lasts', (sim, A, B) => {
            startPair(sim);
            for (let i = 0; i < 5; i++) {
                sim.break('router for A');
                sim.run(sim.random() * 25_000);
                sim.repair('router for A');
                sim.run(sim.random() * 5_000 + 200);
            }
            assert.deepEqual(sim.roles, []);

            sim.break('router for A');
            sim.runUntil(() => sim.master === B, 35_000);
            sim.run(sim.random() * MINUTE);
            sim.repair('router for A');
            checkHealthy(sim);
            assert.equal(sim.master?.name, 'B');
            assert.equal(sim.longestOverlap, 0);
        });

        simulate('slave restarts or is off for some time: the master stays', (sim, A, B) => {
            startPair(sim);
            sim.restartProcess(B, sim.random() * 20_000);
            sim.run(25_000);
            checkHealthy(sim);
            assert.deepEqual(
                sim.roles.filter(({ host }) => host === 'A'),
                [],
            );
            assert.equal(sim.master?.name, 'A');
        });

        simulate('network cable of the master is pulled: the slave gets the role with every change', (sim, A, B) => {
            startPair(sim);
            sim.break('main cable A');
            sim.runUntil(() => sim.master === B, 5_000);
            // a serial line cannot transport the last changes
            const hasAll = !!B.process!.log.since(A.process!.log.position);
            assert.ok(hasAll || sim.isSerial, 'the slave has every change of the master');
            assert.equal(sim.longestOverlap, 0);

            sim.run(MINUTE);
            sim.repair('main cable A');
            checkHealthy(sim);
            assert.equal(sim.master?.name, 'B');
        });

        simulate('master loses all connections: it stops before the slave takes over', (sim, A, B) => {
            startPair(sim);
            if (sim.random() < 0.5) {
                sim.break('direct line');
                sim.run(sim.random() * MINUTE);
                sim.break('main cable A');
            } else {
                sim.break('main cable A');
                sim.run(sim.random() * 500);
                sim.break('direct line');
            }
            sim.runUntil(() => sim.master === B, 5_000);
            sim.run(MINUTE);
            assert.equal(A.process!.election.role, 'starting');
            assert.equal(sim.longestOverlap, 0);

            sim.repair('main cable A');
            checkHealthy(sim);
            assert.equal(sim.master?.name, 'B');
        });

        simulate('master hangs for a moment: nothing happens', sim => {
            startPair(sim);
            sim.hang(sim.master!, sim.random() * 700);
            sim.run(5_000);
            assert.deepEqual(sim.roles, []);
        });

        simulate('master hangs and goes on: it is silent, as the other one took over', (sim, A, B) => {
            startPair(sim);
            sim.hang(A, 1_000 + sim.random() * 10_000);
            sim.run(12_000);
            checkHealthy(sim);
            assert.equal(sim.longestOverlap, 0);
            if (sim.master === B) {
                assert.equal(A.process!.election.role, 'slave');
            }
        });

        simulate('machine of the master is paused with its clock: it stops with the first heartbeat', (sim, A, B) => {
            startPair(sim);
            sim.hang(A, 5_000 + sim.random() * MINUTE, true);
            sim.runUntil(() => sim.master === B, 4_000);
            sim.run(70_000);
            checkHealthy(sim);
            assert.equal(sim.master?.name, 'B');
            assert.ok(sim.longestConflict <= MAX_CONFLICT, `${sim.longestConflict} ms with two masters`);
            const roles = sim.roles.filter(({ host }) => host === 'B').map(({ role }) => role);
            assert.deepEqual(roles, ['master'], 'the new master keeps its role');
        });

        simulate('slave hangs: it does not take over when it goes on', (sim, A, B) => {
            startPair(sim);
            sim.hang(B, sim.random() * 20_000);
            sim.run(25_000);
            checkHealthy(sim);
            assert.equal(sim.master?.name, 'A');
            assert.equal(sim.longestOverlap, 0);
        });

        simulate('master dies before the slave has the data: the slave waits', (sim, A, B) => {
            sim.powerOn(A);
            sim.runUntil(() => sim.master === A, 40_000);
            sim.run(20_000);
            sim.powerOn(B);
            sim.runUntil(() => B.process!.election.role === 'slave', 5_000);
            assert.equal(B.process!.election.synchronized, false);
            sim.powerOff(A);
            sim.run(5 * MINUTE);
            assert.equal(sim.master?.name, undefined);

            sim.powerOn(A);
            checkHealthy(sim);
            assert.equal(sim.master?.name, 'A');
        });

        simulate('master dies before the slave has the data: the user can make the slave the master', (sim, A, B) => {
            sim.powerOn(A);
            sim.runUntil(() => sim.master === A, MINUTE);
            // it finds the master, but gets nothing from it
            sim.break('direct line');
            sim.powerOn(B);
            sim.runUntil(() => B.process?.election.role === 'slave', 10_000);
            assert.throws(() => B.process!.election.force(B.now(sim.time)), /The other host works/);
            sim.powerOff(A);
            if (B.process!.election.synchronized) {
                return;
            }
            sim.run(MINUTE);
            assert.equal(sim.master, null);
            B.process!.election.force(B.now(sim.time));
            sim.run(5_000);
            assert.equal(sim.master, B);
        });

        simulate('slave is cut off, and the master fails before it is back: it waits with old data', (sim, A) => {
            startPair(sim);
            sim.break('direct line');
            sim.break('main cable B');
            // the time without a network does not count
            sim.run(5_000 + sim.random() * 20 * MINUTE);
            sim.powerOff(A);
            sim.run(sim.random() * MINUTE);
            sim.repair('direct line');
            sim.repair('main cable B');
            sim.run(sim.random() * 8 * MINUTE);
            assert.equal(sim.master, null);
            sim.powerOn(A);
            sim.runUntil(() => sim.master === A, 10_000);
            // this also checks that no confirmed object is lost
            checkHealthy(sim);
        });

        simulate(
            'hosts do not hear each other, but see the router: the slave finds the address in use',
            (sim, A, B) => {
                startPair(sim);
                sim.break('direct line');
                sim.run(sim.random() * 3_000);
                sim.break('heartbeats on main');
                sim.run(MINUTE);
                assert.equal(sim.master?.name, 'A');
                assert.equal(sim.longestOverlap, 0);

                // its data is too old now
                assert.equal(B.process!.election.synchronized, false);
                sim.powerOff(A);
                sim.run(MINUTE);
                assert.equal(sim.master?.name, undefined);

                sim.powerOn(A);
                sim.repair('heartbeats on main');
                checkHealthy(sim);
            },
        );
    });

    describe('move by the user', () => {
        simulate('gives the role away with every change', (sim, A, B) => {
            startPair(sim);
            assert.ok(sim.move());
            sim.runUntil(() => sim.master === B, 2_000);
            assert.ok(B.process!.log.since(A.process!.log.position), 'the slave has every change of the master');
            checkHealthy(sim);
            assert.equal(sim.longestOverlap, 0);
            assert.ok(sim.longestGap < 1_500, `${sim.longestGap} ms without a master`);

            assert.ok(sim.move());
            sim.runUntil(() => sim.master === A, 2_000);
            checkHealthy(sim);
        });

        simulate('is refused if the slave is not ready', (sim, A, B) => {
            startPair(sim);
            sim.powerOff(B);
            sim.run(10_000);
            assert.equal(sim.move(), false);
            assert.equal(sim.master?.name, 'A');
        });

        simulate('ends with one master, whatever breaks meanwhile', (sim, A, B) => {
            startPair(sim);
            sim.move();
            sim.run(sim.random() * 700);
            const action = Math.floor(sim.random() * 5);
            if (action === 0) {
                sim.powerOff(A);
            } else if (action === 1) {
                sim.powerOff(B);
            } else if (action === 2) {
                sim.hang(sim.random() < 0.5 ? A : B, sim.random() * 5_000);
            } else {
                sim.break('main cable B');
                sim.break('direct line');
            }
            sim.run(MINUTE);
            assert.ok(sim.master, 'there is a master');
            assert.equal(sim.longestOverlap, 0);
            sim.repair('main cable B');
            sim.repair('direct line');
            [A, B].filter(host => !host.isOn).forEach(host => sim.powerOn(host));
            checkHealthy(sim);
        });
    });

    /**
     * Let things break and repair them in any order, and check the pair again and again
     *
     * @param sim the simulation
     * @param withPauses whether virtual machines are paused too, together with their clock
     */
    function breakAtRandom(sim: Simulation, withPauses: boolean): void {
        startPair(sim);
        const { A, B } = sim.hosts;
        const faults: Fault[] = [
            'direct line',
            'main cable A',
            'main cable B',
            'router',
            'router for A',
            'router for B',
            'heartbeats on main',
        ];
        const pick = <T>(values: T[]): T => values[Math.floor(sim.random() * values.length)];

        for (let round = 0; round < 5; round++) {
            for (let i = 0; i < 20; i++) {
                const action = sim.random();
                const host = pick([A, B]);
                if (action < 0.45) {
                    const fault = pick(faults);
                    if (sim.faults.has(fault)) {
                        sim.repair(fault);
                    } else {
                        sim.break(fault);
                    }
                } else if (action < 0.6) {
                    if (host.isOn) {
                        sim.powerOff(host);
                    } else {
                        sim.powerOn(host);
                    }
                } else if (action < 0.75) {
                    if (host.process) {
                        sim.restartProcess(host, sim.random() * 5_000);
                    }
                } else if (action < 0.9) {
                    sim.hang(host, sim.random() * 8_000, withPauses && sim.random() < 0.5);
                } else {
                    sim.move();
                }
                // often something breaks before the hosts have reacted to the failure before
                sim.run(sim.random() < 0.5 ? sim.random() * 3_000 : sim.random() * 40_000);
            }

            faults.forEach(fault => sim.repair(fault));
            [A, B].filter(host => !host.isOn).forEach(host => sim.powerOn(host));
            sim.run(10_000);
            checkHealthy(sim);
        }
    }

    simulate('survives everything that breaks at random', sim => {
        breakAtRandom(sim, false);
        assert.ok(sim.longestKnownConflict <= MAX_CONFLICT, `${sim.longestKnownConflict} ms with two masters`);
        assert.ok(sim.longestConflict <= MAX_UNHEARD_CONFLICT, `${sim.longestConflict} ms with two masters`);
    });

    simulate('survives everything that breaks at random, and paused machines', sim => {
        breakAtRandom(sim, true);
        assert.ok(sim.longestKnownConflict <= MAX_CONFLICT, `${sim.longestKnownConflict} ms with two masters`);
        assert.ok(sim.longestConflict <= MAX_UNHEARD_CONFLICT, `${sim.longestConflict} ms with two masters`);
    });
});
