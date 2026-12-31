import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import type { RecordsProgress } from '@iobroker/js-controller-common-db/constants';
import type { RecordStore, RecordedSeries, RecordedValue } from '@/lib/_Types.js';
import { NOT_CONNECTED, PartnerInstance, type ControllerChannel } from './PartnerInstance.js';

/** Milliseconds between two looks whether something can be copied */
const CHECK_INTERVAL = 5_000;
/** Milliseconds until the disk knows again until when everything is stored */
const SAVE_INTERVAL = 60_000;
/** The time without values begins this much earlier, as values can be stored a moment later than they arrive, in ms */
const MARGIN = 10_000;
/**
 * The time without values ends this much after the start, in ms. Until then both hosts have them, so none is missing
 * that was just on its way
 */
const OVERLAP = 5_000;
/** The clock has made a jump if it goes forward more than this, in ms */
const CLOCK_TOLERANCE = 1_000;
/** Number of values in one request */
export const PAGE_SIZE = 2_000;
/** After each request there is a pause as long as it took, but not longer than this. Both hosts have other things to do */
const MAX_PAUSE = 200;
/** Milliseconds between two reports for the user */
const REPORT_INTERVAL = 500;
/** Changes by hand that are kept for the other host while it is off */
export const MAX_CHANGES = 10_000;

/** A time in which this host has not recorded */
interface Gap {
    /** Its start in ms, 0 if this host needs everything */
    start: number;
    /** Its end in ms */
    end: number;
    /** IDs of the states that are complete already */
    done: string[];
    /** This host has recorded in this time, but without the beginning of some intervals, see `getCompleteFrom()` */
    isPartial?: boolean;
}

/** What is stored on the disk. It belongs to this host, js-controller does not copy it */
interface SyncState {
    /** With another pair everything begins from the start */
    pair: string;
    /** Everything until this time is stored */
    until: number;
    /** What is missing */
    gaps: Gap[];
    /** Changes by hand the other host does not know */
    changes: unknown[];
}

/** Answer to the request `series` */
interface SeriesAnswer {
    series: RecordedSeries[];
    /** How long the instance runs, in ms. The clocks of both hosts can be different */
    uptime: number;
    /** The clock of the host */
    time: number;
}

/** What the instances of both hosts ask each other */
type Request =
    | { type: 'series' }
    | { type: 'values'; id: string; start: number; end: number; limit: number }
    | { type: 'change'; change: unknown };

/** Options of the {@link RecordSync} */
export interface RecordSyncOptions {
    /** File for what has to survive the end of the process */
    file: string;
    /** Identifies the pair */
    pair: string;
    /** Whether this host is the slave right now */
    isSlave: () => boolean;
    /** Log a message */
    log: (level: 'debug' | 'info' | 'warn', message: string) => void;
    /** How long after the start both hosts have the values in ms, only for tests */
    overlap?: number;
    /** The connection to the controller, only for tests */
    channel?: ControllerChannel;
}

/**
 * Keeps the values the same that an instance records into a database on each host of a redundant pair.
 *
 * Both instances get every change of a state and record it by themselves, so they only have different values for the times
 * one of them was not running. Each host remembers these times, and gets the values from the other one as soon as that
 * is there. It makes no difference which host is the master, and what kind of database they have
 */
export class RecordSync {
    readonly #store: RecordStore;
    readonly #options: RecordSyncOptions;
    readonly #state: SyncState;
    readonly #partner: PartnerInstance;
    readonly #timer: NodeJS.Timeout;
    readonly #abort = new AbortController();
    readonly #overlap: number;
    #savedAt = performance.now();
    /** Start of the instance, it does not depend on the clock */
    readonly #startedAt = performance.now();
    /** The same by the clock of this host at the start, by its clock now, and by the one of both that is the furthest */
    #startTime = { first: Date.now(), own: Date.now(), best: Date.now() };
    /** The time that ends with this start */
    #current: Gap | null = null;
    /** The time with the intervals this host does not know from the beginning, as it was started in them */
    #partial: Gap | null = null;
    #isRunning = false;
    #reportedAt = -Infinity;
    #reportTimer: NodeJS.Timeout | null = null;
    #progress: RecordsProgress = { state: 'same', values: 0 };
    #isConnected = true;
    #lastReason = '';
    #areChangesLost = false;

