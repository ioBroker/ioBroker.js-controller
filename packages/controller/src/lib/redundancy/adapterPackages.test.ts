import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { AdapterPackages, getPackageUrls, type NeededAdapter } from './adapterPackages.js';

describe('Adapters on the slave of a redundant pair', function () {
    this.timeout(20_000);

    let instances: ioBroker.InstanceObject[];
    let revision: number;
    let isSynchronized: boolean;
    let isOffline: boolean;
    let installed: Record<string, string>;
    let sources: Record<string, string | undefined>;
    let log: string[];
    let packages: AdapterPackages;

    const create = (name: string, version: string, host = 'pair'): ioBroker.InstanceObject =>
        ({ _id: `system.adapter.${name}.0`, common: { name, version, host } }) as ioBroker.InstanceObject;

    beforeEach(() => {
        instances = [create('admin', '7.0.0'), create('mqtt', '6.0.0'), create('zigbee', '3.0.0', 'other')];
        revision = 1;
        isSynchronized = true;
        isOffline = false;
        installed = { admin: '7.0.0' };
        sources = {};
        log = [];
        packages = new AdapterPackages({
            source: { getInstances: () => instances, getRevision: () => revision },
            hostname: 'pair',
            isSynchronized: () => isSynchronized,
            onInstalled: () => log.push('done'),
            logger: { silly() {}, debug() {}, info() {}, warn() {}, error() {} },
            logPrefix: 'host.pair',
            getInstalled: name => (installed[name] ? { version: installed[name], installedFrom: sources[name] } : null),
            install: ({ name, version, installedFrom }: NeededAdapter) => {
                log.push(`${name}@${version}`);
                if (isOffline) {
                    return Promise.reject(new Error('no connection'));
                }
                installed[name] = version;
                sources[name] = installedFrom?.startsWith('/') ? undefined : installedFrom;
                return Promise.resolve();
            },
        });
    });

    afterEach(() => packages.stop());

    it('are installed in the versions of the master', async () => {
        isSynchronized = false;
        packages.start();
        await wait(2_200);
        assert.deepEqual(log, []);
        isSynchronized = true;
        await wait(2_200);
        assert.deepEqual(log, ['mqtt@6.0.0', 'done']);

        instances[0] = create('admin', '7.1.0');
        revision++;
        await wait(2_200);
        assert.deepEqual(installed, { admin: '7.1.0', mqtt: '6.0.0' });
        assert.deepEqual(packages.problems, {});
    });

    it('are a problem if they cannot be installed', async () => {
        isOffline = true;
        packages.start();
        await wait(4_200);
        assert.deepEqual(log, ['mqtt@6.0.0'], 'it does not try it all the time');
        assert.deepEqual(packages.problems, {
            'system.adapter.mqtt': 'cannot install version 6.0.0: no connection',
        });

        // another version is worth a new attempt
        isOffline = false;
        instances[1] = create('mqtt', '6.0.1');
        revision++;
        await wait(2_200);
        assert.deepEqual(packages.problems, {});
        assert.equal(installed.mqtt, '6.0.1');
    });

    it('are installed again if the master has the same version from somewhere else', async () => {
        const setSource = (installedFrom: string): void => {
            instances = [create('admin', '7.0.0')];
            instances[0].common.installedFrom = installedFrom as ioBroker.InstalledFrom;
            revision++;
        };
        setSource('iobroker.admin@7.0.0');
        packages.start();
        await wait(2_200);
        assert.deepEqual(log, []);

        setSource('ioBroker/ioBroker.admin#0123abc');
        await wait(4_200);
        assert.deepEqual(log, ['admin@7.0.0', 'done']);
        assert.deepEqual(packages.problems, {});

        // only the master has this file
        setSource('/tmp/iobroker.admin-7.0.0.tgz');
        await wait(4_200);
        assert.equal(log.length, 4, 'it does not try it all the time');
        assert.match(packages.problems['system.adapter.admin'], /maybe other code/);
    });

    it('come from where the master has them from, if this host can reach it', () => {
        const get = (installedFrom?: string): string[] =>
            getPackageUrls({ name: 'mqtt', version: '6.0.0', installedFrom });
        const npm = 'iobroker.mqtt@6.0.0';
        assert.deepEqual(get(), [npm]);
        assert.deepEqual(get(npm), [npm]);
        assert.deepEqual(get('/home/user/iobroker.mqtt-6.0.0.tgz'), [npm]);
        const github = 'https://github.com/ioBroker/ioBroker.mqtt/tarball/0123abc';
        assert.deepEqual(get(github), [github, npm]);
        assert.deepEqual(get('ioBroker/ioBroker.mqtt#0123abc'), ['ioBroker/ioBroker.mqtt#0123abc', npm]);
    });
});
