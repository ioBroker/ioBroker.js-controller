import os from 'node:os';
import path from 'node:path';
import fs from 'fs-extra';
import { controllerSetup, EXIT_CODES, isLocalObjectsDbServer, tools } from '@iobroker/js-controller-common';
import type { Client as ObjectsRedisClient } from '@iobroker/db-objects-redis';
import type { ProcessCommandOptions } from '@/lib/cli/cliCommand.js';
import { dbConnect } from './dbConnection.js';
import { BackupRestore } from './setupBackup.js';
import { BACKUP_PASSWORD_ENV, createDecryptionCredentialsProvider } from './backupCredentials.js';
import { INITIAL_INSTANCES } from './setupSetup.js';
import {
    findBackupsInDir,
    findRestoreDirs,
    getMediaRoots,
    getMountObstacle,
    listMountableDevices,
    mountReadOnly,
    pickNewestBackup,
    RESTORE_DIR_NAME,
    unmount,
    type FoundBackup,
} from './restoreMedia.js';

/**
 * The restore on the start (`backup.restoreOnStart` in `iobroker.json`): a ready-made image switches it on, and the
 * controller runs the internal command `iobroker _restoreOnStart` before it starts anything. As long as the system is
 * fresh, it restores the newest backup of a folder `iobroker-restore` on a USB stick or a drive, see `restoreMedia.ts`.
 *
 * Only the content of the backup is restored, the adapters are installed by the controller on its start as after
 * every restore.
 */

/** Where the search of {@link findBackupOnMedia} looks */
export interface MediaSearchOptions {
    /** The roots of the drives and how deep below them, {@link getMediaRoots} of this platform by default */
    media?: { roots: string[]; depth: number };
    /** Whether USB sticks that are not mounted are mounted, true by default (only on Linux) */
    mount?: boolean;
    /** Whether an encrypted backup can be restored, i.e. its password is in the environment */
    canDecrypt: boolean;
    /** The folder the backup is copied to, as the drive is unmounted afterwards */
    copyTo: string;
}

/** The backup {@link findBackupOnMedia} found */
export interface MediaBackup {
    /** Where it was found */
    source: string;
    /** The copy to restore */
    file: string;
}

/**
 * Why the system is not fresh any more, or null if it is: then a backup may be restored over it
 *
 * Fresh means: the objects database runs on this host, the system has no second host, and there is no instance but
 * those `setup first` creates (`admin.0`, `discovery.0`, `backitup.0`). The last one is the difference to the pairing
 * of hosts: a restore replaces everything, so a system that anybody has started to set up is never fresh.
 *
 * @param objects the objects database
 * @param config the `iobroker.json`
 */
export async function getFreshSystemObstacle(
    objects: Pick<ObjectsRedisClient, 'getObjectViewAsync'>,
    config: Pick<ioBroker.IoBrokerJson, 'objects'>,
): Promise<string | null> {
    if (!(await isLocalObjectsDbServer(config.objects.type, config.objects.host))) {
        return 'its objects database does not run on this host';
    }

    const hosts = await objects.getObjectViewAsync('system', 'host');
    if ((hosts?.rows || []).length > 1) {
        return 'it has more than one host';
    }

    // `setup first` creates the instance 0 of each of them, a second one was added by somebody
    const initial = INITIAL_INSTANCES.map(adapter => `${adapter}.0`);
    const instances = await objects.getObjectViewAsync('system', 'instance');
    const added = (instances?.rows || [])
        .map(row => row.id.replace(/^system\.adapter\./, ''))
        .filter(id => !initial.includes(id));
    if (added.length) {
        return `it has instances: ${added.slice(0, 5).join(', ')}${added.length > 5 ? ', ...' : ''}`;
    }

    return null;
}

/**
 * Switch the restore on the start off in `iobroker.json`
 *
 * @param configFile the file, `iobroker.json` by default
 */
export async function switchOffRestoreOnStart(configFile = tools.getConfigFileName()): Promise<void> {
    const config: ioBroker.IoBrokerJson = await fs.readJSON(configFile);
    if (!config.backup || !('restoreOnStart' in config.backup)) {
        return;
    }
    delete config.backup.restoreOnStart;
    if (!Object.keys(config.backup).length) {
        delete config.backup;
    }
    await fs.writeJSON(configFile, config, { spaces: 2 });
}

/**
 * Look for the newest backup in the folders `iobroker-restore` of the drives, mount the USB sticks that are not
 * mounted for that, and copy the backup into the folder `copyTo`. The sticks are unmounted again before it returns.
 *
 * @param options where to look
 * @returns the backup, or null if there is none
 */
export async function findBackupOnMedia(options: MediaSearchOptions): Promise<MediaBackup | null> {
    const { roots, depth } = options.media ?? getMediaRoots(os.platform());
    const mountPoints: string[] = [];

    try {
        if (options.mount ?? true) {
            mountPoints.push(...(await mountRemovableMedia()));
        }

        const dirs = [...(await findRestoreDirs(roots, depth)), ...(await findRestoreDirs(mountPoints, 0))];
        if (!dirs.length) {
            console.log(
                `No folder "${RESTORE_DIR_NAME}" found on the drives (${[...roots, ...mountPoints].join(', ')})`,
            );
            return null;
        }

        const backups: FoundBackup[] = [];
        for (const dir of dirs) {
            backups.push(...(await findBackupsInDir(dir)));
        }

        const { backup, skippedEncrypted } = pickNewestBackup(backups, options.canDecrypt);
        if (skippedEncrypted.length) {
            console.warn(
                `Skipped the encrypted ${skippedEncrypted.map(b => b.path).join(', ')}: the environment variable ${BACKUP_PASSWORD_ENV} has no password for it`,
            );
        }
        if (!backup) {
            console.log(`No backup to restore in ${dirs.join(', ')}`);
            return null;
        }

        await fs.ensureDir(options.copyTo);
        const file = path.join(options.copyTo, path.basename(backup.path));
        await fs.copy(backup.path, file);
        return { source: backup.path, file };
    } finally {
        for (const mountPoint of mountPoints) {
            try {
                await unmount(mountPoint);
            } catch (e) {
                console.warn(`Cannot unmount ${mountPoint}: ${e.message}`);
            }
        }
    }
}

