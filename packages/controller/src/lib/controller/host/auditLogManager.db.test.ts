import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Server as ObjectsServer } from '@iobroker/db-objects-file';
import { tools } from '@iobroker/js-controller-common';
import type { Client as ObjectsClient } from '@iobroker/db-objects-redis';
import { AUDIT_LOG_ID, AuditLogManager } from '@/lib/controller/host/auditLogManager.js';
import type { ControllerLogger } from '@/lib/controller/types.js';

/** Not the ports of an installation on this machine (9000/9001), nor those of the integration tests */
const OBJECTS_PORT = 19_021;
const HOST = 'e2ehost';

/** Swallows everything but the warnings, which a test should not cause */
const logger = {
    silly: () => {},
    debug: () => {},
    info: () => {},
    warn: (msg: string) => console.warn(msg),
    error: (msg: string) => console.error(msg),
} as unknown as ControllerLogger;

/**
 * Build an instance object of the test host
 *
 * @param port the configured port
 */
function mqttInstance(port: number): any {
    return {
        type: 'instance',
        common: { name: 'mqtt', host: HOST, enabled: true, mode: 'daemon', version: '1.0.0' },
        native: { port },
        from: 'system.adapter.admin.0',
        user: 'system.user.admin',
        ts: Date.now(),
    };
}

/**
 * Build the adapter object of a host
 *
 * @param name the adapter
 * @param version the installed version
 */
function hostAdapter(name: string, version: string): any {
    return {
        type: 'adapter',
        common: { name, version, installedVersion: version },
        native: {},
    };
}

/**
 * The audit log against a real objects DB: the in-memory server of a local file DB, reached through the client the
 * controller uses - so that the views, the file functions and their errors are the real ones
 */
describe('audit log in the objects DB', function () {
    this.timeout(30_000);

    let objects: ObjectsClient;
    let dataDir: string;
    let manager: AuditLogManager | undefined;

    /**
     * Build an audit log manager of the test host
     *
     * @param auditLog the settings of the audit log
     */
    function createManager(auditLog?: ioBroker.IoBrokerJson['auditLog']): AuditLogManager {
        return new AuditLogManager({
            objects,
            config: { auditLog } as unknown as ioBroker.IoBrokerJson,
            isCompactGroupController: false,
            getControllerVersion: () => Promise.resolve('8.0.0'),
            logger,
            hostLogPrefix: `host.${HOST}`,
            hostname: HOST,
            flushDelayMs: 60_000,
        });
    }

    /**
     * The entries of today
     */
    async function todaysEntries(): Promise<ioBroker.AuditLogEntry[]> {
        const day = new Date().toISOString().substring(0, 10);
        const { file } = await objects.readFile(AUDIT_LOG_ID, `${HOST}/${day}.jsonl`);
        return String(file)
            .trim()
            .split('\n')
            .map(line => JSON.parse(line));
    }

    before(async () => {
        dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'iob-audit-log-'));

        // the client of a local file DB, with the server in the same process
        objects = await new Promise<ObjectsClient>(resolve => {
            const server: ObjectsClient = new ObjectsServer({
                connection: { type: 'file', host: '127.0.0.1', port: OBJECTS_PORT, dataDir, options: {} },
                logger,
                connected: () => resolve(server),
            } as any);
        });

        // the views, as `setup first` writes them into every installation
        const ioPackage = JSON.parse(await fs.readFile(path.join(tools.getControllerDir(), 'io-package.json'), 'utf8'));
        for (const obj of ioPackage.objects.filter((obj: ioBroker.AnyObject) => obj._id.startsWith('_design/'))) {
            await objects.setObject(obj._id, obj);
        }
    });

    afterEach(async () => {
        await manager?.close();
        manager = undefined;
    });

    after(async () => {
        await objects?.destroy();
        await fs.rm(dataDir, { recursive: true, force: true });
    });

    it('remembers the adapters and instances of its own host on the first start', async () => {
        await objects.setObject(`system.host.${HOST}.adapter.mqtt`, hostAdapter('mqtt', '1.0.0'));
        await objects.setObject('system.host.other.adapter.web', hostAdapter('web', '7.0.0'));
        await objects.setObject('system.adapter.mqtt.0', mqttInstance(1883));
        manager = createManager();

        await manager.start();

        const { file } = await objects.readFile(AUDIT_LOG_ID, `${HOST}/snapshot.json`);
        const snapshot = JSON.parse(String(file));
        assert.deepEqual(snapshot.adapters, { mqtt: { version: '1.0.0' } }, 'not the adapters of another host');
        assert.deepEqual(snapshot.instances['mqtt.0'].native, { port: 1883 });
    });

    it('adds the changes to the file of the day, readable for administrators only', async () => {
        manager = createManager();
        await manager.start();

        manager.handleObjectChange('system.adapter.mqtt.0', {
            ...mqttInstance(1884),
            _id: 'system.adapter.mqtt.0',
        } as ioBroker.AnyObject);
        await manager.flush();
        manager.handleObjectChange('system.adapter.mqtt.0', {
            ...mqttInstance(1885),
            _id: 'system.adapter.mqtt.0',
        } as ioBroker.AnyObject);
        await manager.flush();

        const entries = await todaysEntries();
        assert.deepEqual(
            entries.map(entry => entry.changes?.[0]),
            [
                { path: ['native', 'port'], old: 1883, new: 1884 },
                { path: ['native', 'port'], old: 1884, new: 1885 },
            ],
        );
        assert.equal(entries[0].user, 'system.user.admin');

        const meta = await objects.getObject(AUDIT_LOG_ID);
        assert.equal((meta?.acl as { file?: number } | undefined)?.file, 0x660, 'nobody else may list the folders');
        const files = await objects.readDirAsync(AUDIT_LOG_ID, HOST);
        const dayFile = files.find(entry => entry.file.endsWith('.jsonl'));
        assert.equal(dayFile?.acl?.permissions, 0x660);
    });

    it('logs on the next start what changed while it was not running', async () => {
        // the instance object still has port 1883 - the last test only told the manager about the changes
        manager = createManager();

        await manager.start();

        const last = (await todaysEntries()).at(-1);
        assert.equal(last?.event, 'instanceChanged');
        assert.equal(last?.offline, true);
        assert.deepEqual(last?.changes, [{ path: ['native', 'port'], old: 1885, new: 1883 }]);
    });

    it('deletes the files of old days', async () => {
        await objects.writeFileAsync(AUDIT_LOG_ID, `${HOST}/2020-01-01.jsonl`, '{}\n');
        manager = createManager({ retentionDays: 30 });

        await manager.start();

        assert.equal(await objects.fileExists(AUDIT_LOG_ID, `${HOST}/2020-01-01.jsonl`), false);
        assert.equal(await objects.fileExists(AUDIT_LOG_ID, `${HOST}/snapshot.json`), true);
    });
});
