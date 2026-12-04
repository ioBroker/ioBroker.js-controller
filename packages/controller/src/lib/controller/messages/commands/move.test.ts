import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'fs-extra';
import sinon from 'sinon';
import { createMoveCommands, type MoveCommandsDeps } from '@/lib/controller/messages/commands/move.js';
import { UsedResourcesManager } from '@/lib/controller/instances/usedResourcesManager.js';
import { testIdentity } from '@/lib/controller/testing.test-utils.js';

/**
 * An instance of host "old"
 *
 * @param common what this test wants in `common`
 * @param native the configuration
 */
function instanceObject(
    common: Partial<ioBroker.InstanceCommon> = {},
    native: Record<string, unknown> = {},
): ioBroker.InstanceObject {
    return {
        _id: 'system.adapter.mqtt.0',
        type: 'instance',
        common: { name: 'mqtt', host: 'old', enabled: true, mode: 'daemon', version: '6.1.2', ...common },
        native,
    } as unknown as ioBroker.InstanceObject;
}

interface Setup {
    move: (message: Record<string, unknown>, from?: string) => Promise<Record<string, any>>;
    setObject: sinon.SinonStub;
    record: sinon.SinonStub;
    usedResources: UsedResourcesManager;
}

/**
 * The command on host "testhost", with the instance object and the states of the hosts as given
 *
 * @param obj the instance object in the database
 * @param options what else this test wants
 * @param options.states the states, by id
 * @param options.adapterDir the directory the adapter is installed in here
 * @param options.oldHostFiles the answer of the old host to `readDiskDir`
 */
function setup(
    obj: ioBroker.InstanceObject | null,
    options: { states?: Record<string, ioBroker.State>; adapterDir?: string; oldHostFiles?: unknown[] } = {},
): Setup {
    const states = options.states ?? {};
    const setObject = sinon.stub().resolves();
    const record = sinon.stub();
    const sendTo = sinon.stub();
    const usedResources = new UsedResourcesManager({} as any);

    const deps: MoveCommandsDeps = {
        objects: {
            getObject: () => Promise.resolve(obj && structuredClone(obj)),
            getObjectViewAsync: () => Promise.resolve({ rows: [] }),
            setObject,
        } as any,
        states: {
            getState: (id: string) => Promise.resolve(states[id] ?? null),
            getKeys: (pattern: string) =>
                Promise.resolve(Object.keys(states).filter(id => id.startsWith(pattern.slice(0, -1)))),
            getStates: (ids: string[]) => Promise.resolve(ids.map(id => states[id] ?? null)),
        } as any,
        messages: {
            sendTo,
            sendToAndWait: () => Promise.resolve({ entries: options.oldHostFiles ?? [] }),
        },
        usedResources,
        auditLog: { record },
        controllerVersion: '8.0.0',
        getAdapterDir: () => options.adapterDir ?? null,
        ...testIdentity(),
    };
    const commands = createMoveCommands(deps);

    return {
        move: async (message, from = 'system.host.cli-host_cli_1') => {
            await commands.moveInstance({ command: 'moveInstance', message, from, callback: { id: 1 } as any });
            sinon.assert.calledOnce(sendTo);
            return sendTo.firstCall.args[2];
        },
        setObject,
        record,
        usedResources,
    };
}

const OLD_HOST_ALIVE = { 'system.host.old.alive': { val: true } as ioBroker.State };

