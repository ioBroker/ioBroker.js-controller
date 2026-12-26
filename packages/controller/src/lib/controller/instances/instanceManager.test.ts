import assert from 'node:assert/strict';
import sinon from 'sinon';
import fs from 'fs-extra';
import { tools } from '@iobroker/js-controller-common';
import { InstanceManager } from '@/lib/controller/instances/instanceManager.js';
import type { InstanceManagerOptions } from '@/lib/controller/instances/instanceManager.js';
import {
    silentLogger,
    testConfig,
    testIdentity,
    testState,
    testStatistics,
} from '@/lib/controller/testing.test-utils.js';
import type { IoPackageFile } from '@iobroker/plugin-base';

/**
 * Build an instance object as it is stored in the objects database
 *
 * @param over Parts of the instance object this test cares about
 */
function instanceObject(over: Record<string, any> = {}): ioBroker.InstanceObject {
    const { common, native, ...rest } = over;

    return {
        _id: 'system.adapter.hm-rpc.0',
        type: 'instance',
        common: { name: 'hm-rpc', host: 'testhost', enabled: true, mode: 'daemon', ...common },
        native: { ...native },
        instanceObjects: [],
        objects: [],
        ...rest,
    };
}

/**
 * Create a manager together with the options it runs on
 *
 * @param over The parts this test wants to control
 */
function createManager(over: Partial<InstanceManagerOptions> = {}): {
    manager: InstanceManager;
    options: InstanceManagerOptions;
} {
    const options: InstanceManagerOptions = {
        objects: {} as any,
        states: {} as any,
        config: testConfig(),
        ioPackage: { common: { name: 'js-controller', version: '7.0.0' } } as IoPackageFile,
        isDaemon: false,
        isCompactGroupController: false,
        compactGroup: null,
        notificationHandler: {} as any,
        blocklistManager: {} as any,
        messages: {} as any,
        statistics: testStatistics(),
        state: testState(),
        logWriteErrors: () => {},
        uploadAdapter: async () => {},
        requestRebuild: () => {},
        ...testIdentity(),
        ...over,
    };

    return { manager: new InstanceManager(options), options };
}

describe('InstanceManager.checkAndAddInstance', () => {
    it('ignores an instance which belongs to another host', async () => {
        const { manager } = createManager();

        const added = await manager.checkAndAddInstance(instanceObject({ common: { host: 'otherhost' } }));

        assert.equal(added, false);
        assert.deepEqual(Object.keys(manager.procs), []);
    });

    it('reassigns an instance from one of our IP addresses to our host name', async function () {
        const ip = tools.findIPs()[0];
        if (!ip) {
            this.skip();
        }
        const setObject = sinon.stub().resolves();
        const info = sinon.stub();
        const { manager } = createManager({ objects: { setObject } as any, logger: silentLogger({ info }) });
        const instance = instanceObject({ common: { host: ip } });

        const added = await manager.checkAndAddInstance(instance);

        assert.equal(added, true);
        assert.equal(instance.common.host, 'testhost');
        assert.equal(setObject.calledOnce, true);
        assert.equal(setObject.firstCall.args[0], 'system.adapter.hm-rpc.0');
        assert.equal(setObject.firstCall.args[1].common.host, 'testhost');
        assert.ok(
            info.args.some(args =>
                String(args[0]).includes(`Reassign instance system.adapter.hm-rpc.0 from IP ${ip} to host testhost`),
            ),
        );
    });

    it('ignores an instance assigned to an IP address which is not ours and leaves it unchanged', async () => {
        const setObject = sinon.stub().resolves();
        const { manager } = createManager({ objects: { setObject } as any });
        const instance = instanceObject({ common: { host: '203.0.113.7' } });

        const added = await manager.checkAndAddInstance(instance);

        assert.equal(added, false);
        assert.equal(instance.common.host, '203.0.113.7');
        assert.equal(setObject.called, false);
        assert.deepEqual(Object.keys(manager.procs), []);
    });

    it('ignores an instance which has been marked as deleted', async () => {
        const { manager } = createManager();

        const added = await manager.checkAndAddInstance(instanceObject({ deleted: true }));

        assert.equal(added, false);
        assert.deepEqual(Object.keys(manager.procs), []);
    });

    it('claims an instance without a host and writes the host name back', async () => {
        const setObject = sinon.stub().resolves();
        const { manager } = createManager({ objects: { setObject } as any });
        const instance = instanceObject({ common: { host: '' } });

        const added = await manager.checkAndAddInstance(instance);

        assert.equal(added, true);
        assert.equal(instance.common.host, 'testhost');
        assert.equal(setObject.calledOnce, true);
        assert.equal(setObject.firstCall.args[0], 'system.adapter.hm-rpc.0');
    });

    it('still claims the instance when the host name could not be written', async () => {
        const setObject = sinon.stub().rejects(new Error('db down'));
        const error = sinon.stub();
        const logger = silentLogger({ error });
        const { manager } = createManager({ objects: { setObject } as any, logger });

        const added = await manager.checkAndAddInstance(instanceObject({ common: { host: '' } }));

        assert.equal(added, true);
        assert.equal(error.calledOnce, true);
        assert.match(error.firstCall.args[0], /Cannot update hostname/);
    });

    it('stores a copy of the instance config, not the object itself', async () => {
        const { manager } = createManager();
        const instance = instanceObject();

        await manager.checkAndAddInstance(instance);

        const stored = manager.procs['system.adapter.hm-rpc.0'].config;
        assert.deepEqual(stored, instance);
        assert.notEqual(stored, instance);
    });

    it('keeps an already known config when the instance is checked again', async () => {
        const { manager } = createManager();

        await manager.checkAndAddInstance(instanceObject({ common: { loglevel: 'debug' } }));
        const firstConfig = manager.procs['system.adapter.hm-rpc.0'].config;

        await manager.checkAndAddInstance(instanceObject({ common: { loglevel: 'info' } }));

        assert.equal(manager.procs['system.adapter.hm-rpc.0'].config, firstConfig);
        assert.equal(firstConfig.common.loglevel, 'debug');
    });
});

