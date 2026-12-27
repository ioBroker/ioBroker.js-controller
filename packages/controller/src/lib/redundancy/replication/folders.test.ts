import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import fs from 'fs-extra';
import {
    FolderReceiver,
    MAX_FILE_SIZE,
    getInstanceFolders,
    listFolders,
    normalizeFolder,
    readFolderFile,
    type FolderFile,
} from './folders.js';
import { ReplicationClient } from './replicationClient.js';
import { ReplicationServer } from './replicationServer.js';

const KEY = randomBytes(32);

describe('Directories of the instances', function () {
    this.timeout(20_000);

    let dir: string;
    let master: string;
    let slave: string;
    const folders = ['zigbee.0', 'zigbee_0', 'shared/key.pem'];

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iobroker-folders-'));
        master = path.join(dir, 'master');
        slave = path.join(dir, 'slave');
        fs.ensureDirSync(slave);
        write(master, 'zigbee.0/shepherd.db', 'devices');
        write(master, 'zigbee.0/backup/1.json', '{}');
        write(master, 'shared/key.pem', 'key');
        write(master, 'shared/other.txt', 'nobody needs it');
    });

    afterEach(() => fs.remove(dir));

    function write(host: string, name: string, content: string | Buffer): void {
        fs.outputFileSync(path.join(host, name), content);
    }

    /**
     * Get all files of a host
     *
     * @param host its data directory
     */
    function read(host: string): Record<string, string> {
        return Object.fromEntries(
            fs
                .readdirSync(host, { recursive: true, withFileTypes: true })
                .filter(entry => entry.isFile())
                .map(entry => path.join(entry.parentPath, entry.name))
                .map(file => [path.relative(host, file).replace(/\\/g, '/'), fs.readFileSync(file, 'utf8')]),
        );
    }

    it('are found in the settings of the instances', () => {
        const create = (id: string, common: object): ioBroker.InstanceObject =>
            ({ _id: `system.adapter.${id}`, common: { name: id.split('.')[0], host: 'pair', ...common } }) as any;
        assert.deepEqual(
            getInstanceFolders(
                [
                    create('zigbee.1', { dataFolder: 'zigbee_%INSTANCE%', redundancy: { files: ['a/%INSTANCE%/b/'] } }),
                    create('mqtt.0', { host: 'other' }),
                    create('history.0', { dataFolder: '/var/history', redundancy: { files: ['../x', 'files'] } }),
                ],
                'pair',
                '/opt/iobroker/iobroker-data',
            ),
            {
                folders: ['a/1/b', 'history', 'history.0', 'zigbee.1', 'zigbee_1'],
                skipped: ['/opt/iobroker/x', '/var/history'],
            },
        );
        const history = create('history.0', {});
        for (const [storeDir, folders, skipped] of [
            ['values/', ['history.0', 'values'], []],
            ['/data/values', ['history.0', 'values'], []],
            ['/mnt/disk/values/', ['history.0'], ['/mnt/disk/values']],
        ]) {
            history.native = { storeDir };
            assert.deepEqual(getInstanceFolders([history], 'pair', '/data'), { folders, skipped });
        }
    });

    it('are never somewhere else, or something that belongs to js-controller', () => {
        for (const folder of [
            '',
            '.',
            '..',
            '../a',
            'a/../../b',
            '/etc',
            'iobroker.json',
            './iobroker.json',
            'IOBROKER.json',
            'objects.jsonl',
            'states.jsonl.bak',
            'files/admin',
            'backup-objects',
            'backup-redundancy/folders',
        ]) {
            assert.equal(normalizeFolder(folder), null, folder);
        }
        assert.equal(normalizeFolder('mqtt.0\\certs\\'), 'mqtt.0/certs');
    });

    it('are the same on the slave, which keeps what it had before', async () => {
        const receiver = new FolderReceiver(slave);
        const requested: string[] = [];
        const copy = async (): Promise<boolean> => {
            requested.length = 0;
            const { isComplete } = await receiver.apply(await listFolders(master, folders), file => {
                requested.push(file.path);
                return readFolderFile(master, file);
            });
            return isComplete;
        };
        write(slave, 'zigbee.0/shepherd.db', 'old');
        write(slave, 'zigbee.0/old.json', '{}');
        write(slave, 'mqtt.0/file', 'not copied');

        assert.equal(await copy(), true);
        const expected = {
            'zigbee.0/shepherd.db': 'devices',
            'zigbee.0/backup/1.json': '{}',
            'shared/key.pem': 'key',
            'mqtt.0/file': 'not copied',
        };
        const { 'backup-redundancy': backups, ...own } = Object.groupBy(
            Object.entries(read(slave)),
            ([name]) => name.split('/')[0],
        );
        assert.deepEqual(Object.fromEntries(Object.values(own).flatMap(entries => entries ?? [])), expected);
        assert.deepEqual(backups?.map(([name, content]) => [name.split('/').slice(3).join('/'), content]).sort(), [
            ['zigbee.0/old.json', '{}'],
            ['zigbee.0/shepherd.db', 'old'],
        ]);

        await copy();
        assert.deepEqual(requested, [], 'only what is new is copied');

        await fs.remove(path.join(slave, 'backup-redundancy'));
        write(master, 'zigbee.0/shepherd.db', 'devices 2');
        await fs.remove(path.join(master, 'zigbee.0/backup'));
        await copy();
        assert.deepEqual(requested, ['zigbee.0/shepherd.db']);
        delete (expected as Record<string, string>)['zigbee.0/backup/1.json'];
        assert.deepEqual(read(slave), { ...expected, 'zigbee.0/shepherd.db': 'devices 2' });
    });

    it('do not get a file that is just being written', async () => {
        const receiver = new FolderReceiver(slave);
        const list = await listFolders(master, folders);
        write(master, 'zigbee.0/shepherd.db', 'half of the dev');
        assert.deepEqual(await receiver.apply(list, file => readFolderFile(master, file)), {
            isComplete: false,
            hasMore: false,
        });
        assert.equal(read(slave)['zigbee.0/shepherd.db'], undefined);
    });

    it('start with the ones that have the least to copy, and go on later if it takes too long', async () => {
        for (let i = 0; i < 5; i++) {
            write(master, `history/${i}.json`, `[${i}, "a long list of values"]`);
        }
        const all = ['history', ...folders];
        write(slave, 'history/3.json', 'own');
        const receiver = new FolderReceiver(slave);
        const requested: string[] = [];
        const copy = async (limit: number): Promise<{ isComplete: boolean; hasMore: boolean }> => {
            requested.length = 0;
            return receiver.apply(
                await listFolders(master, all),
                file => {
                    requested.push(file.path);
                    return readFolderFile(master, file);
                },
                () => requested.length >= limit,
            );
        };
        assert.deepEqual(await copy(7), { isComplete: false, hasMore: true });
        assert.ok(requested.slice(0, 3).every(name => !name.startsWith('history')));
        const missing = new Set(['0', '1', '2', '3', '4'].map(name => `history/${name}.json`));
        requested.forEach(name => missing.delete(name));
        assert.equal(missing.size, 1);

        // what has already come from the master must not replace the backup of the own files
        write(master, 'history/3.json', 'newer values');
        await copy(100);
        assert.deepEqual(new Set(requested), new Set([...missing, 'history/3.json']));
        assert.equal(read(slave)['history/3.json'], 'newer values');
        const backups = Object.entries(read(slave)).filter(([name]) => name.startsWith('backup-redundancy/'));
        assert.deepEqual(
            backups.map(([name, content]) => [name.split('/').slice(3).join('/'), content]),
            [['history/3.json', 'own']],
        );
    });

    it('are copied even if one file cannot be written', async () => {
        // files where the master has a directory, and the other way round
        write(slave, 'shared', 'nobody replaces it');
        write(slave, 'zigbee.0/shepherd.db/old', '');
        const receiver = new FolderReceiver(slave);
        const copy = async (): Promise<{ isComplete: boolean; hasMore: boolean }> =>
            receiver.apply(await listFolders(master, folders), file => readFolderFile(master, file));
        assert.deepEqual(await copy(), { isComplete: false, hasMore: false });
        assert.equal(read(slave)['zigbee.0/backup/1.json'], '{}');
        assert.equal(read(slave)['zigbee.0/shepherd.db'], 'devices');
        assert.deepEqual(Object.keys(receiver.problems), ['shared/key.pem']);
        assert.match(receiver.problems['shared/key.pem'], /cannot be copied: /);

        fs.unlinkSync(path.join(slave, 'shared'));
        assert.deepEqual(await copy(), { isComplete: true, hasMore: false });
        assert.deepEqual(receiver.problems, {});
    });

    it('do not get a file that is too large, or somewhere else', async () => {
        const receiver = new FolderReceiver(slave);
        const create = (name: string, size: number): FolderFile => ({ path: name, size, mtime: 0, mode: 0o644 });
        const requested: string[] = [];
        await receiver.apply(
            {
                folders: ['zigbee.0', '../other'],
                files: [
                    create('zigbee.0/huge.db', MAX_FILE_SIZE * 2),
                    create('zigbee.0/../../passwd', 1),
                    create('../other/file', 1),
                    create('mqtt.0/file', 1),
                ],
            },
            file => {
                requested.push(file.path);
                return Promise.resolve(null);
            },
        );
        assert.deepEqual(requested, []);
        assert.deepEqual(receiver.problems, {
            'zigbee.0/huge.db': 'the file is too large to be copied (128 MB)',
        });
    });

    it('are copied over the network, and at once if the master gives its role away', async () => {
        const logger = { silly() {}, debug() {}, info() {}, warn() {}, error() {} };
        const server = new ReplicationServer({
            channels: {},
            folders: { list: () => listFolders(master, folders), read: file => readFolderFile(master, file) },
            isSource: () => true,
            canSlaveTakeOver: () => true,
            key: KEY,
            logger,
            logPrefix: 'master',
        });
        const port = await server.listen(0, '127.0.0.1');
        await server.syncFolders();

        const channel = { log: { position: { epoch: 0, epochId: '', seq: 0 } } } as any;
        const client = new ReplicationClient({
            channels: { objects: channel, states: channel, files: channel },
            folders: new FolderReceiver(slave),
            addresses: [{ host: '127.0.0.1', port }],
            key: KEY,
            logger,
            logPrefix: 'slave',
        });
        client.start();
        try {
            for (let i = 0; i < 100 && !read(slave)['shared/key.pem']; i++) {
                await wait(20);
            }
            const large = randomBytes(5_000_000).toString('hex');
            write(master, 'zigbee.0/large', large);
            await server.syncFolders();
            assert.equal(read(slave)['zigbee.0/large'], large);
        } finally {
            await client.close();
            await server.close();
        }
        await server.syncFolders();
    });
});
