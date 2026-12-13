import os from 'node:os';
import path from 'node:path';
import fs from 'fs-extra';
import { tools } from '@iobroker/js-controller-common';
import { ENCRYPTED_BACKUP_EXTENSION } from './backupEncryption.js';

/**
 * Finding the backup to restore on the start: in the folder {@link RESTORE_DIR_NAME} of a USB stick, of a drive below
 * `/mnt` or `/media` or, on Windows, of a drive letter.
 *
 * On Linux a USB stick is often not mounted: Debian without a desktop does not mount it by itself. So the sticks that
 * are not mounted are mounted read-only with `sudo -n mount`, which the installer of ioBroker allows the user of
 * ioBroker. Without that right (hardened installation, Docker), only what is mounted already is searched.
 */

/** The folder on a USB stick or a drive in which the backups to restore on the start are looked for */
export const RESTORE_DIR_NAME = 'iobroker-restore';

/** File systems of USB sticks and disks that are mounted to look for a backup */
const MOUNTABLE_FILE_SYSTEMS = new Set(['vfat', 'exfat', 'ntfs', 'ntfs3', 'ext2', 'ext3', 'ext4', 'btrfs', 'xfs']);

/** How long `lsblk`, `mount` or `umount` may take, in ms */
const COMMAND_TIMEOUT_MS = 30_000;

/** Below these folders, the drives are looked for on Linux: `/media/<label>`, `/media/<user>/<label>`, `/mnt/<share>` */
const LINUX_MEDIA_ROOTS = ['/media', '/run/media', '/mnt'];

/** How deep below a root of the drives a folder {@link RESTORE_DIR_NAME} is looked for */
const MEDIA_ROOT_DEPTH = 2;

/** A block device as `lsblk --json` lists it. Old versions write `"1"`/`"0"` instead of `true`/`false` */
export interface LsblkDevice {
    /** e.g. `/dev/sda1` */
    path: string;
    /** `disk`, `part`, `rom`, `loop`, ... */
    type: string;
    /** Removable medium */
    rm?: boolean | string | null;
    /** Can be plugged in and out while the system runs */
    hotplug?: boolean | string | null;
    /** How it is connected, `usb` for a USB stick or disk. Only set for the disk, not its partitions */
    tran?: string | null;
    /** The file system, if it has one */
    fstype?: string | null;
    /** Where it is mounted, if it is */
    mountpoint?: string | null;
    /** The partitions of a disk */
    children?: LsblkDevice[];
}

/** A backup found in a folder {@link RESTORE_DIR_NAME} */
export interface FoundBackup {
    /** Absolute path of the file */
    path: string;
    /** When it was made, in ms: from its name, else the time of the file */
    time: number;
    /** Whether it is encrypted */
    encrypted: boolean;
}

/**
 * A flag of `lsblk`, as a boolean or, from old versions, as a string
 *
 * @param value the value of the flag
 */
function isSet(value: boolean | string | null | undefined): boolean {
    return value === true || value === '1';
}

/**
 * Whether the device or one of its partitions is mounted: then it is the disk of the system or in use already
 *
 * @param device the device of `lsblk`
 */
function isInUse(device: LsblkDevice): boolean {
    return !!device.mountpoint || !!device.children?.some(isInUse);
}

/**
 * Whether the file system can hold a backup
 *
 * @param device the device of `lsblk`
 */
function hasMountableFileSystem(device: LsblkDevice): boolean {
    return !!device.fstype && MOUNTABLE_FILE_SYSTEMS.has(device.fstype);
}

/**
 * The devices to mount to look for a backup: the partitions of USB sticks and other removable disks, or such a disk
 * itself if it has a file system without a partition table. A disk of which anything is mounted is left alone, as that
 * is the disk of the system (e.g. a Raspberry Pi that boots from a USB SSD) or one that is used already.
 *
 * @param devices the devices of `lsblk --json`
 */
