import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { InMemoryFileDB } from './inMemFileDB.js';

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
});
