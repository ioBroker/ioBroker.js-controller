import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import fs from 'fs-extra';
import {
    BackupReader,
    BackupReceiver,
    MIN_FREE_SPACE,
    PART_SIZE,
    SETTLE_TIME,
    type BackupFile,
    type BackupList,
} from './backupFiles.js';
import { FolderReader, FolderReceiver } from './folders.js';
import { findNetworkDrive } from './networkDrive.js';
import { ReplicationClient } from './replicationClient.js';
import { ReplicationServer } from './replicationServer.js';

const KEY = randomBytes(32);
const HOUR = 3_600_000;
const [A, B, C] = ['a', 'b', 'c'].map(name => `iobroker_${name}_backupiobroker.tar.gz`);

describe('Backups', function () {
    this.timeout(20_000);

    let dir: string;
    let master: string;
    let slave: string;
    let reader: BackupReader;
    let receiver: BackupReceiver;

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iobroker-backups-'));
        master = path.join(dir, 'master', 'backups');
        slave = path.join(dir, 'slave', 'backups');
        fs.ensureDirSync(path.join(dir, 'slave'));
        reader = new BackupReader(master);
        receiver = createReceiver();
    });

    afterEach(() => fs.remove(dir));

    function createReceiver(getFreeSpace?: () => Promise<number>): BackupReceiver {
        return new BackupReceiver({ dir: slave, recordFile: path.join(dir, 'slave', 'record.json'), getFreeSpace });
    }

    /**
     * Create a backup
     *
     * @param host its directory with backups
     * @param name name of the file
     * @param content its content
     * @param age age in ms
     */
    function write(host: string, name: string, content: string | Buffer, age = HOUR): void {
        const file = path.join(host, name);
        const time = (Date.now() - age) / 1_000;
        fs.outputFileSync(file, content);
        fs.utimesSync(file, time, time);
    }

    function read(host: string): Record<string, string> {
        const names = fs.existsSync(host) ? fs.readdirSync(host).sort() : [];
        return Object.fromEntries(names.map(name => [name, fs.readFileSync(path.join(host, name), 'utf8')]));
    }

    /**
     * Copy everything once
     *
     * @param onPart called before a part is read
     */
    async function sync(onPart?: (file: BackupFile, offset: number) => void): Promise<void> {
        const list = await reader.list();
        assert.ok(list);
        await receiver.apply(structuredClone(list), (file, offset) => {
            onPart?.(file, offset);
            return reader.read(file, offset);
        });
    }

    it('are the same on the slave, and the last one is the first to be copied', async () => {
        const content = randomBytes(PART_SIZE * 1.3).toString('hex');
        write(master, A, content, 3 * HOUR);
        write(master, B, 'last', HOUR);
        write(master, C, '', 2 * HOUR);
        fs.chmodSync(path.join(master, A), 0o640);
        write(master, 'logs.txt', 'a file of backitup');
        write(master, 'sqlite_1_backupiobroker.sql', 'not packed yet');
        write(master, 'zigbee2mqtt_tmp/data.zip', 'temporary too');

        const parts: [string, number][] = [];
        await sync(({ name }, offset) => parts.push([name, offset]));
        assert.deepEqual(parts, [[B, 0], ...[0, 1, 2].map((i): [string, number] => [A, i * PART_SIZE])]);
        assert.deepEqual(read(slave), { [A]: content, [B]: 'last', [C]: '' });
        const [from, to] = [master, slave].map(host => fs.statSync(path.join(host, A)));
        assert.equal(to.mode, from.mode);
        assert.ok(Math.abs(to.mtimeMs - from.mtimeMs) < 2);
        const size = content.length + 4;
        assert.deepEqual(receiver.progress, { files: 3, size, missingFiles: 0, missingSize: 0 });
        assert.deepEqual(receiver.problems, {});
        assert.equal(receiver.currentFile, null);

        await sync(() => assert.fail('nothing is missing'));
    });

    it('are not copied while they are written', async () => {
        write(master, A, 'complete');
        await sync();
        write(master, A, 'complete, and changed now', 0);
        write(master, B, 'incomplet', SETTLE_TIME / 2);
        assert.deepEqual(await reader.list(), { files: [], changing: [A, B] });
        await sync();
        assert.deepEqual(read(slave), { [A]: 'complete' });
    });

    it('are only removed on the slave if both hosts had them', async () => {
        write(slave, 'own.tar.gz', 'made before this host belonged to the pair');
        for (const name of [A, B, C]) {
            write(master, name, name);
        }
        // e.g. made while this host was the master itself
        fs.copySync(path.join(master, C), path.join(slave, C), { preserveTimestamps: true });
        await sync();
        assert.deepEqual(Object.keys(read(slave)), [A, B, C, 'own.tar.gz']);

        fs.removeSync(path.join(master, A));
        fs.removeSync(path.join(master, C));
        // it still knows it after a restart
        receiver = createReceiver();
        await sync();
        assert.deepEqual(Object.keys(read(slave)), [B, 'own.tar.gz']);
        assert.deepEqual(receiver.progress, { files: 1, size: B.length, missingFiles: 0, missingSize: 0 });

        // the disk of the master is new, or somebody has deleted everything
        fs.removeSync(master);
        await sync();
        assert.deepEqual(Object.keys(read(slave)), [B, 'own.tar.gz']);

        // and as soon as there is a new one, it is only one of many again
        write(master, A, 'new');
        await sync();
        assert.deepEqual(read(slave), { [A]: 'new', 'own.tar.gz': 'made before this host belonged to the pair' });
    });

    it('do not replace another backup with the same name that only the slave has', async () => {
        write(master, A, 'of the master');
        write(slave, A, 'of the slave');
        await sync();
        assert.deepEqual(read(slave), { [`former_${A}`]: 'of the slave', [A]: 'of the master' });

        write(master, A, 'the master has made it again', 2 * HOUR);
        await sync();
        assert.deepEqual(read(slave), { [`former_${A}`]: 'of the slave', [A]: 'the master has made it again' });
    });

    it('do not fill the disk of the slave', async () => {
        write(master, A, 'x'.repeat(2_000), 2 * HOUR);
        write(master, B, 'x'.repeat(1_000), HOUR);
        let free = MIN_FREE_SPACE + 2_500;
        receiver = createReceiver(() => Promise.resolve(free - (B in read(slave) ? 1_000 : 0)));
        await sync();
        assert.deepEqual(Object.keys(read(slave)), [B]);
        assert.deepEqual(receiver.problems, { [A]: 'there is not enough space for the backup (1 MB)' });

        free += 500;
        await sync();
        assert.deepEqual(Object.keys(read(slave)), [A, B]);
        assert.deepEqual(receiver.problems, {});
    });

    it('leave nothing behind if they change while they are copied', async () => {
        write(master, A, randomBytes(PART_SIZE).toString('hex'));
        await sync((_, offset) => offset && write(master, A, 'changed', 0));
        assert.deepEqual(read(slave), {});
        assert.deepEqual(receiver.problems, {});
        assert.equal(await reader.read({ name: '../../key.tar.gz', size: 0, mtime: 0, mode: 0 }, 0), null);
    });

    it('say it if they cannot be written', async () => {
        write(master, A, 'content');
        fs.outputFileSync(slave, 'a file and not a directory');
        await sync();
        assert.match(receiver.problems[slave], /^the file cannot be copied: EEXIST/);

        // e.g. the user has repaired it
        fs.removeSync(slave);
        await sync();
        assert.deepEqual(read(slave), { [A]: 'content' });
        assert.deepEqual(receiver.problems, {});
    });

    it('stay where they are if they are on a network drive', async function () {
        if (process.platform === 'win32') {
            // it reads the list of Linux
            this.skip();
        }
        const mounts = path.join(dir, 'mountinfo');
        const nas = path.join(dir, 'my nas');
        fs.ensureDirSync(path.join(nas, 'backups'));
        fs.writeFileSync(
            mounts,
            [
                '22 1 8:1 / / rw,relatime shared:1 - ext4 /dev/sda1 rw',
                `30 22 0:45 / ${nas.replaceAll(' ', '\\040')} rw,relatime - cifs //nas/backup rw,vers=3.0`,
                `31 22 0:46 / ${dir}/usb rw - fuseblk /dev/sdb1 rw`,
                // the first one is hidden by the second one
                `32 22 0:47 / ${dir}/disk rw - nfs4 nas:/disk rw`,
                `33 22 8:17 / ${dir}/disk rw - ext4 /dev/sdb1 rw`,
                '',
            ].join('\n'),
        );
        fs.symlinkSync(path.join('my nas', 'backups'), path.join(dir, 'link'));
        fs.symlinkSync('loop', path.join(dir, 'loop'));
        const find = (name: string): Promise<string | null> => findNetworkDrive(path.join(dir, name), mounts);
        assert.equal(await find('my nas'), 'cifs');
        assert.equal(await find('my nas/backups/missing'), 'cifs');
        assert.equal(await find('link'), 'cifs');
        assert.equal(await find('link/2026'), 'cifs');
        for (const name of ['my nas 2', 'usb', 'disk/backups', 'missing', 'loop', 'master/backups']) {
            assert.equal(await find(name), null, name);
        }
        assert.equal(await findNetworkDrive(master, path.join(dir, 'missing')), null);
        assert.equal(await findNetworkDrive(master), null);
        assert.equal(reader.isOnNetworkDrive, false);
    });

    it('are copied over the network, and nobody waits for them if the slave becomes the master', async () => {
        const logger = { silly() {}, debug() {}, info() {}, warn() {}, error() {} };
        let isSlow = false;
        const server = new ReplicationServer({
            channels: {},
            folders: new FolderReader(path.dirname(master), () => []),
            backups: {
                list: (): Promise<BackupList | null> => reader.list(),
                read: (file, offset) => (isSlow && offset ? new Promise(() => {}) : reader.read(file, offset)),
            },
            isSource: () => true,
            canSlaveTakeOver: () => true,
            key: KEY,
            logger,
            logPrefix: 'master',
        });
        const port = await server.listen(0, '127.0.0.1');
        const channel = { log: { position: { epoch: 0, epochId: '', seq: 0 } } } as any;
        const connect = (): ReplicationClient => {
            const client = new ReplicationClient({
                channels: { objects: channel, states: channel, files: channel },
                folders: new FolderReceiver(path.dirname(slave)),
                backups: receiver,
                addresses: [{ host: '127.0.0.1', port }],
                key: KEY,
                logger,
                logPrefix: 'slave',
            });
            client.start();
            return client;
        };
        const content = randomBytes(3_000_000).toString('hex');
        write(master, A, content);
        let client = connect();
        try {
            for (let i = 0; i < 200 && !read(slave)[A]; i++) {
                await wait(20);
            }
            assert.ok(read(slave)[A] === content);
            await client.close();

            isSlow = true;
            write(master, B, content);
            client = connect();
            for (let i = 0; i < 200 && receiver.currentFile !== B; i++) {
                await wait(20);
            }
            assert.equal(receiver.currentFile, B);
            const start = performance.now();
            await client.close();
            assert.ok(performance.now() - start < 1_000);
            await wait(100);
            assert.deepEqual(Object.keys(read(slave)), [A]);
        } finally {
            await client.close();
            await server.close();
        }
    });
});