export function selectMountableDevices(devices: LsblkDevice[]): string[] {
    const selected: string[] = [];

    for (const disk of devices) {
        if (disk.type !== 'disk' || isInUse(disk)) {
            continue;
        }
        if (!isSet(disk.rm) && !isSet(disk.hotplug) && disk.tran !== 'usb') {
            continue;
        }

        if (disk.children?.length) {
            for (const part of disk.children) {
                if (part.type === 'part' && hasMountableFileSystem(part)) {
                    selected.push(part.path);
                }
            }
        } else if (hasMountableFileSystem(disk)) {
            selected.push(disk.path);
        }
    }

    return selected;
}

/**
 * The devices to mount on this host, see {@link selectMountableDevices}. Only on Linux, elsewhere the system mounts
 * them itself
 */
export async function listMountableDevices(): Promise<string[]> {
    if (os.platform() !== 'linux') {
        return [];
    }
    const { stdout } = await tools.execFileAsync(
        'lsblk',
        ['--json', '--output', 'PATH,TYPE,RM,HOTPLUG,TRAN,FSTYPE,MOUNTPOINT'],
        { timeout: COMMAND_TIMEOUT_MS },
    );
    const parsed: { blockdevices?: LsblkDevice[] } = JSON.parse(stdout || '{}');
    return selectMountableDevices(parsed.blockdevices || []);
}

/**
 * Mount a device read-only into a new temporary folder, with `sudo -n`, so that it fails at once instead of asking for
 * a password
 *
 * @param device the device, e.g. `/dev/sda1`
 * @returns the folder it is mounted on
 */
export async function mountReadOnly(device: string): Promise<string> {
    const mountPoint = await fs.mkdtemp(path.join(os.tmpdir(), `${RESTORE_DIR_NAME}-`));
    try {
        await tools.execFileAsync('sudo', ['-n', 'mount', '-o', 'ro,nosuid,nodev,noexec', device, mountPoint], {
            timeout: COMMAND_TIMEOUT_MS,
        });
    } catch (e) {
        // only an empty folder: after a timeout, the device may be mounted on it nevertheless
        await fs.rmdir(mountPoint).catch(() => {});
        throw e;
    }
    return mountPoint;
}

/**
 * Why this user cannot mount with `sudo -n`, i.e. without a password. The installer of ioBroker allows the user of
 * ioBroker only some commands without a password, `mount` and `umount` among them, so `sudo -n true` would fail even
 * with that right. That is why exactly `mount` is tried, with `--version`, which changes nothing.
 *
 * @returns null if it can, else why not
 */
export async function getMountObstacle(): Promise<string | null> {
    try {
        await tools.execFileAsync('sudo', ['-n', 'mount', '--version'], { timeout: COMMAND_TIMEOUT_MS });
        return null;
    } catch (e) {
        if (e.code === 'ENOENT') {
            return 'sudo is not installed';
        }
        return e.message.trim() || `sudo exited with ${e.code}`;
    }
}

/**
 * Unmount a folder of {@link mountReadOnly} and remove it
 *
 * @param mountPoint the folder
 */
export async function unmount(mountPoint: string): Promise<void> {
    await tools.execFileAsync('sudo', ['-n', 'umount', mountPoint], { timeout: COMMAND_TIMEOUT_MS });
    // only an empty folder is removed, never the content of a drive that is still mounted
    await fs.rmdir(mountPoint);
}

/**
 * The roots below which the drives are mounted on this system
 *
 * @param platform the platform, `os.platform()`
 */
export function getMediaRoots(platform: NodeJS.Platform): { roots: string[]; depth: number } {
    if (platform === 'win32') {
        // the drive letters, C: too, as a backup may be copied to a local folder
        const roots = [];
        for (let code = 'C'.charCodeAt(0); code <= 'Z'.charCodeAt(0); code++) {
            roots.push(`${String.fromCharCode(code)}:\\`);
        }
        return { roots, depth: 0 };
    }
    if (platform === 'darwin') {
        return { roots: ['/Volumes'], depth: 1 };
    }
    return { roots: LINUX_MEDIA_ROOTS, depth: MEDIA_ROOT_DEPTH };
}

/**
 * Whether a path is a directory, without throwing for a path that does not exist or cannot be read
 *
 * @param dir the path
 */
