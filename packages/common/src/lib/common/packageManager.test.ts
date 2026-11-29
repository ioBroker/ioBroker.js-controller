import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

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
