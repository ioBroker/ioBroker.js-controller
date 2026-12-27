import { ObjectsInMemoryFileDB } from '@iobroker/db-objects-file';
import type { SubscriptionClient } from '@iobroker/db-base';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const FILE_ID = 'vis-2.0';

describe('ObjectsInMemoryFileDB files', () => {
    let dataDir: string;
    let db: ObjectsInMemoryFileDB<SubscriptionClient>;
    let errors: string[] = [];

    async function openDb(): Promise<void> {
        const ignore = (): void => {};
        db = new ObjectsInMemoryFileDB({
            connection: { dataDir, backup: { disabled: true } },
            logger: { silly: ignore, debug: ignore, info: ignore, warn: ignore, error: (m: string) => errors.push(m) },
            hostname: 'test',
        } as any);
        await db.open();
        // an empty database is reported as error
        errors = [];
    }

    /** Get the mime types of all files as they are stored on the disk */
    async function getStoredMimeTypes(): Promise<Record<string, string>> {
        await db.destroy();
        const options = JSON.parse(fs.readFileSync(path.join(dataDir, 'files', FILE_ID, '_data.json'), 'utf8'));
        return Object.fromEntries(Object.keys(options).map(name => [name, options[name].mimeType]));
    }

    beforeEach(async () => {
        dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'iobroker-files-'));
        await openDb();
    });

    afterEach(async () => {
        await db.destroy();
        fs.rmSync(dataDir, { recursive: true, force: true });
    });

    it('keeps the options of renamed files that were not used since the start', async () => {
        db._writeFile(FILE_ID, 'dir/a.json', '{}', { mimeType: 'text/special' });
        await db.destroy();
        await openDb();

        db._rename(FILE_ID, 'dir', 'new');

        assert.deepEqual(await getStoredMimeTypes(), { 'new/a.json': 'text/special' });
    });

    it('keeps the options of the other files when an empty directory is deleted', async () => {
        db._writeFile(FILE_ID, 'dir/a.json', '{}');
        db._unlink(FILE_ID, 'dir/a.json');
        db._writeFile(FILE_ID, 'keep.json', '{}', { mimeType: 'text/special' });
        db._writeFile(FILE_ID, 'dir-next/b.json', '{}');

        db._unlink(FILE_ID, 'dir');

        assert.deepEqual(await getStoredMimeTypes(), {
            'keep.json': 'text/special',
            'dir-next/b.json': 'application/json',
        });
        assert.deepEqual(errors, []);
    });

    it('forgets the options of all files in a deleted directory', async () => {
        db._writeFile(FILE_ID, 'dir/a.json', '{}');
        db._writeFile(FILE_ID, 'dir/sub/b.json', '{}');
        db._writeFile(FILE_ID, 'keep.json', '{}');

        db._unlink(FILE_ID, 'dir');

        assert.deepEqual(await getStoredMimeTypes(), { 'keep.json': 'application/json' });
    });
});
