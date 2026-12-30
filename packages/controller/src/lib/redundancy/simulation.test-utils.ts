import { ChangeLog, type ChangePosition, type ChangeRecord } from '@iobroker/db-base';
import { Election, type Heartbeat } from './election.js';
import { NO_DATA_EPOCH, type PairPosition } from './position.js';

/** Milliseconds between two heartbeats */
export const HEARTBEAT_INTERVAL = 200;
/** The address is given to the network interface only for this time, so it goes away if the host hangs */
const ADDRESS_LIFETIME = 2_500;
/** How long a host waits for an answer if it asks for the shared address */
const ADDRESS_CHECK_TIME = 400;
/** Two masters are noticed as soon as they can hear each other, so it can take one heartbeat and its way */
export const MAX_CONFLICT = 2 * HEARTBEAT_INTERVAL + 50;
/** If they do not hear each other, one of them finds the shared address in use */
export const MAX_UNHEARD_CONFLICT = 9_500;

/** What can break */
export type Fault =
    | 'direct line'
    | 'main cable A'
    | 'main cable B'
    | 'router'
    /** The router works, but does not answer to one of the hosts */
    | 'router for A'
    | 'router for B'
    /** Heartbeats do not get through the main network, everything else does, e.g. because of a firewall */
    | 'heartbeats on main';

/** A change of the simulated database */
type Change = [key: string, value: number | string];

/**
 * The simulated hosts have only one database
 *
 * @param position position of the database
 */
function toPairPosition(position: ChangePosition): PairPosition {
    return { objects: position, states: position, files: position };
}

/** What survives a crash of a host */
interface Disk {
    data: Map<string, number | string>;
    position: ChangePosition;
    /** Whether the partner can have newer data */
    mayBeOutdated: boolean;
}

type Message =
    | { type: 'hello'; position: ChangePosition }
    | { type: 'records'; records: ChangeRecord[] }
    | { type: 'snapshot'; data: Map<string, number | string>; position: ChangePosition }
    | { type: 'ack'; position: ChangePosition };

/** Everything that is gone if the process ends */
interface Process {
    election: Election;
    log: ChangeLog<Change>;
    data: Map<string, number | string>;
    /** The connection for the changes, the partner has to have the same number */
    connection: number;
    /** Messages of the connection arrive in their order */
    inbox: Message[];
    /** Whether the partner gets every new change */
    isStreaming: boolean;
    /** Objects that are not confirmed to their writer yet, by the number of the change */
    unconfirmed: { seq: number; key: string }[];
}

/** One host of the pair */
export class SimulatedHost {
    readonly name: 'A' | 'B';
    /** The clocks of the hosts neither show the same time nor run at exactly the same speed */
    clockOffset: number;
    clockRate: number;
    /** Time in which the clock did not run, because the whole virtual machine was paused */
    clockPaused = 0;
    /** It joins the pair without data of its own */
    isCopy = false;
    isOn = false;
    /** The process does not run for some time. With `clock` the whole machine does not, and does not notice it */
    hanging: { since: number; machine: boolean } | null = null;
    process: Process | null = null;
    disk: Disk;
    /** Until when the network interface has the shared address, by the real time */
    addressUntil = -Infinity;
    /** When the paused machine went on while it still had the shared address, by the real time */
    wokeUpAt = -Infinity;
    /** Number of starts, so events of an ended process are ignored */
    starts = 0;
    /** Events for the process while it hangs */
    waiting: (() => void)[] = [];

    /**
     * @param name name of the host
     * @param random generator of random numbers
     */
    constructor(name: 'A' | 'B', random: () => number) {
        this.name = name;
        this.clockOffset = Math.floor(random() * 1e6);
        this.clockRate = 1 + (random() - 0.5) * 4e-4;
        this.disk = { data: new Map(), position: { epoch: 0, epochId: `new ${name}`, seq: 0 }, mayBeOutdated: false };
    }

    /**
     * Get the time as the host sees it
     *
     * @param time the real time
     */
    now(time: number): number {
        return this.clockOffset + (time - this.clockPaused) * this.clockRate;
    }
}

/** Options of a {@link Simulation} */
export interface SimulationOptions {
    /** The same number gives the same sequence of events */
    seed: number;
    /** Priority of the hosts */
    priority?: { A: number; B: number };
    /** The direct line is a serial one, so it only transports heartbeats */
    isSerial?: boolean;
}