describe('InstanceManager.checkAndAddInstance in compact mode', () => {
    /** iobroker.json with compact mode switched on */
    const compactConfig = {
        system: { compact: true, statisticsInterval: 15_000, checkDiskInterval: 0 },
        objects: { type: 'jsonl' },
        states: { type: 'jsonl' },
        log: { level: 'info', transport: {} },
    } as unknown as ioBroker.IoBrokerJson;

    it('applies the compact defaults of an instance which supports it', async () => {
        const { manager } = createManager({ config: compactConfig });
        const instance = instanceObject({ common: { compact: true } });

        await manager.checkAndAddInstance(instance);

        assert.equal(instance.common.runAsCompactMode, false);
        assert.equal(instance.common.compactGroup, 1);
    });

    it('registers the compact group of an instance which runs in compact mode', async () => {
        const { manager } = createManager({ config: compactConfig });

        await manager.checkAndAddInstance(
            instanceObject({ common: { compact: true, runAsCompactMode: true, compactGroup: 2 } }),
        );

        assert.deepEqual(manager.compactProcs[2].instances, []);
    });

    it('a compact group controller ignores instances of another group', async () => {
        const { manager } = createManager({
            config: compactConfig,
            isCompactGroupController: true,
            compactGroup: 1,
        });

        const added = await manager.checkAndAddInstance(
            instanceObject({ common: { compact: true, runAsCompactMode: true, compactGroup: 2 } }),
        );

        assert.equal(added, false);
    });

    it('a compact group controller takes the instances of its own group', async () => {
        const { manager } = createManager({
            config: compactConfig,
            isCompactGroupController: true,
            compactGroup: 2,
        });

        const added = await manager.checkAndAddInstance(
            instanceObject({ common: { compact: true, runAsCompactMode: true, compactGroup: 2 } }),
        );

        assert.equal(added, true);
    });

    it('a compact group controller ignores instances which do not run in compact mode', async () => {
        const { manager } = createManager({
            config: compactConfig,
            isCompactGroupController: true,
            compactGroup: 1,
        });

        const added = await manager.checkAndAddInstance(
            instanceObject({ common: { compact: true, runAsCompactMode: false, compactGroup: 1 } }),
        );

        assert.equal(added, false);
    });
});

