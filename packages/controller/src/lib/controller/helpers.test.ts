import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { settlesBefore } from '@/lib/controller/helpers.js';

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
