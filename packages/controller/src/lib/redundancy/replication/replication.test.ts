import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { setTimeout as wait } from 'node:timers/promises';
import * as objectsFile from '@iobroker/db-objects-file';
import * as objectsJsonl from '@iobroker/db-objects-jsonl';
import * as statesFile from '@iobroker/db-states-file';
import * as statesJsonl from '@iobroker/db-states-jsonl';
import { CHANNELS, type Channel } from '@/lib/redundancy/position.js';
import { createObjectChannels, createStateChannels, type ReplicationChannel } from './channels.js';
import { ReplicationClient } from './replicationClient.js';
import { FolderReceiver } from './folders.js';
import { ReplicationServer } from './replicationServer.js';

const KEY = Buffer.alloc(32, 7);
const FILE_ID = 'vis-2.0';

const errors: string[] = [];
const infos: string[] = [];
const logger = {
    silly: () => {},
    debug: () => {},
    info: (message: string) => infos.push(message),
    warn: (message: string) => infos.push(message),
    error: (message: string) => {
        // an empty database is reported as error too
        if (!/Cannot load|last backup|Continue with empty|Cannot read system.config/i.test(message)) {
            errors.push(message);
        }
    },
} as any;

/** The databases of a host */
interface Host {
    /** Database of the objects and files */
    objects: any;
    /** Database of the states */
    states: any;
    /** Client of the objects, with its connection to the server */
    client: any;
    /** The channels */
    channels: Record<Channel, ReplicationChannel>;
    /** Close everything */
    close: () => Promise<void>;
}

let nextPort = 19_500;

/** Passes everything on to the server, and can be interrupted like a cable */
class Cable {
    /** Port to connect to */
    port = 0;
    /** Nothing arrives anymore, but nobody notices it */
    isPulled = false;
    readonly #sockets = new Set<net.Socket>();
    readonly #server: net.Server;