    /**
     * @param store access to the values of this host
     * @param options the options
     */
    constructor(store: RecordStore, options: RecordSyncOptions) {
        this.#store = store;
        this.#options = options;
        this.#overlap = options.overlap ?? OVERLAP;
        this.#state = this.#load();
        this.#save();
        this.#partner = new PartnerInstance(request => this.#answer(request), options.channel);
        this.#report();
        this.#timer = setInterval(() => void this.run(), CHECK_INTERVAL);
        this.#timer.unref();
    }

    /** How far this host is */
    get progress(): RecordsProgress {
        return this.#progress;
    }

    /**
     * A value was changed, added or deleted by hand. The other host does the same
     *
     * @param change what the other instance needs for it, as JSON
     */
    change(change: unknown): void {
        const { changes } = this.#state;
        changes.push(change);
        if (changes.length > MAX_CHANGES) {
            changes.shift();
            if (!this.#areChangesLost) {
                this.#areChangesLost = true;
                this.#options.log(
                    'warn',
                    `The other host of the pair has been off for a long time. It will not get all values that were stored, changed or deleted by scripts or by hand`,
                );
            }
        }
        void this.run();
    }

    /** Get everything this host is missing, if the other one is there */
    async run(): Promise<void> {
        if (performance.now() - this.#savedAt >= SAVE_INTERVAL) {
            this.#save();
        }
        this.#checkClock();
        const { changes, gaps } = this.#state;
        // the last one can end in the future
        const findGap = (): Gap | undefined => gaps.find(gap => this.#isOver(gap));
        if (this.#isRunning || this.#abort.signal.aborted || (!changes.length && !findGap())) {
            return;
        }
        this.#isRunning = true;
        try {
            while (changes.length) {
                await this.#ask({ type: 'change', change: changes[0] });
                changes.shift();
            }
            this.#areChangesLost = false;
            for (let gap = findGap(); gap; gap = findGap()) {
                await this.#fill(gap);
                gaps.splice(gaps.indexOf(gap), 1);
                this.#save();
            }
            this.#lastReason = '';
            this.#update({ state: 'same' });
        } catch (e) {
            if (!this.#abort.signal.aborted) {
                this.#options.log(
                    e.message === this.#lastReason ? 'debug' : 'info',
                    `Cannot get the values from the other host of the pair, trying it again: ${e.message}`,
                );
                this.#lastReason = e.message;
                this.#update({ state: 'waiting', reason: e.message });
            }
        } finally {
            this.#isRunning = false;
        }
    }

    /**
     * The database of this host works, or not
     *
     * @param isConnected whether it does
     */
    setConnected(isConnected: boolean): void {
        if (this.#isConnected !== isConnected) {
            this.#isConnected = isConnected;
            this.#report();
        }
    }

    /** The instance ends. What it still has in its memory is missing at the next start, if it does not store it */
    stop(): void {
        if (!this.#abort.signal.aborted) {
            this.#abort.abort();
            clearInterval(this.#timer);
            this.#reportTimer && clearTimeout(this.#reportTimer);
            this.#partner.close();
            this.#save();
        }
    }

    /**
     * Answer the other host
     *
     * @param request what it wants to know
     */
    async #answer(request: Request): Promise<unknown> {
        if (request.type === 'series') {
            const series = await this.#store.getSeries();
            return { series, uptime: performance.now() - this.#startedAt, time: Date.now() } satisfies SeriesAnswer;
        }
        if (request.type === 'values') {
            const { id, start, end, limit } = request;
            return this.#store.read(id, start, end, limit);
        }
        if (request.type === 'change') {
            await this.#store.applyChange?.(request.change);
            return null;
        }
        throw new Error('The other host has another version of js-controller');
    }

    /**
     * Ask the other host
     *
     * @param request what
     */
    #ask<T>(request: Request): Promise<T> {
        return this.#partner.request<T>(request);
    }

    /**
     * Get the values of a time in which this host has not recorded
     *
     * @param gap the time
     */
    async #fill(gap: Gap): Promise<void> {
        const { series: all, uptime, time } = await this.#ask<SeriesAnswer>({ type: 'series' });
        if (gap.isPartial && uptime < performance.now() - this.#startedAt) {
            // it was started later, so it knows even less of these intervals
            return;
        }
        // The other host was there all the time, so its clock is right, or the values have at least the time of it
        this.#checkClock(time);
        const { start, end } = gap;
        const done = new Set(gap.done);
        const missing = all.filter(({ id }) => !done.has(id));
        const total = all.length;
        const before = this.#progress.values;
        const period = `${start ? new Date(start).toISOString() : 'the beginning'} to ${new Date(end).toISOString()}`;
        this.#options.log('debug', `Getting the values from ${period} from the other host of the pair`);

        for (const [index, series] of missing.entries()) {
            this.#update({ state: 'copying', done: total - missing.length + index, total, current: series.id });
            await this.#copy(series, start, end);
            gap.done.push(series.id);
        }
        const count = this.#progress.values - before;
        this.#options.log(
            count ? 'info' : 'debug',
            `Got ${count} values from the other host of the pair, from ${period}`,
        );
    }

    /**
     * Get the values of a state
     *
     * @param series the state
     * @param start start of the time
     * @param end end of the time
     */
    async #copy(series: RecordedSeries, start: number, end: number): Promise<void> {
        let isFirst = true;
        for (let from = start; from <= end;) {
            const askedAt = performance.now();
            const values = await this.#ask<RecordedValue[]>({
                type: 'values',
                id: series.id,
                start: from,
                end,
                limit: PAGE_SIZE,
            });
            this.#abort.signal.throwIfAborted();
            if (values.length) {
                if (isFirst) {
                    const { first } = this.#startTime;
                    if (first < start) {
                        // what the instance has written at its start has the time of the wrong clock
                        await this.#store.beforeFill?.(series, first - CLOCK_TOLERANCE, first);
                    }
                    await this.#store.beforeFill?.(series, start, end);
                }
                isFirst = false;
                await this.#store.write(series, values);
                this.#progress.values += values.length;
                this.#reportSoon();
            }
            if (values.length < PAGE_SIZE) {
                return;
            }
            // several values can have the time of the last one
            const last = values.at(-1)!.ts;
            from = last > from ? last : last + 1;
            const pause = Math.min(performance.now() - askedAt, MAX_PAUSE);
            await wait(pause, undefined, { signal: this.#abort.signal });
        }
    }

    /**
     * Whether a time without values has ended, so they can be copied
     *
     * @param gap the time
     */
    #isOver(gap: Gap): boolean {
        return gap === this.#current ? performance.now() - this.#startedAt >= this.#overlap : gap.end <= Date.now();
    }

    /**
     * Find out whether this host was started later than its clock said. A Raspberry Pi has no battery for it, so after a
     * power failure it goes on with the time of the failure, until it gets the right one from the network. Without this
     * the values of the whole time it was off would be missing
     *
     * @param partnerTime the clock of the other host
     */
    #checkClock(partnerTime = 0): void {
        const elapsed = performance.now() - this.#startedAt;
        const own = Date.now() - elapsed;
        const best = Math.max(own, partnerTime - elapsed);
        const { gaps } = this.#state;
        const isOwnLater = own - this.#startTime.own > CLOCK_TOLERANCE;
        const isLater = best - this.#startTime.best > CLOCK_TOLERANCE;
        if (isOwnLater) {
            this.#startTime.own = own;
            const completeFrom = this.#store.getCompleteFrom?.() ?? 0;
            if (this.#partial && gaps.includes(this.#partial)) {
                this.#partial.end = Math.max(this.#partial.end, completeFrom);
            } else if (completeFrom > own) {
                this.#partial = { start: own, end: completeFrom, done: [], isPartial: true };
                gaps.push(this.#partial);
            }
        }
        if (isLater) {
            this.#startTime.best = best;
            if (this.#current && gaps.includes(this.#current)) {
                this.#current.end = Math.ceil(best) + this.#overlap;
                this.#current.done = [];
            }
        }
        if (isOwnLater || isLater) {
            this.#save();
        }
    }

    /** Find out what this host is missing since its last end */
    #load(): SyncState {
        const { file, pair, isSlave } = this.#options;
        // it is often the current time
        const completeFrom = this.#store.getCompleteFrom?.() ?? 0;
        let state: Partial<SyncState> = {};
        try {
            state = JSON.parse(fs.readFileSync(file, 'utf8')) ?? {};
        } catch {
            // the first start
        }
        const isKnown = state.pair === pair && Array.isArray(state.gaps) && typeof state.until === 'number';
        // the clock can be behind after the start, but it is never earlier than at the last end
        const known = isKnown ? [state.until!, ...state.gaps!.map(({ start }) => start + 1)] : [];
        const now = Math.max(Date.now(), ...known);
        const end = now + this.#overlap;
        if (completeFrom > now) {
            this.#partial = { start: now, end: completeFrom, done: [], isPartial: true };
        }
        const later = this.#partial ? [this.#partial] : [];
        if (!isKnown || this.#store.isNew?.()) {
            // The master has everything there is. What the slave has recorded before it belonged to the pair does not matter
            this.#current = isSlave() || isKnown ? { start: 0, end, done: [] } : null;
            return { pair, until: now, gaps: this.#current ? [this.#current, ...later] : [], changes: [] };
        }
        // one that had not ended yet is not over, but this start is in it
        const gaps: Gap[] = state
            .gaps!.filter(({ start }) => start < now)
            .map(({ isPartial: _isPartial, ...gap }) => ({ ...gap, end: Math.min(gap.end, now) }));
        const last = gaps.at(-1);
        const start = state.until! - MARGIN;
        if (last && !last.done.length && start <= last.end) {
            // it was started several times, and the other host was not there
            last.end = end;
            this.#current = last;
        } else {
            this.#current = { start, end, done: [] };
            gaps.push(this.#current);
        }
        gaps.push(...later);
        return { pair, until: now, gaps, changes: Array.isArray(state.changes) ? state.changes : [] };
    }

    /** Write to the disk until when everything is stored */
    #save(): void {
        const { file, log } = this.#options;
        this.#savedAt = performance.now();
        this.#state.until = Math.min(Date.now(), this.#store.getStoredUntil());
        try {
            fs.mkdirSync(path.dirname(file), { recursive: true });
            // the power can fail at any time
            fs.writeFileSync(`${file}.tmp`, JSON.stringify(this.#state));
            fs.renameSync(`${file}.tmp`, file);
        } catch (e) {
            log('warn', `Cannot write ${file}: ${e.message}`);
        }
    }

    /**
     * Something has changed for the user
     *
     * @param progress what
     */
    #update(progress: Omit<RecordsProgress, 'values'>): void {
        this.#progress = { ...progress, values: this.#progress.values };
        this.#reportSoon();
    }

    #reportSoon(): void {
        const elapsed = performance.now() - this.#reportedAt;
        if (elapsed >= REPORT_INTERVAL) {
            this.#report();
        } else {
            this.#reportTimer ??= setTimeout(() => this.#report(), REPORT_INTERVAL - elapsed);
        }
    }

    #report(): void {
        this.#reportTimer && clearTimeout(this.#reportTimer);
        this.#reportTimer = null;
        this.#reportedAt = performance.now();
        const { gaps, changes } = this.#state;
        const open = gaps.filter(gap => gap === this.#current || this.#isOver(gap));
        if (open.length && this.#progress.state === 'same') {
            this.#progress.state = 'waiting';
        }
        this.#partner.report({
            ...this.#progress,
            ...(open.length && { from: open[0].start, to: open.at(-1)!.end }),
            ...(changes.length && { changes: changes.length }),
            ...(!this.#isConnected && { state: 'waiting', reason: NOT_CONNECTED }),
        });
    }
}
