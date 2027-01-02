import assert from 'node:assert/strict';
import { Simulation, type Fault, type SimulatedHost } from './simulation.test-utils.js';

/*
 * The table "Failures and how the hosts come back" in `doc/redundancy.md`. Change both together
 */

/** The second connection between the hosts */
type Line = 'network' | 'serial' | 'none';
const LINES: Line[] = ['network', 'serial', 'none'];

/** A value that can depend on the second connection */
type PerLine<T> = T | Record<Line, T>;

/** Something that fails or comes back, and what follows from it */
interface Step {
    /** What happens */
    run: (simulation: Simulation, hosts: Simulation['hosts']) => void;
    /** How long to wait after it in seconds */
    wait: number;
    /** Who is the master then. `any` if the newer data decides it */
    master: PerLine<'A' | 'B' | 'any' | null>;
    /** The new master is there after these seconds, from and to. Without it there is no moment without a master */
    after?: PerLine<[number, number] | undefined>;
    /** Whether the slave has everything then. Default: true */
    isReady?: PerLine<boolean>;
}

const SWITCH: Fault[] = ['router', 'main cable A', 'main cable B'];
const fail =
    (...faults: Fault[]): Step['run'] =>
    simulation =>
        faults.forEach(fault => simulation.break(fault));
const repair =
    (...faults: Fault[]): Step['run'] =>
    simulation =>
        faults.forEach(fault => simulation.repair(fault));
const off =
    (...names: ('A' | 'B')[]): Step['run'] =>
    (simulation, hosts) =>
        names.forEach(name => simulation.powerOff(hosts[name]));
const on =
    (...names: ('A' | 'B')[]): Step['run'] =>
    (simulation, hosts) =>
        names.forEach(name => simulation.powerOn(hosts[name]));
const both =
    (...steps: Step['run'][]): Step['run'] =>
    (simulation, hosts) =>
        steps.forEach(step => step(simulation, hosts));

/** A former or a new master is there as soon as both hosts hear each other */
const AT_ONCE: [number, number] = [0.1, 1];
/** The other host can have newer data */
const LONG_WAIT: [number, number] = [600, 602];
/** It can have it too, but most likely it has failed together with the router */
const OUTAGE_WAIT: [number, number] = [60, 62];
const NOT_READY = { master: null, isReady: false } as const;

