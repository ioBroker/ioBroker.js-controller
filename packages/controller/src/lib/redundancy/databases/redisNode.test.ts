import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { gunzipSync } from 'node:zlib';
import fs from 'fs-extra';
import { Redis } from 'ioredis';
import { RedisLink } from '@/lib/redundancy/replication/redisLink.js';
import { ReplicationServer } from '@/lib/redundancy/replication/replicationServer.js';
import { openRedisObjects } from './redisDatabase.js';
import { RedisNode } from './redisNode.js';

const KEY = randomBytes(32);
const PASSWORD = 'secret';
const isInstalled = spawnSync('redis-server', ['--version']).status === 0;

/** A host with its Redis server */
interface Host {
    node: RedisNode;
    client: Redis;
    port: number;
    server: ReplicationServer;
    process: ChildProcess;
    isSource: boolean;
    /** Why this host has lost data, and whether the other one takes over */
    lost: string[];
    canPartnerTakeOver: boolean;
    /** Directory with the data of this host that was replaced although it had changes the master did not know */
    backup: string;
}

(isInstalled ? describe : describe.skip)('Redis of a redundant pair', function () {
    this.timeout(30_000);

    let dir: string;
    let hosts: Host[];

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iobroker-redis-'));
        hosts = [];
    });

    afterEach(async () => {
        for (const host of hosts) {
            await host.node.close();
            await host.server.close();
            host.client.disconnect();
            host.process.kill('SIGKILL');
        }
        await fs.remove(dir);
    });

    /**
     * Start the Redis server of a host. It does not store anything on the disk by itself
     *
     * @param port its port
     * @param args more settings
     */
    async function startRedis(port: number, args: string[] = []): Promise<ChildProcess> {
        const dataDir = path.join(dir, `${port}`);
        await fs.ensureDir(dataDir);
        const child = spawn(
            'redis-server',
            ['--port', `${port}`, '--dir', dataDir, '--save', '', '--requirepass', PASSWORD, ...args],
            { stdio: 'ignore' },
        );
        const client = new Redis({ port, password: PASSWORD, retryStrategy: () => 20 });
        client.on('error', () => {});
        // `once` of node:events would fail with the first error
        await new Promise<void>(resolve => client.once('ready', resolve));
        client.disconnect();
        return child;
    }

    async function getFreePort(): Promise<number> {
        const server = net.createServer().listen(0, '127.0.0.1');
        await once(server, 'listening');
        const { port } = server.address() as net.AddressInfo;
        server.close();
        await once(server, 'close');
        return port;
    }

    const logger = { silly() {}, debug() {}, info() {}, warn() {}, error() {} };

    /** Start both hosts */
    async function startPair(): Promise<[Host, Host]> {
        const ports = [await getFreePort(), await getFreePort()];
        const partnerPorts = [0, 0];
        for (const [i, port] of ports.entries()) {
            const connection = { host: '127.0.0.1', port, password: PASSWORD };
            const host: Host = {
                port,
                process: await startRedis(port),
                client: new Redis({ ...connection, retryStrategy: () => 50 }),
                isSource: false,
                lost: [],
                canPartnerTakeOver: true,
                backup: path.join(dir, `backup ${i}`),
                server: new ReplicationServer({
                    channels: {},
                    redis: {
                        states: {
                            connect: () => net.connect(port, '127.0.0.1'),
                            isIntact: () => host.node.isIntact(),
                            isConflict: position => host.node.isConflict(position),
                        },
                    },
                    isSource: () => host.isSource,
                    canSlaveTakeOver: () => true,
                    key: KEY,
                    logger,
                    logPrefix: 'host',
                }),
                node: new RedisNode({
                    connection,
                    link: new RedisLink({
                        database: 'states',
                        addresses: [
                            {
                                host: '127.0.0.1',
                                get port() {
                                    return partnerPorts[1 - i];
                                },
                            },
                        ],
                        key: KEY,
                        getPosition: () => host.node.position,
                        saveCopy: () => host.node.saveCopy(host.backup),
                        logger,
                        logPrefix: 'host',
                    }),
                    onDataLost: reason => {
                        host.lost.push(reason);
                        return host.canPartnerTakeOver;
                    },
                    onProgress: () => {},
                    logger,
                    logPrefix: 'host',
                }),
            };
            host.client.on('error', () => {});
            partnerPorts[i] = await host.server.listen(0, '127.0.0.1');
            hosts.push(host);
        }
        return hosts as [Host, Host];
    }

    async function until(condition: () => boolean | Promise<boolean>, limit = 15_000): Promise<void> {
        for (const end = Date.now() + limit; !(await condition()); await wait(20)) {
            assert.ok(Date.now() < end, `did not happen: ${condition.toString()}`);
        }
    }

    /**
     * Make a host the master
     *
     * @param host the host
     * @param epoch number of its epoch
     */
    async function lead(host: Host, epoch: number): Promise<void> {
        host.isSource = true;
        await host.node.stopFollowing();
        await host.node.startEpoch(epoch, `epoch ${epoch}`);
        await host.node.setReadOnly(false);
    }

    const isSynchronized = (master: Host, slave: Host): boolean =>
        slave.node.position.epochId === master.node.position.epochId;

    it('refuses all changes until this host is the master', async () => {
        const [a] = await startPair();
        await a.client.set('old', 1);
        await a.node.open();
        assert.equal(a.node.position.epoch, 0);
        await assert.rejects(a.client.set('new', 1), /NOREPLICAS/);
        await lead(a, 1);
        await a.client.set('new', 1);
        assert.deepEqual(a.node.position, { epoch: 1, epochId: 'epoch 1', seq: 1 });
    });

    it('copies everything to the slave, which can take over and give the role back', async () => {
        const [a, b] = await startPair();
        await a.client.set('before', randomBytes(3_000_000).toString('hex'));
        await b.client.set('foreign', 1);
        await a.node.open();
        await b.node.open();
        await lead(a, 1);
        await b.node.follow();
        await until(() => isSynchronized(a, b));
        assert.equal(await b.client.get('before'), await a.client.get('before'));
        assert.equal(await b.client.get('foreign'), null);
        await assert.rejects(b.client.set('new', 1), /READONLY/);

        // the last change, everything until the final position has to arrive
        for (let i = 0; i < 1_000; i++) {
            void a.client.set(`key${i}`, i);
        }
        await a.client.ping();
        await a.node.setReadOnly(true);
        const { position } = a.node;
        await assert.rejects(a.client.set('late', 1), /NOREPLICAS/);
        await until(() => b.node.position.seq === position.seq);
        assert.equal(await b.client.get('key999'), '999');

        a.isSource = false;
        await lead(b, 2);
        await a.node.follow();
        await b.client.set('after', 1);
        await until(async () => isSynchronized(b, a) && (await a.client.get('after')) === '1');
        assert.equal(await a.client.dbsize(), await b.client.dbsize());
    });

    it('follows the master again after the server of the slave was restarted', async () => {
        const [a, b] = await startPair();
        await a.node.open();
        await b.node.open();
        await lead(a, 1);
        await a.client.set('key', 1);
        await b.node.follow();
        await until(() => isSynchronized(a, b));

        b.process.kill('SIGKILL');
        await until(() => b.node.position.epoch === -1);
        b.process = await startRedis(b.port);
        await until(() => isSynchronized(a, b));
        await until(async () => (await b.client.get('key').catch(() => null)) === '1');
        // it has its last data from the disk, but follows the master at once
        await until(async () => (await b.client.info('replication')).includes('role:slave'), 1_000);
        await assert.rejects(b.client.set('key', 2), /READONLY/);
    });

    it('notices that the server of the master has lost changes', async () => {
        const [a] = await startPair();
        await a.node.open();
        await lead(a, 1);
        await a.client.set('key', 1);
        await until(() => a.node.position.seq > 3);

        a.process.kill('SIGKILL');
        a.process = await startRedis(a.port);
        await until(() => a.lost.length > 0);
        assert.match(a.lost[0], /has lost the last changes/);
        await until(() => a.node.position.epoch === 0);
    });

    it('does not give the slave the data of a server that has lost it', async () => {
        const [a, b] = await startPair();
        await a.node.open();
        await b.node.open();
        await lead(a, 1);
        await b.node.follow();
        await a.client.set('key', 1);
        await until(async () => isSynchronized(a, b) && (await b.client.get('key')) === '1');
        const { seq } = a.node.position;

        // the new one is empty, and the slave connects to it at once
        a.process.kill('SIGKILL');
        a.process = await startRedis(a.port);
        await until(() => a.lost.length > 0);
        // the controller locks the database then
        await a.node.setReadOnly(true);
        await wait(3_000);
        assert.equal(a.node.position.epoch, 0);
        assert.equal(await b.client.get('key'), '1');
        assert.ok(b.node.position.epochId === 'epoch 1' && b.node.position.seq >= seq - 1);
        await assert.rejects(a.client.set('new', 1), /NOREPLICAS/);

        // now the other way round
        a.isSource = false;
        await lead(b, 2);
        await a.node.follow();
        await until(async () => isSynchronized(b, a) && (await a.client.get('key')) === '1');
        assert.ok(!fs.existsSync(a.backup));
    });

    it('has not lost anything if the first position of a new master takes long', async () => {
        const [a] = await startPair();
        await a.node.open();
        await lead(a, 1);
        await until(() => a.node.position.seq > 3);
        // meanwhile the position of the former epoch can be read
        const { set } = Redis.prototype;
        Redis.prototype.set = async function (this: Redis, ...args: any[]) {
            await wait(500);
            return (set as any).apply(this, args);
        } as typeof set;
        try {
            await lead(a, 2);
        } finally {
            Redis.prototype.set = set;
        }
        await until(() => a.node.position.seq > 10);
        assert.deepEqual(a.lost, []);
        assert.equal(await a.node.isIntact(), true);
    });

    it('does not give the slave the old data of a server that has lost the last changes', async () => {
        const [a, b] = await startPair();
        await a.node.open();
        await b.node.open();
        await lead(a, 1);
        await b.node.follow();
        await until(() => isSynchronized(a, b));
        await a.client.call('SAVE');
        await a.client.set('key', 1);
        const { seq } = a.node.position;
        await until(async () => b.node.position.seq > seq && (await b.client.get('key')) === '1');

        // as before Redis 7: the copy starts as soon as the slave has connected
        a.process.kill('SIGKILL');
        a.process = await startRedis(a.port, ['--repl-diskless-sync', 'no']);
        await until(() => a.lost.length > 0);
        await a.node.setReadOnly(true);
        await wait(5_000);
        assert.equal(await b.client.get('key').catch(() => 'loading'), '1');
        assert.equal(await a.node.isIntact(), false);

        // the other host is the master now, so this one can be the source again later
        a.isSource = false;
        await lead(b, 2);
        await a.node.follow();
        await until(async () => isSynchronized(b, a) && (await a.client.get('key')) === '1');
        await lead(a, 3);
        assert.equal(await a.node.isIntact(), true);
    });

    it('stores what is replaced if the master does not know it', async () => {
        const [a, b] = await startPair();
        await a.node.open();
        await b.node.open();
        await lead(a, 1);
        await b.node.follow();
        await until(() => isSynchronized(a, b));

        // both work without each other
        await lead(b, 2);
        await a.client.set('cfg.o.test.0.newer', '{"type":"state"}');
        await a.client.set('io.test.0.newer', '{"val":1}');
        await a.client.set('other', 'something');
        await until(() => a.node.position.seq > 60);
        a.isSource = false;
        await a.node.setReadOnly(true);
        await a.node.follow();
        await until(() => isSynchronized(b, a));
        assert.equal(await a.client.get('cfg.o.test.0.newer').catch(() => 'loading'), null);
        const read = async (name: string): Promise<unknown> =>
            JSON.parse(gunzipSync(await fs.readFile(path.join(a.backup, `${name}.json.gz`))).toString());
        assert.deepEqual(await read('objects'), { 'test.0.newer': { type: 'state' } });
        assert.deepEqual(await read('states'), { 'test.0.newer': { val: 1 } });
    });

    it('goes on with what the server still has if nobody else has more', async () => {
        const [a] = await startPair();
        a.canPartnerTakeOver = false;
        await a.node.open();
        await lead(a, 1);
        const { epochId } = a.node.position;
        a.process.kill('SIGKILL');
        a.process = await startRedis(a.port);
        await until(() => a.node.position.epoch === 1 && a.node.position.epochId !== epochId);
        await until(async () => (await a.client.set('key', 1).catch(() => null)) === 'OK');
    });

    it('stores what the slave has if the server of the master has lost it while the slave was off', async () => {
        const [a, b] = await startPair();
        a.canPartnerTakeOver = false;
        await a.node.open();
        await b.node.open();
        await lead(a, 1);
        await b.node.follow();
        await a.client.set('cfg.o.test.0.first', '{"type":"state"}');
        await until(() => isSynchronized(a, b));
        await a.client.save();
        const { seq, epochId } = a.node.position;
        await a.client.set('cfg.o.test.0.late', '{"type":"state"}');
        await until(() => b.node.position.seq > seq + 60);
        await b.node.stopFollowing();

        // it starts with the older data and goes on, as nobody else is there
        a.process.kill('SIGKILL');
        a.process = await startRedis(a.port);
        await until(() => a.node.position.epochId !== epochId);
        await b.node.follow();
        await until(() => isSynchronized(a, b));
        const content = gunzipSync(await fs.readFile(path.join(b.backup, 'objects.json.gz'))).toString();
        assert.deepEqual(Object.keys(JSON.parse(content)).sort(), ['test.0.first', 'test.0.late']);
        assert.equal(await b.client.get('cfg.o.test.0.late'), null);
    });

    it('notices that the server of the master does not work', async () => {
        const [a] = await startPair();
        await a.node.open();
        await lead(a, 1);
        a.process.kill('SIGSTOP');
        await until(() => a.lost.length > 0);
        assert.match(a.lost[0], /Redis does not work/);
        a.process.kill('SIGCONT');
    });

    it('lets the CLI change the data after js-controller has ended', async () => {
        const [a, b] = await startPair();
        await a.node.open();
        await b.node.open();
        await lead(a, 1);
        await b.node.follow();
        await until(() => isSynchronized(a, b));
        await b.node.close();
        await b.client.set('key', 1);
    });

    it('knows the instances, also on the slave', async () => {
        const [a, b] = await startPair();
        const setInstance = (id: string, enabled: boolean): Promise<unknown> => {
            const key = `cfg.o.system.adapter.${id}`;
            const text = JSON.stringify({ _id: `system.adapter.${id}`, type: 'instance', common: { enabled } });
            return a.client.multi().sadd('cfg.s.object.type.instance', key).set(key, text).publish(key, text).exec();
        };
        await a.node.open();
        await b.node.open();
        await lead(a, 1);
        await setInstance('admin.0', true);
        await a.client.set('cfg.o.system.adapter.admin.0.alive', JSON.stringify({ type: 'state' }));
        await b.node.follow();
        await until(() => isSynchronized(a, b));

        const options = { host: '127.0.0.1', port: b.port, password: PASSWORD };
        const objects = await openRedisObjects(b.node, options, 'cfg', logger, 'host');
        try {
            assert.deepEqual(
                objects.getInstances().map(({ _id }) => _id),
                ['system.adapter.admin.0'],
            );
            const revision = objects.getRevision();
            await setInstance('mqtt.0', true);
            await until(() => objects.getInstances().length === 2, 2_000);
            assert.notEqual(objects.getRevision(), revision);
        } finally {
            await objects.close();
        }
    });
});