describe('InstanceManager.setInstanceOfflineStates', () => {
    it('resets alive and connected and counts both writes', async () => {
        const setState = sinon.stub().resolves();
        const getState = sinon.stub().resolves(null);
        const { manager, options } = createManager({
            objects: { objectExists: sinon.stub().resolves(true) } as any,
            states: { setState, getState } as any,
        });

        await manager.setInstanceOfflineStates('system.adapter.hm-rpc.0');

        assert.equal(setState.callCount, 2);
        assert.equal(setState.firstCall.args[0], 'system.adapter.hm-rpc.0.alive');
        assert.equal(setState.secondCall.args[0], 'system.adapter.hm-rpc.0.connected');
        assert.equal(options.statistics.outputCount, 2);
    });

    it('also resets the connection state of the adapter when it was connected', async () => {
        const setState = sinon.stub().resolves();
        const getState = sinon.stub().resolves({ val: true });
        const { manager, options } = createManager({
            objects: { objectExists: sinon.stub().resolves(true) } as any,
            states: { setState, getState } as any,
        });

        await manager.setInstanceOfflineStates('system.adapter.hm-rpc.0');

        assert.equal(getState.firstCall.args[0], 'hm-rpc.0.info.connection');
        assert.equal(setState.callCount, 3);
        assert.equal(setState.thirdCall.args[0], 'hm-rpc.0.info.connection');
        assert.equal(options.statistics.outputCount, 3);
    });

    it('deletes the states without object of a deleted instance and writes nothing', async () => {
        const setState = sinon.stub().resolves();
        const delState = sinon.stub().resolves();
        const keys: Record<string, string[]> = {
            'system.adapter.hm-rpc.0.*': ['system.adapter.hm-rpc.0.alive', 'system.adapter.hm-rpc.0.sigKill'],
            'hm-rpc.0.*': ['hm-rpc.0.info.connection', 'hm-rpc.0.recreated'],
        };
        // the instance with the same number was created again, with an object for one of its states
        const existing = ['hm-rpc.0.recreated'];
        const { manager } = createManager({
            objects: { objectExists: (id: string) => Promise.resolve(existing.includes(id)) } as any,
            states: { setState, delState, getKeys: (pattern: string) => Promise.resolve(keys[pattern]) } as any,
        });

        await manager.setInstanceOfflineStates('system.adapter.hm-rpc.0');

        assert.deepEqual(
            delState.args.map(args => args[0]),
            ['system.adapter.hm-rpc.0.alive', 'system.adapter.hm-rpc.0.sigKill', 'hm-rpc.0.info.connection'],
        );
        assert.equal(setState.called, false);
    });

    it('finds a deleted instance even if the object change handler has removed its entry already', async () => {
        const delState = sinon.stub().resolves();
        const { manager } = createManager({
            objects: { objectExists: sinon.stub().resolves(false) } as any,
            states: {
                delState,
                getKeys: (pattern: string) => Promise.resolve(pattern.startsWith('system.') ? [`${pattern}x`] : []),
            } as any,
        });
        assert.equal(manager.procs['system.adapter.hm-rpc.0'], undefined);

        await manager.setInstanceOfflineStates('system.adapter.hm-rpc.0');

        assert.equal(delState.callCount, 1);
    });

    it('writes nothing for an instance which was stopped because it moved to another host', async () => {
        const setState = sinon.stub().resolves();
        const { manager } = createManager({
            objects: { objectExists: sinon.stub().resolves(true) } as any,
            states: { setState, getState: sinon.stub().resolves({ val: true }) } as any,
        });
        manager.procs['system.adapter.hm-rpc.0'] = {
            config: instanceObject({ common: { stopTimeout: 1 } }),
            process: { pid: 4711, kill: sinon.stub() },
        } as any;

        await manager.stopInstance('system.adapter.hm-rpc.0', false, { movedAway: true });
        await manager.setInstanceOfflineStates('system.adapter.hm-rpc.0');

        assert.equal(setState.called, false);
    });

    it('takes an instance for existing if the objects database cannot tell, and deletes nothing', async () => {
        const setState = sinon.stub().resolves();
        const delState = sinon.stub().resolves();
        const { manager } = createManager({
            objects: { objectExists: sinon.stub().rejects(new Error('DB closed')) } as any,
            states: { setState, delState, getState: sinon.stub().resolves(null) } as any,
        });

        await manager.setInstanceOfflineStates('system.adapter.hm-rpc.0');

        assert.equal(setState.firstCall.args[0], 'system.adapter.hm-rpc.0.alive');
        assert.equal(delState.called, false);
    });

    it('does not ask the objects database while stopping, but still resets alive and connected', async () => {
        const objectExists = sinon.stub().rejects(new Error('Connection is closed.'));
        const setState = sinon.stub().resolves();
        const { manager } = createManager({
            objects: { objectExists } as any,
            states: { setState, getState: sinon.stub().resolves(null) } as any,
            state: testState({ stopping: true }),
        });

        await manager.setInstanceOfflineStates('system.adapter.hm-rpc.0');

        assert.equal(objectExists.called, false);
        assert.equal(setState.callCount, 2);
        assert.equal(setState.firstCall.args[0], 'system.adapter.hm-rpc.0.alive');
        assert.equal(setState.firstCall.args[1].val, false);
        assert.equal(setState.secondCall.args[0], 'system.adapter.hm-rpc.0.connected');
        assert.equal(setState.secondCall.args[1].val, false);
    });
});

