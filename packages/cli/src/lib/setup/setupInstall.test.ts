import assert from 'node:assert/strict';
import child_process from 'node:child_process';
import sinon from 'sinon';
import { EXIT_CODES, tools } from '@iobroker/js-controller-common';
import { Install, type CLIInstallOptions } from '@/lib/setup/setupInstall.js';

const HOST_ID = `system.host.${tools.getHostName()}`;
const INSTANCE_ID = 'system.adapter.zigbee.0';

interface TestInstallOptions {
    /** `common.stopBeforeUpdate` of the installed adapter */
    installedFlag?: boolean;
    /** How often `alive` of the disabled instance is read until its process has ended */
    readsUntilEnd?: number;
    /** Override `common` fields on the test instance */
    instanceCommon?: Record<string, unknown>;
    /** Whether the host controller is reported alive (default true) */
    hostAlive?: boolean;
}

/** An installation without npm. The controller ends the process of a disabled instance after some reads of its state */
class TestInstall extends Install {
    /** What happened, in this order */
    readonly events: string[];

    /**
     * @param options the installed adapter and its instance
     */
    constructor(options: TestInstallOptions) {
        const events: string[] = [];
        const instance = {
            _id: INSTANCE_ID,
            common: options.instanceCommon ?? { enabled: true, host: tools.getHostName(), stopTimeout: 30_000 },
        };
        let readsLeft = options.readsUntilEnd ?? 3;

        super({
            objects: {
                getObject: () => Promise.resolve({ common: { stopBeforeUpdate: options.installedFlag } }),
                getObjectListAsync: () => Promise.resolve({ rows: [{ id: INSTANCE_ID, value: instance }] }),
                extendObject: (_id: string, obj: { common: { enabled: boolean } }) => {
                    instance.common.enabled = obj.common.enabled;
                    events.push(obj.common.enabled ? 'enabled' : 'disabled');
                    return Promise.resolve();
                },
            },
            states: {
                getState: (id: string) => {
                    if (id === `${HOST_ID}.alive`) {
                        return Promise.resolve({ val: options.hostAlive ?? true, from: HOST_ID });
                    }
                    readsLeft--;
                    if (readsLeft > 0) {
                        // at last the instance says itself that it stops, its process still runs then
                        return Promise.resolve({ val: readsLeft > 1, from: INSTANCE_ID });
                    }
                    events.push('ended');
                    return Promise.resolve({ val: false, from: HOST_ID });
                },
            },
            params: {},
            processExit: (exitCode: number) => events.push(`exit ${exitCode}`),
        } as unknown as CLIInstallOptions);

        this.events = events;
        const self = this as any;
        self._npmUninstall = () => Promise.resolve(events.push('npm uninstall'));
        self._npmInstallWithCheck = () => Promise.resolve({ installDir: events.push('npm install') });
        self.upload = {
            uploadAdapter: () => Promise.resolve(),
            upgradeAdapterObjects: () => Promise.resolve(),
        };
    }
}

/**
 * A repository with the test adapter
 *
 * @param stopBeforeUpdate the flag in the repository
 */
function repository(stopBeforeUpdate?: boolean): ioBroker.RepositoryJson {
    return { zigbee: { version: '3.5.5', stopBeforeUpdate } } as unknown as ioBroker.RepositoryJson;
}

/**
 * Let the clock follow the reads of the `alive` state of the instance
 *
 * Counting the calls of `Date.now()` is not reliable, e.g. `graceful-fs` calls it too after it has read `iobroker.json`.
 *
 * @param install the installation to observe
 * @param firstRead time in ms from the first read on
 * @param nextReads time in ms from the second read on
 * @returns counter of the reads
 */
function stubClock(install: TestInstall, firstRead: number, nextReads: number): { reads: number } {
    const counter = { reads: 0 };
    let time = 0;
    sinon.stub(Date, 'now').callsFake(() => time);

    const { states } = install as any;
    const { getState } = states;
    states.getState = (id: string) => {
        if (id === `${INSTANCE_ID}.alive`) {
            counter.reads++;
            time = counter.reads === 1 ? firstRead : nextReads;
        }
        return getState(id);
    };
    return counter;
}

