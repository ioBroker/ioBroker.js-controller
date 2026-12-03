import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { tools } from '@iobroker/js-controller-common';
import {
    AUDIT_LOG_ID,
    AuditLogManager,
    SNAPSHOT_FILE,
    type AuditLogManagerOptions,
} from '@/lib/controller/host/auditLogManager.js';
import { testConfig, testIdentity } from '@/lib/controller/testing.test-utils.js';

/** Noon of the day the tests take place, UTC */
const NOW = Date.UTC(2026, 10, 30, 12);
const TODAY = '2026-11-30';

/** The objects database as far as the audit log uses it */
class FakeObjects {
    readonly objects = new Map<string, any>();
    readonly files = new Map<string, { data: string; mode?: number }>();

    /**
     * Put an object into the database
     *
     * @param obj the object
     */
    add(obj: any): void {
        this.objects.set(obj._id, obj);
    }

    objectExists(id: string): Promise<boolean> {
        return Promise.resolve(this.objects.has(id));
    }

    getObject(id: string): Promise<any> {
        return Promise.resolve(this.objects.get(id) ?? null);
    }

    setObject(id: string, obj: any): Promise<void> {
        this.objects.set(id, { ...obj, _id: id });
        return Promise.resolve();
    }

    getObjectViewAsync(
        _design: string,
        view: string,
        { startkey, endkey }: { startkey: string; endkey: string },
    ): Promise<{ rows: { id: string; value: any }[] }> {
        const rows = [...this.objects.values()]
            .filter(obj => obj.type === view && obj._id >= startkey && obj._id <= endkey)
            .map(obj => ({ id: obj._id, value: obj }));
        return Promise.resolve({ rows });
    }

    readFile(id: string, name: string): Promise<{ file: string; mimeType: string }> {
        const file = this.files.get(`${id}/${name}`);
        if (!file) {
            return Promise.reject(new Error('Not exists'));
        }
        return Promise.resolve({ file: file.data, mimeType: 'text/plain' });
    }

    writeFileAsync(id: string, name: string, data: string, options?: { mode?: number }): Promise<void> {
        this.files.set(`${id}/${name}`, { data, mode: options?.mode });
        return Promise.resolve();
    }

    readDirAsync(id: string, dir: string): Promise<{ file: string; isDir: boolean }[]> {
        const prefix = `${id}/${dir}/`;
        return Promise.resolve(
            [...this.files.keys()]
                .filter(key => key.startsWith(prefix))
                .map(key => ({ file: key.substring(prefix.length), isDir: false })),
        );
    }

    unlinkAsync(id: string, name: string): Promise<void> {
        this.files.delete(`${id}/${name}`);
        return Promise.resolve();
    }

    /**
     * The entries of the audit log of a day
     *
     * @param day the day, e.g. "2026-11-30"
     */
    entries(day = TODAY): ioBroker.AuditLogEntry[] {
        const file = this.files.get(`${AUDIT_LOG_ID}/testhost/${day}.jsonl`);
        return file
            ? file.data
                  .trim()
                  .split('\n')
                  .map(line => JSON.parse(line))
            : [];
    }

    /**
     * Put a snapshot as the last run left it
     *
     * @param snapshot the content of the snapshot file
     */
    setSnapshot(snapshot: unknown): void {
        this.files.set(`${AUDIT_LOG_ID}/testhost/${SNAPSHOT_FILE}`, { data: JSON.stringify(snapshot) });
    }
}

/**
 * Build an instance object
 *
 * @param namespace e.g. "mqtt.0"
 * @param native the native settings
 * @param over the parts of the object this test wants to control
 */
function instance(namespace: string, native: Record<string, unknown> = {}, over: Record<string, any> = {}): any {
    const { common, ...rest } = over;
    return {
        _id: `system.adapter.${namespace}`,
        type: 'instance',
        common: {
            name: namespace.split('.')[0],
            host: 'testhost',
            enabled: true,
            mode: 'daemon',
            version: '1.0.0',
            ...common,
        },
        native,
        ...rest,
    };
}

/**
 * Build the adapter object of a host
 *
 * @param name the adapter
 * @param version the installed version
 * @param over the parts of the object this test wants to control
 * @param host the host it is installed on
 */
function hostAdapter(name: string, version: string, over: Record<string, any> = {}, host = 'testhost'): any {
    return {
        _id: `system.host.${host}.adapter.${name}`,
        type: 'adapter',
        common: { name, version, installedVersion: version },
        native: {},
        ...over,
    };
}

/**
 * Build an audit log manager on a fake database
 *
 * @param objects the fake database
 * @param over the parts this test wants to control
 */
