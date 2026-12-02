import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { tools } from '@iobroker/js-controller-common-db';

// The CommonJS build of common-db, as an adapter loads it via @iobroker/adapter-core. The tests themselves run the
// ESM source, where pak always worked
const requireCjs = createRequire(import.meta.url);

describe('tools.detectPackageManagerWithFallback in the CommonJS build', function () {
    this.timeout(60_000);

    it('runs a command of the package manager, as adapter.installNodeModule() does', async () => {
        const cjsTools = requireCjs('@iobroker/js-controller-common-db/tools');
        assert.match(requireCjs.resolve('@iobroker/js-controller-common-db/tools'), /[\\/]build[\\/]cjs[\\/]/);

        const pak = await cjsTools.detectPackageManagerWithFallback();
        // Failed with "(0 , import_nano_spawn.default) is not a function" while the CommonJS build of pak was used
        assert.match(await pak.version(), /^\d+\.\d+\.\d+/);
    });
});

describe('tools.installNodeModule', function () {
    this.timeout(120_000);

    let dir: string;

    before(async () => {
        // A package without a lockfile, so that npm is used, and a local dependency, so that nothing is downloaded
        dir = await fs.mkdtemp(path.join(os.tmpdir(), 'iob-install-'));
        await fs.writeFile(path.join(dir, 'package.json'), JSON.stringify({ name: 'install-test', private: true }));
        await fs.mkdir(path.join(dir, 'dep'));
        await fs.writeFile(path.join(dir, 'dep', 'package.json'), JSON.stringify({ name: 'dep', version: '1.0.0' }));
    });

    after(async () => {
        await fs.rm(dir, { recursive: true, force: true });
    });

    it('does not pass --unsafe-perm to npm, which npm 12 refuses, even if it is asked for', async () => {
        // debug, so that npm logs its warnings: npm 7 to 11 warn 'Unknown cli config "--unsafe-perm"', npm 12 fails
        // with EUNKNOWNCONFIG
        const result = await tools.installNodeModule('file:./dep', { cwd: dir, unsafePerm: true, debug: true });

        assert.doesNotMatch(result.stderr, /unsafe-perm/);
        assert.ok(result.success, result.stderr);
        await fs.access(path.join(dir, 'node_modules', 'dep', 'package.json'));
    });
});