/** A is the master and B has everything at the start */
const CASES: Record<string, Step[]> = {
    'the slave fails': [
        { run: off('B'), wait: 60, master: 'A', isReady: false },
        { run: on('B'), wait: 5, master: 'A' },
    ],
    'the master loses power': [
        { run: off('A'), wait: 60, master: 'B', after: [2, 2.7], isReady: false },
        { run: on('A'), wait: 5, master: 'B' },
    ],
    'js-controller of the master is stopped': [
        {
            run: (simulation, { A }) => simulation.restartProcess(A, 60_000, false),
            wait: 59,
            master: 'B',
            after: [0.2, 0.7],
            isReady: false,
        },
        { run: () => {}, wait: 5, master: 'B' },
    ],
    'js-controller of the master crashes and starts again after a second': [
        {
            run: (simulation, { A }) => simulation.restartProcess(A, 1_000, true),
            wait: 10,
            master: 'B',
            after: [1, 2],
        },
    ],
    'the master hangs for 5 seconds': [
        { run: (simulation, { A }) => simulation.hang(A, 5_000), wait: 10, master: 'B', after: [2.4, 3.5] },
    ],
    'the router fails': [
        { run: fail('router'), wait: 60, master: 'A' },
        { run: repair('router'), wait: 5, master: 'A' },
    ],
    'the router does not answer the master only': [
        { run: fail('router for A'), wait: 60, master: 'B', after: [30, 32] },
        { run: repair('router for A'), wait: 60, master: 'B' },
    ],
    'the network cable of the master is pulled': [
        {
            run: fail('main cable A'),
            wait: 60,
            master: 'B',
            after: { network: [1, 2.5], serial: [1, 2.5], none: [2, 2.8] },
            isReady: { network: true, serial: false, none: false },
        },
        { run: repair('main cable A'), wait: 5, master: 'B' },
    ],
    'the network cable of the slave is pulled': [
        {
            run: fail('main cable B'),
            wait: 60,
            master: 'A',
            isReady: { network: true, serial: false, none: false },
        },
        { run: repair('main cable B'), wait: 5, master: 'A' },
    ],
    'the second connection fails': [
        { run: fail('direct line'), wait: 60, master: 'A' },
        { run: repair('direct line'), wait: 5, master: 'A' },
    ],
    'the switch fails': [
        {
            run: fail(...SWITCH),
            wait: 60,
            // nobody reaches the devices
            master: { network: 'A', serial: 'A', none: null },
            isReady: { network: true, serial: false, none: false },
        },
        {
            run: repair(...SWITCH),
            wait: 5,
            master: 'A',
            after: { network: undefined, serial: undefined, none: AT_ONCE },
        },
    ],
    'the second connection fails, then the switch': [
        { run: fail('direct line'), wait: 60, master: 'A' },
        { run: fail(...SWITCH), wait: 60, ...NOT_READY },
        { run: repair(...SWITCH), wait: 5, master: 'A', after: AT_ONCE },
    ],
    'no heartbeat gets through, but both hosts are in the network': [
        { run: fail('direct line', 'heartbeats on main'), wait: 60, master: 'A', isReady: false },
        { run: repair('direct line', 'heartbeats on main'), wait: 5, master: 'A' },
    ],
    'both hosts lose power and come back': [
        { run: off('A', 'B'), wait: 60, ...NOT_READY },
        { run: on('A', 'B'), wait: 10, master: 'any', after: AT_ONCE },
    ],
    'both hosts lose power, and the other one comes back later': [
        { run: off('A', 'B'), wait: 60, ...NOT_READY },
        { run: on('B'), wait: 60, ...NOT_READY },
        { run: on('A'), wait: 10, master: 'any', after: AT_ONCE },
    ],
    'both hosts lose power, and only the master comes back': [
        { run: off('A', 'B'), wait: 60, ...NOT_READY },
        { run: on('A'), wait: 700, master: 'A', after: LONG_WAIT, isReady: false },
        { run: on('B'), wait: 10, master: 'A' },
    ],
    'both hosts lose power, and only the slave comes back': [
        { run: off('A', 'B'), wait: 60, ...NOT_READY },
        { run: on('B'), wait: 700, master: 'B', after: LONG_WAIT, isReady: false },
        { run: on('A'), wait: 10, master: 'B' },
    ],
    'the slave is off, and the master loses power for a moment': [
        { run: off('B'), wait: 60, master: 'A', isReady: false },
        { run: off('A'), wait: 10, ...NOT_READY },
        { run: on('A'), wait: 60, master: 'A', after: [30, 31], isReady: false },
    ],
    'the hosts are back 2 minutes before the router': [
        { run: both(off('A', 'B'), fail(...SWITCH)), wait: 60, ...NOT_READY },
        {
            run: on('A', 'B'),
            wait: 120,
            master: { network: 'any', serial: 'any', none: null },
            isReady: { network: true, serial: false, none: false },
        },
        {
            run: repair(...SWITCH),
            wait: 10,
            master: 'any',
            after: { network: undefined, serial: undefined, none: AT_ONCE },
        },
    ],
    'the slave is off, then the router fails': [
        { run: off('B'), wait: 60, master: 'A', isReady: false },
        { run: fail('router'), wait: 60, master: 'A', isReady: false },
        { run: repair('router'), wait: 60, master: 'A', isReady: false },
    ],
    'the router fails, then the slave, which is back first': [
        { run: fail('router'), wait: 60, master: 'A' },
        { run: off('B'), wait: 60, ...NOT_READY },
        { run: on('B'), wait: 5, master: 'A', after: AT_ONCE },
        { run: repair('router'), wait: 5, master: 'A' },
    ],
    'the router fails, then the slave, and the router is back first': [
        { run: fail('router'), wait: 60, master: 'A' },
        { run: off('B'), wait: 60, ...NOT_READY },
        { run: repair('router'), wait: 100, master: 'A', after: OUTAGE_WAIT, isReady: false },
        { run: on('B'), wait: 10, master: 'A' },
    ],
    'the router and the slave lose power together, and the router is back after more than 10 minutes': [
        { run: both(fail('router'), off('B')), wait: 620, ...NOT_READY },
        { run: repair('router'), wait: 700, master: 'A', after: LONG_WAIT, isReady: false },
    ],
    'the router and the slave lose power together, and come back one after another': [
        { run: both(fail('router'), off('B')), wait: 120, ...NOT_READY },
        { run: repair('router'), wait: 40, ...NOT_READY },
        { run: on('B'), wait: 5, master: 'A', after: AT_ONCE },
    ],
    // the master does not know whether the other host has taken over, but it finds the shared address in use
    'the network cable of the master is back, but no heartbeat gets through': [
        { run: fail('direct line', 'main cable A'), wait: 60, master: 'B', after: [2, 2.8], isReady: false },
        { run: both(fail('heartbeats on main'), repair('main cable A')), wait: 300, master: 'B', isReady: false },
        { run: repair('direct line', 'heartbeats on main'), wait: 5, master: 'B' },
    ],
    'the router fails, then the master, which is back first': [
        { run: fail('router'), wait: 60, master: 'A' },
        { run: off('A'), wait: 60, ...NOT_READY },
        { run: on('A'), wait: 5, master: 'B', after: AT_ONCE },
        { run: repair('router'), wait: 5, master: 'B' },
    ],
    'the router fails, then the master, and the router is back first': [
        { run: fail('router'), wait: 60, master: 'A' },
        { run: off('A'), wait: 60, ...NOT_READY },
        { run: repair('router'), wait: 700, master: 'B', after: LONG_WAIT, isReady: false },
        { run: on('A'), wait: 10, master: 'B' },
    ],
};