function createManager(objects: FakeObjects, over: Partial<AuditLogManagerOptions> = {}): AuditLogManager {
    return new AuditLogManager({
        objects: objects as any,
        config: testConfig(),
        isCompactGroupController: false,
        getControllerVersion: () => Promise.resolve('8.0.0-beta.2'),
        now: () => NOW,
        // written by flush() in the tests
        flushDelayMs: 60_000,
        ...testIdentity(),
        ...over,
    });
}

describe('AuditLogManager', () => {
    let objects: FakeObjects;
    let manager: AuditLogManager | undefined;

    beforeEach(() => {
        objects = new FakeObjects();
        manager = undefined;
    });

    afterEach(async () => {
        await manager?.close();
    });

    it('starts without logging anything when there is no snapshot yet', async () => {
        objects.add(hostAdapter('mqtt', '1.0.0'));
        objects.add(instance('mqtt.0'));
        manager = createManager(objects);

        await manager.start();

        assert.equal(objects.objects.get(AUDIT_LOG_ID)?.type, 'meta');
        assert.deepEqual(objects.entries(), [], 'what happened before the log existed is unknown');
        const snapshot = JSON.parse(objects.files.get(`${AUDIT_LOG_ID}/testhost/${SNAPSHOT_FILE}`)!.data);
        assert.equal(snapshot.controllerVersion, '8.0.0-beta.2');
        assert.deepEqual(snapshot.adapters, { mqtt: { version: '1.0.0' } });
        assert.deepEqual(Object.keys(snapshot.instances), ['mqtt.0']);
    });

    it('logs what happened while the controller was not running', async () => {
        const upgradedAt = NOW - 60 * 60 * 1_000;
        objects.setSnapshot({
            format: 1,
            controllerVersion: '8.0.0-beta.1',
            adapters: { mqtt: { version: '1.0.0' } },
            instances: {
                'mqtt.0': { host: 'testhost', enabled: true, common: {}, native: { port: 1883 } },
                'web.0': { host: 'testhost', enabled: true, common: {}, native: { port: 8082 } },
            },
        });
        objects.add(hostAdapter('mqtt', '1.1.0', { from: 'system.host.testhost.cli', ts: upgradedAt }));
        objects.add(instance('mqtt.0', { port: 1884 }));
        manager = createManager(objects);

        await manager.start();

        const entries = objects.entries();
        assert.deepEqual(
            entries.map(entry => entry.event),
            ['controllerUpgraded', 'adapterUpgraded', 'instanceChanged', 'instanceDeleted'],
        );
        assert.ok(entries.every(entry => entry.offline && entry.host === 'testhost'));
        assert.deepEqual(entries[0], {
            ts: NOW,
            event: 'controllerUpgraded',
            host: 'testhost',
            adapter: 'js-controller',
            version: '8.0.0-beta.2',
            previousVersion: '8.0.0-beta.1',
            offline: true,
        });
        assert.equal(entries[1].ts, upgradedAt, 'it happened when the object was written');
        assert.equal(entries[1].from, 'system.host.testhost.cli');
        assert.deepEqual(entries[2].changes, [{ path: ['native', 'port'], old: 1883, new: 1884 }]);
        assert.deepEqual(entries[3].settings, { common: {}, native: { port: 8082 } });
    });

    it('logs the changes as they happen, with who made them', async () => {
        manager = createManager(objects);
        await manager.start();
        const by = { from: 'system.adapter.admin.0', user: 'system.user.admin' };

        manager.handleObjectChange('system.adapter.mqtt.0', instance('mqtt.0', { port: 1883 }, by));
        manager.handleObjectChange('system.adapter.mqtt.0', instance('mqtt.0', { port: 1884 }, by));
        manager.handleObjectChange(
            'system.adapter.mqtt.0',
            instance('mqtt.0', { port: 1884 }, { ...by, common: { enabled: false } }),
        );
        manager.handleObjectChange('system.adapter.mqtt.0', null);
        await manager.flush();

        const entries = objects.entries();
        assert.deepEqual(
            entries.map(entry => entry.event),
            ['instanceCreated', 'instanceChanged', 'instanceDisabled', 'instanceDeleted'],
        );
        assert.equal(entries[0].from, 'system.adapter.admin.0');
        assert.equal(entries[0].user, 'system.user.admin');
        assert.equal(entries[0].offline, undefined);
        assert.equal(entries[3].from, undefined, 'a deletion does not say who made it');
    });

    it('logs a restart with who made it, and leaves the stale user out of a change of the controller', async () => {
        objects.add(instance('mqtt.0', { port: 1883 }));
        manager = createManager(objects);
        await manager.start();

        // the restart button of admin, restart_instance of MCP: the object written again unchanged
        manager.handleObjectChange(
            'system.adapter.mqtt.0',
            instance('mqtt.0', { port: 1883 }, { from: 'system.adapter.web.0.mcp', user: 'system.user.claude' }),
        );
        // the restart signal of the controller after a rebuild keeps the user of the last change
        manager.handleObjectChange(
            'system.adapter.mqtt.0',
            instance('mqtt.0', { port: 1883 }, { from: 'system.host.testhost', user: 'system.user.claude' }),
        );
        await manager.flush();

        assert.deepEqual(objects.entries(), [
            {
                ts: NOW,
                event: 'instanceRestarted',
                host: 'testhost',
                adapter: 'mqtt',
                instance: 'mqtt.0',
                version: '1.0.0',
                from: 'system.adapter.web.0.mcp',
                user: 'system.user.claude',
            },
            {
                ts: NOW,
                event: 'instanceRestarted',
                host: 'testhost',
                adapter: 'mqtt',
                instance: 'mqtt.0',
                version: '1.0.0',
                from: 'system.host.testhost',
            },
        ]);
    });

    it('adds the entries to the file of the day', async () => {
        objects.files.set(`${AUDIT_LOG_ID}/testhost/${TODAY}.jsonl`, { data: '{"ts":1,"event":"instanceCreated"}\n' });
        manager = createManager(objects);
        await manager.start();

        manager.handleObjectChange('system.adapter.mqtt.0', instance('mqtt.0'));
        await manager.flush();

        assert.deepEqual(
            objects.entries().map(entry => entry.event),
            ['instanceCreated', 'instanceCreated'],
        );
    });

    it('logs the installation, upgrade and deletion of an adapter of this host only', async () => {
        manager = createManager(objects);
        await manager.start();

        manager.handleObjectChange('system.host.testhost.adapter.mqtt', hostAdapter('mqtt', '1.0.0'));
        manager.handleObjectChange('system.host.otherhost.adapter.mqtt', hostAdapter('mqtt', '1.0.0', {}, 'otherhost'));
        manager.handleObjectChange(
            'system.host.testhost.adapter.mqtt',
            hostAdapter('mqtt', '1.0.0', {
                common: { ignoreVersion: '2.0.0', version: '1.0.0', installedVersion: '1.0.0' },
            }),
        );
        manager.handleObjectChange('system.host.testhost.adapter.mqtt', hostAdapter('mqtt', '1.1.0'));
        manager.handleObjectChange('system.host.testhost.adapter.mqtt', null);
        await manager.flush();

        assert.deepEqual(
            objects.entries().map(entry => `${entry.event} ${entry.version ?? ''}/${entry.previousVersion ?? ''}`),
            ['adapterInstalled 1.0.0/', 'adapterUpgraded 1.1.0/1.0.0', 'adapterDeleted /1.1.0'],
        );
    });

    it('logs an instance moving away, and leaves one moving here to the host it left', async () => {
        objects.add(instance('mqtt.0'));
        objects.add(instance('web.0', {}, { common: { host: 'otherhost' } }));
        manager = createManager(objects);
        await manager.start();

        manager.handleObjectChange('system.adapter.mqtt.0', instance('mqtt.0', {}, { common: { host: 'otherhost' } }));
        manager.handleObjectChange('system.adapter.web.0', instance('web.0'));
        manager.handleObjectChange(
            'system.adapter.javascript.0',
            instance('javascript.0', {}, { common: { host: 'otherhost' } }),
        );
        await manager.flush();

        assert.deepEqual(objects.entries(), [
            {
                ts: NOW,
                event: 'instanceMoved',
                host: 'testhost',
                adapter: 'mqtt',
                instance: 'mqtt.0',
                version: '1.0.0',
                toHost: 'otherhost',
            },
        ]);
    });

    it('logs a move recorded by the host it moved to once, with who made it and what it overrode', async () => {
        objects.add(instance('web.0', {}, { common: { host: 'otherhost' } }));
        manager = createManager(objects);
        await manager.start();

        const moved = instance('web.0', {}, { from: 'system.host.otherhost.cli', user: 'system.user.admin' });
        manager.record(
            {
                event: 'instanceMoved',
                adapter: 'web',
                instance: 'web.0',
                version: '1.0.0',
                fromHost: 'otherhost',
                toHost: 'testhost',
                overridden: ['another version'],
            },
            moved,
        );
        manager.handleObjectChange('system.adapter.web.0', moved);
        await manager.flush();

        assert.deepEqual(objects.entries(), [
            {
                ts: NOW,
                event: 'instanceMoved',
                host: 'testhost',
                adapter: 'web',
                instance: 'web.0',
                version: '1.0.0',
                fromHost: 'otherhost',
                toHost: 'testhost',
                overridden: ['another version'],
                from: 'system.host.otherhost.cli',
                user: 'system.user.admin',
            },
        ]);
    });

    it('takes the changes which arrive while it starts after comparing with the snapshot', async () => {
        objects.setSnapshot({ format: 1, controllerVersion: '8.0.0-beta.2', adapters: {}, instances: {} });
        objects.add(instance('mqtt.0'));
        manager = createManager(objects);

        // delivered before the start, the object is in the database already
        manager.handleObjectChange('system.adapter.mqtt.0', instance('mqtt.0'));
        await manager.start();
        await manager.flush();

        assert.deepEqual(
            objects.entries().map(entry => entry.event),
            ['instanceAdded'],
            'logged once, by the comparison',
        );
    });

    it('never writes a secret, and does not take a new encryption of the same one for a change', async () => {
        const secret = crypto.randomBytes(24).toString('hex');
        objects.add({ _id: 'system.config', type: 'config', common: {}, native: { secret } });
        const withPassword = (password: string): any =>
            instance('mqtt.0', { pass: tools.encrypt(secret, password) }, { encryptedNative: ['pass'] });

        const first = withPassword('first-password');
        objects.add(first);
        manager = createManager(objects);
        await manager.start();

        // admin encrypts with a new IV on every save
        const sameAgain = withPassword('first-password');
        assert.notEqual(sameAgain.native.pass, first.native.pass);
        manager.handleObjectChange('system.adapter.mqtt.0', sameAgain);
        const changed = withPassword('second-password');
        manager.handleObjectChange('system.adapter.mqtt.0', changed);
        await manager.flush();

        assert.deepEqual(objects.entries(), [
            // saved again unchanged, which restarts it
            {
                ts: NOW,
                event: 'instanceRestarted',
                host: 'testhost',
                adapter: 'mqtt',
                instance: 'mqtt.0',
                version: '1.0.0',
            },
            {
                ts: NOW,
                event: 'instanceChanged',
                host: 'testhost',
                adapter: 'mqtt',
                instance: 'mqtt.0',
                version: '1.0.0',
                changes: [{ path: ['native', 'pass'], secret: true }],
            },
        ]);
        for (const { data } of objects.files.values()) {
            for (const leak of ['first-password', 'second-password', first.native.pass, changed.native.pass]) {
                assert.ok(!data.includes(leak), `${leak} must not be written`);
            }
        }
    });

    it('deletes the files of the days older than the retention', async () => {
        const config = testConfig();
        config.auditLog = { retentionDays: 30 };
        for (const name of ['2026-10-01.jsonl', '2026-11-29.jsonl', 'notes.txt']) {
            objects.files.set(`${AUDIT_LOG_ID}/testhost/${name}`, { data: '' });
        }
        manager = createManager(objects, { config });

        await manager.start();

        assert.equal(objects.files.has(`${AUDIT_LOG_ID}/testhost/2026-10-01.jsonl`), false);
        assert.equal(objects.files.has(`${AUDIT_LOG_ID}/testhost/2026-11-29.jsonl`), true);
        assert.equal(objects.files.has(`${AUDIT_LOG_ID}/testhost/notes.txt`), true, 'only the files of days');
    });

    it('logs no settings when they are switched off', async () => {
        const config = testConfig();
        config.auditLog = { settings: false };
        objects.add(instance('mqtt.0', { port: 1883 }));
        manager = createManager(objects, { config });
        await manager.start();

        manager.handleObjectChange(
            'system.adapter.mqtt.0',
            instance('mqtt.0', { port: 1884 }, { common: { enabled: false } }),
        );
        manager.handleObjectChange('system.adapter.mqtt.0', null);
        await manager.flush();

        assert.deepEqual(
            objects.entries().map(entry => entry.event),
            ['instanceDisabled', 'instanceDeleted'],
        );
        assert.equal(objects.entries()[1].settings, undefined);
        assert.ok(!objects.files.get(`${AUDIT_LOG_ID}/testhost/${SNAPSHOT_FILE}`)!.data.includes('1883'));
    });

    it('writes files only the administrators may read', async () => {
        manager = createManager(objects);
        await manager.start();
        manager.handleObjectChange('system.adapter.mqtt.0', instance('mqtt.0'));
        await manager.flush();

        for (const [name, { mode }] of objects.files) {
            assert.equal(mode, 0x660, name);
        }
    });

    it('keeps no log in a compact group controller, nor when it is switched off', async () => {
        const config = testConfig();
        config.auditLog = { enabled: false };

        for (const options of [{ isCompactGroupController: true }, { config }]) {
            const fresh = new FakeObjects();
            const other = createManager(fresh, options);
            await other.start();
            other.handleObjectChange('system.adapter.mqtt.0', instance('mqtt.0'));
            await other.close();

            assert.equal(fresh.files.size, 0);
            assert.equal(fresh.objects.size, 0);
        }
    });
});
