import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import fs from 'fs-extra';
import sinon from 'sinon';
import {
    FolderReader,
    FolderReceiver,
    MAX_FILE_SIZE,
    getInstanceFolders,
    normalizeFolder,
    type FolderFile,
} from './folders.js';
import { ReplicationClient } from './replicationClient.js';
import { ReplicationServer } from './replicationServer.js';

const KEY = randomBytes(32);

describe('Directories of the instances', function () {
    this.timeout(20_000);

    // the redundancy only works on Linux, and Windows has other paths, rights and links
    before(function () {
        process.platform === 'win32' && this.skip();
    });

    let dir: string;
    let master: string;
    let slave: string;
    let reader: FolderReader;
    const folders = ['zigbee.0', 'zigbee_0', 'shared/key.pem'];

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iobroker-folders-'));
        master = path.join(dir, 'master');
        slave = path.join(dir, 'slave');
        fs.ensureDirSync(slave);
        reader = new FolderReader(master, () => folders);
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
                shared: [],
            },
        );
        // every host has its own ones, but only if the instance runs on both
        const redundancy = { supportedModes: ['warm'], files: ['sqlite'], ownFiles: ['recorder.%INSTANCE%', 'sqlite'] };
        for (const [mode, expected] of [
            ['warm', []],
            ['cold', ['recorder.0', 'sqlite']],
        ]) {
            const recorder = create('recorder.0', { mode: 'daemon', redundancy: { ...redundancy, mode } });
            assert.deepEqual(getInstanceFolders([recorder], 'pair', '/data').folders, expected);
        }
        const history = create('history.0', {});
        for (const [storeDir, folders, skipped] of [
            ['values/', ['history.0', 'values'], []],
            ['/data/values', ['history.0', 'values'], []],
            ['/mnt/disk/values/', ['history.0'], ['/mnt/disk/values']],
        ]) {
            history.native = { storeDir };
            assert.deepEqual(getInstanceFolders([history], 'pair', '/data'), { folders, skipped, shared: [] });
            // the directory of the settings is an own one too
            const own = create('history.0', {
                mode: 'daemon',
                redundancy: { mode: 'warm', supportedModes: ['warm'], ownFiles: ['history'] },
            });
            own.native = { storeDir };
            assert.deepEqual(getInstanceFolders([own], 'pair', '/data'), {
                folders: ['history.0'],
                skipped: [],
                shared: [],
            });
            // another instance does not change it below this one
            const cold = create('history.1', {
                mode: 'daemon',
                redundancy: { mode: 'cold', supportedModes: ['warm'], ownFiles: ['history'] },
            });
            cold.native = { storeDir };
            for (const instances of [
                [own, cold],
                [cold, own],
            ]) {
                assert.deepEqual(getInstanceFolders(instances, 'pair', '/data'), {
                    folders: ['history.0', 'history.1'],
                    skipped: [],
                    shared: [`/${storeDir.includes('mnt') ? 'mnt/disk' : 'data'}/values`],
                });
            }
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
            const { isComplete } = await receiver.apply(await reader.list(), file => {
                requested.push(file.path);
                return reader.read(file);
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
        const list = await reader.list();
        write(master, 'zigbee.0/shepherd.db', 'half of the dev');
        assert.deepEqual(await receiver.apply(list, file => reader.read(file)), {
            isComplete: false,
            hasMore: false,
        });
        assert.equal(read(slave)['zigbee.0/shepherd.db'], undefined);
    });

    it('start with the ones that have the least to copy, and go on later if it takes too long', async () => {
        for (let i = 0; i < 5; i++) {
            write(master, `history/${i}.json`, `[${i}, "a long list of values"]`);
        }
        const all = new FolderReader(master, () => ['history', ...folders]);
        write(slave, 'history/3.json', 'own');
        const receiver = new FolderReceiver(slave);
        const requested: string[] = [];
        const copy = async (limit: number): Promise<{ isComplete: boolean; hasMore: boolean }> => {
            requested.length = 0;
            return receiver.apply(
                await all.list(),
                file => {
                    requested.push(file.path);
                    return all.read(file);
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
            receiver.apply(await reader.list(), file => reader.read(file));
        assert.deepEqual(await copy(), { isComplete: false, hasMore: false });
        assert.equal(read(slave)['zigbee.0/backup/1.json'], '{}');
        assert.equal(read(slave)['zigbee.0/shepherd.db'], 'devices');
        assert.deepEqual(Object.keys(receiver.problems), ['shared/key.pem']);
        assert.match(receiver.problems['shared/key.pem'], /cannot be copied: /);

        fs.unlinkSync(path.join(slave, 'shared'));
        assert.deepEqual(await copy(), { isComplete: true, hasMore: false });
        assert.deepEqual(receiver.problems, {});
    });

    it('do not keep the master busy if nothing can be written, and the files that failed are the last ones', async () => {
        for (let i = 0; i < 4; i++) {
            write(master, `zigbee_0/${i}`, `${i}`);
        }
        // a directory that is not empty has the name of each file
        for (const name of ['0', '1', '2']) {
            fs.ensureDirSync(path.join(slave, `zigbee_0/${name}/x`));
        }
        const receiver = new FolderReceiver(slave);
        const requested: string[] = [];
        const copy = async (limit: number): Promise<{ isComplete: boolean; hasMore: boolean }> => {
            requested.length = 0;
            const now = performance.now();
            const clock = sinon.stub(performance, 'now').callsFake(() => now + requested.length);
            try {
                return await receiver.apply(
                    await reader.list(),
                    file => {
                        requested.push(file.path);
                        if (requested.length >= limit) {
                            // the time is over
                            clock.callsFake(() => now + 60_000);
                        }
                        return reader.read(file);
                    },
                    () => false,
                );
            } finally {
                clock.restore();
            }
        };
        // 3 of 7 files cannot be written. In the end they need all the time of a round
        for (let i = 0; i < 4; i++) {
            await copy(3);
        }
        assert.deepEqual(requested.sort(), ['zigbee_0/0', 'zigbee_0/1', 'zigbee_0/2']);
        assert.deepEqual(await copy(2), { isComplete: false, hasMore: false }, 'there is a pause');
        assert.match(Object.values(receiver.problems)[0], /cannot be copied, and 2 others: /);
        assert.equal(Object.keys(read(slave)).length, 4, 'everything else is there');
        write(master, 'zigbee.0/new', '');
        assert.deepEqual(await copy(1), { isComplete: false, hasMore: true }, 'something was copied');
        assert.deepEqual(requested, ['zigbee.0/new']);
        assert.match(Object.values(receiver.problems)[0], /cannot be copied, and 2 others: /);
    });

    it('stay on the slave if the master cannot read them', async () => {
        const receiver = new FolderReceiver(slave);
        const copy = async (): Promise<{ isComplete: boolean; hasMore: boolean }> =>
            receiver.apply(await reader.list(), file => reader.read(file));
        const getProblems = (): Record<string, string> => reader.problems;
        write(master, 'zigbee_0/state/1.json', '1');
        write(master, 'zigbee_0/state/2.json', '2');
        write(master, 'zigbee_0/other', '3');
        await copy();
        const all = read(slave);

        // the directory of an instance is on a disk that is not there
        fs.moveSync(path.join(master, 'zigbee.0'), path.join(dir, 'disk'));
        fs.symlinkSync(path.join(dir, 'disk'), path.join(master, 'zigbee.0'));
        fs.moveSync(path.join(dir, 'disk'), path.join(dir, 'disk2'));
        await copy();
        assert.deepEqual(read(slave), all);
        assert.deepEqual(getProblems(), {
            'zigbee.0':
                'cannot be read on the master, so it is not copied: it is a link to something that does not exist',
        });
        fs.moveSync(path.join(dir, 'disk2'), path.join(dir, 'disk'));
        await copy();
        assert.deepEqual(getProblems(), {});

        if (process.getuid?.() === 0) {
            // nobody can forbid it root
            return;
        }
        fs.chmodSync(path.join(master, 'zigbee_0/state'), 0);
        fs.removeSync(path.join(master, 'zigbee_0/other'));
        await copy();
        delete all['zigbee_0/other'];
        assert.deepEqual(read(slave), all, 'only what was really removed is gone');
        assert.match(getProblems()['zigbee_0/state'], /^cannot be read on the master, so it is not copied: EACCES/);
        fs.chmodSync(path.join(master, 'zigbee_0/state'), 0o755);

        fs.chmodSync(path.join(master, 'zigbee_0/state/1.json'), 0);
        write(master, 'zigbee_0/state/1.json.tmp', 'new');
        fs.renameSync(path.join(master, 'zigbee_0/state/1.json.tmp'), path.join(master, 'zigbee_0/state/1.json'));
        fs.chmodSync(path.join(master, 'zigbee_0/state/1.json'), 0);
        assert.equal((await copy()).isComplete, false);
        assert.deepEqual(await copy(), { isComplete: true, hasMore: false }, 'it does not ask for it all the time');
        assert.deepEqual(read(slave), all);
        assert.match(getProblems()['zigbee_0/state/1.json'], /EACCES/);
        write(master, 'zigbee_0/state/1.json.tmp', 'newer');
        fs.renameSync(path.join(master, 'zigbee_0/state/1.json.tmp'), path.join(master, 'zigbee_0/state/1.json'));
        await copy();
        assert.equal(read(slave)['zigbee_0/state/1.json'], 'newer');
        assert.deepEqual(getProblems(), {});
    });

    it('can be links to another disk on both hosts, but links in them are not copied', async () => {
        const requested: string[] = [];
        const receiver = new FolderReceiver(slave);
        const copy = async (): Promise<{ isComplete: boolean; hasMore: boolean }> => {
            requested.length = 0;
            return receiver.apply(await reader.list(), file => {
                requested.push(file.path);
                return reader.read(file);
            });
        };
        for (const host of [master, slave]) {
            const disk = path.join(dir, `disk of ${path.basename(host)}`);
            fs.ensureDirSync(path.join(disk, 'lost+found'));
            fs.symlinkSync(disk, path.join(host, 'zigbee_0'));
        }
        write(master, 'zigbee_0/data/1.json', '1');
        write(master, 'zigbee_0/2.json', '2');
        // the master has a directory there, the slave a link
        write(dir, 'elsewhere/1.json', 'old');
        write(dir, 'elsewhere/3.json', '3');
        fs.symlinkSync(path.join(dir, 'elsewhere'), path.join(slave, 'zigbee_0/data'));
        fs.symlinkSync(path.join(dir, 'elsewhere'), path.join(master, 'zigbee.0/videos'));
        fs.symlinkSync(path.join(dir, 'elsewhere/3.json'), path.join(master, 'zigbee.0/3.json'));
        write(slave, 'zigbee.0/videos/old', 'it was a directory before');

        assert.deepEqual(await copy(), { isComplete: true, hasMore: false });
        const disk = read(path.join(dir, 'disk of slave'));
        assert.deepEqual(disk, { 'data/1.json': '1', '2.json': '2' });
        assert.ok(fs.lstatSync(path.join(slave, 'zigbee_0')).isSymbolicLink());
        assert.deepEqual(read(path.join(dir, 'elsewhere')), { '1.json': 'old', '3.json': '3' });
        assert.deepEqual(reader.links, ['zigbee.0/3.json', 'zigbee.0/videos']);
        assert.deepEqual(reader.problems, {});
        assert.equal(read(slave)['zigbee.0/videos/old'], 'it was a directory before');

        fs.removeSync(path.join(master, 'zigbee_0/2.json'));
        await copy();
        assert.deepEqual(requested, []);
        assert.deepEqual(read(path.join(dir, 'disk of slave')), { 'data/1.json': '1' });

        // never what belongs to js-controller
        write(master, 'iobroker.json', 'secret');
        fs.unlinkSync(path.join(master, 'zigbee_0'));
        for (const target of [master, dir, path.join(master, 'iobroker.json')]) {
            fs.symlinkSync(target, path.join(master, 'zigbee_0'));
            await copy();
            assert.deepEqual(requested, []);
            assert.match(reader.problems.zigbee_0, /it is a link to the data of js-controller/);
            fs.unlinkSync(path.join(master, 'zigbee_0'));
        }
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
            folders: reader,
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

    it('have a connection the master uses to restart or to update the slave too', async () => {
        const action = { type: 'controller', version: '8.2.0', adminInstance: 0 } as const;
        const logger = { silly() {}, debug() {}, info() {}, warn() {}, error() {} };
        const server = new ReplicationServer({
            channels: {},
            folders: reader,
            isSource: () => true,
            canSlaveTakeOver: () => true,
            key: KEY,
            logger,
            logPrefix: 'master',
        });
        const port = await server.listen(0, '127.0.0.1');
        await assert.rejects(server.restartSlave(action), /not connected/);

        const restarts: unknown[] = [];
        let error: string | null = 'not allowed';
        const channel = { log: { position: { epoch: 0, epochId: '', seq: 0 } } } as any;
        const client = new ReplicationClient({
            channels: { objects: channel, states: channel, files: channel },
            folders: new FolderReceiver(slave),
            addresses: [{ host: '127.0.0.1', port }],
            key: KEY,
            logger,
            logPrefix: 'slave',
            getInfo: () => Promise.resolve({ version: '1', problems: {}, devices: [] }),
            restart: value => (error ? Promise.reject(new Error(error)) : Promise.resolve(void restarts.push(value))),
        });
        client.start();
        try {
            for (let i = 0; i < 100 && !server.slaveInfo; i++) {
                await wait(20);
            }
            await assert.rejects(server.restartSlave(action), /^Error: not allowed$/);
            error = null;
            await server.restartSlave(action);
            assert.deepEqual(restarts, [action]);
        } finally {
            await client.close();
            await server.close();
        }
    });
});
