import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { InMemoryFileDB, SubscriptionList, type SubscriptionClient } from './inMemFileDB.js';

interface TestClient {
    name: string;
    subscribed: boolean;
}

/**
 * An object that counts how often it is serialized: `JSON.stringify` calls `toJSON` once per serialization
 *
 * @param value the value to serialize
 */
function countingObject(value: Record<string, unknown>): { obj: Record<string, unknown>; count: () => number } {
    let count = 0;
    const obj = {
        ...value,
        toJSON: (): Record<string, unknown> => {
            count++;
            return value;
        },
    };
    return { obj, count: () => count };
}

/** Publishes to fake clients and records what each client would have been sent */
class TestDB extends InMemoryFileDB<Record<string, unknown>, TestClient> {
    clients: Record<string, TestClient> = {};
    sent: { client: string; json: string }[] = [];

    /** The fake clients */
    getClients(): Record<string, TestClient> {
        return this.clients;
    }

    /**
     * Records the JSON for a subscribed client, as the servers do
     *
     * @param client the client
     * @param _type the type of the publish
     * @param _id the id
     * @param _obj the value
     * @param serialize returns the value as JSON
     */
    publishToClients(client: TestClient, _type: string, _id: string, _obj: unknown, serialize: () => string): number {
        if (!client.subscribed) {
            return 0;
        }
        this.sent.push({ client: client.name, json: serialize() });
        return 1;
    }
}

describe('InMemoryFileDB.publishAll', () => {
    let dataDir: string;
    let db: TestDB;

    beforeEach(async () => {
        dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'inMemFileDB-'));
        db = new TestDB({
            connection: {
                host: '127.0.0.1',
                port: 0,
                options: {} as any,
                dataDir,
                backup: { disabled: true, files: 0, hours: 0, period: 0, path: '' },
            },
            fileDB: { fileName: 'test.json', backupDirName: 'backup' },
            connected: () => {},
        });
    });

    afterEach(async () => {
        await fs.rm(dataDir, { recursive: true, force: true });
    });

    it('serializes the value once for all subscribed clients', () => {
        db.clients = {
            a: { name: 'a', subscribed: true },
            b: { name: 'b', subscribed: true },
            c: { name: 'c', subscribed: true },
        };
        const { obj, count } = countingObject({
            _id: 'system.repositories',
            native: { repositories: { stable: { json: { x: 'ä' } } } },
        });

        const published = db.publishAll('objects', 'system.repositories', obj);

        assert.equal(published, 3);
        assert.equal(count(), 1);
        assert.deepEqual(
            db.sent,
            ['a', 'b', 'c'].map(client => ({
                client,
                json: '{"_id":"system.repositories","native":{"repositories":{"stable":{"json":{"x":"ä"}}}}}',
            })),
        );
    });

    it('does not serialize the value if no client subscribed to it', () => {
        db.clients = { a: { name: 'a', subscribed: false }, b: { name: 'b', subscribed: false } };
        const { obj, count } = countingObject({ _id: 'test.0.object' });

        const published = db.publishAll('objects', 'test.0.object', obj);

        assert.equal(published, 0);
        assert.equal(count(), 0);
        assert.deepEqual(db.sent, []);
    });

    it('serializes a deletion (null) as before', () => {
        db.clients = { a: { name: 'a', subscribed: true }, b: { name: 'b', subscribed: true } };

        db.publishAll('objects', 'test.0.object', null);

        assert.deepEqual(db.sent, [
            { client: 'a', json: 'null' },
            { client: 'b', json: 'null' },
        ]);
    });

    it('subscribes and unsubscribes a single pattern and an array of patterns', async () => {
        const client: SubscriptionClient = {};

        db.handleSubscribe(client, 'state', 'test.0.a');
        db.handleSubscribe(client, 'state', ['test.0.b', 'test.1.*']);
        db.handleSubscribe(client, 'objects', 'test.0.c');

        const states = client._subscribe!.state;
        assert.equal(states.findMatch('test.0.a'), 'test.0.a');
        assert.equal(states.findMatch('test.0.b'), 'test.0.b');
        assert.equal(states.findMatch('test.1.x'), 'test.1.*');
        // the types are independent of each other
        assert.equal(states.findMatch('test.0.c'), undefined);

        // with callback and with promise
        await new Promise<void>(resolve => void db.handleUnsubscribe(client, 'state', 'test.0.a', resolve));
        await db.handleUnsubscribe(client, 'state', ['test.0.b', 'test.1.*']);
        // nothing subscribed for this type
        await db.handleUnsubscribe(client, 'files', 'test.0.a');

        assert.equal(states.findMatch('test.0.a'), undefined);
        assert.equal(states.findMatch('test.0.b'), undefined);
        assert.equal(states.findMatch('test.1.x'), undefined);
        assert.equal(client._subscribe!.objects.findMatch('test.0.c'), 'test.0.c');
    });
});

