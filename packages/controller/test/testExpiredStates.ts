import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { StatesInMemoryFileDB } from '@iobroker/db-states-file';
import { StatesInMemoryJsonlDB } from '@iobroker/db-states-jsonl';

const logger = { silly() {}, debug() {}, info() {}, warn() {}, error() {}, level: 'error' };

describe('States with an expiration after a crash', function () {
    this.timeout(10_000);

    let temp: string;
    const databases: { destroy(): Promise<void> }[] = [];

    beforeEach(async () => {
        temp = await fs.mkdtemp(path.join(os.tmpdir(), 'iob-expired-'));
    });

    afterEach(async () => {
        await Promise.all(databases.splice(0).map(db => db.destroy()));
        await fs.rm(temp, { recursive: true, force: true });
    });

    for (const [type, Database] of [
        ['file', StatesInMemoryFileDB],
        ['jsonl', StatesInMemoryJsonlDB],
    ] as const) {
        it(`are removed at the next start (${type})`, async () => {
            const open = async (directory: string): Promise<any> => {
                const db: any = new Database({
                    connection: {
                        dataDir: path.join(temp, directory),
                        // the shortest possible interval, in ms
                        jsonlOptions: { throttleFS: { intervalMs: 1_000 } },
                    },
                    backup: { disabled: true },
                    logger,
                } as any);
                await db.open();
                databases.push(db);
                return db;
            };
            await fs.mkdir(path.join(temp, 'before'));
            const before = await open('before');
            before._setStateDirect('system.adapter.test.0.alive', { val: true, ack: true }, 30);
            before._setStateDirect('test.0.value', { val: 1, ack: true });
            if (type === 'file') {
                await before.saveState();
            } else {
                await wait(1_500);
            }

            // what is on the disk if the power fails now
            await fs.cp(path.join(temp, 'before'), path.join(temp, 'after'), {
                recursive: true,
                filter: file => !file.endsWith('.lock'),
            });
            const after = await open('after');
            assert.equal(after._getState('test.0.value')?.val, 1);
            assert.ok(!after._getState('system.adapter.test.0.alive'), 'the state would never expire anymore');
        });
    }
});