/** What {@link mountRemovableMedia} runs on the system, replaceable for the tests */
export interface MountOperations {
    /** The devices to mount, see {@link listMountableDevices} */
    listDevices: () => Promise<string[]>;
    /** Why nothing can be mounted, or null, see {@link getMountObstacle} */
    getObstacle: () => Promise<string | null>;
    /** Mount a device read-only and return where, see {@link mountReadOnly} */
    mount: (device: string) => Promise<string>;
}

/** The operations of {@link mountRemovableMedia} on the system */
const SYSTEM_MOUNT_OPERATIONS: MountOperations = {
    listDevices: listMountableDevices,
    getObstacle: getMountObstacle,
    mount: mountReadOnly,
};

/**
 * Mount the USB sticks that are not mounted yet, read-only, see {@link listMountableDevices}. The right to mount is
 * checked once before: without it, every device would fail the same way. A device that cannot be mounted otherwise,
 * e.g. a file system without its driver, does not stop the others.
 *
 * @param operations what it runs, the system's by default
 * @returns the folders they are mounted on
 */
export async function mountRemovableMedia(operations: MountOperations = SYSTEM_MOUNT_OPERATIONS): Promise<string[]> {
    let devices: string[];
    try {
        devices = await operations.listDevices();
    } catch (e) {
        console.log(`Cannot list the USB drives (lsblk), only the mounted drives are searched: ${e.message}`);
        return [];
    }
    if (!devices.length) {
        return [];
    }

    const obstacle = await operations.getObstacle();
    if (obstacle) {
        console.log(
            `Cannot mount ${devices.join(', ')} without the right to run "sudo mount", only the mounted drives are searched: ${obstacle}`,
        );
        return [];
    }

    const mountPoints: string[] = [];
    for (const device of devices) {
        try {
            const mountPoint = await operations.mount(device);
            console.log(`Mounted ${device} read-only on ${mountPoint}`);
            mountPoints.push(mountPoint);
        } catch (e) {
            console.log(`Cannot mount ${device}: ${e.message}`);
        }
    }
    return mountPoints;
}

/**
 * Processes the internal command `_restoreOnStart`, which the controller runs before it starts if
 * `backup.restoreOnStart` is set in `iobroker.json`
 *
 * @param options the command options
 */
export function processCommandRestoreOnStart(options: ProcessCommandOptions): void {
    const { params, callback, cleanDatabase, restartController } = options;

    dbConnect(params, async ({ isOffline, objects, states, config }) => {
        if (config.backup?.restoreOnStart !== true) {
            console.log('backup.restoreOnStart is not set in iobroker.json');
            return void callback(EXIT_CODES.NO_ERROR);
        }
        if (!isOffline) {
            console.error(`${tools.appName} runs already, a backup is restored only before it starts`);
            return void callback(EXIT_CODES.CONTROLLER_RUNNING);
        }

        try {
            const obstacle = await getFreshSystemObstacle(objects, config);
            if (obstacle) {
                await switchOffRestoreOnStart();
                console.log(`The system is not fresh any more (${obstacle}): backup.restoreOnStart is switched off`);
                return void callback(EXIT_CODES.NO_ERROR);
            }

            const found = await findBackupOnMedia({
                canDecrypt: !!process.env[BACKUP_PASSWORD_ENV],
                copyTo: BackupRestore.getBackupDir(),
            });
            if (!found) {
                console.log('Nothing restored, looking again on the next start');
                return void callback(EXIT_CODES.NO_ERROR);
            }

            console.log(`Restoring ${found.source}`);
            const backup = new BackupRestore({
                states,
                objects,
                cleanDatabase,
                restartController,
                processExit: callback,
            });
            const { exitCode } = await backup.restoreBackup({
                name: found.file,
                force: false,
                allowOlderController: true,
                controllerStopped: true,
                // the adapters of the image stay, so admin is there even without internet
                dontDeleteAdapters: true,
                getCredentials: createDecryptionCredentialsProvider({}),
            });
            if (exitCode !== EXIT_CODES.NO_ERROR) {
                console.error(`Cannot restore ${found.source}, trying again on the next start`);
                return void callback(exitCode);
            }

            // the restored iobroker.json is the one of the backup, which must not restore again
            await switchOffRestoreOnStart();
            // the content of the backup is the one of its version: `setup first` has to run for the installed one
            await fs.remove(controllerSetup.getControllerSetupFile());
            console.log(`Restored ${found.source}, a copy is in ${found.file}`);
            return void callback(EXIT_CODES.NO_ERROR);
        } catch (e) {
            console.error(`Cannot restore a backup on the start: ${e.message}`);
            return void callback(EXIT_CODES.CANNOT_RESTORE_BACKUP);
        }
    });
}
