import type { AgentLogger } from './redundancyAgent.js';

/** Clocks that are synchronized differ by some milliseconds. More than this is worth to be told, in ms */
const MAX_DIFFERENCE = 2_000;
/** Below this it is fine again, in ms */
const FINE_DIFFERENCE = 1_000;
/** A new difference is only shown if it has changed by more than this, in ms, or by a tenth. A clock can be corrected slowly */
const MIN_CHANGE = 1_000;
/**
 * The heartbeats of so many milliseconds are compared together. Each of them needs some time to arrive, and much more if a
 * host is busy, so the fastest one counts
 */
const WINDOW = 5_000;
/** How often the clocks have to differ, one after the other. One of them may be corrected right now */
const NEEDED_FINDS = 2;

/** The clocks of a host, tests have others */
export interface HostClock {
    /** Time of day in ms */
    getTime: () => number;
    /** Milliseconds that have passed, whatever happens to the time of day */
    getElapsed: () => number;
}

/**
 * Compares the time of day of both hosts. If it differs, the time of all new values jumps when the role moves: charts get
 * gaps or lines that go back, and schedules run twice or not at all. A virtual machine that was paused has the wrong time
 * until the next synchronization, which can take more than half an hour
 */
export class ClockWatcher {
    readonly #logger: AgentLogger;
    readonly #clock: HostClock;
    #heardAt = -Infinity;
    #windowSince = 0;
    /** The highest difference in this window, so the one of the heartbeat that was the fastest */
    #best = -Infinity;
    #finds = 0;
    #difference: number | null = null;

    /**
     * @param logger the logger
     * @param clock the clocks of this host
     */
    constructor(logger: AgentLogger, clock: HostClock = { getTime: Date.now, getElapsed: () => performance.now() }) {
        this.#logger = logger;
        this.#clock = clock;
    }

    /** How many milliseconds the other host is ahead, negative if it is behind. Null if the clocks show the same time */
    get difference(): number | null {
        return this.#clock.getElapsed() - this.#heardAt < WINDOW ? this.#difference : null;
    }

    /**
     * A heartbeat of the other host has arrived
     *
     * @param time its time of day when it was sent. An older version does not say it
     */
    receive(time: number | undefined): void {
        if (time === undefined) {
            return;
        }
        const now = this.#clock.getElapsed();
        if (now - this.#heardAt >= WINDOW) {
            // it was off or paused, or this host was
            this.#difference = null;
            this.#finds = 0;
            this.#windowSince = now;
            this.#best = -Infinity;
        }
        this.#heardAt = now;
        this.#best = Math.max(this.#best, time - this.#clock.getTime());
        if (now - this.#windowSince >= WINDOW) {
            this.#check(this.#best);
            this.#windowSince = now;
            this.#best = -Infinity;
        }
    }

    #check(difference: number): void {
        const known = this.#difference;
        if (Math.abs(difference) < (known === null ? MAX_DIFFERENCE : FINE_DIFFERENCE)) {
            this.#finds = 0;
            this.#difference = null;
            if (known !== null) {
                this.#logger.info('The clocks of both hosts show the same time again');
            }
            return;
        }
        if (++this.#finds < NEEDED_FINDS) {
            return;
        }
        if (known === null) {
            this.#difference = difference;
            this.#logger.warn(
                `The clock of the other host is ${describeDifference(difference)} the one of this host, so the time of all new values jumps if the role moves. Please check the time synchronization (NTP) of both hosts`,
            );
        } else if (Math.abs(difference - known) > Math.max(MIN_CHANGE, Math.abs(known) / 10)) {
            this.#difference = difference;
        }
    }
}

/**
 * Describe the difference between two clocks, e.g. `26 s behind`
 *
 * @param difference how many milliseconds the first one is ahead
 */
function describeDifference(difference: number): string {
    const seconds = Math.abs(difference) / 1_000;
    const units: [length: number, name: string][] = [
        [86_400, 'd'],
        [3_600, 'h'],
        [60, 'min'],
    ];
    const [length, name] = units.find(([length]) => seconds >= 2 * length) ?? [1, 's'];
    return `${Math.round(seconds / length)} ${name} ${difference < 0 ? 'behind' : 'ahead of'}`;
}

/**
 * Get the difference as a problem of the pair
 *
 * @param difference how many milliseconds the slave is ahead of the master, null or missing if this is fine or not known
 */
export function getClockProblems(difference: number | null | undefined): Record<string, string> {
    return difference
        ? { clock: `the clock of the slave is ${describeDifference(difference)} the one of the master` }
        : {};
}
