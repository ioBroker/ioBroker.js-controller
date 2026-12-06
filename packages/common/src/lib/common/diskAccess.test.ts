import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { checkDiskAccess, createDiskAccessContext, toDiskAccess, type DiskAccessContext } from './diskAccess.js';
import { readDiskDir, type DiskDirPlaceholders } from './diskDir.js';

const isWindows = process.platform === 'win32';

/**
 * The tests use a real directory tree in the temp directory:
 *
 *     base/
 *         install/                       the installation of ioBroker
 *             node_modules/
 *             iobroker-data/
 *                 files/vis.0/tool.cmd   executable, in the file storage
 *                 myAdapter.0/rec/
 *                 other.0/
 *         home/                          home of the user ioBroker runs as
 *             .ssh/
 *             media/
 *         storage/
 *             tool.cmd                   executable (on Windows by its extension)
 *             data.txt
 *             toInstall -> ../install    (a link into the installation)
 */
describe('diskAccess', () => {
    let base: string;
    let install: string;
    let dataDir: string;
    let home: string;
    let storage: string;
    let placeholders: DiskDirPlaceholders;
    let context: DiskAccessContext;

    before(async () => {
        // the real path, as the temp directory can be a link itself (macOS)
        base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'diskAccess-')));
        install = path.join(base, 'install');
        dataDir = path.join(install, 'iobroker-data');
        home = path.join(base, 'home');
        storage = path.join(base, 'storage');

        for (const dir of [
            path.join(install, 'node_modules'),
            path.join(dataDir, 'files', 'vis.0'),
            path.join(dataDir, 'myAdapter.0', 'rec'),
            path.join(dataDir, 'other.0'),
            path.join(home, '.ssh'),
            path.join(home, 'media'),
            storage,
        ]) {
            await fs.mkdir(dir, { recursive: true });
        }
        await fs.writeFile(path.join(storage, 'tool.cmd'), '#!/bin/sh\n', { mode: 0o755 });
        await fs.writeFile(path.join(storage, 'data.txt'), 'data', { mode: 0o644 });
        await fs.writeFile(path.join(dataDir, 'files', 'vis.0', 'tool.cmd'), '#!/bin/sh\n', { mode: 0o755 });
        // a junction needs no privileges on Windows, the type is ignored elsewhere
        await fs.symlink(install, path.join(storage, 'toInstall'), 'junction');

        placeholders = { dataDir, rootDir: install, homeDir: home };
        context = await createDiskAccessContext(placeholders, 'myAdapter.0');
    });

    after(async () => {
        await fs.rm(base, { recursive: true, force: true });
    });

    describe('checkDiskAccess', () => {
        it('lets everything be selected to read', async () => {
            assert.equal(await checkDiskAccess(dataDir, true, 'read', context), undefined);
            assert.equal(await checkDiskAccess(path.parse(base).root, true, 'read', context), undefined);
        });

        it('lets a writable folder or file outside the installation be selected to write', async () => {
            assert.equal(await checkDiskAccess(storage, true, 'write', context), undefined);
            assert.equal(await checkDiskAccess(path.join(storage, 'data.txt'), false, 'write', context), undefined);
            assert.equal(await checkDiskAccess(path.join(home, 'media'), true, 'write', context), undefined);
        });

        it('does not let the installation of ioBroker be selected to write', async () => {
            for (const dir of [install, path.join(install, 'node_modules'), dataDir, path.join(dataDir, 'other.0')]) {
                assert.match((await checkDiskAccess(dir, true, 'write', context)) || '', /inside the protected/, dir);
            }
            // also not through a link
            assert.match(
                (await checkDiskAccess(path.join(storage, 'toInstall'), true, 'write', context)) || '',
                /inside the protected/,
            );
        });

        it('lets the data directory of the own instance be selected to write', async () => {
            assert.equal(await checkDiskAccess(path.join(dataDir, 'myAdapter.0'), true, 'write', context), undefined);
            assert.equal(
                await checkDiskAccess(path.join(dataDir, 'myAdapter.0', 'rec'), true, 'write', context),
                undefined,
            );

            // not without the instance, and not for another one
            const withoutInstance = await createDiskAccessContext(placeholders);
            assert.match(
                (await checkDiskAccess(path.join(dataDir, 'myAdapter.0'), true, 'write', withoutInstance)) || '',
                /inside the protected/,
            );
            const otherInstance = await createDiskAccessContext(placeholders, 'other.0');
            assert.match(
                (await checkDiskAccess(path.join(dataDir, 'myAdapter.0'), true, 'write', otherInstance)) || '',
                /inside the protected/,
            );
        });

        it('does not let a folder be selected to write that contains a protected one', async () => {
            // cleaning it up would delete the installation or the keys of the user
            for (const dir of [base, home, path.parse(base).root]) {
                assert.match((await checkDiskAccess(dir, true, 'write', context)) || '', /contains the protected/, dir);
            }
        });

        it('does not let a folder of the operating system be selected to write', async () => {
            const systemDir = isWindows ? process.env.SystemRoot || 'C:\\Windows' : '/etc';
            assert.match((await checkDiskAccess(systemDir, true, 'write', context)) || '', /inside the protected/);
        });

        it('does not let a folder be selected to write that the user may not write to', async function () {
            if (isWindows || process.getuid?.() === 0) {
                // no POSIX permissions, or root may write everything
                this.skip();
            }
            const readOnly = path.join(storage, 'readOnly');
            await fs.mkdir(readOnly, { mode: 0o555 });
            try {
                assert.equal(await checkDiskAccess(readOnly, true, 'write', context), 'not writable');
            } finally {
                // the later tests list this folder, so it must not stay
                await fs.chmod(readOnly, 0o755);
                await fs.rm(readOnly, { recursive: true, force: true });
            }
        });

        it('lets only an executable file be selected to execute', async () => {
            assert.equal(await checkDiskAccess(path.join(storage, 'tool.cmd'), false, 'execute', context), undefined);
            assert.equal(
                await checkDiskAccess(path.join(storage, 'data.txt'), false, 'execute', context),
                'not executable',
            );
            assert.equal(await checkDiskAccess(storage, true, 'execute', context), 'is a folder');
        });

        it('does not let a program in the file storage be selected to execute', async () => {
            assert.match(
                (await checkDiskAccess(path.join(dataDir, 'files', 'vis.0', 'tool.cmd'), false, 'execute', context)) ||
                    '',
                /file storage/,
            );
        });

        it('does not let a path be selected that does not exist', async () => {
            assert.equal(await checkDiskAccess(path.join(storage, 'gone'), true, 'write', context), 'does not exist');
        });
    });

    describe('toDiskAccess', () => {
        it('takes read as the default and refuses an unknown access', () => {
            assert.equal(toDiskAccess(undefined), 'read');
            assert.equal(toDiskAccess(''), 'read');
            assert.equal(toDiskAccess('write'), 'write');
            assert.throws(() => toDiskAccess('delete'), /Unknown access "delete"/);
        });
    });

    describe('readDiskDir with access', () => {
        it('lets every entry be selected to read', async () => {
            const answer = await readDiskDir({ path: storage }, placeholders);
            assert.equal(answer.error, undefined);
            assert.equal(answer.selectable, true);
            assert.ok(answer.entries.length);
            assert.ok(answer.entries.every(entry => entry.selectable && entry.reason === undefined));
        });

        it('says which entries may be selected to write, and why not', async () => {
            const answer = await readDiskDir({ path: base, access: 'write', instance: 'myAdapter.0' }, placeholders);
            assert.equal(answer.error, undefined);
            assert.equal(answer.selectable, false);
            assert.match(answer.reason || '', /contains the protected/);

            const byName = Object.fromEntries(answer.entries.map(entry => [entry.name, entry]));
            assert.equal(byName.storage.selectable, true);
            assert.equal(byName.install.selectable, false);
            assert.match(byName.install.reason || '', /inside the protected/);
            assert.equal(byName.home.selectable, false);

            const instanceDir = await readDiskDir(
                { path: path.join(dataDir, 'myAdapter.0'), access: 'write', instance: 'myAdapter.0' },
                placeholders,
            );
            assert.equal(instanceDir.selectable, true);
            assert.equal(instanceDir.entries.find(entry => entry.name === 'rec')?.selectable, true);
        });

        it('lists only the programs to execute', async () => {
            const answer = await readDiskDir({ path: storage, access: 'execute' }, placeholders);
            assert.equal(answer.error, undefined);
            assert.equal(answer.selectable, false);
            assert.deepEqual(
                answer.entries.map(entry => [entry.name, entry.selectable]),
                [
                    // a folder is listed to go into, but cannot be selected
                    ['toInstall', false],
                    ['tool.cmd', true],
                ],
            );

            const fileStorage = await readDiskDir(
                { path: path.join(dataDir, 'files', 'vis.0'), access: 'execute' },
                placeholders,
            );
            assert.deepEqual(fileStorage.entries, []);
        });

        it('refuses an unknown access', async () => {
            const answer = await readDiskDir({ path: storage, access: 'delete' as 'read' }, placeholders);
            assert.match(answer.error || '', /Unknown access/);
        });
    });
});