async function isDirectory(dir: string): Promise<boolean> {
    try {
        return (await fs.stat(dir)).isDirectory();
    } catch {
        return false;
    }
}

/**
 * The folders {@link RESTORE_DIR_NAME} in the roots or up to `depth` levels below them
 *
 * @param roots the folders to start at
 * @param depth how many levels of folders below a root are looked into
 */
export async function findRestoreDirs(roots: string[], depth: number): Promise<string[]> {
    const found: string[] = [];

    const search = async (dir: string, level: number): Promise<void> => {
        const candidate = path.join(dir, RESTORE_DIR_NAME);
        if (await isDirectory(candidate)) {
            found.push(candidate);
        }
        if (level >= depth) {
            return;
        }
        let entries: fs.Dirent[];
        try {
            entries = await fs.readdir(dir, { withFileTypes: true });
        } catch {
            return;
        }
        for (const entry of entries) {
            if (entry.isDirectory() && entry.name !== RESTORE_DIR_NAME) {
                await search(path.join(dir, entry.name), level + 1);
            }
        }
    };

    for (const root of roots) {
        if (await isDirectory(root)) {
            await search(root, 0);
        }
    }
    return found;
}

/**
 * When a backup was made, from its name `<...>YYYY_MM_DD-hh_mm_ss<...>` (local time), as `iobroker backup` and
 * backitup name it
 *
 * @param fileName the name of the file
 * @returns the time in ms, or null if the name has none
 */
export function parseBackupTime(fileName: string): number | null {
    const match = fileName.match(/(\d{4})_(\d{2})_(\d{2})-(\d{2})_(\d{2})_(\d{2})/);
    if (!match) {
        return null;
    }
    const [year, month, day, hours, minutes, seconds] = match.slice(1).map(Number);
    const time = new Date(year, month - 1, day, hours, minutes, seconds).getTime();
    return Number.isNaN(time) ? null : time;
}

/**
 * Whether the file is a backup of `iobroker backup` or backitup: `..._backupiobroker.tar.gz`, encrypted with `.enc`
 *
 * @param fileName the name of the file
 */
export function isBackupFileName(fileName: string): boolean {
    const suffix = `_backup${tools.appNameLowerCase}.tar.gz`;
    return fileName.endsWith(suffix) || fileName.endsWith(`${suffix}${ENCRYPTED_BACKUP_EXTENSION}`);
}

/**
 * The backups in a folder, not in its sub folders
 *
 * @param dir the folder
 */
export async function findBackupsInDir(dir: string): Promise<FoundBackup[]> {
    const backups: FoundBackup[] = [];
    let names: string[];
    try {
        names = await fs.readdir(dir);
    } catch {
        return backups;
    }

    for (const name of names) {
        if (!isBackupFileName(name)) {
            continue;
        }
        const file = path.join(dir, name);
        try {
            const stat = await fs.stat(file);
            if (!stat.isFile()) {
                continue;
            }
            backups.push({
                path: file,
                time: parseBackupTime(name) ?? stat.mtimeMs,
                encrypted: name.endsWith(ENCRYPTED_BACKUP_EXTENSION),
            });
        } catch {
            // vanished or not readable: not a candidate
        }
    }
    return backups;
}

/**
 * The newest backup that can be restored. An encrypted one only if its password can be had without asking
 *
 * @param backups the backups found
 * @param canDecrypt whether there is a password for encrypted backups
 * @returns the backup, and the newer encrypted ones that were skipped for the lack of a password
 */
export function pickNewestBackup(
    backups: FoundBackup[],
    canDecrypt: boolean,
): { backup: FoundBackup | null; skippedEncrypted: FoundBackup[] } {
    // the newest first, and of the same time the one of the shorter path, so the choice does not depend on the order
    const sorted = [...backups].sort((a, b) => b.time - a.time || a.path.localeCompare(b.path));
    const skippedEncrypted: FoundBackup[] = [];

    for (const backup of sorted) {
        if (backup.encrypted && !canDecrypt) {
            skippedEncrypted.push(backup);
            continue;
        }
        return { backup, skippedEncrypted };
    }
    return { backup: null, skippedEncrypted };
}