/**
 * Create a generator of numbers between 0 and 1 that gives the same numbers for the same seed
 *
 * @param seed the seed
 */
export function createRandom(seed: number): () => number {
    return () => {
        seed = (seed + 0x6d2b79f5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
    };
}

/**
 * A redundant pair with its network, its router and a device in one process and without real time, so a day passes in
 * seconds and every failure can be repeated exactly.
 *
 * The election and the change log are the real ones. The databases are simple maps, and the connection for the changes
 * does the same as the real one is going to do: the slave says its position and gets what it is missing.
 */
export class Simulation {
    readonly random: () => number;
    readonly hosts: Record<'A' | 'B', SimulatedHost>;
    readonly faults = new Set<Fault>();
    /** What happened, to understand a failed test */
    readonly history: string[] = [];
    /** What must never happen */
    readonly errors: string[] = [];
    /** Longest time with two masters that both reach the devices */
    longestConflict = 0;
    /** Longest time with two masters that both reach the devices and hear each other */
    longestKnownConflict = 0;
    /** Longest time with two masters, even if one of them reaches nobody */
    longestOverlap = 0;
    /** The adapters do not write, so both databases can be compared */
    isQuiet = false;
    /** Longest time without a master that reaches the devices */
    longestGap = 0;
    /** All changes of the role, with the time */
    readonly roles: { time: number; host: string; role: string; reason: string }[] = [];

    time = 0;
    readonly #priority: { A: number; B: number };
    /** The direct line only transports heartbeats */
    readonly isSerial: boolean;
    /** Events, sorted by their time when the next one is needed */
    readonly #events: { time: number; order: number; run: () => void }[] = [];
    #order = 0;
    #connections = 0;
    #nextValue = 0;
    #conflictSince: number | null = null;
    #knownConflictSince: number | null = null;
    #overlapSince: number | null = null;
    #gapSince: number | null = null;
    /** Confirmed objects that must not get lost, as both hosts had them */
    readonly #confirmed = new Set<string>();

    /**
     * @param options the options
     */
    constructor(options: SimulationOptions) {
        this.random = createRandom(options.seed);
        this.#priority = options.priority ?? { A: 0, B: 0 };
        this.isSerial = !!options.isSerial;
        this.hosts = { A: new SimulatedHost('A', this.random), B: new SimulatedHost('B', this.random) };
    }

    /** The host that is the master, if there is exactly one */
    get master(): SimulatedHost | null {
        const masters = Object.values(this.hosts).filter(
            host => !host.hanging && host.process?.election.role === 'master',
        );
        return masters.length === 1 ? masters[0] : null;
    }

    /**
     * Get the other host
     *
     * @param host one host
     */
    partnerOf(host: SimulatedHost): SimulatedHost {
        return host.name === 'A' ? this.hosts.B : this.hosts.A;
    }

    /**
     * Let the time pass
     *
     * @param duration milliseconds
     */
    run(duration: number): void {
        const end = this.time + duration;
        for (;;) {
            const event = this.#nextEvent(end);
            if (!event) {
                break;
            }
            this.#moveTimeTo(event.time);
            event.run();
            this.#checkMasters();
        }
        this.#moveTimeTo(end);
        this.#checkMasters();
    }

    /**
     * Let the time pass until something has happened
     *
     * @param condition whether it has happened
     * @param limit milliseconds to wait at most
     * @returns the milliseconds it took
     */
    runUntil(condition: () => boolean, limit: number): number {
        const start = this.time;
        while (!condition()) {
            if (this.time - start >= limit) {
                throw new Error(`Did not happen within ${limit} ms: ${condition.toString()}`);
            }
            this.run(10);
        }
        return this.time - start;
    }

    /**
     * Break something
     *
     * @param fault what breaks
     */
    break(fault: Fault): void {
        this.#log(`broken: ${fault}`);
        this.faults.add(fault);
        this.#checkConnections();
    }

    /**
     * Repair something
     *
     * @param fault what is repaired
     */
    repair(fault: Fault): void {
        this.#log(`repaired: ${fault}`);
        this.faults.delete(fault);
        this.#checkConnections();
    }

    /**
     * Switch a host on
     *
     * @param host the host
     */
    powerOn(host: SimulatedHost): void {
        this.#log(`${host.name} is switched on`);
        host.isOn = true;
        this.startProcess(host);
    }

    /**
     * Switch a host off without a warning
     *
     * @param host the host
     */
    powerOff(host: SimulatedHost): void {
        this.#log(`${host.name} is switched off`);
        host.isOn = false;
        host.addressUntil = -Infinity;
        this.#endProcess(host);
    }

    /**
     * End the process and start it again
     *
     * @param host the host
     * @param pause milliseconds until it starts again
     * @param isKilled whether it ends without telling it the partner
     */
    restartProcess(host: SimulatedHost, pause: number, isKilled = this.random() < 0.5): void {
        this.#log(`${host.name} ${isKilled ? 'crashes' : 'stops'} and starts again in ${pause} ms`);
        if (host.process && !host.hanging && !isKilled) {
            host.addressUntil = -Infinity;
            this.#sendHeartbeat(host, host.process.election.stop(host.now(this.time)));
        }
        this.#endProcess(host);
        const { starts } = host;
        this.#at(pause, () => {
            if (host.isOn && host.starts === starts && !host.process) {
                this.startProcess(host);
            }
        });
    }

    /**
     * Let the process or the whole machine hang
     *
     * @param host the host
     * @param duration milliseconds
     * @param machine whether the whole virtual machine is paused, including its clock
     */
    hang(host: SimulatedHost, duration: number, machine = false): void {
        if (host.hanging || !host.process) {
            return;
        }
        this.#log(`${host.name} hangs for ${duration} ms${machine ? ' with its clock' : ''}`);
        const { starts } = host;
        const left = host.addressUntil - this.time;
        host.hanging = { since: this.time, machine };
        if (machine) {
            host.addressUntil = -Infinity;
        }
        this.#at(duration, () => {
            if (host.starts !== starts || !host.hanging) {
                return;
            }
            this.#log(`${host.name} goes on`);
            host.hanging = null;
            if (machine) {
                host.clockPaused += duration;
                host.addressUntil = this.time + left;
                if (left > 0) {
                    host.wokeUpAt = this.time;
                }
            }
            // what has waited comes in any order: timers that are due and what is in the network buffers
            const waiting = host.waiting.splice(0);
            while (waiting.length) {
                const index = this.random() < 0.5 ? 0 : Math.floor(this.random() * waiting.length);
                waiting.splice(index, 1)[0]();
                this.#checkMasters();
            }
        });
    }

    /**
     * Give the role of the master to the other host
     *
     * @returns whether it is possible now
     */
    move(): boolean {
        try {
            this.master?.process?.election.move();
        } catch {
            return false;
        }
        this.#log('the user moves the role');
        return true;
    }

    /** Check that both hosts have the same data and nothing is lost that was confirmed */
    checkData(): void {
        const [a, b] = Object.values(this.hosts).map(host => host.process?.data);
        if (!a || !b) {
            this.#error('a host does not run');
            return;
        }
        const different = [...new Set([...a.keys(), ...b.keys()])].filter(key => a.get(key) !== b.get(key));
        if (different.length) {
            this.#error(`different data: ${different.slice(0, 5).join(', ')}`);
        }
        const lost = [...this.#confirmed].filter(key => !a.has(key));
        if (lost.length) {
            this.#error(`lost objects: ${lost.slice(0, 5).join(', ')}`);
        }
    }

    /**
     * Start the process of a host
     *
     * @param host the host
     */
    startProcess(host: SimulatedHost): void {
        host.starts++;
        host.hanging = null;
        host.waiting = [];
        const log = new ChangeLog<Change>({ position: host.disk.position, maxRecords: 5_000 });
        const process: Process = {
            log,
            data: new Map(host.disk.data),
            connection: 0,
            inbox: [],
            isStreaming: false,
            unconfirmed: [],
            election: new Election(host.now(this.time), {
                hostId: host.name,
                session: `${host.name}${host.starts}`,
                priority: this.#priority[host.name],
                random: this.random,
                hasDirectData: !this.isSerial,
                mayBeOutdated: host.disk.mayBeOutdated,
                getPosition: () => {
                    const { position } = process.log;
                    const hasData = position.epoch || !host.isCopy;
                    return toPairPosition(hasData ? position : { ...position, epoch: NO_DATA_EPOCH });
                },
                onRole: (role, reason, epoch) => this.#onRole(host, role, reason, epoch),
            }),
        };
        host.process = process;

        this.#every(host, HEARTBEAT_INTERVAL, () => this.#tick(host));
        this.#every(host, HEARTBEAT_INTERVAL, () => this.#pingRouter(host));
        this.#every(host, 30, () => this.#write(host));
        this.#every(host, 5_000, () => {
            host.disk = { ...host.disk, data: new Map(process.data), position: process.log.position };
        });
        this.#every(host, 500, () => this.#connect(host));
    }

    /**
     * End the process of a host without a warning
     *
     * @param host the host
     */
    #endProcess(host: SimulatedHost): void {
        host.starts++;
        host.hanging = null;
        host.waiting = [];
        host.process = null;
        this.#checkConnections();
        // objects only this process had are lost with it
        this.#forgetLost();
    }

    /** Objects which no running host has anymore can get lost: both hosts crashed before one had stored them */
    #forgetLost(): void {
        for (const key of this.#confirmed) {
            const isKept = Object.values(this.hosts).some(host => (host.process ?? host.disk).data.has(key));
            if (!isKept) {
                this.#confirmed.delete(key);
            }
        }
    }

    #onRole(host: SimulatedHost, role: string, reason: string, epoch: number): void {
        const process = host.process;
        this.#log(`${host.name} is ${role}: ${reason}`);
        this.roles.push({ time: this.time, host: host.name, role, reason });
        if (!process) {
            return;
        }
        if (role !== 'starting') {
            this.#closeConnection();
        }
        if (role !== 'master') {
            host.addressUntil = -Infinity;
            return;
        }

        const isAlone = reason.startsWith('No other host found');
        for (const key of this.#confirmed) {
            if (!process.data.has(key)) {
                if (isAlone) {
                    // the user has to know that the other host has newer data, but it does not run
                    this.#confirmed.delete(key);
                } else {
                    this.#error(`${host.name} becomes the master without the confirmed ${key}`);
                }
            }
        }
        process.log.startEpoch(epoch, `${host.name}${host.starts}/${epoch}`);
        this.#change(host, ['epoch', epoch]);
        host.addressUntil = this.time + ADDRESS_LIFETIME;
    }

    #tick(host: SimulatedHost): void {
        const process = host.process!;
        const { heartbeat, checkAddress } = process.election.tick(host.now(this.time));
        host.disk.mayBeOutdated = process.election.mayBeOutdated;
        if (process.election.role === 'master') {
            host.addressUntil = this.time + ADDRESS_LIFETIME;
        }

        this.#sendHeartbeat(host, heartbeat);
        if (checkAddress) {
            // the answer comes from the other host, not from its process
            const partner = this.partnerOf(host);
            const askedAt = this.time;
            const isAnswered = this.#isOnNetwork(host) && this.#isOnNetwork(partner);
            const inUse = isAnswered && partner.addressUntil > askedAt;
            this.#at(
                isAnswered ? 300 : ADDRESS_CHECK_TIME,
                this.#forProcess(host, () =>
                    process.election.addressChecked(
                        host.now(this.time),
                        // a paused machine finds the question in its buffer when it goes on, and answers at once
                        inUse || (this.#isOnNetwork(host) && partner.wokeUpAt >= askedAt),
                    ),
                ),
            );
        }
    }

    #sendHeartbeat(host: SimulatedHost, heartbeat: Heartbeat): void {
        const partner = this.partnerOf(host);
        for (const path of ['direct', 'main'] as const) {
            if (this.#hasPath(host, path) && !(path === 'main' && this.faults.has('heartbeats on main'))) {
                this.#send(partner, path, () => this.#receive(partner, heartbeat, path === 'main'));
            }
        }
    }

    #receive(host: SimulatedHost, heartbeat: Heartbeat, isInMainNetwork: boolean): void {
        host.process!.election.receive(host.now(this.time), structuredClone(heartbeat), isInMainNetwork);
    }

    #pingRouter(host: SimulatedHost): void {
        if (this.#isOnNetwork(host) && !this.faults.has('router') && !this.faults.has(`router for ${host.name}`)) {
            this.#at(
                1 + this.random() * 5,
                this.#forProcess(host, () => host.process!.election.routerSeen(host.now(this.time))),
            );
        }
    }

    /**
     * Write states and sometimes a new object, as the adapters on the master do
     *
     * @param host the host
     */
    #write(host: SimulatedHost): void {
        const { election } = host.process!;
        if (this.isQuiet || !election.isActive(host.now(this.time))) {
            return;
        }
        this.#nextValue++;
        if (this.random() < 0.1) {
            this.#change(host, [`object${this.#nextValue}`, this.#nextValue], true);
        } else {
            this.#change(host, [`state${this.#nextValue % 20}`, this.#nextValue]);
        }
    }

    #change(host: SimulatedHost, change: Change, isObject = false): void {
        const process = host.process!;
        process.data.set(...change);
        const record = process.log.append(change)!;
        if (process.isStreaming) {
            this.#sendMessage(host, { type: 'records', records: [record] });
            if (isObject) {
                process.unconfirmed.push({ seq: record.seq, key: change[0] });
            }
        }
    }

    /**
     * Whether a path leads to the partner. Its process does not have to run
     *
     * @param host the host
     * @param path the path
     */
    #hasPath(host: SimulatedHost, path: 'direct' | 'main'): boolean {
        const partner = this.partnerOf(host);
        return path === 'direct'
            ? host.isOn && partner.isOn && !this.faults.has('direct line')
            : this.#isOnNetwork(host) && this.#isOnNetwork(partner);
    }

    /**
     * Whether the hosts can copy the changes
     *
     * @param host one host
     */
    #hasDataPath(host: SimulatedHost): boolean {
        return this.#hasPath(host, 'main') || (!this.isSerial && this.#hasPath(host, 'direct'));
    }

    /**
     * Whether a host reaches the main network, and so the devices
     *
     * @param host the host
     */
    #isOnNetwork(host: SimulatedHost): boolean {
        return host.isOn && !host.hanging?.machine && !this.faults.has(`main cable ${host.name}`);
    }

    /**
     * The slave connects to the master, or to the host that gives its role away
     *
     * @param host the host
     */
    #connect(host: SimulatedHost): void {
        const process = host.process!;
        const partner = this.partnerOf(host);
        if (process.election.role !== 'slave' || process.connection || !this.#hasDataPath(host) || !partner.process) {
            return;
        }
        process.connection = partner.process.connection = ++this.#connections;
        this.#sendMessage(host, { type: 'hello', position: process.log.position });
    }

    /** Close the connection if the process or the last path is gone */
    #checkConnections(): void {
        const { A, B } = this.hosts;
        if (!A.process || !B.process || !this.#hasDataPath(A)) {
            this.#closeConnection();
        }
    }

    #closeConnection(): void {
        for (const { process } of Object.values(this.hosts)) {
            if (process) {
                process.connection = 0;
                process.inbox = [];
                process.isStreaming = false;
                process.unconfirmed = [];
            }
        }
    }

    #sendMessage(host: SimulatedHost, message: Message): void {
        const { connection } = host.process!;
        const partner = this.partnerOf(host);
        // a snapshot takes its time, and what follows waits for it
        const duration = message.type === 'snapshot' ? 500 + this.random() * 2_000 : 1 + this.random() * 3;
        const arrival = Math.max(this.time + duration, (this.#lastArrival[host.name] ?? 0) + 0.001);
        this.#lastArrival[host.name] = arrival;
        this.#at(arrival - this.time, () => {
            if (connection && partner.process?.connection === connection) {
                partner.process.inbox.push(message);
                this.#forProcess(partner, () => {
                    const next = partner.process!.inbox.shift();
                    if (next) {
                        this.#handleMessage(partner, next);
                    }
                })();
            }
        });
    }

    readonly #lastArrival: { A?: number; B?: number } = {};

    #handleMessage(host: SimulatedHost, message: Message): void {
        const process = host.process!;
        if (message.type === 'hello') {
            // never copy the data of a host that is not the master, it can be older
            if (process.election.role !== 'master' && !process.election.yields) {
                this.#closeConnection();
                return;
            }
            const records = process.log.since(message.position);
            this.#sendMessage(
                host,
                records
                    ? { type: 'records', records }
                    : { type: 'snapshot', data: new Map(process.data), position: process.log.position },
            );
            process.isStreaming = true;
        } else if (message.type === 'ack') {
            process.unconfirmed = process.unconfirmed.filter(({ seq, key }) => {
                if (message.position.epochId !== process.log.position.epochId || message.position.seq < seq) {
                    return true;
                }
                this.#confirmed.add(key);
                return false;
            });
        } else if (process.election.role !== 'master') {
            if (message.type === 'snapshot') {
                process.data = message.data;
                process.log = new ChangeLog<Change>({ position: message.position, maxRecords: 5_000 });
            } else {
                for (const record of message.records) {
                    process.log.follow(record, change => process.data.set(...change));
                }
            }
            this.#sendMessage(host, { type: 'ack', position: process.log.position });
        }
    }

    /**
     * Get an event for the process of a host: it waits while the host hangs and is dropped if the process has ended
     *
     * @param host the host
     * @param run what to do
     */
    #forProcess(host: SimulatedHost, run: () => void): () => void {
        const { starts } = host;
        const event = (): void => {
            if (host.starts !== starts || !host.process) {
                return;
            }
            if (host.hanging) {
                host.waiting.push(event);
            } else {
                run();
            }
        };
        return event;
    }

    #send(host: SimulatedHost, path: 'direct' | 'main', run: () => void): void {
        const deliver = this.#forProcess(host, run);
        // a heartbeat needs about 80 ms on a serial line
        const delay = this.isSerial && path === 'direct' ? 60 + this.random() * 60 : 0.5 + this.random() * 5;
        this.#at(delay, () => {
            // what is on its way when the cable is cut does not arrive
            if (this.#hasPath(host, path)) {
                deliver();
            }
        });
    }

    #every(host: SimulatedHost, interval: number, run: () => void): void {
        const { starts } = host;
        const repeat = (delay: number): void =>
            this.#at(
                delay,
                this.#forProcess(host, () => {
                    // a timer is always a little late
                    repeat(interval + this.random() * 3);
                    if (host.starts === starts) {
                        run();
                    }
                }),
            );
        repeat(this.random() * interval);
    }

    #at(delay: number, run: () => void): void {
        const event = { time: this.time + delay, order: this.#order++, run };
        // sorted from the last to the next event
        let low = 0;
        let high = this.#events.length;
        while (low < high) {
            const middle = (low + high) >> 1;
            const other = this.#events[middle];
            if (other.time > event.time || (other.time === event.time && other.order > event.order)) {
                low = middle + 1;
            } else {
                high = middle;
            }
        }
        this.#events.splice(low, 0, event);
    }

    #nextEvent(end: number): { time: number; run: () => void } | null {
        const event = this.#events.at(-1);
        return event && event.time <= end ? this.#events.pop()! : null;
    }

    /**
     * The state of the hosts only changes with an event, but the right to be the master can end between two events
     *
     * @param time the new time
     */
    #moveTimeTo(time: number): void {
        this.time = time;
        this.#checkMasters();
    }

    /** Look for two masters or none */
    #checkMasters(): void {
        const all = Object.values(this.hosts).filter(
            host => host.process && !host.hanging && host.process.election.isActive(host.now(this.time)),
        );
        this.#overlapSince = all.length === 2 ? (this.#overlapSince ?? this.time) : null;
        this.longestOverlap = Math.max(this.longestOverlap, this.time - (this.#overlapSince ?? this.time));

        const active = all.filter(host => this.#isOnNetwork(host));
        if (active.length === 2) {
            if (this.#conflictSince === null) {
                this.#conflictSince = this.time;
                this.#log('two masters');
            }
            this.longestConflict = Math.max(this.longestConflict, this.time - this.#conflictSince);
        } else {
            if (this.#conflictSince !== null) {
                this.#log('no longer two masters');
            }
            this.#conflictSince = null;
        }

        const isKnown =
            active.length === 2 && !(this.faults.has('direct line') && this.faults.has('heartbeats on main'));
        this.#knownConflictSince = isKnown ? (this.#knownConflictSince ?? this.time) : null;
        this.longestKnownConflict = Math.max(
            this.longestKnownConflict,
            this.time - (this.#knownConflictSince ?? this.time),
        );

        if (active.length) {
            this.#gapSince = null;
        } else {
            this.#gapSince ??= this.time;
            this.longestGap = Math.max(this.longestGap, this.time - this.#gapSince);
        }
    }

    #log(message: string): void {
        this.history.push(`${(this.time / 1_000).toFixed(3)} ${message}`);
    }

    #error(message: string): void {
        this.#log(`ERROR ${message}`);
        this.errors.push(message);
    }
}