describe('lib/controller/messages/commands/move: moveInstance', () => {
    let tmpDir: string;

    beforeEach(async () => {
        tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'move-'));
    });

    afterEach(async () => {
        await fs.remove(tmpDir);
    });

    /**
     * Install the adapter in the temporary directory
     *
     * @param ioPackageCommon `common` of its io-package.json
     * @param packageJson its package.json
     */
    async function install(ioPackageCommon: Record<string, unknown>, packageJson: object = {}): Promise<string> {
        await fs.writeJSON(path.join(tmpDir, 'io-package.json'), { common: ioPackageCommon });
        await fs.writeJSON(path.join(tmpDir, 'package.json'), packageJson);
        return tmpDir;
    }

    it('moves the instance as the CLI names itself and logs it with the host it left', async () => {
        const { move, setObject, record } = setup(instanceObject(), { states: OLD_HOST_ALIVE });

        const answer = await move({ instance: 'mqtt.0', from: 'system.host.cli-host.cli', user: 'system.user.admin' });

        assert.deepEqual(answer, { result: 'ok', fromHost: 'old' });
        sinon.assert.calledOnce(setObject);
        const [id, written] = setObject.firstCall.args;
        assert.equal(id, 'system.adapter.mqtt.0');
        assert.equal(written.common.host, 'testhost');
        assert.equal(written.from, 'system.host.cli-host.cli');
        assert.equal(written.user, 'system.user.admin');

        sinon.assert.calledOnce(record);
        assert.deepEqual(record.firstCall.args[0], {
            event: 'instanceMoved',
            adapter: 'mqtt',
            instance: 'mqtt.0',
            version: '6.1.2',
            fromHost: 'old',
            toHost: 'testhost',
        });
    });

    it('writes a sending instance, or a part of it, as the author - not another instance', async () => {
        const { move, setObject } = setup(instanceObject(), { states: OLD_HOST_ALIVE });
        await move(
            { instance: 'mqtt.0', from: 'system.adapter.web.0.mcp', user: 'system.user.admin' },
            'system.adapter.web.0',
        );
        assert.equal(setObject.firstCall.args[1].from, 'system.adapter.web.0.mcp');

        const other = setup(instanceObject(), { states: OLD_HOST_ALIVE });
        await other.move({ instance: 'mqtt.0', from: 'system.adapter.admin.0' }, 'system.adapter.web.0');
        assert.equal(other.setObject.firstCall.args[1].from, 'system.adapter.web.0');
    });

    it('refuses an invalid, unknown or already local instance', async () => {
        assert.match((await setup(instanceObject()).move({ instance: 'mqtt' })).error, /invalid instance/);
        assert.match((await setup(null).move({ instance: 'mqtt.0' })).error, /does not exist/);
        const here = setup(instanceObject({ host: 'testhost' }));
        assert.match((await here.move({ instance: 'mqtt.0' })).error, /already on host "testhost"/);
        sinon.assert.notCalled(here.setObject);
    });

    it('refuses another installed version with the command that fixes it, and moves with force', async () => {
        const adapterDir = await install({ name: 'mqtt', version: '6.0.0' });

        const refused = setup(instanceObject(), { adapterDir, states: OLD_HOST_ALIVE });
        const answer = await refused.move({ instance: 'mqtt.0' });
        assert.equal(answer.installedVersion, '6.0.0');
        assert.match(answer.error, /iobroker upgrade mqtt@6\.1\.2" on "testhost"/);
        sinon.assert.notCalled(refused.setObject);

        const forced = setup(instanceObject(), { adapterDir, states: OLD_HOST_ALIVE });
        const forcedAnswer = await forced.move({ instance: 'mqtt.0', force: true });
        assert.equal(forcedAnswer.result, 'ok');
        assert.equal(forcedAnswer.overridden.length, 1);
        assert.match(forcedAnswer.overridden[0], /version 6\.0\.0, the instance has 6\.1\.2/);
        assert.deepEqual(forced.record.firstCall.args[0].overridden, forcedAnswer.overridden);
    });

    it('moves when the same version is installed', async () => {
        const adapterDir = await install({ name: 'mqtt', version: '6.1.2' });
        const { move } = setup(instanceObject(), { adapterDir, states: OLD_HOST_ALIVE });
        assert.equal((await move({ instance: 'mqtt.0' })).result, 'ok');
    });

    it('refuses an adapter that cannot run here, also with force', async () => {
        const adapterDir = await install({ name: 'mqtt', version: '6.1.2' }, { engines: { node: '>=999' } });
        const engine = setup(instanceObject(), { adapterDir });
        assert.match((await engine.move({ instance: 'mqtt.0', force: true })).error, /nodejs version/);
        sinon.assert.notCalled(engine.setObject);

        // not installed: the operating system of the instance is all that is known
        const otherOs = process.platform === 'win32' ? 'linux' : 'win32';
        const osSetup = setup(instanceObject({ os: otherOs } as any));
        assert.match((await osSetup.move({ instance: 'mqtt.0', force: true })).error, /does not support current os/);

        const controller = setup(instanceObject({ dependencies: [{ 'js-controller': '>=9.0.0' }] }));
        assert.match(
            (await controller.move({ instance: 'mqtt.0', force: true })).error,
            /Invalid version of "js-controller"/,
        );
    });

    it('refuses a port that an instance of this host holds, and moves with force', async () => {
        const obj = instanceObject({}, { port: 1883, bind: '0.0.0.0' });
        const refused = setup(obj, { states: OLD_HOST_ALIVE });
        refused.usedResources.registry.register('tcpPort', { port: 1883, bind: '0.0.0.0' }, 'mosquitto.0');

        const answer = await refused.move({ instance: 'mqtt.0' });
        assert.match(answer.error, /"mosquitto\.0" holds tcpPort/);
        assert.equal(answer.conflicts[0].instance, 'mosquitto.0');
        sinon.assert.notCalled(refused.setObject);

        const forced = setup(obj, { states: OLD_HOST_ALIVE });
        forced.usedResources.registry.register('tcpPort', { port: 1883 }, 'mosquitto.0');
        const forcedAnswer = await forced.move({ instance: 'mqtt.0', force: true });
        assert.equal(forcedAnswer.result, 'ok');
        assert.match(forcedAnswer.overridden[0], /"mosquitto\.0" holds tcpPort/);
    });

    it('does not take native.port without native.bind as a port the instance occupies', async () => {
        // the port of the device the adapter connects to, which does not collide with a server on this host
        const { usedResources, move, setObject } = setup(instanceObject({}, { port: 1883, host: '192.168.1.10' }), {
            states: OLD_HOST_ALIVE,
        });
        usedResources.registry.register('tcpPort', { port: 1883, bind: '0.0.0.0' }, 'mosquitto.0');

        assert.deepEqual(await move({ instance: 'mqtt.0' }), { result: 'ok', fromHost: 'old' });
        sinon.assert.calledOnce(setObject);
    });

    it('checks what an adapter-managed instance registered on the host it leaves', async () => {
        const serial = {
            type: 'serialPort',
            data: { port: '/dev/ttyUSB0', device: '/dev/ttyUSB0' },
            instance: 'zigbee.0',
            ts: 1,
            isBlocked: true,
        };
        const states = {
            ...OLD_HOST_ALIVE,
            'system.host.old.usedResources.serialPort': {
                val: JSON.stringify([serial, { ...serial, data: { port: '/dev/ttyACM0' }, instance: 'other.0' }]),
            } as ioBroker.State,
        };
        const obj = {
            ...instanceObject({ name: 'zigbee', declareUsedResources: true }),
            _id: 'system.adapter.zigbee.0',
        } as ioBroker.InstanceObject;

        const { move, usedResources } = setup(obj, { states });
        usedResources.registry.register('serialPort', { port: '/dev/ttyACM0', device: '/dev/ttyACM0' }, 'free.0');
        usedResources.registry.register(
            'serialPort',
            { port: '/dev/serial/by-id/x', device: '/dev/ttyUSB0' },
            'zwave.0',
        );

        const answer = await move({ instance: 'zigbee.0' });
        assert.deepEqual(
            answer.conflicts.map((entry: ioBroker.RegisteredResource) => entry.instance),
            ['zwave.0'],
        );
    });

    it('warns about local files the instance leaves behind', async () => {
        const offline = setup(instanceObject());
        assert.match((await offline.move({ instance: 'mqtt.0' })).warnings[0], /"old" is not running/);

        const withFiles = setup(instanceObject(), { states: OLD_HOST_ALIVE, oldHostFiles: [{ name: 'db.sqlite' }] });
        assert.match((await withFiles.move({ instance: 'mqtt.0' })).warnings[0], /keeps local files of "mqtt\.0"/);
    });
});