describe('InstanceManager.cleanAutoSubscribes', () => {
    it('does not read the instances while stopping', async () => {
        const getObjectViewAsync = sinon.stub().resolves({ rows: [] });
        const { manager } = createManager({
            objects: { getObjectViewAsync } as any,
            state: testState({ stopping: true }),
        });

        await manager.cleanAutoSubscribes('system.adapter.hm-rpc.0');

        assert.equal(getObjectViewAsync.called, false);
    });
});

describe('InstanceManager.stopInstance', () => {
    /**
     * Register a running daemon with the given config
     *
     * @param manager the manager to register it with
     * @param common parts of `common` this test cares about
     */
    function addRunning(manager: InstanceManager, common: Record<string, any>): { kill: sinon.SinonStub } {
        const child = { pid: 4711, kill: sinon.stub() };
        manager.procs['system.adapter.hm-rpc.0'] = {
            config: instanceObject({ common: { stopTimeout: 1, ...common } }),
            process: child,
        } as any;
        return child;
    }

    it('stops an instance of this host via sigKill', async () => {
        const setState = sinon.stub().resolves();
        const { manager } = createManager({ states: { setState } as any });
        addRunning(manager, {});

        await manager.stopInstance('system.adapter.hm-rpc.0', false);

        assert.equal(setState.firstCall.args[0], 'system.adapter.hm-rpc.0.sigKill');
        assert.equal(setState.firstCall.args[1].val, -1);
    });

    it('stops a copy which moved to another host with SIGTERM and leaves sigKill alone', async () => {
        const setState = sinon.stub().resolves();
        const { manager } = createManager({ states: { setState } as any });
        const child = addRunning(manager, {});

        await manager.stopInstance('system.adapter.hm-rpc.0', false, { movedAway: true });

        assert.equal(setState.called, false);
        assert.equal(child.kill.firstCall.args[0], 'SIGTERM');
    });

    it('lets a second stop wait for the running one, and both resolve', async () => {
        const setState = sinon.stub().resolves();
        const { manager } = createManager({ states: { setState } as any });
        const child = addRunning(manager, {});

        await Promise.all([
            manager.stopInstance('system.adapter.hm-rpc.0', false),
            manager.stopInstance('system.adapter.hm-rpc.0', false),
        ]);

        assert.equal(setState.callCount, 1);
        assert.equal(child.kill.callCount, 1);
    });

    it('does not send stopInstance to a copy which moved to another host', async () => {
        const sendToAndWait = sinon.stub().resolves();
        const { manager } = createManager({
            states: { setState: sinon.stub().resolves() } as any,
            messages: { sendToAndWait } as any,
        });
        const child = addRunning(manager, { supportedMessages: { stopInstance: true } });

        await manager.stopInstance('system.adapter.hm-rpc.0', false, { movedAway: true });

        assert.equal(sendToAndWait.called, false);
        assert.equal(child.kill.firstCall.args[0], 'SIGTERM');
    });
});

