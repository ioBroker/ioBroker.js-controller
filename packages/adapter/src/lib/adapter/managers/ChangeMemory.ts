import type { RememberedChanges } from '@/lib/_Types.js';

/**
 * How long a change is remembered, in ms. An adapter that collects values before it writes them does this for 10 minutes
 * at most, and its files need some time until they are on the slave
 */
export const MAX_AGE = 20 * 60_000;
/** Number of changes of all states together. With about 200 bytes each it is no problem for a small computer */
export const MAX_COUNT = 100_000;
/** Milliseconds between two looks for changes that are too old */
const CHECK_INTERVAL = 60_000;

/** Settings of a state for the instances, see `common.custom` */
type CustomSettings = Record<string, { enabled?: boolean } | null | undefined> | null | undefined;

/**
 * Remembers the last changes of the states that have settings for an instance, e.g. the ones it records. The instance
 * does it on the slave of a redundant pair, as the one on the master may lose what it has only in its memory
 */
export class ChangeMemory {
    readonly #namespace: string;
    readonly #entries = new Map<string, RememberedChanges>();
    readonly #timer: NodeJS.Timeout;
    #count = 0;

    /**
     * @param namespace name and number of the instance
     */
    constructor(namespace: string) {
        this.#namespace = namespace;
        this.#timer = setInterval(() => this.#forget(Date.now() - MAX_AGE), CHECK_INTERVAL);
        this.#timer.unref();
    }

    /**
     * Remember the changes of a state from now on, or not anymore
     *
     * @param id ID of the state
     * @param custom its settings
     * @returns whether it is a new one
     */
    update(id: string, custom: CustomSettings): boolean {
        const entry = this.#entries.get(id);
        if (!custom?.[this.#namespace]?.enabled) {
            this.#count -= entry?.states.length ?? 0;
            this.#entries.delete(id);
            return false;
        }
        if (entry) {
            return false;
        }
        this.#entries.set(id, { since: Date.now(), states: [] });
        return true;
    }

    /**
     * Remember a change
     *
     * @param id ID of the state
     * @param state the new state, null if it was deleted
     * @returns whether the changes of this state are remembered
     */
    add(id: string, state: ioBroker.State | null | undefined): boolean {
        const entry = this.#entries.get(id);
        if (!entry) {
            return false;
        }
        if (state) {
            entry.states.push(state);
            if (++this.#count > MAX_COUNT) {
                this.#forgetHalf();
            }
        }
        return true;
    }

    /**
     * Get everything that was remembered, and forget it
     *
     * @returns the changes per state, the oldest one first
     */
    take(): Record<string, RememberedChanges> {
        clearInterval(this.#timer);
        this.#forget(Date.now() - MAX_AGE);
        const changes = Object.fromEntries(this.#entries);
        this.#entries.clear();
        this.#count = 0;
        return changes;
    }

    /** There are too many changes. Forget the older half of the time */
    #forgetHalf(): void {
        const now = Date.now();
        const oldest = Math.min(...[...this.#entries.values()].map(({ since }) => since));
        this.#forget(Math.max(oldest, now - MAX_AGE) + (now - Math.max(oldest, now - MAX_AGE)) / 2);
        if (this.#count > MAX_COUNT) {
            // all of them have arrived in the same moment
            this.#forget(now + 1);
        }
    }

    /**
     * Forget what is older
     *
     * @param time time in ms
     */
    #forget(time: number): void {
        for (const entry of this.#entries.values()) {
            const index = entry.states.findIndex(({ ts }) => ts >= time);
            const removed = entry.states.splice(0, index < 0 ? entry.states.length : index);
            this.#count -= removed.length;
            if (removed.length) {
                entry.before = removed.at(-1);
            }
            entry.since = Math.max(entry.since, Math.min(time, Date.now()));
        }
    }
}
