import assert from 'node:assert/strict';
import { clearAliveOfDeadHost, resolveStartMode } from './instanceStarter.js';

describe('resolveStartMode', () => {
    it('keeps the configured mode when the instance is started normally', () => {
        for (const mode of ['none', 'daemon', 'schedule', 'once', 'extension'] as ioBroker.InstanceMode[]) {
            assert.equal(resolveStartMode(mode, false), mode);
        }
    });

    it('runs an instance which is woken up as a daemon', () => {
        assert.equal(resolveStartMode('schedule', true), 'daemon');
        assert.equal(resolveStartMode('once', true), 'daemon');
        assert.equal(resolveStartMode('none', true), 'daemon');
    });

    it('never turns an extension into a daemon', () => {
        // an extension is loaded by a web server instance and has no main file, so a fork would get `undefined`
        assert.equal(resolveStartMode('extension', true), 'extension');
    });
});

describe('clearAliveOfDeadHost', () => {
    const ID = 'system.adapter.mqtt.0' as const;

    /**
     * Fake databases and logger for one host "b" of an installation with the hosts "a" and "b"
     *
     * @param data the states (by id) and objects (by id) to start with
     * @param data.states the states by id
     * @param data.objects the objects by id
     * @param fence `system.fence` of iobroker.json
     */
    function setup(
        data: { states: Record<string, Partial<ioBroker.State>>; objects?: Record<string, { type: string }> },
        fence?: boolean,
    ): {
        options: Parameters<typeof clearAliveOfDeadHost>[0];
        deleted: string[];
        log: { level: string; msg: string }[];
    } {
        const states = { ...data.states };
        const objects = { 'system.host.a': { type: 'host' }, 'system.host.b': { type: 'host' }, ...data.objects };
        const deleted: string[] = [];
        const log: { level: string; msg: string }[] = [];
        const options = {
            states: {
                getStates: (ids: string[]) => Promise.resolve(ids.map(id => states[id] ?? null)),
                delState: (id: string) => {
                    deleted.push(id);
                    delete states[id];
                    return Promise.resolve();
                },
            },
            objects: { getObject: (id: string) => Promise.resolve((objects as Record<string, unknown>)[id] ?? null) },
            config: { system: { fence } },
            logger: {
                info: (msg: string) => log.push({ level: 'info', msg }),
                warn: (msg: string) => log.push({ level: 'warn', msg }),
            },
            hostLogPrefix: 'host.b',
            hostObjectPrefix: 'system.host.b',
        } as unknown as Parameters<typeof clearAliveOfDeadHost>[0];
        return { options, deleted, log };
    }

    const aliveTrue = { [`${ID}.alive`]: { val: true, ack: true } };

    it('clears the alive of a copy started by another host whose alive expired', async () => {
        const { options, deleted, log } = setup({
            states: { ...aliveTrue, [`${ID}.sigKill`]: { val: 123, ack: true, from: 'system.host.a' } },
        });
        await clearAliveOfDeadHost(options, ID);
        assert.deepEqual(deleted, [`${ID}.alive`]);
        assert.deepEqual(log, [{ level: 'info', msg: `host.b alive of ${ID} from dead host a cleared before start` }]);
    });

    it('also clears it for a copy started in compact mode', async () => {
        // in compact mode the controller writes 0 (start) or -1 (stop) instead of the pid, from the host as well
        const { options, deleted } = setup({
            states: { ...aliveTrue, [`${ID}.sigKill`]: { val: 0, ack: false, from: 'system.host.a' } },
        });
        await clearAliveOfDeadHost(options, ID);
        assert.deepEqual(deleted, [`${ID}.alive`]);
    });

    it('keeps the alive of a copy started by another host that is alive', async () => {
        const { options, deleted, log } = setup({
            states: {
                ...aliveTrue,
                [`${ID}.sigKill`]: { val: 123, ack: true, from: 'system.host.a' },
                'system.host.a.alive': { val: true, ack: true },
            },
        });
        await clearAliveOfDeadHost(options, ID);
        assert.deepEqual(deleted, []);
        assert.deepEqual(log, []);
    });

    it('keeps the alive in every case that is not clear', async () => {
        const cases: { states: Record<string, Partial<ioBroker.State>>; objects?: Record<string, { type: string }> }[] =
            [
                // alive is not true
                {
                    states: {
                        [`${ID}.alive`]: { val: false, ack: true },
                        [`${ID}.sigKill`]: { val: 1, from: 'system.host.a' },
                    },
                },
                // no sigKill, or no sender
                { states: { ...aliveTrue } },
                { states: { ...aliveTrue, [`${ID}.sigKill`]: { val: 1 } } },
                // started by this host
                { states: { ...aliveTrue, [`${ID}.sigKill`]: { val: 1, from: 'system.host.b' } } },
                // the sender is no host, e.g. the test harness, or its host object is gone
                { states: { ...aliveTrue, [`${ID}.sigKill`]: { val: 1, from: 'system.host.testing' } } },
                { states: { ...aliveTrue, [`${ID}.sigKill`]: { val: 1, from: 'system.adapter.admin.0' } } },
                {
                    states: { ...aliveTrue, [`${ID}.sigKill`]: { val: 1, from: 'system.host.a' } },
                    objects: { 'system.host.a': { type: 'state' } },
                },
            ];
        for (const data of cases) {
            const { options, deleted } = setup(data);
            await clearAliveOfDeadHost(options, ID);
            assert.deepEqual(deleted, [], JSON.stringify(data));
        }
    });

    it('does nothing with system.fence = false', async () => {
        const { options, deleted } = setup(
            { states: { ...aliveTrue, [`${ID}.sigKill`]: { val: 123, ack: true, from: 'system.host.a' } } },
            false,
        );
        await clearAliveOfDeadHost(options, ID);
        assert.deepEqual(deleted, []);
    });

    it('keeps the alive and warns if a read fails', async () => {
        const { options, deleted, log } = setup({
            states: { ...aliveTrue, [`${ID}.sigKill`]: { val: 123, ack: true, from: 'system.host.a' } },
        });
        options.objects.getObject = () => Promise.reject(new Error('DB closed'));
        await clearAliveOfDeadHost(options, ID);
        assert.deepEqual(deleted, []);
        assert.equal(log.length, 1);
        assert.equal(log[0].level, 'warn');
    });
});
