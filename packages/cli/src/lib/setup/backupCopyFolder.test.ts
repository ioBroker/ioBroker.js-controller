import assert from 'node:assert/strict';
import { once } from 'node:events';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import fs from 'fs-extra';
import { BackupRestore } from '@/lib/setup/setupBackup.js';

/** Copying a folder needs no database, so the options are placeholders */
function createBackup(): BackupRestore {
    return new BackupRestore({
        states: {},
        objects: {},
        processExit: () => {},
        cleanDatabase: () => Promise.resolve(0),
        restartController: () => {},
    } as unknown as ConstructorParameters<typeof BackupRestore>[0]);
}

describe('Copying the data directory of an adapter', () => {
    let dir: string;
    let server: net.Server | undefined;
    const consoleError = console.error;

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iob-copy-'));
    });

    afterEach(async () => {
        console.error = consoleError;
        if (server) {
            server.close();
            await once(server, 'close');
            server = undefined;
        }
        fs.removeSync(dir);
    });

    it('skips a socket without an error and copies the files', async function () {
        if (process.platform === 'win32') {
            // named pipes of Windows are not in the file system
            this.skip();
        }

        const source = path.join(dir, 'aura.0');
        const target = path.join(dir, 'backup');
        fs.outputFileSync(path.join(source, 'config.json'), '{}');
        fs.outputFileSync(path.join(source, 'sub', 'data.txt'), 'data');
        server = net.createServer().listen(path.join(source, 'aura.sock'));
        await once(server, 'listening');

        const errors: string[] = [];
        console.error = (message: string) => errors.push(message);
        createBackup().copyFolderRecursiveSync(source, target);

        assert.deepEqual(errors, []);
        assert.deepEqual(fs.readdirSync(path.join(target, 'aura.0')).sort(), ['config.json', 'sub']);
        assert.equal(fs.readFileSync(path.join(target, 'aura.0', 'sub', 'data.txt'), 'utf8'), 'data');
    });
});
