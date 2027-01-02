import { randomUUID } from 'node:crypto';

/** Where a database stands in the history of its changes */
export interface ChangePosition {
    /**
     * Rises every time another host becomes the master. The number alone does not tell which copy is newer: a master
     * that fails may have made changes 991 to 1000 that never reached the other host, which goes on with its own 991
     */
    epoch: number;
    /**
     * Unique for every start of an epoch. Two hosts that were masters without knowing of each other can both have
     * started the epoch with the same number, their changes must not be mixed
     */
    epochId: string;
    /** Number of the last change, rises by one with every change and goes on over the epochs */
    seq: number;
    /**
     * Only after a crash: the ID the epoch had. The content can have more changes than `seq` says, so nobody shares the
     * position anymore, but it still tells where the data is from
     */
    formerEpochId?: string;
}

/** The last change of an epoch, which another host has continued with the next one */
export type EpochEnd = Pick<ChangePosition, 'epochId' | 'seq'>;

/** One change with its position */
export interface ChangeRecord extends ChangePosition {
    /** The change as JSON, ready to be sent */
    change: string;
    /** Only in the first change of an epoch: the epoch it follows */
    previousEpochId?: string;
}

/** Options of a {@link ChangeLog} */
export interface ChangeLogOptions {
    /**
     * Position of the database when the log starts, for a copy the one of the master it was made from. Without it, the
     * content the database already has is unknown to every other host, which then needs a whole copy
     */
    position?: ChangePosition;
    /** The former epochs that lead to the position, the latest one last */
    history?: EpochEnd[];
    /** Number of changes to keep at most */
    maxRecords?: number;
    /** Length of all kept changes at most, in characters */
    maxLength?: number;
}

const DEFAULT_MAX_RECORDS = 100_000;
const DEFAULT_MAX_LENGTH = 32 * 1024 * 1024;
/** Number of former epochs to remember */
const MAX_HISTORY = 20;
/** Dropped records are cut off the array in blocks, so dropping one does not move all others */
const COMPACT_AFTER = 1_024;

/**
 * Get the former epochs after the next one has started
 *
 * @param history the former epochs so far
 * @param position last position of the epoch that ends
 */
export function endEpoch(history: EpochEnd[], position: ChangePosition): EpochEnd[] {
    const { epochId, formerEpochId, seq } = position;
    return [...history, { epochId: formerEpochId ?? epochId, seq }].slice(-MAX_HISTORY);
}

/**
 * Get the number of changes another host has made that are missing here, as both have gone on without each other
 *
 * @param other position of the other host
 * @param position position of this host
 * @param history the former epochs of this host
 * @returns the number, `Infinity` if the epoch of the other host is unknown here. It is only an estimate after a crash
 */
export function countUnknownChanges(other: ChangePosition, position: ChangePosition, history: EpochEnd[]): number {
    if (other.epoch <= 0) {
        // this data has never belonged to the pair
        return 0;
    }
    const id = other.formerEpochId ?? other.epochId;
    const known = [position, ...history].find(({ epochId }) => epochId === id);
    return known ? Math.max(0, other.seq - known.seq) : Infinity;
}

/**
 * Numbers the changes of a database and keeps the latest of them, so that a copy on another host can catch up after
 * its connection was lost.
 *
 * Acknowledged changes are kept too: a copy that crashes can come back with an older position than the one it had
 * acknowledged. The log uses neither the network nor the clock, so every sequence of events can be tested.
 */
export class ChangeLog<TChange> {
    readonly #maxRecords: number;
    readonly #maxLength: number;

    #position: ChangePosition;
    /** Last position of the epoch before, up to it both epochs share their history */
    #previous: ChangePosition | null = null;
    /** The former epochs, the latest one last. Also the ones whose changes are not kept anymore */
    #history: EpochEnd[];

    #records: ChangeRecord[] = [];
    /** Index of the oldest kept record */
    #first = 0;
    #length = 0;
    #following = false;

    /** Called after every change made on this host */
    onAppend: ((record: ChangeRecord) => void) | null = null;

    /**
     * @param options position to start from and the limits of the log
     */
    constructor(options: ChangeLogOptions = {}) {
        this.#position = { ...(options.position ?? { epoch: 0, epochId: randomUUID(), seq: 0 }) };
        this.#history = options.history ?? [];
        this.#maxRecords = options.maxRecords ?? DEFAULT_MAX_RECORDS;
        this.#maxLength = options.maxLength ?? DEFAULT_MAX_LENGTH;
    }