describe('InstanceManager.stopInstances', () => {
    it('marks the controller as stopping', async () => {
        const { manager, options } = createManager();

        assert.equal(options.state.isStopping, null);
        await manager.stopInstances(false, 10_000);

        assert.equal(typeof options.state.isStopping, 'number');
    });

    it('keeps the timestamp of the first stop request', async () => {
        const { manager, options } = createManager();

        await manager.stopInstances(false, 10_000);
        const first = options.state.isStopping;
        await manager.stopInstances(false, 10_000);

        assert.equal(options.state.isStopping, first);
    });

    it('reports a forced shutdown when the stop timeout has already passed', async () => {
        const { manager } = createManager();

        assert.equal(await manager.stopInstances(false, 0), true);
    });

    it('considers everything stopped after a forced stop', async () => {
        const { manager } = createManager();
        manager.allInstancesStopped = false;

        assert.equal(await manager.stopInstances(true, 10_000), false);
        assert.equal(manager.allInstancesStopped, true);
    });

    it('kills the compact group controllers on a forced stop', async () => {
        const kill = sinon.stub();
        const { manager } = createManager();
        manager.compactProcs['1'] = { instances: [], process: { kill } as any } as any;

        await manager.stopInstances(true, 10_000);

        assert.equal(kill.calledOnce, true);
    });
});

describe('InstanceManager.storePids', () => {
    it('writes the pid file once, delayed', () => {
        const clock = sinon.useFakeTimers();
        const writeFileSync = sinon.stub(fs, 'writeFileSync');
        try {
            const { manager } = createManager();

            manager.storePids();
            manager.storePids(); // a second request while one is pending is ignored
            assert.equal(writeFileSync.called, false);

            clock.tick(1_000);

            assert.equal(writeFileSync.calledOnce, true);
            assert.deepEqual(JSON.parse(writeFileSync.firstCall.args[1] as string), [process.pid]);
        } finally {
            writeFileSync.restore();
            clock.restore();
        }
    });

    it('does not write the pid file after the timer has been cleared', () => {
        const clock = sinon.useFakeTimers();
        const writeFileSync = sinon.stub(fs, 'writeFileSync');
        try {
            const { manager } = createManager();

            manager.storePids();
            manager.clearStoreTimer();
            clock.tick(1_000);

            assert.equal(writeFileSync.called, false);
        } finally {
            writeFileSync.restore();
            clock.restore();
        }
    });
});

describe('InstanceManager.handleObjectChange', () => {
    it('ignores changes before the instances have been started', async () => {
        const { manager } = createManager({ state: testState({ started: false }) });

        await manager.handleObjectChange('system.adapter.hm-rpc.0', instanceObject());

        assert.deepEqual(Object.keys(manager.procs), []);
    });

    it('ignores ids which are not an instance', async () => {
        const { manager } = createManager();

        await manager.handleObjectChange('system.adapter.hm-rpc', instanceObject());
        await manager.handleObjectChange('system.host.testhost', instanceObject());

        assert.deepEqual(Object.keys(manager.procs), []);
    });

    it('takes over a newly created instance and schedules its start', async () => {
        const { manager } = createManager({
            notificationHandler: { clearNotifications: sinon.stub().resolves() } as any,
        });

        await manager.handleObjectChange('system.adapter.hm-rpc.0', instanceObject());

        const proc = manager.procs['system.adapter.hm-rpc.0'];
        assert.ok(proc, 'the instance should be known now');
        assert.ok(proc.restartTimer, 'the start of the instance should be scheduled');
        clearTimeout(proc.restartTimer);
    });

    it('drops a deleted instance and clears its notifications', async () => {
        const clearNotifications = sinon.stub().resolves();
        const { manager } = createManager({ notificationHandler: { clearNotifications } as any });

        await manager.handleObjectChange('system.adapter.hm-rpc.0', instanceObject());
        clearTimeout(manager.procs['system.adapter.hm-rpc.0'].restartTimer);

        await manager.handleObjectChange('system.adapter.hm-rpc.0', null);

        assert.equal(clearNotifications.calledOnce, true);
        assert.deepEqual(clearNotifications.firstCall.args, [null, null, 'system.adapter.hm-rpc.0']);
        assert.equal(manager.procs['system.adapter.hm-rpc.0'], undefined);
    });
});

