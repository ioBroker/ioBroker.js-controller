import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import fs from 'fs-extra';
import { ProgramCache, type ProgramCacheOptions } from './programCache.js';

describe('Programs in the memory of the slave', () => {
    let root: string;
    let caches: ProgramCache[];
    let messages: string[];

    beforeEach(async () => {
        root = await fs.mkdtemp(path.join(os.tmpdir(), 'programs-'));
        caches = [];
        messages = [];
    });

    afterEach(async () => {
        caches.forEach(cache => cache.stop());
        await fs.remove(root);
    });

    /**
     * Create the files of a package, each with 100 bytes
     *
     * @param dir its folder in `node_modules`
     * @param files names of the files
     * @param dependencies what it depends on
     */
    async function createPackage(dir: string, files: string[], dependencies: string[] = []): Promise<void> {
        const folder = path.join(root, 'node_modules', dir);
        const packageJson = { dependencies: Object.fromEntries(dependencies.map(name => [name, '1.0.0'])) };
        await fs.outputJSON(path.join(folder, 'package.json'), packageJson);
        for (const file of files) {
            await fs.outputFile(path.join(folder, file), 'x'.repeat(100));
        }
    }

    /**
     * Create an instance of an adapter
     *
     * @param name name of the adapter
     * @param common the interesting part of `common`
     */
    function createInstance(name: string, common: Partial<ioBroker.InstanceCommon> = {}): ioBroker.InstanceObject {
        return {
            _id: `system.adapter.${name}.0`,
            common: { name, host: 'pair', enabled: true, mode: 'daemon', ...common },
        } as ioBroker.InstanceObject;
    }

    /**
     * Start a cache
     *
     * @param instances all instances of the installation
     * @param options what is different from the usual
     */
    function start(instances: ioBroker.InstanceObject[], options: Partial<ProgramCacheOptions> = {}): ProgramCache {
        const debug = (message: string): void => void messages.push(message);
        const cache = new ProgramCache({
            source: { getInstances: () => instances, getRevision: () => 0 },
            hostname: 'pair',
            isSynchronized: () => true,
            logger: { debug } as ProgramCacheOptions['logger'],
            logPrefix: 'host.pair',
            getFolders: names =>
                ['js-controller', ...names].map(name => path.join(root, 'node_modules', `iobroker.${name}`)),
            checkInterval: 50,
            ...options,
        });
        cache.start();
        caches.push(cache);
        return cache;
    }

    /**
     * Wait until programs were read
     *
     * @param count how often
     */
    async function waitForRead(count = 1): Promise<string> {
        while (messages.length < count) {
            await wait(20);
        }
        return messages[count - 1];
    }

    it('are read with everything they depend on, but without the files for the browser', async () => {
        await createPackage('iobroker.js-controller', ['main.js'], ['shared']);
        await createPackage('iobroker.admin', ['io-package.json', 'build/main.js', 'adminWww/index.js'], ['a', 'gone']);
        await createPackage('iobroker.off', ['io-package.json', 'main.js']);
        await createPackage('iobroker.other', ['io-package.json', 'main.js']);
        await createPackage(
            'a',
            ['index.cjs', 'index.d.ts', 'index.js.map', 'README.md', 'www/x.mjs'],
            ['shared', 'b'],
        );
        // the version of its own, not the one of the others
        await createPackage('a/node_modules/b', ['index.js']);
        await createPackage('b', ['1.js', '2.js']);
        // they need each other
        await createPackage('shared', ['index.js', 'build/x.node'], ['a']);
        start([
            createInstance('admin'),
            createInstance('off', { enabled: false }),
            createInstance('other', { host: 'slave' }),
        ]);
        // package.json of 5 packages, main.js, io-package.json, build/main.js, 2 files of a, 1 of b, 2 of shared
        assert.match(await waitForRead(), /Read 13 files \(0 MB\) of the programs of 1 adapters to start them faster$/);
    });

    it('are read again if an adapter was installed or another instance is needed', async () => {
        await createPackage('iobroker.js-controller', ['main.js']);
        await createPackage('iobroker.admin', ['io-package.json', 'main.js']);
        await createPackage('iobroker.new', ['io-package.json', 'main.js']);
        const instances = [createInstance('admin')];
        const cache = start(instances);
        assert.match(await waitForRead(), /Read 5 files/);
        cache.refresh();
        assert.match(await waitForRead(2), /Read 5 files/);
        instances.push(createInstance('new'));
        // the adapter is in the pair already, but still being installed on this host
        assert.match(await waitForRead(3), /Read 8 files .* of 2 adapters/);
        await wait(200);
        assert.equal(messages.length, 3, 'nothing has changed');
    });

    it('leave memory for others, admin comes first', async () => {
        await createPackage('iobroker.js-controller', []);
        await createPackage('iobroker.a', ['1.js', '2.js']);
        await createPackage('iobroker.admin', ['1.js', '2.js', '3.js']);
        const read: string[][] = [];
        start([createInstance('a'), createInstance('admin')], {
            getFreeMemory: () => 500,
            getFolders: names => {
                read.push(names);
                return names.map(name => path.join(root, 'node_modules', `iobroker.${name}`));
            },
        });
        assert.match(await waitForRead(), /Read [34] files .*, there is not enough memory for the others$/);
        assert.deepEqual(read, [['admin', 'a']]);
    });

    it('are not read before the host has all data, and not anymore if it is the master', async () => {
        await createPackage('iobroker.js-controller', ['main.js']);
        let isSynchronized = false;
        const cache = start([], { isSynchronized: () => isSynchronized });
        await wait(200);
        assert.deepEqual(messages, []);
        isSynchronized = true;
        cache.stop();
        await wait(200);
        assert.deepEqual(messages, []);
    });
});
