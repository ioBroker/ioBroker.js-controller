import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { databaseAnswers, settlesBefore } from '@/lib/controller/helpers.js';

describe('settlesBefore', () => {
    it('is true for a promise that resolves before the deadline', async () => {
        assert.equal(await settlesBefore(wait(10), Date.now() + 1_000), true);
    });

    it('is true for a promise that rejects before the deadline', async () => {
        assert.equal(await settlesBefore(Promise.reject(new Error('no database')), Date.now() + 1_000), true);
    });

    it('is false for a promise still pending at the deadline, without waiting for it', async () => {
        const start = Date.now();
        assert.equal(await settlesBefore(new Promise(() => {}), start + 50), false);
        assert.ok(Date.now() - start < 1_000);
    });

    it('is true for a settled promise even if the deadline has passed', async () => {
        assert.equal(await settlesBefore(Promise.resolve(), Date.now() - 1_000), true);
    });

    it('does not leave a rejection after the deadline unhandled', async () => {
        const unhandled: unknown[] = [];
        const onUnhandled = (reason: unknown): void => {
            unhandled.push(reason);
        };
        process.on('unhandledRejection', onUnhandled);
        try {
            const late = wait(30).then(() => {
                throw new Error('answered too late');
            });
            assert.equal(await settlesBefore(late, Date.now() + 5), false);
            await wait(60);
            assert.deepEqual(unhandled, []);
        } finally {
            process.off('unhandledRejection', onUnhandled);
        }
    });
});

describe('databaseAnswers', () => {
    const remote = { getStatus: () => ({ server: false }) };
    const local = { getStatus: () => ({ server: true }) };

    it('does not wait for a remote database past the deadline', async () => {
        const start = Date.now();
        assert.equal(await databaseAnswers(remote, new Promise(() => {}), start + 50), false);
        assert.ok(Date.now() - start < 1_000);
    });

    it('treats a missing client like a remote database', async () => {
        assert.equal(await databaseAnswers(null, new Promise(() => {}), Date.now() + 20), false);
    });

    it('waits for a database server in this process past the deadline, as it writes its data', async () => {
        const start = Date.now();
        assert.equal(await databaseAnswers(local, wait(150), start + 20), true);
        assert.ok(Date.now() - start >= 140);
    });

    it('counts an error of a database server in this process as an answer', async () => {
        assert.equal(await databaseAnswers(local, Promise.reject(new Error('cannot write')), Date.now()), true);
    });
});