describe('installation of an adapter with stopBeforeUpdate (#3511)', () => {
    afterEach(() => sinon.restore());

    it('waits for the end of the instance before npm replaces the files', async () => {
        const install = new TestInstall({});
        const { stoppedList } = await install.downloadPacket(repository(true), 'zigbee@3.5.5');

        assert.deepEqual(install.events, ['disabled', 'ended', 'npm install']);
        assert.deepEqual(
            stoppedList.map(instance => instance._id),
            [INSTANCE_ID],
        );
    });

    it('takes the flag of the installed adapter if the repository does not have it', async () => {
        const install = new TestInstall({ installedFlag: true });
        await install.downloadPacket(repository(), 'zigbee@3.5.5');

        assert.deepEqual(install.events, ['disabled', 'ended', 'npm install']);
    });

    it('stops the instance before the same version is uninstalled', async () => {
        const install = new TestInstall({});
        await install.downloadPacket(repository(true), 'zigbee@3.5.5', { reinstall: true });

        assert.deepEqual(install.events, ['disabled', 'ended', 'npm uninstall', 'npm install']);
    });

    it('stops the instance for an installation from a URL and starts it afterwards', async () => {
        const install = new TestInstall({ installedFlag: true });
        await install.installAdapterFromUrl('https://example.com/iobroker.zigbee-3.6.0.tgz', 'zigbee');

        assert.deepEqual(install.events, ['disabled', 'ended', 'npm install', 'enabled']);
    });

    it('does not stop an adapter without the flag', async function () {
        if (process.platform === 'win32') {
            // every adapter is stopped there
            this.skip();
        }
        const install = new TestInstall({});
        await install.downloadPacket(repository(), 'zigbee@3.5.5');
        await install.installAdapterFromUrl('https://example.com/iobroker.zigbee-3.6.0.tgz', 'zigbee');

        assert.deepEqual(install.events, ['npm install', 'npm install']);
    });

    it('goes on after the stop timeout if the instance does not end', async () => {
        const install = new TestInstall({ readsUntilEnd: Infinity });
        const warn = sinon.stub(console, 'warn');
        // the time of the instance (30 s) and the 5 s margin the controller needs to kill it
        const clock = stubClock(install, 34_999, 35_000);
        await install.downloadPacket(repository(true), 'zigbee@3.5.5');

        assert.equal(clock.reads, 2);
        assert.deepEqual(install.events, ['disabled', 'npm install']);
        assert.match(warn.firstCall.args[0], /"system\.adapter\.zigbee\.0" is still running/);
    });

    it('uses numeric supportStopInstance and supportedMessages.stopInstance for the wait limit', async () => {
        for (const extra of [{ supportStopInstance: 10_000 }, { supportedMessages: { stopInstance: 10_000 } }]) {
            sinon.restore();
            const install = new TestInstall({
                readsUntilEnd: Infinity,
                instanceCommon: { enabled: true, host: tools.getHostName(), ...extra },
            });
            const warn = sinon.stub(console, 'warn');
            const clock = stubClock(install, 14_999, 15_000);
            await install.downloadPacket(repository(true), 'zigbee@3.5.5');

            assert.equal(clock.reads, 2);
            assert.deepEqual(install.events, ['disabled', 'npm install']);
            assert.match(warn.firstCall.args[0], /"system\.adapter\.zigbee\.0" is still running/);
        }
    });

    it('does not wait when the host controller is not alive', async () => {
        const install = new TestInstall({ readsUntilEnd: Infinity, hostAlive: false });
        const warn = sinon.stub(console, 'warn');
        await install.downloadPacket(repository(true), 'zigbee@3.5.5');

        assert.deepEqual(install.events, ['disabled', 'npm install']);
        assert.equal(warn.callCount, 0);
    });

    it('starts the instance again if the installation fails', async () => {
        const install = new TestInstall({ installedFlag: true });
        // the real method, which finds no npm. Replacing `process.env` does not hide npm from `execSync` on Node.js 24
        delete (install as any)._npmInstallWithCheck;
        const execSync = sinon.stub(child_process, 'execSync').throws(new Error('npm: not found'));
        await install.installAdapterFromUrl('https://example.com/iobroker.zigbee-3.6.0.tgz', 'zigbee');

        assert.equal(execSync.firstCall.args[0], 'npm -v');
        // the CLI ends at the exit
        assert.deepEqual(install.events.slice(0, 4), [
            'disabled',
            'ended',
            'enabled',
            `exit ${EXIT_CODES.INVALID_NPM_VERSION}`,
        ]);
    });
});
