import assert from 'node:assert/strict';
import { retryUntil } from './retry.js';

describe('retryUntil', () => {
    const never = (): boolean => false;

    it('tries it again until it works, e.g. as the database is back a moment later', async () => {
        let calls = 0;
        const read = (): Promise<string> =>
            ++calls < 3 ? Promise.reject(new Error('Connection is closed.')) : Promise.resolve('host');
        assert.equal(await retryUntil(read, 2_000, never), 'host');
        assert.equal(calls, 3);
    });

    it('gives up with the last error when the time is over', async () => {
        const start = Date.now();
        await assert.rejects(
            retryUntil(() => Promise.reject(new Error('Connection is closed.')), 500, never),
            /Connection is closed/,
        );
        const duration = Date.now() - start;
        assert.ok(duration >= 150 && duration < 1_000, `${duration} ms`);
    });

    it('does not wait longer for an answer that never comes', async () => {
        await assert.rejects(
            retryUntil(() => new Promise<never>(() => {}), 300, never),
            /no answer within 300 ms/,
        );
    });

    it('stops at once if nobody needs it anymore', async () => {
        let calls = 0;
        const read = (): Promise<never> => {
            calls++;
            return Promise.reject(new Error('Connection is closed.'));
        };
        await assert.rejects(
            retryUntil(read, 5_000, () => true),
            /Connection is closed/,
        );
        assert.equal(calls, 1);
    });
});