    /** Position of the last change */
    get position(): ChangePosition {
        return { ...this.#position };
    }

    /** The former epochs that lead to the position, the latest one last */
    get history(): EpochEnd[] {
        return this.#history;
    }

    /** Number of changes which are kept */
    get size(): number {
        return this.#records.length - this.#first;
    }

    /**
     * Add a change made on this host
     *
     * @param change the change
     * @returns the record to send, or null while a change of the master is applied, as that one has its number already
     */
    append(change: TChange): ChangeRecord | null {
        if (this.#following) {
            return null;
        }
        const { epoch, epochId, seq } = this.#position;
        const record: ChangeRecord = { epoch, epochId, seq: seq + 1, change: JSON.stringify(change) };
        if (this.#previous?.seq === seq) {
            record.previousEpochId = this.#previous.epochId;
        }
        this.#add(record);
        this.onAppend?.(record);
        return record;
    }

    /**
     * Apply a change received from the master and add it with the number of the master.
     * If applying it throws, the position stays where it was.
     *
     * @param record the received record
     * @param apply writes the change to the database, everything it writes must happen synchronously
     * @throws {Error} if the record is not the next one, then this copy has to ask for the changes since its position
     */
    follow(record: ChangeRecord, apply: (change: TChange) => void): void {
        const { epoch, epochId, seq } = this.#position;
        // a change of a later epoch is only the next one if that epoch started exactly at this position
        if (record.seq !== seq + 1 || (record.epochId !== epochId && record.previousEpochId !== epochId)) {
            throw new Error(`Change ${record.epoch}/${record.seq} does not follow the position ${epoch}/${seq}`);
        }

        this.#following = true;
        try {
            apply(JSON.parse(record.change));
        } finally {
            this.#following = false;
        }

        if (record.epochId !== epochId) {
            this.#previous = this.#position;
            this.#history = endEpoch(this.#history, this.#position);
        }
        this.#add(record);
    }

    /**
     * Replace the content of the database by a whole copy of the master. The changes kept so far do not lead to it, so
     * they are dropped. If applying it throws, the content is of no known position anymore
     *
     * @param position position of the copy
     * @param apply writes the copy to the database, everything it writes must happen synchronously
     * @param history the former epochs of the master
     */
    replace(position: ChangePosition, apply: () => void, history: EpochEnd[] = []): void {
        this.#records = [];
        this.#first = 0;
        this.#length = 0;
        this.#previous = null;
        this.#position = { ...this.#position, epochId: randomUUID() };

        this.#following = true;
        try {
            apply();
        } finally {
            this.#following = false;
        }
        this.#position = { ...position };
        this.#history = history;
    }

    /**
     * Start a new epoch, because this host becomes the master
     *
     * @param epoch the new epoch
     * @param epochId unique ID of this start of the epoch
     * @throws {Error} if the epoch is not newer than the current one
     */
    startEpoch(epoch: number, epochId: string = randomUUID()): void {
        if (epoch <= this.#position.epoch) {
            throw new Error(`Epoch ${epoch} is not newer than ${this.#position.epoch}`);
        }
        // an epoch without a change has no history of its own, the one before it is still the one that is shared
        if (this.#previous?.seq !== this.#position.seq) {
            this.#previous = this.#position;
        }
        this.#history = endEpoch(this.#history, this.#position);
        this.#position = { epoch, epochId, seq: this.#position.seq };
    }

    /**
     * Get all changes a copy is missing
     *
     * @param position position of the copy
     * @param limit number of changes to get at most
     * @returns the missing changes, the oldest first, or null if the copy needs the whole database: its position is no longer kept, or
     * it has changes that are unknown here
     */
    since(position: ChangePosition, limit = Infinity): ChangeRecord[] | null {
        if (!this.#isShared(position)) {
            return null;
        }
        const missing = this.#position.seq - position.seq;
        if (missing > this.size) {
            return null;
        }
        const start = this.#records.length - missing;
        return this.#records.slice(start, start + limit);
    }

    /**
     * Whether a position belongs to the history of this log
     *
     * @param position the position to check
     */
    #isShared(position: ChangePosition): boolean {
        const epoch = [this.#position, this.#previous].find(known => known?.epochId === position.epochId);
        return !!epoch && position.seq <= epoch.seq;
    }

    /**
     * Keep a record and drop the oldest ones beyond the limits
     *
     * @param record the record to keep
     */
    #add(record: ChangeRecord): void {
        this.#position = { epoch: record.epoch, epochId: record.epochId, seq: record.seq };
        this.#records.push(record);
        this.#length += record.change.length;

        while (this.size && (this.size > this.#maxRecords || this.#length > this.#maxLength)) {
            this.#length -= this.#records[this.#first].change.length;
            // the slot stays until the next cut, its change must not stay in memory that long
            this.#records[this.#first] = undefined as unknown as ChangeRecord;
            this.#first++;
        }

        if (this.#first >= COMPACT_AFTER && this.#first * 2 >= this.#records.length) {
            this.#records = this.#records.slice(this.#first);
            this.#first = 0;
        }
    }
}
