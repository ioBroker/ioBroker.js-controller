import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import {
    REDUNDANCY_PARTNER_ANSWER,
    REDUNDANCY_PARTNER_REQUEST,
    REDUNDANCY_RECORDS_MESSAGE,
    type RecordsProgress,
} from '@iobroker/js-controller-common-db/constants';
import type { RecordStore, RecordedSeries, RecordedValue } from '@/lib/_Types.js';
import type { ControllerChannel } from './PartnerInstance.js';
import { MAX_CHANGES, PAGE_SIZE, RecordSync } from './RecordSync.js';

const HOUR = 3_600_000;

/** The database of a host */
class Database implements RecordStore {
    values: Record<string, RecordedValue[]> = {};
    /** Until when everything is stored, now if it is missing */
    storedUntil: number | null = null;
    filled: [id: string, start: number, end: number][] = [];
    requests: [id: string, start: number][] = [];
    changes: unknown[] = [];
    isEmpty = false;

    isNew(): boolean {
        return this.isEmpty;
    }
    /** From when on it has everything after the start, from the beginning if it is missing */
    completeFrom: number | null = null;

    getCompleteFrom(): number {
        return this.completeFrom ?? 0;
    }
    getSeries(): Promise<RecordedSeries[]> {
        return Promise.resolve(Object.keys(this.values).map(id => ({ id, type: 'number' })));
    }
    read(id: string, start: number, end: number, limit: number): Promise<RecordedValue[]> {
        this.requests.push([id, start]);
        return Promise.resolve(this.values[id].filter(({ ts }) => ts >= start && ts <= end).slice(0, limit));
    }
    write({ id, type }: RecordedSeries, values: RecordedValue[]): Promise<void> {
        assert.equal(type, 'number');
        const own = (this.values[id] ??= []);
        const known = new Set(own.map(value => JSON.stringify(value)));
        own.push(...values.filter(value => !known.has(JSON.stringify(value))));
        own.sort((a, b) => a.ts - b.ts);
        return Promise.resolve();
    }
    getStoredUntil(): number {
        return this.storedUntil ?? Date.now();
    }
    beforeFill({ id }: RecordedSeries, start: number, end: number): Promise<void> {
        this.filled.push([id, start, end]);
        return Promise.resolve();
    }
    applyChange(change: unknown): Promise<void> {
        this.changes.push(change);
        return Promise.resolve();
    }
}

/** A host with the controller, as far as an instance sees it */
class Host {
    readonly database = new Database();
    readonly name: string;
    readonly file: string;
    isSlave: boolean;
    sync: RecordSync | null = null;
    partner!: Host;
    progress: RecordsProgress | null = null;
    log: string[] = [];
    /** How far the clock of this host is ahead */
    clockOffset = 0;
    /** Called before every request of this host gets to the other one */
    onRequest: (request: any) => void = () => {};
    readonly #listeners = new Set<(message: unknown) => void>();
    readonly channel: ControllerChannel = {
        send: message => void setImmediate(() => this.#handle(message)),
        on: (_event, listener) => this.#listeners.add(listener),
        off: (_event, listener) => this.#listeners.delete(listener),
    };

    constructor(dir: string, name: string, isSlave: boolean) {
        this.name = name;
        this.file = path.join(dir, name, 'records.json');
        this.isSlave = isSlave;
    }

    start(pair = 'pair', overlap = 0): void {
        this.sync = new RecordSync(this.database, {
            file: this.file,
            pair,
            isSlave: () => this.isSlave,
            log: (level, message) => this.log.push(`${level}: ${message}`),
            overlap,
            channel: this.channel,
        });
    }

    stop(): void {
        this.sync?.stop();
        this.sync = null;
    }

    #emit(message: unknown): void {
        this.#listeners.forEach(listener => listener(message));
    }

    #handle(message: any): void {
        const { type, id, data } = message;
        if (type === REDUNDANCY_RECORDS_MESSAGE) {
            this.progress = message.progress;
        } else if (type === REDUNDANCY_PARTNER_ANSWER) {
            const answer = data && JSON.parse(data);
            if (answer?.time) {
                answer.time += this.clockOffset;
            }
            this.partner.#emit({ ...message, ...(answer && { data: JSON.stringify(answer) }) });
        } else if (type === REDUNDANCY_PARTNER_REQUEST) {
            this.onRequest(JSON.parse(data));
            if (this.partner.sync) {
                this.partner.#emit({ type, id, data });
            } else {
                this.#emit({ type: REDUNDANCY_PARTNER_ANSWER, id, error: 'The instance does not run there' });
            }
        }
    }
}