describe('InstanceManager.recheckInstances', () => {
    /**
     * Create a manager with one running daemon and the given current object
     *
     * @param current what the objects database returns now, an Error to fail the read
     */
    function setup(current: ioBroker.InstanceObject | null | Error): {
        manager: InstanceManager;
        kill: sinon.SinonStub;
        getObject: sinon.SinonStub;
    } {
        const getObject = current instanceof Error ? sinon.stub().rejects(current) : sinon.stub().resolves(current);
        const { manager } = createManager({
            objects: { getObject } as any,
            states: { setState: sinon.stub().resolves() } as any,
            notificationHandler: { clearNotifications: sinon.stub().resolves() } as any,
        });
        const kill = sinon.stub();
        manager.procs['system.adapter.hm-rpc.0'] = {
            config: instanceObject({ common: { stopTimeout: 1 } }),
            process: { pid: 4711, kill },
        } as any;
        return { manager, kill, getObject };
    }

    it('stops an instance which was moved to another host meanwhile', async () => {
        const { manager, kill } = setup(instanceObject({ common: { host: 'otherhost', stopTimeout: 1 } }));

        await manager.recheckInstances('a reconnect');

        assert.equal(kill.firstCall.args[0], 'SIGTERM');
        assert.equal(manager.procs['system.adapter.hm-rpc.0'], undefined);
    });

    it('stops an instance which was disabled meanwhile', async () => {
        const { manager, kill } = setup(instanceObject({ common: { enabled: false, stopTimeout: 1 } }));

        await manager.recheckInstances('a reconnect');

        assert.equal(kill.called, true);
    });

    it('leaves an instance alone which is still assigned to this host', async () => {
        const { manager, kill } = setup(instanceObject({ common: { stopTimeout: 1 } }));

        await manager.recheckInstances('a reconnect');

        assert.equal(kill.called, false);
        assert.ok(manager.procs['system.adapter.hm-rpc.0']);
    });

    it('leaves an instance alone if its object cannot be read', async () => {
        const { manager, kill } = setup(new Error('DB closed'));

        await manager.recheckInstances('a reconnect');

        assert.equal(kill.called, false);
    });

    it('skips an instance which is already being stopped', async () => {
        const { manager, getObject } = setup(null);
        manager.procs['system.adapter.hm-rpc.0'].stopping = true;

        await manager.recheckInstances('a reconnect');

        assert.equal(getObject.called, false);
    });

    it('does not read instances which are not running', async () => {
        const { manager, getObject } = setup(null);
        delete manager.procs['system.adapter.hm-rpc.0'].process;

        await manager.recheckInstances('a reconnect');

        assert.equal(getObject.called, false);
    });

    it('cancels the pending restart of an instance which was moved to another host meanwhile', async () => {
        const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        try {
            const { manager } = setup(instanceObject({ common: { host: 'otherhost', stopTimeout: 1 } }));
            const proc = manager.procs['system.adapter.hm-rpc.0'];
            delete proc.process;
            const startInstance = sinon.stub(manager, 'startInstance').resolves();
            proc.restartTimer = setTimeout(() => manager.startInstance('system.adapter.hm-rpc.0'), 30_000);

            await manager.recheckInstances('a reconnect');
            await clock.tickAsync(30_000);

            assert.equal(manager.procs['system.adapter.hm-rpc.0'], undefined);
            assert.equal(startInstance.called, false);
        } finally {
            clock.restore();
        }
    });

    it('reads the instances of all hosts again for the web extensions', async () => {
        const other = instanceObject({ _id: 'system.adapter.frigate.0', common: { host: 'otherhost' } });
        const getObjectViewAsync = sinon.stub().resolves({ rows: [{ id: other._id, value: other }] });
        const { manager } = createManager({ objects: { getObjectViewAsync } as any });
        const setInstances = sinon.stub(manager.webExtensions, 'setInstances').resolves();

        await manager.recheckInstances('a reconnect');

        assert.equal(setInstances.calledOnce, true);
        assert.deepEqual(setInstances.firstCall.args[0], [other]);
    });

    it('keeps the known instances for the web extensions if they cannot be read', async () => {
        const getObjectViewAsync = sinon.stub().rejects(new Error('DB closed'));
        const { manager } = createManager({ objects: { getObjectViewAsync } as any });
        const setInstances = sinon.stub(manager.webExtensions, 'setInstances').resolves();

        await manager.recheckInstances('a reconnect');

        assert.equal(setInstances.called, false);
    });
});