    /**
     * @param target port of the server
     */
    constructor(target: number) {
        this.#server = net.createServer(client => {
            const server = net.connect(target, '127.0.0.1');
            for (const [from, to] of [
                [client, server],
                [server, client],
            ]) {
                this.#sockets.add(from);
                from.setNoDelay(true);
                from.on('data', data => !this.isPulled && to.write(data));
                from.on('error', () => {});
                from.on('close', () => {
                    this.#sockets.delete(from);
                    to.destroy();
                });
            }
        });
    }

    /** Start to listen */
    async open(): Promise<void> {
        this.#server.listen(0, '127.0.0.1');
        await once(this.#server, 'listening');
        this.port = (this.#server.address() as net.AddressInfo).port;
    }

    /** End all connections */
    cut(): void {
        this.#sockets.forEach(socket => socket.destroy());
    }

    /** End all connections and refuse new ones */
    close(): void {
        this.cut();
        this.#server.close();
    }
}

for (const [type, Objects, States] of [
    ['jsonl', objectsJsonl.Server, statesJsonl.Server],
    ['file', objectsFile.Server, statesFile.Server],
] as [string, any, any][]) {
    /** What the slave says about itself */
    const info = { version: '1.2.3', problems: { 'system.adapter.test.0': 'reason' }, devices: ['/dev/ttyUSB0'] };

    describe(`Replication of the ${type} databases`, function () {
        this.timeout(60_000);

        let dir: string;
        let hosts: Host[];
        let server: ReplicationServer;
        let cable: Cable;
        let clients: ReplicationClient[];
        let isSource: boolean;
        let canSlaveTakeOver: boolean;
        /** What was replaced although it had changes the master did not know */
        let conflicts: string[];

        /**
         * Open the databases of a host
         *
         * @param name name of the host
         */
        async function openHost(name: string): Promise<Host> {
            const dataDir = path.join(dir, name);
            const open = async (Server: any): Promise<any> => {
                let client: any;
                await new Promise<void>(resolve => {
                    client = new Server({
                        connection: {
                            type,
                            host: '127.0.0.1',
                            port: nextPort++,
                            dataDir,
                            options: {},
                            backup: { disabled: true },
                        },
                        logger,
                        hostname: name,
                        connected: resolve,
                        change: () => {},
                    });
                });
                return client;
            };
            const objectsClient = await open(Objects);
            const statesClient = await open(States);
            const objects = objectsClient.objectsServer;
            const states = statesClient.statesServer;
            const host: Host = {
                objects,
                states,
                client: objectsClient,
                channels: { ...createObjectChannels(objects), ...createStateChannels(states) },
                close: async () => {
                    hosts = hosts.filter(other => other !== host);
                    await objectsClient.destroy();
                    await statesClient.destroy();
                },
            };
            hosts.push(host);
            return host;
        }

        /**
         * Let a host send its changes
         *
         * @param host the host
         */
        async function serve(host: Host): Promise<void> {
            server = new ReplicationServer({
                channels: host.channels,
                folders: { list: () => Promise.resolve({ folders: [], files: [] }), read: () => Promise.resolve(null) },
                isSource: () => isSource,
                canSlaveTakeOver: () => canSlaveTakeOver,
                onConflict: name => conflicts.push(`master: ${name}`),
                key: KEY,
                logger,
                logPrefix: 'master',
            });
            cable = new Cable(await server.listen(0, '127.0.0.1'));
            await cable.open();
        }

        /**
         * Let a host copy the other one
         *
         * @param host the host
         * @param key the key it uses
         */
        function follow(host: Host, key = KEY): ReplicationClient {
            const client = new ReplicationClient({
                channels: host.channels,
                addresses: [{ host: '127.0.0.1', port: cable.port }],
                key,
                logger,
                logPrefix: 'slave',
                folders: new FolderReceiver(dir),
                onConflict: name => conflicts.push(`slave: ${name}`),
                getInfo: () => Promise.resolve(info),
            });
            clients.push(client);
            client.start();
            return client;
        }

        const isEqual = (a: Host, b: Host): boolean =>
            CHANNELS.every(name => {
                const [x, y] = [a, b].map(({ channels }) => channels[name].log.position);
                return x.epochId === y.epochId && x.seq === y.seq;
            });

        /**
         * Wait until something happens
         *
         * @param condition whether it has happened
         * @param limit ms to wait at most
         */
        async function until(condition: () => boolean, limit = 20_000): Promise<void> {
            for (const end = Date.now() + limit; !condition(); await wait(10)) {
                assert.ok(Date.now() < end, `did not happen: ${condition.toString()}`);
            }
        }

        const getContent = (db: any): Record<string, unknown> =>
            Object.fromEntries(
                Object.keys(db.dataset)
                    .filter(id => id !== '**META**')
                    .sort()
                    .map(id => [id, JSON.parse(JSON.stringify(db.dataset[id]))]),
            );
        const getFiles = (host: Host): Record<string, unknown> => {
            const root = host.objects.objectsDir as string;
            const files: Record<string, unknown> = {};
            for (const entry of fs.existsSync(root)
                ? fs.readdirSync(root, { recursive: true, withFileTypes: true })
                : []) {
                const file = path.join(entry.parentPath, entry.name);
                if (entry.isFile() && entry.name !== '_data.json') {
                    files[path.relative(root, file)] = fs.readFileSync(file, 'hex');
                }
            }
            host.objects._loadFileSettings(FILE_ID);
            files.options = JSON.parse(JSON.stringify(host.objects.fileOptions[FILE_ID]));
            return files;
        };
        const assertEqual = (a: Host, b: Host): void => {
            assert.deepEqual(getContent(a.objects), getContent(b.objects));
            assert.deepEqual(getContent(a.states), getContent(b.states));
            assert.deepEqual(getFiles(a), getFiles(b));
        };

        /**
         * Change something in all databases
         *
         * @param host the host
         * @param i number of the change
         */
        function change(host: Host, i: number): void {
            host.states._setStateDirect(`test.0.state${i % 50}`, { val: i, ack: true, ts: i, lc: i, from: 'x', q: 0 });
            if (i % 3 === 0) {
                host.objects._setObjectDirect(`test.0.object${i % 40}`, {
                    _id: '',
                    type: 'state',
                    common: { name: `${i}` },
                });
            }
            if (i % 11 === 0) {
                host.objects._delObject(`test.0.object${(i * 7) % 40}`);
                host.states._delState(`test.0.state${(i * 7) % 50}`);
            }
            if (i % 5 === 0) {
                host.objects._writeFile(FILE_ID, `main/file${i % 15}.json`, `{"i":${i}}`);
            }
            if (i % 37 === 0) {
                host.objects._writeFile(FILE_ID, 'main/image.png', Buffer.alloc(200_000, i));
            }
            if (i % 50 === 0) {
                host.objects._unlink(FILE_ID, 'main/file5.json');
            }
        }

        beforeEach(() => {
            errors.length = 0;
            infos.length = 0;
            hosts = [];
            clients = [];
            isSource = true;
            conflicts = [];
            canSlaveTakeOver = false;
            dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iobroker-replication-'));
        });

        afterEach(async () => {
            await Promise.all(clients.map(client => client.close()));
            cable.close();
            await server.close();
            await Promise.all(hosts.map(host => host.close()));
            fs.rmSync(dir, { recursive: true, force: true });
            assert.deepEqual(errors, []);
        });

        it('gives an empty host a whole copy and keeps what it had', async () => {
            const master = await openHost('A');
            const slave = await openHost('B');
            for (let i = 0; i < 2_000; i++) {
                change(master, i);
            }
            master.states._setStateDirect('test.0.expires', { val: 1 }, 100);
            slave.objects._setObjectDirect('test.0.old', { type: 'state', common: { dontDelete: true } });
            slave.states._setStateDirect('test.0.old', { val: 1 });
            slave.objects._writeFile(FILE_ID, 'main/old.json', 'old');
            slave.objects._writeFile(FILE_ID, 'main/image.png', 'old');

            await serve(master);
            follow(slave);
            await until(() => isEqual(master, slave));
            assertEqual(master, slave);
            assert.equal(slave.states._getExpire('test.0.expires'), 100);

            const backup = path.join(dir, 'B', 'backup-redundancy');
            const [files] = fs.readdirSync(path.join(backup, 'files'));
            assert.equal(fs.readFileSync(path.join(backup, 'files', files, FILE_ID, 'main/old.json'), 'utf8'), 'old');
            assert.equal(fs.readFileSync(path.join(backup, 'files', files, FILE_ID, 'main/image.png'), 'utf8'), 'old');
            assert.equal(fs.readdirSync(path.join(backup, 'objects')).length, 1);
            assert.equal(fs.readdirSync(path.join(backup, 'states')).length, 1);
            assert.deepEqual(conflicts, []);
            await until(() => !fs.existsSync(path.join(dir, 'B', 'redundancy-files.tmp')));
        });

        it('has the same data after the connection was cut again and again under load', async () => {
            const master = await openHost('A');
            const slave = await openHost('B');
            await serve(master);
            follow(slave);

            await until(() => isEqual(master, slave));

            for (let i = 0; i < 6_000; i++) {
                change(master, i);
                if (i % 20 === 0) {
                    await wait(1);
                }
                if (i % 700 === 699) {
                    cable.cut();
                }
            }
            await until(() => isEqual(master, slave));
            assertEqual(master, slave);
            // only at the start, afterwards the last changes are enough
            assert.equal(infos.filter(info => /^slave .*getting a whole copy/.test(info)).length, 3);
        });

        it('notices a pulled cable and goes on when it is back', async () => {
            const master = await openHost('A');
            const slave = await openHost('B');
            await serve(master);
            follow(slave);
            change(master, 0);
            await until(() => isEqual(master, slave));

            cable.isPulled = true;
            change(master, 1);
            await until(() => !Object.keys(server.acknowledged).length, 10_000);
            cable.isPulled = false;
            await until(() => isEqual(master, slave));
            assertEqual(master, slave);
        });

        it('starts a whole copy again if it was interrupted, and has the old data until then', async () => {
            const master = await openHost('A');
            const slave = await openHost('B');
            for (let i = 0; i < 60; i++) {
                master.objects._writeFile(FILE_ID, `big/${i}.png`, Buffer.alloc(300_000, i));
            }
            slave.objects._writeFile(FILE_ID, 'old.txt', 'old');
            await serve(master);
            follow(slave);

            for (let i = 0; i < 5; i++) {
                await until(() => infos.some(info => /getting a whole copy of the files/.test(info)));
                assert.deepEqual(Object.keys(getFiles(slave)), [path.join(FILE_ID, 'old.txt'), 'options']);
                infos.length = 0;
                cable.cut();
            }
            await until(() => isEqual(master, slave));
            assertEqual(master, slave);
        });

        it('goes on without a whole copy after both hosts were restarted', async () => {
            let master = await openHost('A');
            let slave = await openHost('B');
            for (let i = 0; i < 100; i++) {
                change(master, i);
            }
            await serve(master);
            const client = follow(slave);
            await until(() => isEqual(master, slave));
            await client.close();
            cable.close();
            await server.close();
            await master.close();
            await slave.close();

            infos.length = 0;
            master = await openHost('A');
            slave = await openHost('B');
            await serve(master);
            change(master, 101);
            follow(slave);
            await until(() => isEqual(master, slave));
            assertEqual(master, slave);
            assert.deepEqual(
                infos.filter(info => /whole copy/.test(info)),
                [],
            );
        });

        it('takes a whole copy if a database was changed without the change log', async () => {
            let slave = await openHost('B');
            const master = await openHost('A');
            for (let i = 0; i < 100; i++) {
                change(master, i);
            }
            await serve(master);
            const client = follow(slave);
            await until(() => isEqual(master, slave));
            await client.close();
            await slave.close();

            // as the CLI does it while the controller does not run
            const other = await openHost('B');
            other.objects.objectLog = null;
            other.objects.fileLog = null;
            other.states.changeLog = null;
            other.states._setStateDirect('test.0.unknown', { val: 1 });
            other.objects._setObjectDirect('test.0.unknown', { type: 'state', common: {} });
            await other.close();

            slave = await openHost('B');
            follow(slave);
            await until(() => isEqual(master, slave));
            assertEqual(master, slave);
        });

        it('lets the former master follow the new one', async () => {
            const master = await openHost('A');
            const slave = await openHost('B');
            await serve(master);
            const client = follow(slave);
            for (let i = 0; i < 100; i++) {
                change(master, i);
            }
            await until(() => isEqual(master, slave));
            await client.close();
            cable.close();
            await server.close();

            for (const db of [slave.objects, slave.states]) {
                db._startEpoch(1, 'second');
            }
            infos.length = 0;
            await serve(slave);
            follow(master);
            for (let i = 100; i < 200; i++) {
                change(slave, i);
            }
            await until(() => isEqual(master, slave));
            assertEqual(master, slave);
            assert.deepEqual(
                infos.filter(info => /whole copy/.test(info)),
                [],
            );
        });

        it('keeps the changes of a former master that the new one does not know', async () => {
            const master = await openHost('A');
            let slave = await openHost('B');
            for (const db of [master.objects, master.states]) {
                db._startEpoch(1, 'first');
            }
            await serve(master);
            const client = follow(slave);
            change(master, 0);
            await until(() => isEqual(master, slave));
            await client.close();
            cable.close();
            await server.close();

            // both go on without each other, and the one with the new object was off when the other one started
            master.objects._setObjectDirect('test.0.newer', { type: 'state', common: { name: 'newer' } });
            await slave.close();
            slave = await openHost('B');
            for (const db of [slave.objects, slave.states]) {
                db._startEpoch(2, 'second');
            }
            await serve(slave);
            follow(master);
            await until(() => isEqual(master, slave));
            assertEqual(master, slave);
            assert.deepEqual(conflicts.sort(), ['master: objects', 'slave: objects']);
            const backup = path.join(dir, 'A', 'backup-redundancy', 'conflicts', 'objects');
            const [time] = fs.readdirSync(backup);
            const [name] = fs.readdirSync(path.join(backup, time));
            const content = JSON.parse(gunzipSync(fs.readFileSync(path.join(backup, time, name))).toString());
            assert.equal(content['test.0.newer'].common.name, 'newer');
        });

        it('copies all other files if one cannot be read', async () => {
            const master = await openHost('A');
            const slave = await openHost('B');
            master.objects._writeFile(FILE_ID, 'main/a.json', 'a');
            const location = path.join(master.objects.objectsDir, FILE_ID, 'main');
            fs.symlinkSync(path.join(dir, 'missing'), path.join(location, 'link.json'));
            master.objects._writeFile(FILE_ID, 'main/z.json', 'z');
            await serve(master);
            follow(slave);
            await until(() => isEqual(master, slave));
            const names = fs.readdirSync(path.join(slave.objects.objectsDir, FILE_ID, 'main')).sort();
            assert.deepEqual(names, ['a.json', 'z.json']);
        });

        it('follows links to directories, and does not stop if their target is missing', async () => {
            const master = await openHost('A');
            const slave = await openHost('B');
            const getDir = ({ objects }: typeof master, id = ''): string => path.join(objects.objectsDir, id);
            master.objects._writeFile(FILE_ID, 'a.json', 'a');
            // the files of a visualization are on another disk
            fs.mkdirSync(path.join(dir, 'disk'));
            fs.writeFileSync(path.join(dir, 'disk', 'main.json'), 'on another disk');
            fs.symlinkSync(path.join(dir, 'disk'), getDir(master, 'vis.0'));
            fs.symlinkSync(path.join(dir, 'missing'), getDir(master, 'dead'));
            fs.mkdirSync(getDir(slave), { recursive: true });
            fs.symlinkSync(path.join(dir, 'missing'), getDir(slave, 'dead too'));
            fs.symlinkSync(path.join(dir, 'missing'), getDir(slave, 'vis.0'));
            master.objects._writeFile(FILE_ID, 'main/img/b.png', 'b');
            fs.mkdirSync(getDir(slave, `${FILE_ID}/main`), { recursive: true });
            fs.symlinkSync(path.join(dir, 'missing'), getDir(slave, `${FILE_ID}/main/img`));
            await serve(master);
            follow(slave);
            await until(() => isEqual(master, slave));
            assert.equal(fs.readFileSync(getDir(slave, `${FILE_ID}/main/img/b.png`), 'utf8'), 'b');
            // later too
            fs.symlinkSync(path.join(dir, 'missing'), getDir(slave, `${FILE_ID}/views`));
            master.objects._writeFile(FILE_ID, 'views/c.json', 'c');
            await until(() => isEqual(master, slave));
            assert.equal(fs.readFileSync(getDir(slave, `${FILE_ID}/views/c.json`), 'utf8'), 'c');
            assert.equal(fs.readFileSync(path.join(getDir(slave, FILE_ID), 'a.json'), 'utf8'), 'a');
            assert.equal(fs.readFileSync(path.join(getDir(slave, 'vis.0'), 'main.json'), 'utf8'), 'on another disk');
            assert.ok(!fs.existsSync(path.join(dir, 'missing')));
        });

        it('answers the writer of an object when the slave has it', async () => {
            const master = await openHost('A');
            const slave = await openHost('B');
            await serve(master);
            master.objects.waitForCopy = () => server.waitForCopy('objects');

            const set = (name: string): Promise<unknown> =>
                master.client.setObjectAsync(`test.0.${name}`, { type: 'state', common: {}, native: {} });

            // without a slave there is nobody to wait for
            await set('alone');

            follow(slave);
            await until(() => isEqual(master, slave) && server.acknowledged.objects !== undefined);
            canSlaveTakeOver = true;
            for (let i = 0; i < 200; i++) {
                await set(`object${i}`);
                assert.ok(slave.objects._getObject(`test.0.object${i}`), `the slave does not have object ${i}`);
            }

            // the slave does not answer: wait until it is clear that it cannot take over
            cable.isPulled = true;
            let isConfirmed = false;
            const late = set('late').then(() => (isConfirmed = true));
            await wait(1_500);
            assert.equal(isConfirmed, false);
            canSlaveTakeOver = false;
            await late;
            await set('later');
        });

        it('knows what the slave says about itself and how much it is missing', async () => {
            const [a, b] = [await openHost('a'), await openHost('b')];
            await serve(a);
            assert.equal(server.slaveInfo, null);
            assert.equal(server.behind, null);

            const client = follow(b);
            await until(() => server.behind === 0 && server.slaveInfo !== null);
            assert.deepEqual(server.slaveInfo, info);
            cable.isPulled = true;
            change(a, 1);
            assert.ok(server.behind! > 0);

            await client.close();
            cable.isPulled = false;
            cable.cut();
            await until(() => server.slaveInfo === null);
            assert.equal(server.behind, null);
        });

        it('does not confirm an object if this host is not the master anymore', async () => {
            const master = await openHost('A');
            await serve(master);
            master.objects.waitForCopy = () => server.waitForCopy('objects');
            canSlaveTakeOver = true;
            const lost = master.client.setObjectAsync('test.0.lost', { type: 'state', common: {}, native: {} });
            setTimeout(() => (isSource = false), 300);
            await assert.rejects(lost, /READONLY/);
        });

        it('refuses changes of clients while it is read-only', async () => {
            const { client, objects, states } = await openHost('A');
            await serve(hosts[0]);
            await client.setObjectAsync('test.0.a', { type: 'state', common: { name: 'a' }, native: {} });
            objects._setReadOnly(true);
            states._setReadOnly(true);

            await assert.rejects(
                client.setObjectAsync('test.0.a', { type: 'state', common: {}, native: {} }),
                /READONLY/,
            );
            await assert.rejects(client.delObjectAsync('test.0.a'), /READONLY/);
            assert.equal((await client.getObjectAsync('test.0.a')).common.name, 'a');

            objects._setReadOnly(false);
            await client.delObjectAsync('test.0.a');
            assert.equal(await client.getObjectAsync('test.0.a'), null);
        });

        it('gives nothing to a host with another key, and nothing if it is not the master', async () => {
            const master = await openHost('A');
            const slave = await openHost('B');
            change(master, 0);
            await serve(master);
            const client = follow(slave, Buffer.alloc(32, 8));
            await until(() => infos.some(info => /does not know the key/.test(info)));
            await client.close();

            isSource = false;
            follow(slave);
            await until(() => infos.some(info => /This host is not the master/.test(info)));
            assert.deepEqual(getContent(slave.states), {});
        });
    });
}
