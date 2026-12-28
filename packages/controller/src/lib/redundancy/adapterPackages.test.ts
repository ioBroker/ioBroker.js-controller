import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import sinon from 'sinon';
import { AdapterPackages, getPackageUrls } from './adapterPackages.js';

/** The master has version 7.0.0 from there, but now it has 7.1.0 */
const BRANCH = 'ioBroker/ioBroker.admin#develop';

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
            onInstalled: name => log.push(`${name} done`),
            logger: { silly() {}, debug() {}, info() {}, warn() {}, error() {} },
            logPrefix: 'host.pair',
            getInstalled: name => (installed[name] ? { version: installed[name], installedFrom: sources[name] } : null),
            install: (url, { name, version, installedFrom }) => {
                log.push(`${name}@${version}`);
                if (isOffline) {
                    return Promise.resolve({ success: false, stderr: 'no connection\nand more', exitCode: 1 });
                }
                const isBranch = url === BRANCH;
                installed[name] = isBranch ? '7.1.0' : version;
                sources[name] = installedFrom?.startsWith('/') || installedFrom === BRANCH ? undefined : installedFrom;
                return Promise.resolve({ success: true, stderr: '', exitCode: 0 });
            },
        });
    });

    afterEach(() => packages.stop());

    it('are installed in the versions of the master', async () => {
        isSynchronized = false;
        packages.start();
        await wait(2_200);
        assert.deepEqual(log, []);
        assert.equal(packages.isInstalling, true, 'it is not known yet');
        isSynchronized = true;
        await wait(2_200);
        assert.deepEqual(log, ['mqtt@6.0.0', 'mqtt done']);
        assert.equal(packages.isInstalling, false);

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
        const setSource = (installedFrom: string, version = '7.0.0'): void => {
            instances = [create('admin', version)];
            instances[0].common.installedFrom = installedFrom as ioBroker.InstalledFrom;
            revision++;
        };
        setSource('iobroker.admin@7.0.0');
        packages.start();
        await wait(2_200);
        assert.deepEqual(log, []);

        setSource('ioBroker/ioBroker.admin#0123abc');
        await wait(4_200);
        assert.deepEqual(log, ['admin@7.0.0', 'admin done']);
        assert.deepEqual(packages.problems, {});

        // only the master has this file, and npm would not have the same
        setSource('/tmp/iobroker.admin-7.0.0.tgz');
        await wait(2_200);
        assert.equal(log.length, 2);
        assert.match(packages.problems['system.adapter.admin'], /maybe other code/);

        // with another version it is better than nothing, but only once
        setSource('/tmp/iobroker.admin-7.0.1.tgz', '7.0.1');
        await wait(4_200);
        assert.deepEqual(log.slice(2), ['admin@7.0.1', 'admin done']);
        assert.match(packages.problems['system.adapter.admin'], /maybe other code/);

        // the user has installed the same file here
        sources.admin = '/tmp/iobroker.admin-7.0.1.tgz';
        await wait(2_200);
        assert.deepEqual(packages.problems, {});
    });

    it('are not installed again and again if the branch of a developer has a newer version meanwhile', async () => {
        instances = [create('admin', '7.0.0')];
        instances[0].common.installedFrom = BRANCH as ioBroker.InstalledFrom;
        packages.start();
        await wait(2_200);
        // the version of the branch, and then the right one from npm
        assert.deepEqual(log, ['admin@7.0.0', 'admin@7.0.0', 'admin done']);
        assert.deepEqual(installed, { admin: '7.0.0' });
        assert.match(packages.problems['system.adapter.admin'], /maybe other code/);
        const later = performance.now() + 60 * 60_000;
        const clock = sinon.stub(performance, 'now').returns(later);
        try {
            await wait(2_200);
        } finally {
            clock.restore();
        }
        assert.equal(log.length, 3);
    });

    it('stay as they are if the source of the master is not reachable for some time', async () => {
        instances = [create('admin', '7.0.0')];
        instances[0].common.installedFrom = 'ioBroker/ioBroker.admin#0123abc' as ioBroker.InstalledFrom;
        isOffline = true;
        packages.start();
        await wait(2_200);
        assert.deepEqual(log, ['admin@7.0.0'], 'npm does not have to install it again');
        assert.match(packages.problems['system.adapter.admin'], /cannot install version 7\.0\.0: no connection$/);
        isOffline = false;
        const later = performance.now() + 60 * 60_000;
        const clock = sinon.stub(performance, 'now').returns(later);
        try {
            await wait(2_200);
        } finally {
            clock.restore();
        }
        assert.deepEqual(log.slice(1), ['admin@7.0.0', 'admin done']);
        assert.deepEqual(packages.problems, {});
    });

    it('come from where the master has them from, if this host can reach it', () => {
        const get = (installedFrom?: string, hasVersion?: boolean): string[] =>
            getPackageUrls({ name: 'mqtt', version: '6.0.0', installedFrom }, hasVersion);
        const npm = 'iobroker.mqtt@6.0.0';
        assert.deepEqual(get(), [npm]);
        assert.deepEqual(get(npm), [npm]);
        assert.deepEqual(get('/home/user/iobroker.mqtt-6.0.0.tgz'), [npm]);
        const github = 'https://github.com/ioBroker/ioBroker.mqtt/tarball/0123abc';
        assert.deepEqual(get(github), [github, npm]);
        assert.deepEqual(get('ioBroker/ioBroker.mqtt#0123abc'), ['ioBroker/ioBroker.mqtt#0123abc', npm]);

        // this host has the version already
        assert.deepEqual(get(github, true), [github, npm]);
        assert.deepEqual(get('/home/user/iobroker.mqtt-6.0.0.tgz', true), []);
        assert.deepEqual(get(npm, true), [npm]);
    });
});