describe('RecordSync', () => {
    let dir: string;
    let a: Host;
    let b: Host;
    let now: number;

    beforeEach(() => {
        now = Date.now();
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iob-records-'));
        a = new Host(dir, 'a', false);
        b = new Host(dir, 'b', true);
        a.partner = b;
        b.partner = a;
    });

    afterEach(() => {
        a.stop();
        b.stop();
        fs.rmSync(dir, { recursive: true, force: true });
    });

    const createValues = (count: number, end = now, step = 1_000): RecordedValue[] =>
        Array.from({ length: count }, (_, i) => ({ ts: end - (count - i) * step, val: i }));

    /**
     * Pretend that a host was off since some time
     *
     * @param host
     * @param until
     * @param others
     */
    function writeState(host: Host, until: number, others: object = {}): void {
        fs.mkdirSync(path.dirname(host.file), { recursive: true });
        fs.writeFileSync(host.file, JSON.stringify({ pair: 'pair', until, gaps: [], changes: [], ...others }));
    }
    const readState = (host: Host): any => JSON.parse(fs.readFileSync(host.file, 'utf8'));

    it('gives a new slave everything, also in many parts', async () => {
        a.database.values = { x: createValues(PAGE_SIZE * 2 + 10), y: createValues(3), empty: [] };
        a.start();
        assert.equal(a.sync!.progress.state, 'same', 'the master is not missing anything');
        b.start();
        await wait(20);
        assert.deepEqual([b.progress?.state, b.progress?.from], ['waiting', 0]);
        await b.sync!.run();
        assert.deepEqual({ ...b.database.values, empty: [] }, a.database.values);
        assert.deepEqual(
            b.database.filled.map(([id, start]) => [id, start]),
            [
                ['x', 0],
                ['y', 0],
            ],
        );
        assert.equal(b.sync!.progress.state, 'same');
        assert.deepEqual(readState(b).gaps, []);
        await wait(600);
        assert.equal(b.progress?.from, undefined);
        assert.ok(b.progress!.values >= PAGE_SIZE * 2 + 13);
    });

    it('gets the values of the time it was off, on both hosts', async () => {
        const all = createValues(100, now, 60_000);
        const [first, second] = [now - HOUR, now - HOUR / 2];
        a.database.values = { x: all.filter(({ ts }) => ts < first || ts >= second) };
        b.database.values = { x: all.filter(({ ts }) => ts < second) };
        writeState(a, first, { gaps: [{ start: first, end: second, done: [] }] });
        writeState(b, second);
        a.start();
        b.start();
        await Promise.all([a.sync!.run(), b.sync!.run()]);
        assert.deepEqual(a.database.values.x, all);
        assert.deepEqual(b.database.values.x, all);
        const asked = a.database.requests.map(([, start]) => start);
        assert.ok(Math.min(...asked) >= second - 60_000, 'it does not ask for what it has');
    });

    it('waits for the other host, and goes on where it was', async () => {
        a.database.values = { x: createValues(3), y: createValues(4), z: createValues(5) };
        b.start();
        await b.sync!.run();
        await b.sync!.run();
        assert.equal(b.sync!.progress.state, 'waiting');
        assert.match(b.sync!.progress.reason!, /does not run/);
        assert.equal(b.log.filter(line => line.startsWith('info: Cannot')).length, 1, 'it does not repeat it');

        a.start();
        b.onRequest = ({ id }) => id === 'z' && b.stop();
        await b.sync!.run();
        assert.deepEqual(readState(b).gaps[0].done, ['x', 'y']);

        b.onRequest = () => {};
        a.database.requests = [];
        b.start();
        await b.sync!.run();
        assert.deepEqual(b.database.values, a.database.values);
        assert.deepEqual(
            a.database.requests.filter(([, start]) => !start).map(([id]) => id),
            ['z'],
        );
    });

    it('knows what was lost with the memory', () => {
        writeState(b, now - HOUR);
        b.database.storedUntil = now - HOUR / 2;
        b.start();
        const [gap] = readState(b).gaps;
        assert.ok(gap.start <= now - HOUR && gap.start > now - HOUR - 60_000);
        b.stop();
        assert.equal(readState(b).until, now - HOUR / 2);
        b.start();
        assert.equal(readState(b).gaps.length, 1, 'several times become one');
        assert.ok(readState(b).gaps[0].end >= now);
    });

    it('gets the interval in which it was started when that is over', async () => {
        a.database.values = { x: [...createValues(3), { ts: now + 200, val: 5 }] };
        a.start();
        writeState(b, now);
        b.database.completeFrom = now + 300;
        b.start();
        await b.sync!.run();
        assert.equal(b.database.values.x.length, 3);
        assert.equal(b.sync!.progress.state, 'same');
        assert.equal(readState(b).gaps.length, 1);
        b.stop();
        // it was started again meanwhile
        b.start();
        assert.deepEqual(
            readState(b).gaps.map(({ end }: { end: number }) => end > now + 250),
            [false, true],
        );
        await wait(320);
        await b.sync!.run();
        assert.equal(b.database.values.x.length, 4);
        assert.deepEqual(readState(b).gaps, []);
    });

    it('keeps its own intervals if the other host was started even later', async () => {
        writeState(b, now);
        b.database.completeFrom = now + 300;
        b.start();
        await wait(50);
        a.database.values = { x: [{ ts: now + 200, val: 'less' }] };
        a.start();
        await wait(300);
        await b.sync!.run();
        assert.deepEqual(b.database.values.x, undefined);
        assert.deepEqual(readState(b).gaps, []);
        assert.equal(b.sync!.progress.state, 'same');
    });

    it('also gets what was on its way when it was started', async () => {
        a.database.values = { x: [...createValues(3), { ts: now + 100, val: 'late' }] };
        a.start();
        writeState(b, now - HOUR);
        b.start('pair', 200);
        await b.sync!.run();
        assert.equal(b.database.values.x, undefined, 'both hosts have to know the values first');
        await wait(20);
        assert.equal(b.progress?.state, 'waiting');
        await wait(200);
        await b.sync!.run();
        assert.deepEqual(b.database.values, a.database.values);
        assert.equal(b.sync!.progress.state, 'same');
    });

    it('gets everything if its clock is behind after a power failure, as the other host knows the time', async () => {
        // it goes on with the time of the failure
        a.clockOffset = HOUR;
        a.database.values = { x: createValues(60, now + HOUR, 60_000) };
        a.start();
        writeState(b, now);
        b.start();
        assert.ok(readState(b).gaps[0].end < now + HOUR / 2);
        // the first time the connection is interrupted
        b.onRequest = ({ type }) => type === 'values' && b.stop();
        await b.sync!.run();
        assert.ok(readState(b).gaps[0].end >= now + HOUR);
        b.onRequest = () => {};
        b.start();
        await b.sync!.run();
        assert.deepEqual(b.database.values, a.database.values);
        assert.deepEqual(readState(b).gaps, []);
        assert.equal(b.sync!.progress.state, 'same');
    });

    it('notices that its clock was behind, also without the other host', async () => {
        const { now: getTime } = Date;
        const until = now - 2 * HOUR;
        writeState(b, until);
        b.database.completeFrom = until + 100;
        try {
            // even earlier than at the last end
            Date.now = () => getTime() - 3 * HOUR;
            b.start();
            assert.equal(readState(b).gaps[0].end, until);
        } finally {
            Date.now = getTime;
        }
        b.database.completeFrom = now + HOUR;
        await b.sync!.run();
        const [gap, partial, ...others] = readState(b).gaps;
        assert.ok(gap.start < until && gap.end >= now);
        assert.ok(partial.isPartial && partial.end === now + HOUR);
        assert.deepEqual(others, []);
        a.database.values = { x: createValues(3) };
        a.start();
        await b.sync!.run();
        // it can remove what it has written with the wrong time
        const [[, start, end], ...normal] = b.database.filled;
        assert.ok(start < now - 3 * HOUR && end >= now - 3 * HOUR && end < now - 3 * HOUR + 60_000);
        assert.deepEqual(normal, [['x', gap.start, gap.end]]);
    });

    it('gets more values at the same time than fit in one part', async () => {
        a.database.values = { x: createValues(PAGE_SIZE + 5, now, 0).map((value, i) => ({ ...value, val: i })) };
        a.start();
        b.start();
        await b.sync!.run();
        // nobody has that many, but it must come to an end
        assert.equal(b.database.values.x.length, PAGE_SIZE);
        assert.equal(b.sync!.progress.state, 'same');
    });

    it('gets everything into a new database, also on the master', async () => {
        for (const host of [a, b]) {
            writeState(host, now);
            host.start();
        }
        a.stop();
        a.database.values = {};
        a.database.isEmpty = true;
        b.database.values = { x: createValues(5) };
        a.start();
        await a.sync!.run();
        assert.deepEqual(a.database.values, b.database.values);
        // the first start of a pair is something else
        a.stop();
        fs.rmSync(a.file);
        a.start();
        assert.deepEqual(readState(a).gaps, []);
    });

    it('says that the database of the host is not connected', async () => {
        a.start();
        a.sync!.setConnected(false);
        await wait(20);
        assert.deepEqual(a.progress, { state: 'waiting', values: 0, reason: 'The database is not connected' });
        a.sync!.setConnected(true);
        await wait(20);
        assert.deepEqual(a.progress, { state: 'same', values: 0 });
    });

    it('starts from the beginning in another pair', () => {
        writeState(b, now);
        b.start('other');
        assert.equal(readState(b).gaps[0].start, 0);
    });

    it('tells the other host changes by hand, also later', async () => {
        a.start();
        b.start();
        await b.sync!.run();
        a.sync!.change({ delete: 1 });
        await wait(20);
        assert.deepEqual(b.database.changes, [{ delete: 1 }]);

        b.stop();
        a.sync!.change({ delete: 2 });
        a.sync!.change({ delete: 3 });
        await wait(20);
        a.stop();
        a.start();
        assert.deepEqual(readState(a).changes, [{ delete: 2 }, { delete: 3 }]);
        b.start();
        await a.sync!.run();
        assert.deepEqual(b.database.changes, [{ delete: 1 }, { delete: 2 }, { delete: 3 }]);
        a.stop();
        assert.deepEqual(readState(a).changes, []);
    });

    it('does not remember changes without end', () => {
        a.start();
        for (let i = 0; i < MAX_CHANGES + 5; i++) {
            a.sync!.change(i);
        }
        a.stop();
        const { changes } = readState(a);
        assert.deepEqual([changes.length, changes[0]], [MAX_CHANGES, 5]);
        assert.equal(a.log.filter(line => line.startsWith('warn')).length, 1);
    });
});
