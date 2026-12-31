import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { reenterWorkingDir } from '@/lib/common/workingDir.js';

describe('reenterWorkingDir', () => {
    const originalDir = process.cwd();
    let root: string;
    let adapterDir: string;
    let retiredDir: string;

    /** Start a process without an own `cwd` and return the working directory it has inherited */
    const cwdOfChild = (): string =>
        execFileSync(process.execPath, ['-p', 'process.cwd()'], {
            encoding: 'utf8',
            env: { ...process.env, NODE_OPTIONS: '' },
            stdio: 'pipe',
        }).trim();

    before(function () {
        if (process.platform === 'win32') {
            // Windows does not allow to move or delete the working directory of a process
            this.skip();
        }
    });

    beforeEach(() => {
        // the real path, /var is a link on macOS
        root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'working-dir-')));
        adapterDir = path.join(root, 'iobroker.test');
        // npm moves the old directory to such a name and deletes it at the end
        retiredDir = path.join(root, '.iobroker.test-Xa1b2c3d');
        fs.mkdirSync(adapterDir);
        process.chdir(adapterDir);
        reenterWorkingDir();
    });

    afterEach(() => {
        process.chdir(originalDir);
        fs.rmSync(root, { recursive: true, force: true });
    });

    it('enters the new directory after npm has replaced it', () => {
        fs.renameSync(adapterDir, retiredDir);
        fs.mkdirSync(adapterDir);
        fs.rmSync(retiredDir, { recursive: true });
        assert.throws(cwdOfChild, /uv_cwd/);

        reenterWorkingDir();

        assert.equal(cwdOfChild(), adapterDir);
    });

    it('tries again if npm has not created the new directory yet', () => {
        fs.renameSync(adapterDir, retiredDir);
        reenterWorkingDir();
        assert.equal(cwdOfChild(), retiredDir);

        fs.mkdirSync(adapterDir);
        fs.rmSync(retiredDir, { recursive: true });
        reenterWorkingDir();

        assert.equal(cwdOfChild(), adapterDir);
    });

    it('keeps a directory the process has changed to on its own', () => {
        process.chdir(root);

        reenterWorkingDir();

        assert.equal(process.cwd(), root);
        assert.equal(cwdOfChild(), root);
    });
});
