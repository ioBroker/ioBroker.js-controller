import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as objectsFile from '@iobroker/db-objects-file';
import * as objectsJsonl from '@iobroker/db-objects-jsonl';
import * as statesFile from '@iobroker/db-states-file';
import * as statesJsonl from '@iobroker/db-states-jsonl';
import type { ChangeLog, ChangeLogOptions, ChangeRecord, SubscriptionClient } from '@iobroker/db-base';

type StatesDb = statesFile.StatesInMemoryFileDB<SubscriptionClient>;
type ObjectsDb = objectsFile.ObjectsInMemoryFileDB<SubscriptionClient>;
/** Methods the tests call by the name of the operation */
type AnyClient = Record<string, (...args: unknown[]) => Promise<unknown>>;

/** An open database with its server and client */
interface OpenDb<TDb> {
    /** Client that is connected to the server */
    client: AnyClient;
    /** The database in the server */
    db: TDb;
    /** Close client and server */
    close: () => Promise<void>;
}

const FILE_ID = 'vis-2.0';
const USER = { user: 'system.user.admin' };

const errors: string[] = [];
const logger = {
    silly: () => {},
    debug: () => {},
    info: () => {},
    warn: () => {},
    // an empty database is reported as error too
    error: (message: string) => {
        if (!/Cannot load|last backup|Continue with empty|Cannot read system.config/i.test(message)) {
            errors.push(message);
        }
    },
};

let nextPort = 19_300;

/**
 * Open a database with its server and a client
 *
 * @param Server class of the server
 * @param type type of the database
 * @param serverName name of the property with the server
 * @param dataDir directory of the database
 * @param change called with every change the client has subscribed to
 */
async function openDb<TDb>(
    Server: new (settings: any) => any,
    type: string,
    serverName: string,
    dataDir: string,
    change: (id: string, value: any) => void = () => {},
): Promise<OpenDb<TDb>> {
    let client: any;
    await new Promise<void>(resolve => {
        client = new Server({
            connection: { type, host: '127.0.0.1', port: nextPort++, dataDir, options: {}, backup: { disabled: true } },
            logger,
            hostname: 'test',
            connected: () => resolve(),
            change,
        });
    });
    return { client, db: client[serverName], close: () => client.destroy() };
}

/**
 * Create a generator of numbers between 0 and 1 that gives the same numbers for the same seed
 *
 * @param seed the seed
 */
