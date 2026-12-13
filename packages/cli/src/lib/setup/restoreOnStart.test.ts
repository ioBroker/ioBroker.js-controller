import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'fs-extra';
import {
    findBackupOnMedia,
    getFreshSystemObstacle,
    mountRemovableMedia,
    switchOffRestoreOnStart,
    type MountOperations,
} from '@/lib/setup/restoreOnStart.js';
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

/** What the fake system of {@link fakeMount} did */
interface MountCalls {
    /** How often the right to mount was checked */
    checks: number;
    /** The devices it tried to mount */
    mounted: string[];
}

/**
 * A system with these devices, on which the devices in `failing` cannot be mounted
 *
 * @param devices the devices of lsblk
 * @param failing the devices whose mount fails
 * @param obstacle why nothing can be mounted, null if it can
 */
function fakeMount(
    devices: string[],
    failing: string[] = [],
    obstacle: string | null = null,
): { operations: MountOperations; calls: MountCalls } {
    const calls: MountCalls = { checks: 0, mounted: [] };
    const operations: MountOperations = {
        listDevices: () => Promise.resolve(devices),
        getObstacle: () => {
            calls.checks++;
            return Promise.resolve(obstacle);
        },
        mount: device => {
            calls.mounted.push(device);
            return failing.includes(device)
                ? Promise.reject(new Error('mount: wrong fs type, bad option, bad superblock'))
                : Promise.resolve(`/tmp/iobroker-restore-${path.basename(device)}`);
        },
    };
    return { operations, calls };
}

/**
 * Run a function and keep what it logs with console.log instead of printing it
 *
 * @param fn the function
 * @returns its result and the logged lines
 */
async function captureLog<T>(fn: () => Promise<T>): Promise<{ result: T; lines: string[] }> {
    const lines: string[] = [];
    const log = console.log;
    console.log = (...args: unknown[]) => lines.push(args.join(' '));
    try {
        return { result: await fn(), lines };
    } finally {
        console.log = log;
    }
}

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

    describe('mountRemovableMedia', () => {
        it('tries the next device when one cannot be mounted', async () => {
            const { operations, calls } = fakeMount(['/dev/sda1', '/dev/sdb1', '/dev/sdb2'], ['/dev/sda1']);

            const { result, lines } = await captureLog(() => mountRemovableMedia(operations));

            assert.deepEqual(result, ['/tmp/iobroker-restore-sdb1', '/tmp/iobroker-restore-sdb2']);
            assert.deepEqual(calls.mounted, ['/dev/sda1', '/dev/sdb1', '/dev/sdb2']);
            assert.equal(calls.checks, 1);
            assert.ok(lines.some(line => line.startsWith('Cannot mount /dev/sda1: mount: wrong fs type')));
        });

        it('mounts nothing without the right to run sudo mount', async () => {
            const { operations, calls } = fakeMount(['/dev/sda1', '/dev/sdb1'], [], 'sudo: a password is required');

            const { result, lines } = await captureLog(() => mountRemovableMedia(operations));

            assert.deepEqual(result, []);
            assert.deepEqual(calls.mounted, []);
            assert.deepEqual(lines, [
                'Cannot mount /dev/sda1, /dev/sdb1 without the right to run "sudo mount", only the mounted drives are searched: sudo: a password is required',
            ]);
        });

        it('does not run sudo when there is nothing to mount', async () => {
            const { operations, calls } = fakeMount([]);

            const { result, lines } = await captureLog(() => mountRemovableMedia(operations));

            assert.deepEqual(result, []);
            assert.equal(calls.checks, 0);
            assert.deepEqual(lines, []);
        });

        it('searches the mounted drives only when lsblk fails', async () => {
            const { operations, calls } = fakeMount([]);
            operations.listDevices = () => Promise.reject(new Error('lsblk: command not found'));

            const { result, lines } = await captureLog(() => mountRemovableMedia(operations));

            assert.deepEqual(result, []);
            assert.equal(calls.checks, 0);
            assert.equal(lines.length, 1);
            assert.ok(lines[0].startsWith('Cannot list the USB drives (lsblk)'));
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
