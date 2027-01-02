import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'fs-extra';
import { OsPackages } from './osPackages.js';

describe('Packages of the operating system on the slave', () => {
    let dir: string;
    let installed: string[];
    let requests: string[][];

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iobroker-os-packages-'));
        installed = ['libudev-dev'];
        requests = [];
        const write = (name: string, osDependencies?: object): void =>
            fs.outputJSONSync(path.join(dir, name, 'io-package.json'), { common: { name, osDependencies } });
        write('ble', { linux: ['libudev-dev', 'bluetooth', 'rm -rf /'], darwin: ['x'] });
        write('sonos', { linux: ['ffmpeg', 'bluetooth'] });
        write('mqtt');
    });

    afterEach(() => fs.remove(dir));

    function create(adapters: string[] | null, working = ['bluetooth', 'ffmpeg']): OsPackages {
        const nothing = (): void => {};
        return new OsPackages({
            getAdapters: () => adapters,
            getAdapterDir: name => path.join(dir, name),
            logger: { silly: nothing, debug: nothing, info: nothing, warn: nothing, error: nothing },
            logPrefix: 'slave',
            findMissing: names => Promise.resolve(names.filter(name => !installed.includes(name))),
            install: names => {
                requests.push(names);
                installed.push(...names.filter(name => working.includes(name)));
                return Promise.resolve();
            },
        });
    }

    it('are installed if an adapter needs them', async () => {
        const packages = create(['ble', 'sonos', 'mqtt', 'missing']);
        await packages.check();
        await packages.check();
        assert.deepEqual(requests, [['bluetooth', 'ffmpeg']]);
        assert.deepEqual(packages.problems, {});
    });

    it('are shown to the user if this does not work, and not tried again and again', async () => {
        const packages = create(['ble', 'sonos'], ['bluetooth']);
        await packages.check();
        await packages.check();
        assert.deepEqual(requests, [['bluetooth', 'ffmpeg'], ['ffmpeg']]);
        await packages.check();
        assert.equal(requests.length, 2);
        assert.deepEqual(packages.problems, {
            'system.adapter.sonos': 'needs packages of the operating system that are not installed: ffmpeg',
        });
        // the user has done it
        installed.push('ffmpeg');
        await packages.check();
        assert.deepEqual(packages.problems, {});
    });

    it('are left alone as long as nobody knows the instances of the master', async () => {
        await create(null).check();
        assert.deepEqual(requests, []);
    });
});