function createRandom(seed: number): () => number {
    return () => {
        seed = (seed + 0x6d2b79f5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
    };
}

/**
 * Get the content of a database
 *
 * @param db the database
 */
function getContent(db: StatesDb | ObjectsDb): Record<string, unknown> {
    const dataset = Reflect.get(db, 'dataset') as Record<string, unknown>;
    return Object.fromEntries(
        Object.keys(dataset)
            .sort()
            .map(id => [
                id,
                // the positions of the logs belong to one host
                JSON.parse(JSON.stringify(dataset[id]), (key, value) =>
                    key.startsWith('redundancy.') ? undefined : value,
                ),
            ]),
    );
}

/**
 * Get all files with their content and options
 *
 * @param db the database
 */
function getFiles(db: ObjectsDb): Record<string, unknown> {
    const root = Reflect.get(db, 'objectsDir') as string;
    const result: Record<string, unknown> = {};
    // the directory is created with the first file
    const entries = fs.existsSync(root) ? fs.readdirSync(root, { recursive: true, withFileTypes: true }) : [];
    for (const entry of entries) {
        const file = path.join(entry.parentPath, entry.name);
        const name = path.relative(root, file).replaceAll('\\', '/');
        // the options are compared as they are in memory, on the disk they are up to a second old
        if (entry.isFile() && !/^[^/]+\/_data\.json$/.test(name)) {
            result[name] = fs.readFileSync(file, 'hex');
        }
    }
    db._loadFileSettings(FILE_ID);
    result.options = JSON.parse(JSON.stringify((Reflect.get(db, 'fileOptions') as Record<string, unknown>)[FILE_ID]));
    return result;
}

/**
 * Get the changes a copy is missing
 *
 * @param log log of the master
 * @param copy log of the copy
 */
function getMissing(log: ChangeLog<any>, copy: ChangeLog<any>): ChangeRecord[] {
    const missing = log.since(copy.position);
    assert.ok(missing, 'the copy needs the whole database');
    return missing;
}

/**
 * Bring the files of a copy up to date
 *
 * @param master database of the master
 * @param log log of the master
 * @param copy database of the copy
 * @param copyLog log of the copy
 */
function syncFiles(master: ObjectsDb, log: ChangeLog<any>, copy: ObjectsDb, copyLog: ChangeLog<any>): void {
    for (const record of getMissing(log, copyLog)) {
        copy._applyFileChange(record, master._getFileContent(record));
    }
    assert.deepEqual(copyLog.position, log.position);
}

/**
 * Get the options for the log of a copy that is still empty, like its master was when its log started
 *
 * @param log log of the master
 */
function fromStart(log: ChangeLog<any>): ChangeLogOptions {
    return { position: { ...log.position, seq: 0 } };
}

for (const [type, States, Objects] of [
    ['jsonl', statesJsonl.Server, objectsJsonl.Server],
    ['file', statesFile.Server, objectsFile.Server],
] as const) {
    describe(`Change log of the ${type} databases`, function () {
        this.timeout(60_000);

        let dir: string;
        let open: OpenDb<unknown>[];

        const openStates = async (
            name: string,
            change?: (id: string, state: ioBroker.State | null) => void,
        ): Promise<OpenDb<StatesDb>> => {
            const db = await openDb<StatesDb>(States, type, 'statesServer', path.join(dir, name), change);
            open.push(db);
            return db;
        };
        const openObjects = async (name: string): Promise<OpenDb<ObjectsDb>> => {
            const db = await openDb<ObjectsDb>(Objects, type, 'objectsServer', path.join(dir, name));
            open.push(db);
            return db;
        };
        const closeAll = async (): Promise<void> => {
            for (const db of open.splice(0)) {
                await db.close();
            }
        };

        beforeEach(() => {
            errors.length = 0;
            open = [];
            dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iobroker-changes-'));
        });

        afterEach(async () => {
            await closeAll();
            fs.rmSync(dir, { recursive: true, force: true });
        });

        it('does nothing until it is enabled', async () => {
            const { db } = await openStates('master');
            const objects = await openObjects('master');

            assert.equal(Reflect.get(db, 'changeLog'), null);
            assert.equal(Reflect.get(objects.db, 'objectLog'), null);
            assert.equal(Reflect.get(objects.db, 'fileLog'), null);
            assert.throws(() => db._applyChange({ epoch: 0, epochId: '', seq: 1, change: '{}' }), /not enabled/);
        });

        for (const seed of [1, 2, 3, 4, 5]) {
            it(`gives an exact copy of the states (random changes ${seed})`, async () => {
                const random = createRandom(seed);
                const pick = <T>(values: T[]): T => values[Math.floor(random() * values.length)];
                const master = await openStates('master');
                const copy = await openStates('copy');
                const log = master.db._enableChangeLog();
                const copyLog = copy.db._enableChangeLog(fromStart(log));

                for (let i = 0; i < 3_000; i++) {
                    const id = `test.0.state${Math.floor(random() * 50)}`;
                    const action = random();
                    if (action < 0.75) {
                        const val = pick<ioBroker.StateValue>([i, `Größe ${i} 🚤`, true, null, '{"a":[1]}', '']);
                        const expire = random() < 0.1 ? 1_000 : undefined;
                        master.db._setStateDirect(
                            id,
                            { val, ack: random() < 0.5, ts: i, lc: i, from: 'test', q: 0 },
                            expire,
                        );
                    } else if (action < 0.95) {
                        master.db._delState(id);
                    } else {
                        master.db.setMeta(`meta${i % 5}`, `${i}`);
                    }
                    if (random() < 0.05) {
                        getMissing(log, copyLog).forEach(record => copy.db._applyChange(record));
                    }
                }
                getMissing(log, copyLog).forEach(record => copy.db._applyChange(record));

                const expected = getContent(master.db);
                assert.ok(Object.keys(expected).length > 10);
                assert.deepEqual(getContent(copy.db), expected);
                assert.deepEqual(copyLog.position, log.position);

                // the copy is still the same after both were stored and read again
                await closeAll();
                assert.deepEqual(getContent((await openStates('copy')).db), expected);
                assert.deepEqual(errors, []);
            });

            it(`gives an exact copy of the objects (random changes ${seed})`, async () => {
                const random = createRandom(seed);
                const master = await openObjects('master');
                const copy = await openObjects('copy');
                const log = master.db._enableChangeLogs().objects;
                const copyLog = copy.db._enableChangeLogs({ objects: fromStart(log) }).objects;

                for (let i = 0; i < 2_000; i++) {
                    const id = `test.0.object${Math.floor(random() * 50)}`;
                    const action = random();
                    if (action < 0.7) {
                        master.db._setObjectDirect(id, {
                            _id: id,
                            type: 'state',
                            common: {
                                name: { de: `Größe ${i}`, en: `Size ${i}` },
                                type: 'number',
                                role: 'value',
                                read: true,
                                write: false,
                                ...(random() < 0.05 ? { dontDelete: true } : undefined),
                            },
                            native: { i, nested: { list: [i, null, 'x'] } },
                        });
                    } else if (action < 0.95) {
                        try {
                            master.db._delObject(id);
                        } catch (e) {
                            assert.match(e.message, /non deletable/);
                        }
                    } else {
                        master.db.setMeta(`meta${i % 5}`, `${i}`);
                    }
                    if (random() < 0.05) {
                        getMissing(log, copyLog).forEach(record => copy.db._applyObjectChange(record));
                    }
                }
                getMissing(log, copyLog).forEach(record => copy.db._applyObjectChange(record));

                const expected = getContent(master.db);
                assert.ok(Object.keys(expected).length > 10);
                assert.deepEqual(getContent(copy.db), expected);
                assert.deepEqual(copyLog.position, log.position);

                await closeAll();
                assert.deepEqual(getContent((await openObjects('copy')).db), expected);
                assert.deepEqual(errors, []);
            });

            it(`gives an exact copy of the files (random changes ${seed})`, async function () {
                if (process.platform === 'win32') {
                    // It has other rules if a file and a directory get the same name, and a pair only works on Linux
                    this.skip();
                }
                const random = createRandom(seed);
                const pick = <T>(values: T[]): T => values[Math.floor(random() * values.length)];
                const master = await openObjects('master');
                const copy = await openObjects('copy');
                const log = master.db._enableChangeLogs().files;
                const copyLog = copy.db._enableChangeLogs({ files: fromStart(log) }).files;

                // few names, so files, directories and their new names often meet
                const names = [
                    'main',
                    'main/view.json',
                    'main/img',
                    'main/img/a.png',
                    'main-old',
                    'b.txt',
                    'main/b.txt',
                ];
                const refused = { count: 0 };

                for (let i = 0; i < 1_500; i++) {
                    const name = pick(names);
                    const action = random();
                    try {
                        if (action < 0.5) {
                            const data = random() < 0.5 ? `text ${i} ä` : Buffer.from([i % 256, 0, 255, 13, 10]);
                            master.db._writeFile(FILE_ID, name, data);
                        } else if (action < 0.6) {
                            master.db._setFileOptions(FILE_ID, name, {
                                mimeType: `test/${i}`,
                                acl: { owner: 'system.user.a', ownerGroup: 'system.group.b', permissions: i },
                            } as any);
                        } else if (action < 0.8) {
                            master.db._rename(FILE_ID, name, pick(names));
                        } else {
                            master.db._unlink(FILE_ID, name);
                        }
                    } catch {
                        // e.g. a directory with this name exists, or the file to rename does not
                        refused.count++;
                    }
                    // rarely, so many files are changed or gone when their content is read
                    if (random() < 0.05) {
                        syncFiles(master.db, log, copy.db, copyLog);
                        assert.deepEqual(getFiles(copy.db), getFiles(master.db));
                    }
                }
                syncFiles(master.db, log, copy.db, copyLog);
                assert.ok(refused.count < 1_000);

                const expected = getFiles(master.db);
                assert.deepEqual(getFiles(copy.db), expected);

                await closeAll();
                assert.deepEqual(getFiles((await openObjects('copy')).db), expected);
            });
        }

        it('copies everything a client of the server changes in the states', async () => {
            const master = await openStates('master');
            const copy = await openStates('copy');
            const log = master.db._enableChangeLog();
            const copyLog = copy.db._enableChangeLog(fromStart(log));

            await master.client.setState('test.0.a', { val: 1, ack: true });
            await master.client.setState('test.0.a', { val: 1, ack: true });
            await master.client.setState('test.0.a', { val: 2, ack: false });
            await master.client.setState('test.0.b', { val: 'x', ack: true, expire: 100 });
            await master.client.setRawState('test.0.raw', { val: 3, ack: true, ts: 1, lc: 1, from: 'x', q: 0 });
            await master.client.setState('test.0.gone', { val: 1, ack: true });
            await master.client.delState('test.0.gone');

            getMissing(log, copyLog).forEach(record => copy.db._applyChange(record));

            const content = getContent(copy.db);
            assert.deepEqual(content, getContent(master.db));
            const ids = Object.keys(content).filter(id => id.includes('test.0.'));
            assert.deepEqual(
                ids.map(id => id.replace(/^.*test/, 'test')),
                ['test.0.a', 'test.0.b', 'test.0.raw'],
            );
        });

        it('copies everything a client of the server changes in objects and files', async () => {
            const master = await openObjects('master');
            const copy = await openObjects('copy');
            const logs = master.db._enableChangeLogs();
            const copyLogs = copy.db._enableChangeLogs({
                objects: fromStart(logs.objects),
                files: fromStart(logs.files),
            });
            const { client } = master;

            await client.setObjectAsync(FILE_ID, {
                type: 'meta',
                common: { name: 'files', type: 'meta.user' },
                native: {},
            });
            await client.setObjectAsync('test.0.a', { type: 'channel', common: { name: 'a' }, native: {} });
            await client.extendObject('test.0.a', { common: { name: 'b' }, native: { c: 1 } });
            await client.setObjectAsync('test.0.gone', { type: 'channel', common: { name: 'a' }, native: {} });
            await client.delObjectAsync('test.0.gone');

            await client.writeFileAsync(FILE_ID, 'main/a.json', '{"ä":1}', USER);
            await client.writeFileAsync(FILE_ID, 'main/img/b.png', Buffer.from([1, 2, 0, 255]), USER);
            await client.writeFileAsync(FILE_ID, 'main-old/c.txt', 'c', USER);
            await client.writeFileAsync(FILE_ID, 'gone.txt', 'gone', USER);
            await client.writeFileAsync(FILE_ID, 'main/virtual.txt', '', { ...USER, virtualFile: true });
            await client.mkdirAsync(FILE_ID, 'folder', USER);
            await client.chmodFileAsync(FILE_ID, 'main/a.json', { ...USER, mode: 0x666 });
            await client.chownFileAsync(FILE_ID, 'main/a.json', {
                ...USER,
                owner: 'system.user.x',
                ownerGroup: 'system.group.x',
            });
            await client.unlinkAsync(FILE_ID, 'gone.txt', USER);
            await client.renameAsync(FILE_ID, 'main', 'new', USER);

            getMissing(logs.objects, copyLogs.objects).forEach(record => copy.db._applyObjectChange(record));
            syncFiles(master.db, logs.files, copy.db, copyLogs.files);

            const content = getContent(copy.db);
            assert.deepEqual(content, getContent(master.db));
            assert.ok(content['test.0.a']);
            assert.equal(content['test.0.gone'], undefined);

            const files = getFiles(copy.db);
            assert.deepEqual(files, getFiles(master.db));
            for (const name of ['new/a.json', 'new/img/b.png', 'main-old/c.txt']) {
                assert.ok(files[`${FILE_ID}/${name}`], `${name} is missing`);
            }
            assert.equal((files.options as any)['new/a.json'].acl.permissions, 0x666);
            assert.equal((files.options as any)['new/a.json'].acl.owner, 'system.user.x');
            assert.equal((files.options as any)['new/virtual.txt'].virtualFile, true);
            assert.deepEqual(errors, []);
        });

        it('copies files that were put on the disk directly', async () => {
            const master = await openObjects('master');
            const copy = await openObjects('copy');
            await master.client.setObjectAsync('_design/system', {
                language: 'javascript',
                views: { meta: { map: 'function(doc) { if (doc.type === "meta") emit(doc._id, doc) }' } },
            });
            await master.client.setObjectAsync(FILE_ID, { type: 'meta', common: { name: 'files' }, native: {} });
            await master.client.writeFileAsync(FILE_ID, 'main/a.json', '{}', USER);
            const log = master.db._enableChangeLogs().files;
            const copyLog = copy.db._enableChangeLogs({ files: { position: log.position } }).files;

            const root = path.join(dir, 'master', 'files', FILE_ID);
            fs.writeFileSync(path.join(root, 'main', 'direct.txt'), 'direct');
            master.db.syncFileDirectory();
            assert.equal(log.position.seq, 1);

            // not known to the database when its directory is renamed
            fs.writeFileSync(path.join(root, 'main', 'unknown.txt'), 'unknown');
            master.db._rename(FILE_ID, 'main', 'new');
            syncFiles(master.db, log, copy.db, copyLog);

            const files = getFiles(copy.db);
            assert.deepEqual(files, getFiles(master.db));
            assert.deepEqual(Object.keys(files.options as object).sort(), ['new/a.json', 'new/direct.txt']);
            assert.equal(files[`${FILE_ID}/new/unknown.txt`], Buffer.from('unknown').toString('hex'));
        });

        it('informs the subscribers of the copy', async () => {
            const received: unknown[] = [];
            const master = await openStates('master');
            const copy = await openStates('copy', (id, state) => received.push([id, state && state.val]));
            const log = master.db._enableChangeLog();
            const copyLog = copy.db._enableChangeLog(fromStart(log));
            await copy.client.subscribe('test.0.*');

            await master.client.setState('test.0.a', { val: 7, ack: true });
            await master.client.delState('test.0.a');
            getMissing(log, copyLog).forEach(record => copy.db._applyChange(record));
            await new Promise(resolve => setTimeout(resolve, 200));

            assert.deepEqual(received, [
                ['test.0.a', 7],
                ['test.0.a', null],
            ]);
        });

        it('lets a state expire only on the master, and after the takeover on the copy', async () => {
            const master = await openStates('master');
            const copy = await openStates('copy');
            const log = master.db._enableChangeLog();
            const copyLog = copy.db._enableChangeLog(fromStart(log));
            const sync = (): void => getMissing(log, copyLog).forEach(record => copy.db._applyChange(record));
            const getIds = (db: StatesDb): string[] => Object.keys(getContent(db)).filter(id => !id.startsWith('*'));
            const state = { val: 1, ack: true, ts: 1, lc: 1, from: 'test', q: 0 } as ioBroker.State;

            master.db._setStateDirect('first', { ...state }, 0.2);
            master.db._setStateDirect('second', { ...state }, 100);
            master.db._setStateDirect('third', { ...state }, 0.2);
            master.db._setStateDirect('third', { ...state });
            sync();
            await new Promise(resolve => setTimeout(resolve, 400));
            assert.deepEqual(getIds(master.db), ['second', 'third']);
            assert.deepEqual(getIds(copy.db), ['first', 'second', 'third']);
            sync();
            assert.deepEqual(getIds(copy.db), ['second', 'third']);

            master.db._setStateDirect('second', { ...state }, 0.2);
            sync();
            const position = copyLog.position;
            master.db._setReadOnly(true);
            copyLog.startEpoch(1);
            copy.db._setReadOnly(false);
            await new Promise(resolve => setTimeout(resolve, 400));
            assert.deepEqual(getIds(copy.db), ['third']);
            assert.deepEqual(getIds(master.db), ['second', 'third'], 'the former master does not delete anymore');
            assert.deepEqual(
                copyLog.since(position)?.map(record => record.change),
                ['{"op":"del","id":"second"}'],
            );
        });

        it('does not send the states that expire because the host stops', async () => {
            const master = await openStates('master');
            const log = master.db._enableChangeLog();
            await master.client.setState('test.0.a', { val: 1, ack: true, expire: 100 });
            const position = log.position;

            await closeAll();
            assert.deepEqual(log.position, position);
        });

        it('removes the states that expired while the host was off after a crash', async () => {
            const { db } = await openStates('crashed');
            db._setStateDirect('expired', { val: true, ack: true, ts: 1, lc: 1, from: 'test', q: 0 }, 100);
            db._setStateDirect('kept', { val: true, ack: true, ts: 1, lc: 1, from: 'test', q: 0 });
            // nothing of `destroy` happens in a crash
            Object.assign(db, { _expireAll: () => {} });
            await closeAll();

            const { db: reopened } = await openStates('crashed');
            assert.deepEqual(
                Object.keys(getContent(reopened)).filter(id => !id.startsWith('*')),
                ['kept'],
            );
        });

        it('renames files that were not used since the start', async () => {
            const first = await openObjects('master');
            first.db._writeFile(FILE_ID, 'dir/a.json', '{}');
            await closeAll();

            const { db } = await openObjects('master');
            db._rename(FILE_ID, 'dir', 'new');
            const files = getFiles(db);
            assert.deepEqual(Object.keys(files), [`${FILE_ID}/new/a.json`, 'options']);
            assert.deepEqual(Object.keys(files.options as object), ['new/a.json']);
        });

        it('keeps the options of the other files when an empty directory is deleted', async () => {
            const { db } = await openObjects('master');
            db._writeFile(FILE_ID, 'dir/a.json', '{}');
            db._unlink(FILE_ID, 'dir/a.json');
            db._writeFile(FILE_ID, 'keep.json', '{}', { mimeType: 'text/special' });
            db._unlink(FILE_ID, 'dir');

            assert.equal((getFiles(db).options as any)['keep.json']?.mimeType, 'text/special');
            assert.deepEqual(errors, []);
        });
    });
}