describe('InstanceManager.scheduleStart', () => {
    const id = 'system.adapter.hm-rpc.0';
    let clock: sinon.SinonFakeTimers;

    beforeEach(() => {
        clock = sinon.useFakeTimers();
    });

    afterEach(() => {
        clock.restore();
    });

    /** A manager with one enabled instance whose start fails */
    function managerWithFailingStart(): {
        manager: InstanceManager;
        start: sinon.SinonStub;
        addMessage: sinon.SinonStub;
        error: sinon.SinonStub;
    } {
        const addMessage = sinon.stub().resolves();
        const error = sinon.stub();
        const { manager } = createManager({
            notificationHandler: { addMessage } as any,
            ...testIdentity({ logger: silentLogger({ error }) }),
        });
        manager.procs[id] = { config: instanceObject() };
        const start = sinon
            .stub(manager, 'startInstance')
            .rejects(new Error('Could not determine controller directory'));

        return { manager, start, addMessage, error };
    }

    it('logs a failed start and tries it again in 30 s instead of rejecting', async () => {
        const { manager, start, error } = managerWithFailingStart();

        manager.scheduleStart(id, 1_000);
        await clock.tickAsync(1_000);

        assert.equal(start.callCount, 1);
        assert.match(error.firstCall.args[0], /Cannot start instance system\.adapter\.hm-rpc\.0: Could not determine/);
        assert.ok(manager.procs[id].restartTimer, 'the retry is the restartTimer of the instance');

        await clock.tickAsync(30_000);
        assert.equal(start.callCount, 2);
    });

    it('gives up after MAX_CRASHES failed starts with the restart loop notification', async () => {
        const { manager, start, addMessage } = managerWithFailingStart();

        manager.scheduleStart(id, 1_000);
        await clock.tickAsync(1_000 + 30_000 * 5);

        assert.equal(start.callCount, 3);
        assert.equal(addMessage.callCount, 1);
        assert.equal(addMessage.firstCall.args[0].category, 'restartLoop');
        assert.equal(manager.procs[id].crashCount, 0);
    });

    it('does not start an instance that was disabled meanwhile', async () => {
        const { manager, start } = managerWithFailingStart();

        manager.scheduleStart(id, 1_000);
        manager.procs[id].config.common.enabled = false;
        await clock.tickAsync(1_000);

        assert.equal(start.called, false);
    });

    it('does not start an instance that was deleted meanwhile', async () => {
        const { manager, start } = managerWithFailingStart();

        manager.scheduleStart(id, 1_000);
        delete manager.procs[id];
        await clock.tickAsync(1_000);

        assert.equal(start.called, false);
    });

    it('replaces a pending start of the same instance', async () => {
        const { manager, start } = managerWithFailingStart();
        start.resolves();

        manager.scheduleStart(id, 1_000);
        manager.scheduleStart(id, 5_000);
        await clock.tickAsync(5_000);

        assert.equal(start.callCount, 1);
    });
});

describe('InstanceManager.initInstances', () => {
    const ids = [0, 1, 2].map(number => `system.adapter.hm-rpc.${number}` as const);

    /**
     * Start three instances
     *
     * @param over The parts this test wants to control
     * @returns the delays of their starts
     */
    async function getDelays(over: Partial<InstanceManagerOptions>): Promise<number[]> {
        const { manager } = createManager(over);
        for (const id of ids) {
            assert.equal(await manager.checkAndAddInstance(instanceObject({ _id: id })), true);
        }
        const scheduleStart = sinon.stub(manager, 'scheduleStart');
        manager.initInstances();
        assert.deepEqual(
            scheduleStart.args.map(([id]) => id),
            ids,
        );
        return scheduleStart.args.map(([, delay]) => delay);
    }

    it('makes a pause after every start', async () => {
        assert.deepEqual(await getDelays({}), [0, 4_000, 8_000]);
    });

    it('is faster after a takeover, and does not wait for an instance that is already running', async () => {
        const standby = { has: (id: string) => id === ids[0], take: () => null, discard: () => {} };
        assert.deepEqual(await getDelays({ standby }), [0, 0, 500]);

        const redundancy = { instanceStartInterval: 50 } as ioBroker.IoBrokerJson['redundancy'];
        assert.deepEqual(await getDelays({ standby, config: { ...testConfig(), redundancy } }), [0, 0, 50]);
    });

    it('ignores an instance that is bound to the other host of the pair', async () => {
        const redundancy = { enabled: true, main: { address: '192.168.1.11', partner: '192.168.1.12' } };
        const { manager } = createManager({
            config: { ...testConfig(), redundancy: redundancy as ioBroker.IoBrokerJson['redundancy'] },
        });
        const add = (host: string): Promise<boolean> =>
            manager.checkAndAddInstance(instanceObject({ common: { redundancy: { mode: 'none', host } } }));
        assert.equal(await add('192.168.1.12'), false);
        assert.equal(await add('192.168.1.11'), true);
    });
});