describe('SubscriptionList', () => {
    let list: SubscriptionList;

    beforeEach(() => {
        list = new SubscriptionList();
    });

    it('matches an exact pattern only with the identical ID', () => {
        list.add('test.0.state');

        assert.equal(list.findMatch('test.0.state'), 'test.0.state');
        assert.equal(list.findMatch('test.0.state1'), undefined);
        assert.equal(list.findMatch('test.0.stat'), undefined);
        assert.equal(list.findMatch('1test.0.state'), undefined);
        assert.equal(list.findMatch('test.0.State'), undefined);
        // the dot is no regex wildcard
        assert.equal(list.findMatch('test.0Xstate'), undefined);
    });

    it('takes regex special characters literally', () => {
        list.add('test.0.a+b(c)|d$');
        list.add('test.1.a+b*');

        assert.equal(list.findMatch('test.0.a+b(c)|d$'), 'test.0.a+b(c)|d$');
        assert.equal(list.findMatch('test.0.aabc'), undefined);
        assert.equal(list.findMatch('test.1.a+b.c'), 'test.1.a+b*');
        assert.equal(list.findMatch('test.1.aab.c'), undefined);
        assert.equal(list.findMatch('testX1.a+b.c'), undefined);
    });

    it('matches wildcards at the start, in the middle and at the end', () => {
        list.add('*.alive');
        list.add('system.*.cpu');
        list.add('test.0.*');

        assert.equal(list.findMatch('system.adapter.test.0.alive'), '*.alive');
        assert.equal(list.findMatch('system.adapter.test.0.alive.x'), undefined);
        assert.equal(list.findMatch('system.adapter.test.0.cpu'), 'system.*.cpu');
        assert.equal(list.findMatch('my.system.adapter.test.0.cpu'), undefined);
        assert.equal(list.findMatch('system.adapter.test.0.cpus'), undefined);
        assert.equal(list.findMatch('test.0.a.b'), 'test.0.*');
        assert.equal(list.findMatch('test.1.a.b'), undefined);
        assert.equal(list.findMatch('my.test.0.a'), undefined);

        list.add('*');
        assert.equal(list.findMatch('test.1.a.b'), '*');
    });

    it('returns one match if an exact and a wildcard pattern match', () => {
        list.add('test.0.*');
        list.add('test.0.state');

        assert.equal(list.findMatch('test.0.state'), 'test.0.state');
        assert.equal(list.findMatch('test.0.other'), 'test.0.*');
    });

    it('removes a pattern subscribed twice with one unsubscribe', () => {
        for (const pattern of ['test.0.state', 'test.0.*']) {
            list.add(pattern);
            list.add(pattern);
            assert.equal(list.findMatch('test.0.state'), pattern);

            list.delete(pattern);
            assert.equal(list.findMatch('test.0.state'), undefined);
        }
    });

    it('keeps a matching wildcard if the exact pattern is unsubscribed and vice versa', () => {
        list.add('test.0.state');
        list.add('test.0.*');

        list.delete('test.0.state');
        assert.equal(list.findMatch('test.0.state'), 'test.0.*');

        list.add('test.0.state');
        list.delete('test.0.*');
        assert.equal(list.findMatch('test.0.state'), 'test.0.state');
        assert.equal(list.findMatch('test.0.other'), undefined);
    });

    it('throws on an invalid pattern and does not subscribe it', () => {
        for (const pattern of ['test.0.state?', 'test.0.state?*']) {
            // the check uses a global regex, which only starts at the beginning again after a valid pattern
            list.add(`valid.${pattern.length}`);

            assert.throws(() => list.add(pattern), /is not a valid ID pattern/);
            assert.equal(list.findMatch('test.0.state?'), undefined);
        }
    });
});

describe('InMemoryFileDB backup options', () => {
    let dataDir: string;

    beforeEach(async () => {
        dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'inMemFileDB-'));
    });

    afterEach(async () => {
        await fs.rm(dataDir, { recursive: true, force: true });
    });

    it('does not change the configuration of the caller, so it can be used again', () => {
        const warnings: string[] = [];
        const backup = { disabled: false, files: 24, hours: 48, period: 60, path: '' };
        const connection = { host: '127.0.0.1', port: 0, options: {} as any, dataDir, backup };

        for (let i = 0; i < 2; i++) {
            const db = new TestDB({
                connection,
                fileDB: { fileName: 'test.json', backupDirName: 'backup' },
                logger: {
                    silly: () => {},
                    debug: () => {},
                    info: () => {},
                    warn: (msg: string) => warnings.push(msg),
                    error: () => {},
                },
                connected: () => {},
            });
            assert.equal((db as any).settings.backup.period, 60 * 60_000);
        }

        assert.deepEqual(backup, { disabled: false, files: 24, hours: 48, period: 60, path: '' });
        assert.deepEqual(warnings, []);
    });
});

describe('InMemoryFileDB.saveState', () => {
    it('waits for a save that is running, e.g. the one of the timer at the end of the process', async () => {
        const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'inMemFileDB-'));
        const errors: string[] = [];
        const db = new TestDB({
            connection: {
                host: '127.0.0.1',
                port: 0,
                options: {} as any,
                dataDir,
                backup: { disabled: true, files: 0, hours: 0, period: 0, path: '' },
            },
            fileDB: { fileName: 'test.json', backupDirName: 'backup' },
            logger: {
                silly: () => {},
                debug: () => {},
                info: () => {},
                warn: () => {},
                error: (msg: string) => errors.push(msg),
            },
            connected: () => {},
        });
        try {
            (db as any).dataset = { a: { val: 1 } };
            await db.saveState();
            const byTimer = [db.saveState(), db.saveState()];
            (db as any).dataset = { a: { val: 2 } };
            (db as any).stateTimer = setTimeout(() => {}, 10_000);
            await db.destroy();
            await Promise.all(byTimer);
            assert.deepEqual(errors, []);
            assert.deepEqual(JSON.parse(await fs.readFile(path.join(dataDir, 'test.json'), 'utf8')), { a: { val: 2 } });
        } finally {
            await fs.rm(dataDir, { recursive: true, force: true });
        }
    });
});