describe('Failures of a redundant pair and how the hosts come back', () => {
    const get = <T extends object | string | null | undefined | boolean>(value: PerLine<T>, line: Line): T =>
        value && typeof value === 'object' && 'none' in value ? value[line] : value;

    for (const [title, steps] of Object.entries(CASES)) {
        it(title, function () {
            this.timeout(60_000);
            for (const line of LINES) {
                for (let seed = 1; seed <= 5; seed++) {
                    const simulation = new Simulation({ seed, isSerial: line === 'serial' });
                    const { hosts } = simulation;
                    const isMaster = (host: SimulatedHost): boolean =>
                        !!host.process &&
                        !host.hanging &&
                        host.process.election.isActive(host.now(simulation.time)) &&
                        !simulation.faults.has(`main cable ${host.name}`);

                    simulation.powerOn(hosts.A);
                    simulation.run(40_000);
                    hosts.B.isCopy = true;
                    simulation.powerOn(hosts.B);
                    if (line === 'none') {
                        simulation.break('direct line');
                    }
                    simulation.run(20_000);
                    assert.equal(simulation.master, hosts.A);

                    steps.forEach((step, index) => {
                        const where = `step ${index + 1}, line ${line}, seed ${seed}: ${simulation.history.slice(-8).join(', ')}`;
                        step.run(simulation, hosts);
                        if (line === 'none') {
                            simulation.break('direct line');
                        }
                        const start = simulation.time;
                        /** The last moment without a master that reaches the devices */
                        let missingAt = start;
                        while (simulation.time < start + step.wait * 1_000) {
                            simulation.run(50);
                            if (!Object.values(hosts).some(isMaster)) {
                                missingAt = simulation.time;
                            }
                        }

                        const { master } = simulation;
                        const expected = get(step.master, line);
                        assert.ok(expected === 'any' ? master : (master?.name ?? null) === expected, where);
                        const partner = master && simulation.partnerOf(master).process;
                        assert.equal(!!partner?.election.synchronized, get(step.isReady ?? true, line), where);
                        const after = get(step.after, line);
                        const seconds = (missingAt - start) / 1_000;
                        if (after) {
                            assert.ok(seconds >= after[0] && seconds <= after[1], `${seconds} s, ${where}`);
                        } else if (master && !simulation.faults.has(`main cable ${master.name}`)) {
                            assert.equal(seconds, 0, where);
                        }
                    });
                    assert.deepEqual(simulation.errors, []);
                }
            }
        });
    }
});
