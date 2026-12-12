import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'fs-extra';
import {
    findBackupsInDir,
    findRestoreDirs,
    getMediaRoots,
    isBackupFileName,
    parseBackupTime,
    pickNewestBackup,
    RESTORE_DIR_NAME,
    selectMountableDevices,
    type FoundBackup,
    type LsblkDevice,
} from '@/lib/setup/restoreMedia.js';

describe('restore media', () => {
    describe('selectMountableDevices', () => {
        it('takes the partitions of a USB stick that is not mounted', () => {
            const devices: LsblkDevice[] = [
                {
                    path: '/dev/sda',
                    type: 'disk',
                    rm: true,
                    hotplug: true,
                    tran: 'usb',
                    fstype: null,
                    mountpoint: null,
                    children: [
                        { path: '/dev/sda1', type: 'part', rm: true, hotplug: true, fstype: 'vfat', mountpoint: null },
                        { path: '/dev/sda2', type: 'part', rm: true, hotplug: true, fstype: 'swap', mountpoint: null },
                    ],
                },
            ];
            assert.deepEqual(selectMountableDevices(devices), ['/dev/sda1']);
        });

        it('reads the flags of old versions of lsblk, which are strings', () => {
            const devices: LsblkDevice[] = [
                {
                    path: '/dev/sdb',
                    type: 'disk',
                    rm: '1',
                    hotplug: '1',
                    tran: null,
                    fstype: null,
                    mountpoint: null,
                    children: [{ path: '/dev/sdb1', type: 'part', rm: '1', fstype: 'exfat', mountpoint: null }],
                },
                {
                    path: '/dev/sdc',
                    type: 'disk',
                    rm: '0',
                    hotplug: '0',
                    tran: 'sata',
                    fstype: null,
                    mountpoint: null,
                    children: [{ path: '/dev/sdc1', type: 'part', rm: '0', fstype: 'ext4', mountpoint: null }],
                },
            ];
            assert.deepEqual(selectMountableDevices(devices), ['/dev/sdb1']);
        });

        it('leaves the disk of the system alone, also when it is connected by USB', () => {
            const devices: LsblkDevice[] = [
                {
                    path: '/dev/sda',
                    type: 'disk',
                    rm: false,
                    hotplug: true,
                    tran: 'usb',
                    fstype: null,
                    mountpoint: null,
                    children: [
                        { path: '/dev/sda1', type: 'part', fstype: 'vfat', mountpoint: '/boot/firmware' },
                        { path: '/dev/sda2', type: 'part', fstype: 'ext4', mountpoint: '/' },
                        { path: '/dev/sda3', type: 'part', fstype: 'ext4', mountpoint: null },
                    ],
                },
                {
                    path: '/dev/mmcblk0',
                    type: 'disk',
                    rm: false,
                    hotplug: false,
                    tran: null,
                    fstype: null,
                    mountpoint: null,
                    children: [{ path: '/dev/mmcblk0p1', type: 'part', fstype: 'vfat', mountpoint: null }],
                },
            ];
            assert.deepEqual(selectMountableDevices(devices), []);
        });

        it('takes a stick without a partition table, but no CD or loop device', () => {
            const devices: LsblkDevice[] = [
                { path: '/dev/sdd', type: 'disk', rm: true, tran: 'usb', fstype: 'vfat', mountpoint: null },
                { path: '/dev/sr0', type: 'rom', rm: true, tran: 'usb', fstype: 'iso9660', mountpoint: null },
                { path: '/dev/loop0', type: 'loop', rm: false, fstype: 'squashfs', mountpoint: null },
            ];
            assert.deepEqual(selectMountableDevices(devices), ['/dev/sdd']);
        });
    });

    describe('backup files', () => {
        it('knows the names of iobroker backup and backitup, also encrypted', () => {
            assert.equal(isBackupFileName('2026_12_10-01_30_12_backupiobroker.tar.gz'), true);
            assert.equal(isBackupFileName('iobroker_2026_12_10-01_30_12_backupiobroker.tar.gz'), true);
            assert.equal(isBackupFileName('2026_12_10-01_30_12_backupiobroker.tar.gz.enc'), true);
            assert.equal(isBackupFileName('homematic_2026_12_10-01_30_12_3.89.tar.sbk'), false);
            assert.equal(isBackupFileName('javascripts_2026_12_10-01_30_12_backupiobroker.zip'), false);
        });

        it('takes the time from the name', () => {
            assert.equal(
                parseBackupTime('iobroker_2026_12_10-01_30_12_backupiobroker.tar.gz'),
                new Date(2026, 11, 10, 1, 30, 12).getTime(),
            );
            assert.equal(parseBackupTime('my_backupiobroker.tar.gz'), null);
        });

        /**
         * A found backup
         *
         * @param name the name of the file
         * @param time when it was made
         * @param encrypted whether it is encrypted
         */
        function backup(name: string, time: number, encrypted = false): FoundBackup {
            return { path: `/media/stick/${RESTORE_DIR_NAME}/${name}`, time, encrypted };
        }

        it('picks the newest backup', () => {
            const { backup: picked } = pickNewestBackup([backup('a', 1), backup('c', 3), backup('b', 2)], false);
            assert.equal(picked?.path, backup('c', 3).path);
        });

        it('skips a newer encrypted backup without a password', () => {
            const backups = [backup('old', 1), backup('new.enc', 2, true)];

            const without = pickNewestBackup(backups, false);
            assert.equal(without.backup?.path, backup('old', 1).path);
            assert.deepEqual(
                without.skippedEncrypted.map(b => b.path),
                [backup('new.enc', 2).path],
            );

            const withPassword = pickNewestBackup(backups, true);
            assert.equal(withPassword.backup?.path, backup('new.enc', 2).path);
            assert.deepEqual(withPassword.skippedEncrypted, []);
        });

        it('finds nothing without a backup', () => {
            assert.deepEqual(pickNewestBackup([backup('only.enc', 1, true)], false).backup, null);
            assert.deepEqual(pickNewestBackup([], true).backup, null);
        });
    });

    describe('folders', () => {
        let root: string;

        beforeEach(async () => {
            root = await fs.mkdtemp(path.join(os.tmpdir(), 'restore-media-'));
        });

        afterEach(async () => {
            await fs.rm(root, { recursive: true, force: true });
        });

        it('finds the folder on a drive up to the given depth', async () => {
            // /media/<label>, /media/<user>/<label> and one level too deep
            await fs.ensureDir(path.join(root, 'STICK', RESTORE_DIR_NAME));
            await fs.ensureDir(path.join(root, 'pi', 'BACKUP', RESTORE_DIR_NAME));
            await fs.ensureDir(path.join(root, 'a', 'b', 'c', RESTORE_DIR_NAME));

            const found = await findRestoreDirs([root, path.join(root, 'missing')], 2);

            assert.deepEqual(found.sort(), [
                path.join(root, 'STICK', RESTORE_DIR_NAME),
                path.join(root, 'pi', 'BACKUP', RESTORE_DIR_NAME),
            ]);
        });

        it('finds the folder in the root itself at depth 0', async () => {
            await fs.ensureDir(path.join(root, RESTORE_DIR_NAME));
            await fs.ensureDir(path.join(root, 'sub', RESTORE_DIR_NAME));

            assert.deepEqual(await findRestoreDirs([root], 0), [path.join(root, RESTORE_DIR_NAME)]);
        });

        it('lists the backups of a folder with their times', async () => {
            const dir = path.join(root, RESTORE_DIR_NAME);
            await fs.ensureDir(path.join(dir, 'sub_backupiobroker.tar.gz'));
            await fs.writeFile(path.join(dir, 'iobroker_2026_12_10-01_30_12_backupiobroker.tar.gz'), 'x');
            await fs.writeFile(path.join(dir, 'restored_backupiobroker.tar.gz.enc'), 'x');
            await fs.writeFile(path.join(dir, 'notes.txt'), 'x');

            const backups = (await findBackupsInDir(dir)).sort((a, b) => a.path.localeCompare(b.path));

            assert.equal(backups.length, 2);
            assert.deepEqual(backups[0], {
                path: path.join(dir, 'iobroker_2026_12_10-01_30_12_backupiobroker.tar.gz'),
                time: new Date(2026, 11, 10, 1, 30, 12).getTime(),
                encrypted: false,
            });
            assert.equal(backups[1].path, path.join(dir, 'restored_backupiobroker.tar.gz.enc'));
            assert.equal(backups[1].encrypted, true);
            // without a time in its name, the time of the file
            assert.ok(Math.abs(backups[1].time - Date.now()) < 60_000);
        });

        it('looks below /media, /run/media and /mnt on Linux and in the drives on Windows', () => {
            assert.deepEqual(getMediaRoots('linux'), { roots: ['/media', '/run/media', '/mnt'], depth: 2 });
            const windows = getMediaRoots('win32');
            assert.equal(windows.depth, 0);
            assert.equal(windows.roots[0], 'C:\\');
            assert.equal(windows.roots.at(-1), 'Z:\\');
        });
    });
});
