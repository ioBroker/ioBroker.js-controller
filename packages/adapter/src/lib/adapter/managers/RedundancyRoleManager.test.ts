import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import {
    REDUNDANCY_HOST_READY_MESSAGE,
    REDUNDANCY_ROLE_ENV,
    REDUNDANCY_ROLE_MESSAGE,
} from '@iobroker/js-controller-common-db/constants';
import { RedundancyRoleManager } from './RedundancyRoleManager.js';

const redundancy = {
    enabled: true,
    sharedAddress: '192.168.1.10/24',
    main: { address: '192.168.1.11', partner: '192.168.1.12' },
} as ioBroker.IoBrokerJson['redundancy'];

describe('RedundancyRoleManager', () => {
    let dir: string;
    let leaseFile: string;
    let events: string[];

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iobroker-role-'));
        leaseFile = path.join(dir, 'lease');
        events = [];
    });

    afterEach(() => {
        delete process.env[REDUNDANCY_ROLE_ENV];
        process.removeAllListeners('message');
        process.removeAllListeners('disconnect');
        fs.rmSync(dir, { recursive: true, force: true });
    });

    function create(config: Pick<ioBroker.IoBrokerJson, 'redundancy'>, isCompact = false): RedundancyRoleManager {
        return new RedundancyRoleManager({
            config,
            isCompact,
            leaseFile,
            onIgnored: (method, id) => events.push(`${method} ${id as string}`),
            onChange: role => events.push(role),
            onOrphaned: () => events.push('orphaned'),
        });
    }

    /**
     * Do what the agent does
     *
     * @param time how long this host is the master, in ms
     */
    function writeLease(time: number): void {
        const data = Buffer.alloc(8);
        data.writeBigInt64LE(process.hrtime.bigint() + BigInt(time) * 1_000_000n);
        fs.writeFileSync(leaseFile, data);
    }

    it('is always active on a single host', () => {
        const manager = create({});
        assert.deepEqual([manager.role, manager.active, manager.sharedAddress], ['single', true, null]);
    });

    it('is only active on the master as long as the agent renews its lease', async () => {
        const manager = create({ redundancy });
        assert.deepEqual([manager.role, manager.active, manager.sharedAddress], ['master', false, '192.168.1.10']);

        writeLease(300);
        await wait(110);
        assert.equal(manager.active, true);
        await wait(300);
        assert.equal(manager.active, false, 'the agent hangs, or this host was hanging');
    });

    it('becomes active as soon as the controller says that this host is the master', () => {
        process.env[REDUNDANCY_ROLE_ENV] = 'slave';
        const manager = create({ redundancy });
        writeLease(1_000);
        assert.deepEqual([manager.role, manager.active], ['slave', false]);
        assert.equal(process.env[REDUNDANCY_ROLE_ENV], undefined);

        process.emit('message', { type: 'something else' }, undefined);
        process.emit('message', { type: REDUNDANCY_ROLE_MESSAGE, role: 'master' }, undefined);
        assert.deepEqual([manager.role, manager.active], ['master', true]);
        assert.deepEqual(events, ['master']);
        process.emit('disconnect');
        assert.deepEqual(events, ['master'], 'the agent ends the instances of a master');
    });

    it('lets the slave of the pair wait until its host is the master', async () => {
        await create({}).whenActive();
        await create({ redundancy }).whenActive();

        process.env[REDUNDANCY_ROLE_ENV] = 'slave';
        const manager = create({ redundancy });
        const waiting = [1, 2].map(i => manager.whenActive().then(() => events.push(`start ${i}`)));
        await wait(20);
        assert.deepEqual(events, []);
        process.emit('message', { type: REDUNDANCY_ROLE_MESSAGE, role: 'master' }, undefined);
        await Promise.all(waiting);
        assert.deepEqual(events, ['master', 'start 1', 'start 2']);
        await manager.whenActive();
    });

    it('waits for the plugins before the instance goes on', async () => {
        process.env[REDUNDANCY_ROLE_ENV] = 'slave';
        const manager = create({ redundancy });
        let finish = (): void => {};
        manager.runBeforeActive(() => {
            events.push('plugin');
            return new Promise(resolve => (finish = resolve));
        });
        void manager.whenActive().then(() => events.push('before'));
        await wait(0);
        assert.deepEqual(events, []);

        process.emit('message', { type: REDUNDANCY_ROLE_MESSAGE, role: 'master' }, undefined);
        // it was still loading its modules
        void manager.whenActive().then(() => events.push('after'));
        await wait(0);
        assert.deepEqual(events, ['master', 'plugin']);
        finish();
        await wait(0);
        assert.deepEqual(events.slice(2).sort(), ['after', 'before']);
    });

    it('knows when the host has taken the instance over', async () => {
        assert.equal(create({ redundancy }).hostReady, null);

        process.env[REDUNDANCY_ROLE_ENV] = 'slave';
        const manager = create({ redundancy });
        void manager.hostReady!.then(() => events.push('host is ready'));
        process.emit('message', { type: REDUNDANCY_ROLE_MESSAGE, role: 'master' }, undefined);
        await wait(20);
        assert.deepEqual(events, ['master']);
        process.emit('message', { type: REDUNDANCY_HOST_READY_MESSAGE }, undefined);
        await wait(0);
        assert.deepEqual(events, ['master', 'host is ready']);
        assert.equal(manager.hostReady, null);
    });

    it('tells if the controller of the slave has ended', () => {
        process.env[REDUNDANCY_ROLE_ENV] = 'slave';
        create({ redundancy });
        process.emit('disconnect');
        assert.deepEqual(events, ['orphaned']);
    });

    it('does not wait in the process of the controller, which only starts it on the master', () => {
        process.env[REDUNDANCY_ROLE_ENV] = 'slave';
        assert.equal(create({ redundancy }, true).role, 'master');
    });

    it('changes nothing on the slave', async () => {
        process.env[REDUNDANCY_ROLE_ENV] = 'slave';
        const manager = create({ redundancy });
        const written: string[] = [];
        const states = {
            setState: (id: string) => Promise.resolve(void written.push(id)),
            getState: () => Promise.resolve('value'),
        };
        const objects = { extendObject: (id: string) => Promise.resolve(void written.push(id)) };
        manager.guard(states, 'states');
        manager.guard(objects, 'objects');

        assert.equal(await (states.setState as any)('a', 1), 'a');
        assert.deepEqual(await (objects.extendObject as any)('b', { common: {} }), { id: 'b', value: { common: {} } });
        const args = await new Promise(resolve =>
            (states.setState as any)('c', 1, (...res: unknown[]) => resolve(res)),
        );
        assert.deepEqual(args, [null, 'c']);
        assert.equal(await states.getState(), 'value');
        assert.deepEqual(written, []);
        assert.deepEqual(events, ['setState a', 'extendObject b', 'setState c']);

        process.emit('message', { type: REDUNDANCY_ROLE_MESSAGE, role: 'master' }, undefined);
        await states.setState('a');
        await objects.extendObject('b');
        assert.deepEqual(written, ['a', 'b']);
    });

    it('remembers the connection to the devices', async () => {
        process.env[REDUNDANCY_ROLE_ENV] = 'slave';
        const manager = create({ redundancy });
        const states = { setState: (id: string, _state?: unknown) => Promise.resolve(id) };
        manager.guard(states, 'states');
        const id = 'mqtt.0.info.connection';
        assert.equal(manager.mustWrite(id), true);
        assert.equal(manager.mustWrite('mqtt.0.info.connections'), false);
        await states.setState(id, { val: false, ack: true });
        await states.setState(id, { val: true, ack: true });
        assert.deepEqual(events, []);

        process.emit('message', { type: REDUNDANCY_ROLE_MESSAGE, role: 'master' }, undefined);
        assert.equal(manager.mustWrite(id), false);
        assert.deepEqual(manager.takeConnections(), [[id, { val: true, ack: true }]]);
        assert.deepEqual(manager.takeConnections(), []);
    });

    it('uses the settings of this host', () => {
        const instance = {
            common: {
                redundancy: { hosts: { '192.168.1.11': { port: '/dev/a' }, '192.168.1.12': { port: '/dev/b' } } },
            },
            native: { port: '/dev/ttyUSB0', interval: 5 },
        } as unknown as ioBroker.InstanceObject;
        assert.deepEqual(create({ redundancy }).getNative(instance), { port: '/dev/a', interval: 5 });
        assert.equal(create({}).getNative(instance), instance.native);

        const nested = {
            common: {
                redundancy: { hosts: { '192.168.1.11': { 'params.port': '/dev/a', 'missing.port': 1, 'a.b': 2 } } },
            },
            native: { params: { port: '/dev/ttyUSB0', timeout: 5 }, 'a.b': 1 },
        } as unknown as ioBroker.InstanceObject;
        assert.deepEqual(create({ redundancy }).getNative(nested), {
            params: { port: '/dev/a', timeout: 5 },
            'a.b': 2,
        });
        assert.equal(nested.native.params.port, '/dev/ttyUSB0');
    });
});
