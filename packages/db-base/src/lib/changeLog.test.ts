import assert from 'node:assert/strict';
import { ChangeLog, countUnknownChanges, type ChangePosition, type ChangeRecord } from './changeLog.js';

/**
 * Get the numbers of the changes
 *
 * @param records the changes
 */
function numbers(records: ChangeRecord[] | null): number[] | null {
    return records && records.map(record => record.seq);
}

describe('ChangeLog', () => {
    /** The changes a copy has applied */
    let applied: string[];
    const apply = (change: string): void => void applied.push(change);

    /**
     * Create a log with some changes, named by their number
     *
     * @param count number of changes
     */
    function createLog(count: number): ChangeLog<string> {
        const log = new ChangeLog<string>();
        for (let i = 1; i <= count; i++) {
            log.append(`${i}`);
        }
        return log;
    }

    /**
     * Create an empty copy at the start of a log
     *
     * @param log the log to follow
     */
    function createCopy(log: ChangeLog<string>): ChangeLog<string> {
        return new ChangeLog<string>({ position: { ...log.position, seq: 0 } });
    }

    /**
     * Send everything a copy is missing
     *
     * @param log the log of the master
     * @param copy the log of the copy
     */
    function sync(log: ChangeLog<string>, copy: ChangeLog<string>): void {
        const missing = log.since(copy.position);
        assert.ok(missing, 'the copy needs the whole database');
        missing.forEach(record => copy.follow(record, apply));
        assert.deepEqual(copy.position, log.position);
    }

    beforeEach(() => {
        applied = [];
    });

    it('numbers the changes and gives a copy what it is missing', () => {
        const log = createLog(5);
        const position = { ...log.position, seq: 3 };

        assert.equal(log.position.seq, 5);
        assert.deepEqual(numbers(log.since(position)), [4, 5]);
        assert.deepEqual(numbers(log.since(position, 1)), [4]);
        assert.deepEqual(numbers(log.since(log.position)), []);
    });

    it('keeps the change as it was, even if the object is changed later', () => {
        const log = new ChangeLog<{ val: number }>();
        const change = { val: 1 };
        const record = log.append(change);
        change.val = 2;

        assert.equal(record?.change, '{"val":1}');
        assert.equal(log.since({ ...log.position, seq: 0 })?.[0].change, '{"val":1}');
    });

    it('needs a whole copy for a position that is unknown', () => {
        const log = createLog(5);

        assert.equal(log.since({ ...log.position, seq: 6 }), null);
        assert.equal(log.since(new ChangeLog().position), null);
    });

    it('drops the oldest changes beyond the number', () => {
        const log = new ChangeLog<number>({ maxRecords: 1_000 });
        for (let i = 1; i <= 10_000; i++) {
            log.append(i);
        }

        assert.equal(log.size, 1_000);
        const missing = log.since({ ...log.position, seq: 9_000 });
        assert.deepEqual(
            missing?.map(record => [record.seq, record.change]),
            Array.from({ length: 1_000 }, (_, i) => [9_001 + i, `${9_001 + i}`]),
        );
        assert.equal(log.since({ ...log.position, seq: 8_999 }), null);
    });

    it('drops the oldest changes beyond the length', () => {
        const log = new ChangeLog<string>({ maxLength: 100 });
        for (let i = 0; i < 10; i++) {
            log.append('x'.repeat(28)); // 30 with the quotes
        }
        assert.equal(log.size, 3);

        // does not fit at all: every copy that is behind needs the whole database
        log.append('x'.repeat(1_000));
        assert.equal(log.size, 0);
        assert.deepEqual(log.since(log.position), []);
        assert.equal(log.since({ ...log.position, seq: 10 }), null);
    });

    it('follows the master and does not number the applied changes again', () => {
        const log = createLog(3);
        const copy = createCopy(log);

        for (const record of log.since(copy.position)!) {
            copy.follow(record, change => {
                apply(change);
                // the database calls it for everything it writes
                assert.equal(copy.append(change), null);
            });
        }

        assert.deepEqual(applied, ['1', '2', '3']);
        assert.deepEqual(copy.position, log.position);
        assert.equal(copy.append('4')?.seq, 4);
    });

    it('refuses a change that is not the next one', () => {
        const log = createLog(3);
        const copy = createCopy(log);
        const [first, second, third] = log.since(copy.position)!;
        copy.follow(first, apply);

        assert.throws(() => copy.follow(first, apply), /does not follow/);
        assert.throws(() => copy.follow(third, apply), /does not follow/);
        copy.follow(second, apply);
        assert.deepEqual(applied, ['1', '2']);
    });

    it('stays at its position if a change cannot be applied', () => {
        const log = createLog(1);
        const copy = createCopy(log);
        const [record] = log.since(copy.position)!;

        assert.throws(
            () =>
                copy.follow(record, () => {
                    throw new Error('disk full');
                }),
            /disk full/,
        );
        assert.equal(copy.position.seq, 0);

        copy.follow(record, apply);
        assert.deepEqual(applied, ['1']);
    });

    it('goes on with the numbers when the copy takes over, and the former master follows', () => {
        const master = createLog(3);
        const copy = createCopy(master);
        sync(master, copy);

        copy.startEpoch(1);
        copy.append('4');
        copy.append('5');
        assert.deepEqual(copy.position.seq, 5);

        applied = [];
        sync(copy, master);
        assert.deepEqual(applied, ['4', '5']);

        // and back again
        master.startEpoch(2);
        master.append('6');
        applied = [];
        sync(master, copy);
        assert.deepEqual(applied, ['6']);
    });

    it('goes on from the position of a whole copy', () => {
        const master = createLog(3);
        const copy = createLog(5);
        copy.replace(master.position, () => assert.equal(copy.append('written by the copy'), null));

        assert.deepEqual(copy.position, master.position);
        assert.equal(copy.size, 0);
        master.append('4');
        sync(master, copy);
        assert.deepEqual(applied, ['4']);
    });

    it('has no known position after a whole copy failed', () => {
        const master = createLog(3);
        const copy = createCopy(master);
        sync(master, copy);
        const { position } = copy;

        assert.throws(
            () =>
                copy.replace({ ...position, seq: 9 }, () => {
                    throw new Error('disk full');
                }),
            /disk full/,
        );
        assert.equal(master.since(copy.position), null);
    });

    it('needs a whole copy if the former master has changes nobody got', () => {
        const master = createLog(3);
        const copy = createCopy(master);
        sync(master, copy);
        master.append('lost');

        copy.startEpoch(1);
        copy.append('4');

        assert.equal(copy.since(master.position), null);
        assert.throws(() => master.follow(copy.since({ ...copy.position, seq: 3 })![0], apply), /does not follow/);
    });

    it('knows how many changes of another host are missing', () => {
        const count = (log: ChangeLog<string>, other: ChangePosition): number =>
            countUnknownChanges(other, log.position, log.history);
        const former = new ChangeLog<string>({ position: { epoch: 1, epochId: 'first', seq: 7 } });
        const master = new ChangeLog<string>({ position: former.position });
        former.append('lost');
        former.append('lost');
        for (let epoch = 2; epoch < 6; epoch++) {
            master.startEpoch(epoch, `epoch ${epoch}`);
            master.append('new');
        }
        assert.equal(count(master, former.position), 2);
        assert.equal(count(master, { epoch: 1, epochId: 'first', seq: 5 }), 0);
        assert.equal(count(master, { epoch: 3, epochId: 'epoch 3', seq: 9 }), 0);
        assert.equal(count(master, { epoch: 3, epochId: 'other', seq: 1 }), Infinity);
        // after a crash
        assert.equal(count(master, { epoch: 1, epochId: 'random', formerEpochId: 'first', seq: 8 }), 1);
        // it has never belonged to the pair
        assert.equal(count(master, { epoch: 0, epochId: 'new', seq: 100 }), 0);

        const copy = new ChangeLog<string>();
        copy.replace(master.position, () => {}, master.history);
        assert.equal(count(copy, former.position), 2);
    });

    it('does not mix two hosts that both became the master with the same epoch', () => {
        const master = createLog(3);
        const copy = createCopy(master);
        sync(master, copy);

        master.startEpoch(1);
        master.append('A');
        copy.startEpoch(1);
        copy.append('B');

        assert.equal(master.since(copy.position), null);
        assert.equal(copy.since(master.position), null);
        copy.append('C');
        assert.throws(() => master.follow(copy.since({ ...copy.position, seq: 4 })![0], apply), /does not follow/);
        assert.deepEqual(applied, ['1', '2', '3']);
    });

    it('lets a copy catch up over an epoch without changes', () => {
        const master = createLog(3);
        const copy = createCopy(master);
        sync(master, copy);

        copy.startEpoch(1);
        copy.startEpoch(2);
        copy.append('4');

        applied = [];
        sync(copy, master);
        assert.deepEqual(applied, ['4']);
    });

    it('only starts an epoch that is newer', () => {
        const log = createLog(1);
        log.startEpoch(3);

        assert.throws(() => log.startEpoch(3), /not newer/);
        assert.throws(() => log.startEpoch(2), /not newer/);
        assert.equal(log.position.epoch, 3);
    });
});
