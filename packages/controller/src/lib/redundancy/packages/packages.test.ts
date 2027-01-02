import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import fs from 'fs-extra';
import sinon from 'sinon';
import { ReplicationClient } from '@/lib/redundancy/replication/replicationClient.js';
import { ReplicationServer } from '@/lib/redundancy/replication/replicationServer.js';
import {
    INSTALLED_LIST,
    comparePackages,
    getAdaptersUsing,
    getLibcVersion,
    getSystemDifference,
    mergeRootFiles,
    parsePackages,
    type PackageEntry,
    type PackageList,
} from './packageList.js';
import { PackageReader } from './packageReader.js';
import { PackageReceiver, type PackageReceiverOptions } from './packageReceiver.js';

const KEY = randomBytes(32);
const VERSION = '8.1.0';

/** A package of a test. Its content depends on its name, version and `build` */
interface TestPackage extends Pick<PackageEntry, 'dependencies' | 'bin' | 'link' | 'os' | 'inBundle'> {
    version: string;
    /** Other code with the same version */
    build?: string;
}

/** What is installed on a host, per path without the first `node_modules/` */
type Installed = Record<string, TestPackage>;

describe('Packages of the adapters', function () {
    this.timeout(30_000);

    // the redundancy only works on Linux, and Windows has other paths, rights and links
    before(function () {
        process.platform === 'win32' && this.skip();
    });

    let dir: string;
    let master: string;
    let slave: string;
    let source: PackageReader;
    let server: ReplicationServer;
    let client: ReplicationClient | null;
    let receiver: PackageReceiver;
    /** Versions in the database */
    let versions: Record<string, string> | null;
    let changed: string[][];
    let messages: string[];

    const logger = {
        silly: () => {},
        debug: () => {},
        info: (message: string) => void messages.push(message),
        warn: (message: string) => void messages.push(message),
        error: (message: string) => void messages.push(`ERROR ${message}`),
    };

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iobroker-packages-'));
        master = path.join(dir, 'master');
        slave = path.join(dir, 'slave');
        versions = {};
        changed = [];
        messages = [];
        client = null;
        source = new PackageReader(master, VERSION);
        server = new ReplicationServer({
            channels: {},
            packages: source,
            isSource: () => true,
            canSlaveTakeOver: () => true,
            key: KEY,
            logger,
            logPrefix: 'master',
        });
        createReceiver();
    });

    afterEach(async () => {
        await client?.close();
        await receiver.stop();
        await server.close();
        await fs.remove(dir);
    });

    function createReceiver(options: Partial<PackageReceiverOptions> = {}): void {
        receiver = new PackageReceiver({
            rootDir: slave,
            controller: VERSION,
            getVersions: () => versions,
            onChanged: names => void changed.push(names),
            logger,
            logPrefix: 'slave',
            isNpmRunning: () => Promise.resolve(false),
            ...options,
        });
    }

    /**
     * Install packages like npm does it
     *
     * @param host root directory of the host
     * @param packages everything that is installed afterwards
     * @param age how long ago this was, in ms
     */
    function install(host: string, packages: Installed, age = 60_000): void {
        fs.removeSync(path.join(host, 'node_modules'));
        const entries: Record<string, object> = {};
        for (const [name, { version, build = '', ...rest }] of Object.entries(packages)) {
            const target = path.join(host, 'node_modules', name);
            const id = `${name.split('/node_modules/').pop()}@${version}${build}`;
            entries[`node_modules/${name}`] = {
                version,
                ...(!rest.inBundle && { integrity: `sha512-${id}` }),
                ...rest,
            };
            fs.outputJSONSync(path.join(target, 'package.json'), { name, version });
            fs.outputFileSync(path.join(target, 'lib/index.js'), `// ${id}`);
            const [, adapter] = /^iobroker\.([^/]+)$/.exec(name) ?? [];
            if (adapter) {
                fs.outputJSONSync(path.join(target, 'io-package.json'), { common: { name: adapter, version } });
            }
        }
        const dependencies = Object.fromEntries(
            Object.keys(packages)
                .filter(name => /^iobroker\.[^/]+$/.test(name))
                .map(name => [name, packages[name].version]),
        );
        fs.outputJSONSync(path.join(host, 'package.json'), { name: 'iobroker.inst', dependencies });
        fs.outputJSONSync(path.join(host, 'package-lock.json'), { packages: { '': { dependencies }, ...entries } });
        const list = path.join(host, INSTALLED_LIST);
        fs.outputJSONSync(list, { packages: entries });
        fs.utimesSync(list, (Date.now() - age) / 1_000, (Date.now() - age) / 1_000);
    }

    /**
     * Get the code of all packages of a host
     *
     * @param host root directory of the host
     */
    function read(host: string): Record<string, string> {
        return Object.fromEntries(
            fs
                .readdirSync(path.join(host, 'node_modules'), { recursive: true, withFileTypes: true })
                .filter(entry => entry.isFile() && entry.name === 'index.js')
                .map(({ parentPath, name }) => path.join(parentPath, name))
                .map(file => [
                    path.relative(path.join(host, 'node_modules'), path.dirname(path.dirname(file))),
                    fs.readFileSync(file, 'utf8').slice(3),
                ]),
        );
    }

    async function connect(): Promise<void> {
        const port = await server.listen(0, '127.0.0.1');
        await receiver.open();
        receiver.start();
        client = new ReplicationClient({
            channels: {},
            packages: receiver,
            addresses: [{ host: '127.0.0.1', port }],
            key: KEY,
            logger,
            logPrefix: 'slave',
        });
        client.start();
    }

    async function waitFor(condition: () => boolean, timeout = 15_000): Promise<void> {
        for (const end = performance.now() + timeout; !condition(); await wait(20)) {
            assert(performance.now() < end, `Timeout, state ${receiver.progress.state}: ${messages.join('\n')}`);
        }
    }

    it('are copied if they are missing or have other code, and removed if the master does not have them', async () => {
        const mqtt = { version: '2.0.0', dependencies: { ws: '^1.0.0', shared: '1' } };
        install(master, {
            'iobroker.js-controller': { version: VERSION },
            'iobroker.mqtt': mqtt,
            'iobroker.mqtt/node_modules/ws': { version: '1.5.0' },
            'iobroker.new': { version: '0.1.0', dependencies: { '@scope/tool': '*' } },
            '@scope/tool': { version: '3.0.0', bin: { tool: 'lib/index.js' } },
            shared: { version: '1.0.0', build: 'new' },
            ws: { version: '8.0.0' },
        });
        install(slave, {
            'iobroker.js-controller': { version: VERSION, build: 'own' },
            'iobroker.mqtt': { ...mqtt, version: '1.0.0' },
            'iobroker.mqtt/node_modules/ws': { version: '1.5.0' },
            'iobroker.mqtt/node_modules/gone': { version: '1.0.0' },
            'iobroker.old': { version: '1.0.0' },
            shared: { version: '1.0.0', build: 'old' },
            ws: { version: '8.0.0' },
        });
        versions = { mqtt: '2.0.0', new: '0.1.0' };
        await connect();
        await waitFor(() => receiver.progress.state === 'same');
        assert.deepEqual(read(slave), {
            ...read(master),
            'iobroker.js-controller': `iobroker.js-controller@${VERSION}own`,
        });
        assert.deepEqual(changed, [['mqtt', 'new']]);
        assert.equal(fs.readFileSync(path.join(slave, 'node_modules/.bin/tool'), 'utf8'), '// @scope/tool@3.0.0');
        const { dependencies } = fs.readJSONSync(path.join(slave, 'package.json'));
        assert.deepEqual(Object.keys(dependencies).sort(), ['iobroker.js-controller', 'iobroker.mqtt', 'iobroker.new']);
        const { adapters, ...progress } = receiver.progress;
        const { replacedAt } = adapters.new;
        assert(replacedAt && Date.now() - replacedAt < 15_000);
        assert.deepEqual(progress, {
            state: 'same',
            total: 7,
            different: 0,
        });
        assert.deepEqual(adapters, {
            mqtt: { version: '2.0.0', installed: '2.0.0', state: 'same', replacedAt: adapters.mqtt.replacedAt },
            new: { version: '0.1.0', installed: '0.1.0', state: 'same', replacedAt },
        });
        await waitFor(() => !fs.existsSync(path.join(slave, '.redundancy-packages')));
    });

    it('are used when the master uses them, and the old ones until then', async () => {
        install(slave, { 'iobroker.mqtt': { version: '1.0.0' }, ws: { version: '1.0.0' } });
        install(master, { 'iobroker.mqtt': { version: '1.0.0' }, ws: { version: '1.0.0' } });
        versions = { mqtt: '1.0.0' };
        await connect();
        await waitFor(() => receiver.progress.state === 'same');

        // an update of the master, its CLI asks for the copy before it writes the new version into the database
        install(master, { 'iobroker.mqtt': { version: '2.0.0' }, ws: { version: '1.1.0' } }, 0);
        assert.equal(await server.syncPackages(), null);
        assert.deepEqual(receiver.progress, {
            state: 'ready',
            total: 2,
            different: 2,
            adapters: { mqtt: { version: '2.0.0', installed: '1.0.0', state: 'ready' } },
        });
        await wait(1_500);
        assert.deepEqual(read(slave), { 'iobroker.mqtt': 'iobroker.mqtt@1.0.0', ws: 'ws@1.0.0' });

        versions = { mqtt: '2.0.0' };
        await waitFor(() => receiver.progress.state === 'same');
        assert.deepEqual(read(slave), read(master));
        assert.deepEqual(changed, [['mqtt']]);
    });

    it('are on the disk of the master before the slave knows them', async () => {
        install(slave, { 'iobroker.mqtt': { version: '1.0.0' } });
        install(master, { 'iobroker.mqtt': { version: '1.0.0' } });
        versions = { mqtt: '1.0.0' };
        const flush = sinon.stub(source, 'flush').callThrough();
        await connect();
        await waitFor(() => receiver.progress.state === 'same');
        assert.equal(flush.callCount, 1);

        // a slow disk
        let end!: () => void;
        flush.callsFake(() => new Promise(resolve => (end = resolve)));
        install(master, { 'iobroker.mqtt': { version: '1.0.0', build: 'x' } }, 0);
        const done = server.syncPackages();
        await waitFor(() => flush.callCount === 2);
        await wait(300);
        assert.equal(receiver.progress.state, 'same');
        assert.equal(read(slave)['iobroker.mqtt'], 'iobroker.mqtt@1.0.0');
        end();
        assert.equal(await done, null);
        await waitFor(() => read(slave)['iobroker.mqtt'] === 'iobroker.mqtt@1.0.0x');
        // it is not needed again as long as nothing changes
        assert.equal(await server.syncPackages(), null);
        assert.equal(flush.callCount, 2);
    });

    it('fit to the database after a takeover', async () => {
        for (const [version, expected] of Object.entries({ '1.0.0': '1.0.0', '2.0.0': '2.0.0' })) {
            install(slave, { 'iobroker.mqtt': { version: '1.0.0' } });
            install(master, { 'iobroker.mqtt': { version: '2.0.0' } });
            versions = null;
            createReceiver();
            await connect();
            await waitFor(() => receiver.progress.state === 'ready');
            // in the last moment
            versions = { mqtt: version };
            await receiver.stop();
            assert.deepEqual(read(slave), { 'iobroker.mqtt': `iobroker.mqtt@${expected}` });
            assert.equal(changed.length, version === '2.0.0' ? 1 : 0);
            await client!.close();
        }
    });

    it('are copied without a message of the CLI too, e.g. after npm was used by hand', async () => {
        // single packages can be seen earlier, but then the others are still being replaced
        const waitForSwap = (count: number): Promise<void> =>
            waitFor(() => messages.filter(message => message.includes('This host has the packages')).length === count);
        install(slave, { 'iobroker.mqtt': { version: '1.0.0' } });
        install(master, { 'iobroker.mqtt': { version: '1.0.0' } });
        versions = { mqtt: '1.0.0' };
        await connect();
        await waitFor(() => receiver.progress.state === 'same');
        install(master, { 'iobroker.mqtt': { version: '1.0.0' }, dayjs: { version: '1.0.0' } }, 20_000);
        await waitForSwap(1);
        assert.deepEqual(read(slave), read(master));
        // and what npm has changed on the slave is undone
        install(slave, { 'iobroker.mqtt': { version: '1.0.0', build: 'x' }, dayjs: { version: '2.0.0' } });
        await waitForSwap(2);
        assert.deepEqual(read(slave), read(master));
    });

    it('are complete after the connection was interrupted', async () => {
        const packages = Object.fromEntries(
            Array.from({ length: 30 }, (_, i): [string, TestPackage] => [`package${i}`, { version: '1.0.0' }]),
        );
        install(master, { 'iobroker.mqtt': { version: '1.0.0' }, ...packages });
        for (const name of Object.keys(packages)) {
            fs.writeFileSync(path.join(master, 'node_modules', name, 'large.bin'), randomBytes(1_000_000));
        }
        install(slave, { 'iobroker.mqtt': { version: '1.0.0' } });
        versions = { mqtt: '1.0.0' };
        await connect();
        for (let i = 0; i < 3; i++) {
            await waitFor(() => (receiver.progress.copy?.done ?? 0) > 3_000_000 || receiver.progress.state === 'same');
            server.disconnect();
            await wait(50);
        }
        await waitFor(() => receiver.progress.state === 'same');
        assert.deepEqual(read(slave), read(master));
        for (const name of Object.keys(packages)) {
            const [a, b] = [master, slave].map(host =>
                fs.readFileSync(path.join(host, 'node_modules', name, 'large.bin')),
            );
            assert(a.equals(b), name);
        }
    });

    it('stay as they were if they cannot be replaced', async () => {
        const former = { 'iobroker.mqtt': { version: '1.0.0' }, a: { version: '1.0.0' }, b: { version: '1.0.0' } };
        install(slave, former);
        install(master, { 'iobroker.mqtt': { version: '2.0.0' }, a: { version: '2.0.0' }, b: { version: '2.0.0' } });
        const before = read(slave);
        versions = { mqtt: '1.0.0' };
        await connect();
        await waitFor(() => receiver.progress.state === 'ready');
        // the last directory cannot be moved
        const rename = sinon.stub(fs, 'rename');
        rename.callThrough();
        rename
            .withArgs(path.join(slave, '.redundancy-packages/node_modules/b'), sinon.match.string)
            .rejects(new Error('disk error'));
        try {
            versions = { mqtt: '2.0.0' };
            await waitFor(() => receiver.progress.state === 'failed');
        } finally {
            rename.restore();
        }
        assert.deepEqual(read(slave), before);
        assert.match(receiver.problems.adapters, /disk error/);
        assert.equal(receiver.progress.adapters.mqtt.state, 'failed');
    });

    it('are replaced completely at the next start if the host has crashed meanwhile', async () => {
        install(master, { 'iobroker.mqtt': { version: '2.0.0' }, a: { version: '2.0.0' } });
        install(slave, { 'iobroker.mqtt': { version: '1.0.0' }, a: { version: '1.0.0' }, b: { version: '1.0.0' } });
        const work = path.join(slave, '.redundancy-packages');
        // the first one was already replaced, the second one was only removed
        fs.moveSync(path.join(slave, 'node_modules/iobroker.mqtt'), path.join(work, 'old/0'));
        fs.copySync(path.join(master, 'node_modules/iobroker.mqtt'), path.join(slave, 'node_modules/iobroker.mqtt'));
        fs.moveSync(path.join(slave, 'node_modules/a'), path.join(work, 'old/1'));
        fs.copySync(path.join(master, 'node_modules/a'), path.join(work, 'node_modules/a'));
        const files = Object.fromEntries(
            ['package.json', 'package-lock.json', INSTALLED_LIST].map(name => [
                name,
                fs.readFileSync(path.join(master, name), 'utf8'),
            ]),
        );
        fs.writeJSONSync(path.join(work, 'swap.json'), {
            units: ['node_modules/iobroker.mqtt', 'node_modules/a'],
            removed: ['node_modules/b'],
            files,
        });
        await receiver.open();
        assert.deepEqual(read(slave), read(master));
        assert(!fs.existsSync(work));
    });

    it('are compared by the C library, without asking the DNS server for all connections', () => {
        const report = {
            excludeNetwork: false,
            getReport: () => {
                assert.equal(report.excludeNetwork, true);
                return { header: { glibcVersionRuntime: '2.41' } };
            },
        };
        assert.equal(getLibcVersion(report), '2.41');
        assert.equal(report.excludeNetwork, false);
    });

    it('are installed by npm if the master has another system', async () => {
        const packages: Installed = { 'iobroker.mqtt': { version: '2.0.0' }, native: { version: '1.0.0' } };
        install(master, { ...packages, 'native-arm': { version: '1.0.0', os: ['linux'] } });
        install(slave, { 'iobroker.mqtt': { version: '1.0.0' } });
        const list = { ...(await new PackageReader(master, VERSION).list()).list! };
        for (const isWorking of [true, false]) {
            let runs = 0;
            createReceiver({
                runNpm: () => {
                    runs++;
                    const { dependencies } = fs.readJSONSync(path.join(slave, 'package.json'));
                    assert.equal(dependencies['iobroker.mqtt'], '2.0.0');
                    if (isWorking) {
                        install(slave, { ...packages, 'native-x64': { version: '1.0.0', os: ['linux'] } });
                        return Promise.resolve();
                    }
                    return Promise.reject(new Error('no internet'));
                },
            });
            receiver.start();
            versions = { mqtt: '1.0.0' };
            await receiver.receiveList('1', { ...list, system: { ...list.system, arch: 'arm' } });
            assert.equal(receiver.progress.state, 'npm');
            assert.match(receiver.progress.reason!, /not the same processor/);
            assert.equal(receiver.needsNpm, false);
            await wait(1_200);
            assert.equal(runs, 0, 'before the master uses the new version');
            versions = { mqtt: '2.0.0' };
            await waitFor(() => runs === 1 && !receiver.isBusy);
            // otherwise at least the adapters are installed
            assert.equal(receiver.needsNpm, !isWorking);
            assert.equal(receiver.progress.different, isWorking ? 0 : 2);
            assert.equal(
                fs.readJSONSync(path.join(slave, 'package.json')).dependencies['iobroker.mqtt'],
                isWorking ? '2.0.0' : '1.0.0',
            );
            await receiver.stop();
            install(slave, { 'iobroker.mqtt': { version: '1.0.0' } });
        }
    });

    describe('List of npm', () => {
        const sha = (name: string): PackageEntry => ({ version: '1.0.0', integrity: `sha512-${name}` });

        it('only has valid paths', () => {
            const paths = [
                'node_modules/a',
                'node_modules/@b/c.d',
                'node_modules/@iobroker-javascript.0/dayjs',
                'node_modules/a/node_modules/@b/c',
            ];
            const wrong = ['', 'packages/a', 'node_modules/../a', 'node_modules/a/../../b', 'node_modules/.bin/x'];
            const packages = Object.fromEntries([...paths, ...wrong].map(name => [name, {}]));
            assert.deepEqual(Object.keys(parsePackages(JSON.stringify({ packages }))), paths);
        });

        it('says what is different', () => {
            const own = {
                'node_modules/a': sha('a'),
                'node_modules/a/node_modules/bundled': { version: '1.0.0', inBundle: true },
                'node_modules/b': sha('b'),
                'node_modules/b/node_modules/bundled': { version: '1.0.0', inBundle: true },
                'node_modules/git': { version: '1.0.0', resolved: 'git+ssh://x#1' },
                'node_modules/link': { link: true },
                'node_modules/@iobroker/db-base': sha('own'),
                'node_modules/iobroker.js-controller/node_modules/x': sha('x'),
            };
            const master = {
                ...own,
                'node_modules/b': sha('new'),
                'node_modules/git': { version: '1.0.0', resolved: 'git+ssh://x#2' },
                'node_modules/@iobroker/db-base': sha('other'),
                'node_modules/iobroker.js-controller/node_modules/x': sha('y'),
            };
            assert.deepEqual(comparePackages(own, own), { changed: [], removed: [] });
            assert.deepEqual(comparePackages(master, own).changed.sort(), [
                'node_modules/b',
                'node_modules/b/node_modules/bundled',
                'node_modules/git',
                'node_modules/iobroker.js-controller/node_modules/x',
            ]);
            assert.deepEqual(comparePackages({}, own).removed.length, 6);
        });

        it('says which adapters use a package', () => {
            const packages = {
                'node_modules/iobroker.a': { dependencies: { x: '1' } },
                'node_modules/iobroker.b': { dependencies: { x: '2', y: '1' } },
                'node_modules/iobroker.b/node_modules/x': { version: '2' },
                'node_modules/x': { version: '1', dependencies: { z: '1' } },
                'node_modules/y': { version: '1', optionalDependencies: { z: '1', missing: '1' } },
                'node_modules/z': { version: '1', dependencies: { y: '1' } },
            };
            assert.deepEqual(getAdaptersUsing(packages, ['node_modules/z']), ['a', 'b']);
            assert.deepEqual(getAdaptersUsing(packages, ['node_modules/x']), ['a']);
            assert.deepEqual(getAdaptersUsing(packages, ['node_modules/iobroker.b/node_modules/x']), ['b']);
        });

        it('keeps js-controller of the slave', () => {
            const create = (controller: string, version: string): PackageList['files'] => {
                const dependencies = { 'iobroker.js-controller': controller, 'iobroker.mqtt': version };
                const packages = {
                    'node_modules/iobroker.js-controller': { version: '8.1.0', resolved: controller },
                    'node_modules/iobroker.mqtt': { version },
                };
                return {
                    'package.json': JSON.stringify({ dependencies }),
                    'package-lock.json': JSON.stringify({ packages: { '': { dependencies }, ...packages } }),
                    [INSTALLED_LIST]: JSON.stringify({ packages }),
                };
            };
            const parse = (files: PackageList['files']): unknown =>
                Object.values(files).map(text => (text === null ? null : JSON.parse(text)));
            const merged = mergeRootFiles(create('8.1.0', '2.0.0'), create('file:controller.tgz', '1.0.0'));
            const expected = create('file:controller.tgz', '2.0.0');
            assert.deepEqual(parse(merged), parse(expected));
            const withoutLock = { ...create('8.1.0', '2.0.0'), 'package-lock.json': null };
            assert.equal(mergeRootFiles(withoutLock, create('8.1.0', '1.0.0'))['package-lock.json'], null);
        });

        it('does not work on another system', () => {
            const system = {
                platform: 'linux',
                arch: 'arm64',
                abi: '137',
                node: '24.1.0',
                libc: '2.36',
                controller: '8.1.0',
            };
            assert.equal(getSystemDifference(system, { ...system, node: '24.2.0' }), null);
            assert.equal(
                getSystemDifference(system, { ...system, node: '26.0.0', abi: '147' }),
                'not the same version of Node.js: 24.1.0 here, 26.0.0 on the master',
            );
            assert.equal(getSystemDifference(system, { ...system }), null);
            assert.equal(
                getSystemDifference(system, { ...system, libc: '2.41' }),
                'not the same version of the C library: 2.36 here, 2.41 on the master',
            );
        });
    });
});
