import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'fs-extra';
import { findBackupOnMedia, getFreshSystemObstacle, switchOffRestoreOnStart } from '@/lib/setup/restoreOnStart.js';
import { RESTORE_DIR_NAME } from '@/lib/setup/restoreMedia.js';
import { compareBackupControllerVersion } from '@/lib/setup/setupBackup.js';

/** The objects of the views `system/host` and `system/instance` */
interface FakeObjects {
    hosts: string[];
    instances: string[];
}

/**
 * The part of the objects database the check of a fresh system reads
 *
 * @param objects the ids in the views
 */
function objectsDb(objects: FakeObjects): Parameters<typeof getFreshSystemObstacle>[0] {
    return {
        getObjectViewAsync: (_design: string, search: string) => {
            const ids = search === 'host' ? objects.hosts : search === 'instance' ? objects.instances : [];
            return Promise.resolve({ rows: ids.map(id => ({ id, value: {} })) });
        },
    } as unknown as Parameters<typeof getFreshSystemObstacle>[0];
}

/** The database settings of an installation with the built-in jsonl database */
const LOCAL_CONFIG = { objects: { type: 'jsonl', host: '127.0.0.1' } } as ioBroker.IoBrokerJson;

describe('restore on start', () => {
    describe('getFreshSystemObstacle', () => {
        it('takes a system with the instances of setup first only as fresh', async () => {
            const db = objectsDb({
                hosts: ['system.host.raspberrypi'],
                instances: ['system.adapter.admin.0', 'system.adapter.discovery.0', 'system.adapter.backitup.0'],
            });
            assert.equal(await getFreshSystemObstacle(db, LOCAL_CONFIG), null);
        });

        it('takes a system with another instance as set up', async () => {
            const db = objectsDb({
                hosts: ['system.host.raspberrypi'],
                instances: ['system.adapter.admin.0', 'system.adapter.zigbee.0', 'system.adapter.admin.1'],
            });
            // setup first creates only the instance 0 of its adapters
            assert.equal(await getFreshSystemObstacle(db, LOCAL_CONFIG), 'it has instances: zigbee.0, admin.1');
        });

        it('takes a system with a second host as set up', async () => {
            const db = objectsDb({ hosts: ['system.host.master', 'system.host.slave'], instances: [] });
            assert.equal(await getFreshSystemObstacle(db, LOCAL_CONFIG), 'it has more than one host');
        });

        it('takes a system whose objects database runs elsewhere as set up', async () => {
            const db = objectsDb({ hosts: ['system.host.raspberrypi'], instances: [] });
            const config = { objects: { type: 'redis', host: '127.0.0.1' } } as ioBroker.IoBrokerJson;
            assert.equal(await getFreshSystemObstacle(db, config), 'its objects database does not run on this host');
        });
    });

    describe('files', () => {
        let dir: string;

        beforeEach(async () => {
            dir = await fs.mkdtemp(path.join(os.tmpdir(), 'restore-on-start-'));
        });

        afterEach(async () => {
            await fs.rm(dir, { recursive: true, force: true });
        });

        it('switches the restore on the start off and keeps the other settings', async () => {
            const file = path.join(dir, 'iobroker.json');
            await fs.writeJSON(file, {
                system: { hostname: '' },
                backup: { restoreOnStart: true, encryption: { mode: 'password' } },
            });

            await switchOffRestoreOnStart(file);

            assert.deepEqual(await fs.readJSON(file), {
                system: { hostname: '' },
                backup: { encryption: { mode: 'password' } },
            });
        });

        it('removes the backup settings when nothing else is left in them', async () => {
            const file = path.join(dir, 'iobroker.json');
            await fs.writeJSON(file, { system: {}, backup: { restoreOnStart: true } });

            await switchOffRestoreOnStart(file);

            assert.deepEqual(await fs.readJSON(file), { system: {} });
        });

        it('copies the newest backup of the drives', async () => {
            const stick = path.join(dir, 'media', 'STICK', RESTORE_DIR_NAME);
            const nas = path.join(dir, 'mnt', 'nas', RESTORE_DIR_NAME);
            await fs.ensureDir(stick);
            await fs.ensureDir(nas);
            await fs.writeFile(path.join(stick, 'iobroker_2026_12_01-01_30_12_backupiobroker.tar.gz'), 'old');
            await fs.writeFile(path.join(nas, 'iobroker_2026_12_10-01_30_12_backupiobroker.tar.gz'), 'new');
            await fs.writeFile(path.join(nas, 'iobroker_2026_12_11-01_30_12_backupiobroker.tar.gz.enc'), 'enc');

            const copyTo = path.join(dir, 'backups');
            const found = await findBackupOnMedia({
                media: { roots: [path.join(dir, 'media'), path.join(dir, 'mnt')], depth: 2 },
                mount: false,
                canDecrypt: false,
                copyTo,
            });

            assert.deepEqual(found, {
                source: path.join(nas, 'iobroker_2026_12_10-01_30_12_backupiobroker.tar.gz'),
                file: path.join(copyTo, 'iobroker_2026_12_10-01_30_12_backupiobroker.tar.gz'),
            });
            assert.equal(await fs.readFile(found.file, 'utf8'), 'new');
        });

        it('finds nothing without a folder iobroker-restore', async () => {
            await fs.ensureDir(path.join(dir, 'media', 'STICK'));

            const found = await findBackupOnMedia({
                media: { roots: [path.join(dir, 'media')], depth: 2 },
                mount: false,
                canDecrypt: false,
                copyTo: path.join(dir, 'backups'),
            });

            assert.equal(found, null);
            assert.equal(await fs.pathExists(path.join(dir, 'backups')), false);
        });
    });

    describe('compareBackupControllerVersion', () => {
        it('takes the version of the io-package.json, without the pre-release, as the same', () => {
            assert.equal(compareBackupControllerVersion('8.0.1-alpha.0', '8.0.1-alpha.0', '8.0.1'), 'same');
            assert.equal(compareBackupControllerVersion('8.0.1', '8.0.1-alpha.0', '8.0.1'), 'same');
        });

        it('tells an older from a newer version', () => {
            assert.equal(compareBackupControllerVersion('7.2.5', '8.0.0', '8.0.0'), 'older');
            assert.equal(compareBackupControllerVersion('8.0.0-beta.7', '8.0.0', '8.0.0'), 'older');
            assert.equal(compareBackupControllerVersion('8.1.0', '8.0.0', '8.0.0'), 'newer');
        });

        it('does not guess without a valid version', () => {
            assert.equal(compareBackupControllerVersion(undefined, '8.0.0', '8.0.0'), 'unknown');
            assert.equal(compareBackupControllerVersion('latest', '8.0.0', '8.0.0'), 'unknown');
        });
    });
});
