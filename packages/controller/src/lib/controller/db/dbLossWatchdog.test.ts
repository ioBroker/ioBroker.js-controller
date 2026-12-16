import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import sinon from 'sinon';
import {
    DbLossWatchdog,
    DEFAULT_DB_LOSS_TIMEOUT_MS,
    MIN_DB_LOSS_TIMEOUT_MS,
    resolveDbLossTimeout,
} from '@/lib/controller/db/dbLossWatchdog.js';

describe('lib/controller/db/dbLossWatchdog', () => {
    let clock: sinon.SinonFakeTimers;

    beforeEach(() => {
        clock = sinon.useFakeTimers({
            toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'],
        });
    });

    afterEach(() => clock.restore());

    it('stays quiet while every database answers', async () => {
        const onLoss = sinon.spy();
        const probe = sinon.stub().resolves();
        const watchdog = new DbLossWatchdog({ timeoutMs: 5_000, probes: [probe, probe], onLoss });

        watchdog.start();
        await clock.tickAsync(20_000);
        watchdog.stop();

        assert.equal(onLoss.callCount, 0);
        assert.equal(probe.callCount, 40);
    });

    it('stays quiet at the minimum timeout while a database needs 2 s for each answer', async () => {
        const onLoss = sinon.spy();
        const slow = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 2_000));
        const watchdog = new DbLossWatchdog({ timeoutMs: MIN_DB_LOSS_TIMEOUT_MS, probes: [slow, slow], onLoss });

        watchdog.start();
        await clock.tickAsync(60_000);
        watchdog.stop();

        assert.equal(onLoss.callCount, 0);
    });

    it('reports a database without answer once, after the timeout, without piling up probes', async () => {
        const onLoss = sinon.spy();
        const answering = sinon.stub().resolves();
        const silent = sinon.stub().returns(new Promise(() => {}));
        const watchdog = new DbLossWatchdog({ timeoutMs: 5_000, probes: [answering, silent], onLoss });

        watchdog.start();
        await clock.tickAsync(4_000);
        assert.equal(onLoss.callCount, 0);
        await clock.tickAsync(1_000);
        assert.equal(onLoss.callCount, 1);
        assert.ok(onLoss.firstCall.args[0] >= 5_000);
        await clock.tickAsync(10_000);

        assert.equal(onLoss.callCount, 1);
        assert.equal(silent.callCount, 1);
    });

    it('counts an error as no answer', async () => {
        const onLoss = sinon.spy();
        const watchdog = new DbLossWatchdog({
            timeoutMs: 3_000,
            probes: [sinon.stub().rejects(new Error('Connection is closed.'))],
            onLoss,
        });

        watchdog.start();
        await clock.tickAsync(3_000);

        assert.equal(onLoss.callCount, 1);
    });

    it('does not count a stall of this process as a lost database', async () => {
        const onLoss = sinon.spy();
        const watchdog = new DbLossWatchdog({ timeoutMs: 5_000, probes: [sinon.stub().resolves()], onLoss });

        watchdog.start();
        await clock.tickAsync(1_000);
        // the timers of a frozen process fire late, all at once
        clock.jump(60_000);
        await clock.tickAsync(2_000);
        watchdog.stop();

        assert.equal(onLoss.callCount, 0);
    });
});

describe('system.dbLossTimeout in the schema of iobroker.json', () => {
    it('allows 0 or at least MIN_DB_LOSS_TIMEOUT_MS', async () => {
        // generated on every build by schemas/updateSchemas.mts, which adds the anyOf
        const schemaFile = new URL('../../../../../../schemas/iobroker.json', import.meta.url);
        const schema = JSON.parse(await readFile(schemaFile, 'utf8'));
        const property = schema.definitions.IoBJson.properties.system.properties.dbLossTimeout;

        assert.deepEqual(property.anyOf, [{ const: 0 }, { minimum: MIN_DB_LOSS_TIMEOUT_MS }]);
    });
});

describe('resolveDbLossTimeout', () => {
    const sentinels = ['10.0.0.1', '10.0.0.2', '10.0.0.3'];
    const redis = { objects: { type: 'redis', host: sentinels }, states: { type: 'redis', host: sentinels } };
    const OFF = { timeoutMs: 0, isDefault: false };
    const DEFAULT = { timeoutMs: DEFAULT_DB_LOSS_TIMEOUT_MS, isDefault: true };

    it('is 60 s by default with more than one host and Redis Sentinel', () => {
        assert.equal(DEFAULT_DB_LOSS_TIMEOUT_MS, 60_000);
        assert.deepEqual(resolveDbLossTimeout({ ...redis, system: {} }, 2), DEFAULT);
    });

    it('is on by default where the fence is switched on, also on a single host', () => {
        assert.deepEqual(resolveDbLossTimeout({ ...redis, system: { fence: true } }, 1), DEFAULT);
    });

    it('is not applied for a single host', () => {
        assert.deepEqual(resolveDbLossTimeout({ ...redis, system: {} }, 1), OFF);
    });

    it('is not applied with fence: false', () => {
        assert.deepEqual(resolveDbLossTimeout({ ...redis, system: { fence: false } }, 3), OFF);
    });

    it('is not applied with a single Redis server, also when only one of the databases is', () => {
        const single = { type: 'redis', host: '10.0.0.1' };
        assert.deepEqual(resolveDbLossTimeout({ objects: single, states: single, system: {} }, 3), OFF);
        assert.deepEqual(resolveDbLossTimeout({ objects: redis.objects, states: single, system: {} }, 3), OFF);
        assert.deepEqual(
            resolveDbLossTimeout({ objects: single, states: redis.states, system: { fence: true } }, 3),
            OFF,
        );
    });

    it('is not applied with JSONL or file, also when only one of the databases is', () => {
        for (const [objects, states] of [
            ['jsonl', 'jsonl'],
            ['file', 'file'],
            ['jsonl', 'redis'],
            ['redis', 'file'],
        ]) {
            assert.deepEqual(
                resolveDbLossTimeout({ objects: { type: objects }, states: { type: states }, system: {} }, 3),
                OFF,
                `${objects}/${states}`,
            );
        }
    });

    it('takes a value of iobroker.json as it is, 0 turns the check off', () => {
        assert.deepEqual(resolveDbLossTimeout({ ...redis, system: { dbLossTimeout: 0 } }, 3), OFF);
        assert.deepEqual(resolveDbLossTimeout({ ...redis, system: { dbLossTimeout: 10_000 } }, 3), {
            timeoutMs: 10_000,
            isDefault: false,
        });
        // an explicit value also applies where there is no default
        assert.deepEqual(
            resolveDbLossTimeout(
                { objects: { type: 'jsonl' }, states: { type: 'jsonl' }, system: { dbLossTimeout: 20_000 } },
                1,
            ),
            { timeoutMs: 20_000, isDefault: false },
        );
    });
});
