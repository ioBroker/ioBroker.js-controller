import assert from 'node:assert/strict';
import sinon from 'sinon';
import { AddressWatcher, getConflictProblems } from './addressWatcher.js';

const MINUTE = 60_000;
const [own, shared] = ['192.168.1.12', '192.168.1.10'];
const device = '24:24:b7:2f:5a:f0';

describe('Watcher for addresses that are used twice', () => {
    let clock: sinon.SinonFakeTimers;
    let addresses: string[];
    let owners: Record<string, string[] | Error>;
    let asked: string[];
    let logs: string[];
    let watcher: AddressWatcher;

    beforeEach(() => {
        clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        [addresses, owners, asked, logs] = [[own], {}, [], []];
        const log = (message: string): void => void logs.push(message);
        watcher = new AddressWatcher({
            getAddresses: () => addresses,
            findOwners: address => {
                asked.push(address);
                const result = owners[address] ?? [];
                return result instanceof Error ? Promise.reject(result) : Promise.resolve(result);
            },
            logger: { info: log, warn: log, error: log },
        });
    });
    afterEach(() => {
        watcher.stop();
        clock.restore();
    });

    it('asks seldom as long as everything is fine', async () => {
        watcher.start();
        await clock.tickAsync(16 * MINUTE);
        assert.deepEqual(asked, [own, own, own, own]);
        assert.deepEqual([watcher.conflicts, logs], [[], []]);
        watcher.stop();
        await clock.tickAsync(16 * MINUTE);
        assert.equal(asked.length, 4);
    });

    it('is sure after the second time, and says it once', async () => {
        owners[own] = [device];
        watcher.start();
        await clock.tickAsync(1_000);
        assert.deepEqual(watcher.conflicts, []);
        await clock.tickAsync(MINUTE / 2);
        assert.deepEqual(watcher.conflicts, [{ address: own, device }]);
        await clock.tickAsync(3 * MINUTE);
        assert.equal(logs.length, 1);
        assert.match(logs[0], /24:24:b7:2f:5a:f0 uses the address 192\.168\.1\.12 too/);
    });

    it('does not forget a phone that sleeps, but one that is gone', async () => {
        owners[own] = [device];
        watcher.start();
        await clock.tickAsync(MINUTE);
        owners[own] = [];
        await clock.tickAsync(3 * MINUTE);
        assert.equal(watcher.conflicts.length, 1);
        owners[own] = [device];
        await clock.tickAsync(MINUTE);
        owners[own] = [];
        await clock.tickAsync(3 * MINUTE);
        assert.equal(watcher.conflicts.length, 1);
        await clock.tickAsync(3 * MINUTE);
        assert.deepEqual(watcher.conflicts, []);
        assert.equal(logs.length, 2);
        assert.match(logs[1], /No other device uses the address 192\.168\.1\.12 anymore/);
    });

    it('is not disturbed by the former master, which can answer for a moment', async () => {
        addresses = [own, shared];
        owners[shared] = [device];
        watcher.start();
        await clock.tickAsync(1_000);
        owners[shared] = [];
        await clock.tickAsync(10 * MINUTE);
        assert.deepEqual([watcher.conflicts, logs], [[], []]);
    });

    it('forgets the shared address when the role moves', async () => {
        addresses = [own, shared];
        owners[shared] = [device];
        watcher.start();
        await clock.tickAsync(MINUTE);
        assert.deepEqual(watcher.conflicts, [{ address: shared, device }]);
        addresses = [own];
        await clock.tickAsync(MINUTE);
        assert.deepEqual(watcher.conflicts, []);
    });

    it('does not change its mind if nobody can be asked', async () => {
        owners[own] = [device];
        watcher.start();
        await clock.tickAsync(MINUTE);
        owners[own] = new Error('No network interface has the address');
        await clock.tickAsync(20 * MINUTE);
        assert.equal(watcher.conflicts.length, 1);
    });

    it('describes it as a problem of the host', () => {
        assert.deepEqual(getConflictProblems(), {});
        assert.match(getConflictProblems([{ address: own, device }])[own], /24:24:b7:2f:5a:f0 uses this address too/);
    });
});
