import assert from 'node:assert/strict';

import sinon from 'sinon';

import {
    detectRebootRequired,
    escapeWindowsServiceXml,
    lastLines,
    newerInstalledKernel,
    parseKernelRelease,
    removeStaleWindowsUpgradeHelper,
    SystemChecks,
    validateControllerUpgradeArguments,
    type OsPacketManager,
    type RebootDetectionSources,
    type RebootRequirement,
    type SystemChecksOptions,
} from './systemChecks.js';
import { silentLogger } from '@/lib/controller/testing.test-utils.js';

function serviceControlError(code: number): Error & { code: number } {
    return Object.assign(new Error(`[SC] OpenService FAILED ${code}`), { code });
}

describe('lib/controller/host/systemChecks: controller upgrade arguments', () => {
    it('accepts a valid version and admin instance', () => {
        assert.doesNotThrow(() => validateControllerUpgradeArguments('8.0.0', 0));
    });

    it('rejects invalid versions before starting the upgrade manager', () => {
        assert.throws(() => validateControllerUpgradeArguments('latest', 0), /Invalid version/);
        assert.throws(() => validateControllerUpgradeArguments(undefined, 0), /Invalid version/);
    });

    it('rejects invalid or manipulated admin instances', () => {
        assert.throws(() => validateControllerUpgradeArguments('8.0.0', -1), /Invalid admin instance/);
        assert.throws(() => validateControllerUpgradeArguments('8.0.0', 1.5), /Invalid admin instance/);
        assert.throws(
            () =>
                validateControllerUpgradeArguments(
                    '8.0.0',
                    '1</arguments><prestart><executable>cmd.exe</executable></prestart><arguments>',
                ),
            /Invalid admin instance/,
        );
    });

    it('escapes every XML control character in helper arguments', () => {
        assert.strictEqual(escapeWindowsServiceXml('&<>"\''), '&amp;&lt;&gt;&quot;&apos;');
        assert.strictEqual(escapeWindowsServiceXml('1</arguments><prestart>'), '1&lt;/arguments&gt;&lt;prestart&gt;');
    });
});

describe('lib/controller/host/systemChecks: stale Windows upgrade helper', () => {
    it('removes a stale config when the helper service does not exist', async () => {
        const removed: string[] = [];

        await removeStaleWindowsUpgradeHelper(
            'upgrade_helper',
            'upgrade_helper.xml',
            () => Promise.reject(serviceControlError(1060)),
            file => {
                removed.push(file);
                return Promise.resolve();
            },
        );

        assert.deepStrictEqual(removed, ['upgrade_helper.xml']);
    });

    it('stops and deletes an existing helper before removing its config', async () => {
        const commands: string[][] = [];
        const events: string[] = [];
        let queryCount = 0;

        await removeStaleWindowsUpgradeHelper(
            'upgrade_helper',
            'upgrade_helper.xml',
            (_file, args) => {
                commands.push([...args]);
                if (args[0] === 'query') {
                    queryCount++;
                    if (queryCount === 3) {
                        return Promise.reject(serviceControlError(1060));
                    }
                }
                if (args[0] === 'stop') {
                    return Promise.reject(serviceControlError(1062));
                }
                return Promise.resolve();
            },
            file => {
                events.push(`remove ${file}`);
                return Promise.resolve();
            },
            delay => {
                events.push(`wait ${delay}`);
                return Promise.resolve();
            },
        );

        assert.deepStrictEqual(commands, [
            ['query', 'upgrade_helper'],
            ['stop', 'upgrade_helper'],
            ['delete', 'upgrade_helper'],
            ['query', 'upgrade_helper'],
            ['query', 'upgrade_helper'],
        ]);
        assert.deepStrictEqual(events, ['wait 250', 'remove upgrade_helper.xml']);
    });

    it('does not hide unexpected service control errors', async () => {
        const error = serviceControlError(5);
        let configRemoved = false;

        await assert.rejects(
            removeStaleWindowsUpgradeHelper(
                'upgrade_helper',
                'upgrade_helper.xml',
                () => Promise.reject(error),
                () => {
                    configRemoved = true;
                    return Promise.resolve();
                },
            ),
            error,
        );

        assert.strictEqual(configRemoved, false);
    });
});

describe('lib/controller/host/systemChecks: kernel releases', () => {
    it('splits a release into version and flavour', () => {
        assert.deepEqual(parseKernelRelease('6.1.0-28-amd64'), { version: [6, 1, 0, 28], flavour: '-amd64' });
        assert.deepEqual(parseKernelRelease('6.6.51+rpt-rpi-v8'), { version: [6, 6, 51], flavour: '+rpt-rpi-v8' });
        assert.deepEqual(parseKernelRelease('6.1.21-v8+'), { version: [6, 1, 21], flavour: '-v8+' });
        assert.deepEqual(parseKernelRelease('6.8.0-49-generic'), { version: [6, 8, 0, 49], flavour: '-generic' });
        assert.equal(parseKernelRelease('modules.dep'), null);
    });

    it('finds a newer kernel of the same flavour only', () => {
        assert.equal(newerInstalledKernel('6.1.0-28-amd64', ['6.1.0-27-amd64', '6.1.0-28-amd64']), null);
        assert.equal(
            newerInstalledKernel('6.1.0-28-amd64', ['6.1.0-28-amd64', '6.1.0-29-amd64', '6.1.0-30-cloud-amd64']),
            '6.1.0-29-amd64',
        );
        assert.equal(
            newerInstalledKernel('6.6.51+rpt-rpi-v8', [
                '6.6.51+rpt-rpi-v8',
                '6.6.74+rpt-rpi-2712',
                '6.6.62+rpt-rpi-v8',
            ]),
            '6.6.62+rpt-rpi-v8',
        );
        assert.equal(newerInstalledKernel('6.1.21-v8+', ['6.1.21+', '6.1.70+', '6.1.70-v8+']), '6.1.70-v8+');
        assert.equal(newerInstalledKernel('something', ['6.1.0-29-amd64']), null);
    });
});

describe('lib/controller/host/systemChecks: detectRebootRequired', () => {
    const BOOT = Date.UTC(2026, 11, 1);

    /**
     * The system as the detection sees it
     *
     * @param files text files and their content
     * @param dirs directories and their entries
     * @param changed files and when they were written
     * @param needsRestarting what `needs-restarting -r` says
     */
    function system(
        files: Record<string, string> = {},
        dirs: Record<string, string[]> = {},
        changed: Record<string, number> = {},
        needsRestarting: boolean | null = null,
    ): RebootDetectionSources {
        return {
            readFile: file => (file in files ? Promise.resolve(files[file]) : Promise.reject(new Error('ENOENT'))),
            readDir: dir => (dir in dirs ? Promise.resolve(dirs[dir]) : Promise.reject(new Error('ENOENT'))),
            changeTime: file => Promise.resolve(changed[file] ?? null),
            runningKernel: '6.1.0-28-amd64',
            bootTime: BOOT,
            needsRestarting: () => Promise.resolve(needsRestarting),
        };
    }

    it('says no if nothing asks for it', async () => {
        assert.deepEqual(
            await detectRebootRequired(
                system({}, { '/lib/modules': ['6.1.0-28-amd64'] }, { '/boot/vmlinuz-6.1.0-28-amd64': BOOT - 1_000 }),
            ),
            { required: false, packages: [] },
        );
    });

    it('takes /var/run/reboot-required with its packages', async () => {
        assert.deepEqual(
            await detectRebootRequired(
                system({
                    '/var/run/reboot-required': '*** System restart required ***',
                    '/var/run/reboot-required.pkgs': 'libc6\nlinux-image-6.8.0-49-generic\nlibc6\n',
                }),
            ),
            { required: true, packages: ['libc6', 'linux-image-6.8.0-49-generic'] },
        );
        assert.deepEqual(await detectRebootRequired(system({ '/var/run/reboot-required': '' })), {
            required: true,
            packages: [],
        });
    });

    it('finds a newer kernel in /lib/modules (Debian does not write reboot-required)', async () => {
        assert.deepEqual(
            await detectRebootRequired(system({}, { '/lib/modules': ['6.1.0-28-amd64', '6.1.0-29-amd64'] })),
            { required: true, packages: ['kernel 6.1.0-29-amd64'] },
        );
    });

    it('finds the running kernel written after the start, e.g. an update with the same release', async () => {
        assert.deepEqual(
            await detectRebootRequired(system({}, {}, { '/boot/vmlinuz-6.1.0-28-amd64': BOOT + 60_000 })),
            { required: true, packages: ['kernel 6.1.0-28-amd64'] },
        );
    });

    it('finds the kernel of a Raspberry Pi written after the start', async () => {
        const sources = system(
            {},
            { '/boot/firmware': ['config.txt', 'kernel8.img', 'kernel_2712.img'] },
            { '/boot/firmware/kernel8.img': BOOT - 60_000, '/boot/firmware/kernel_2712.img': BOOT + 60_000 },
        );
        assert.equal((await detectRebootRequired(sources)).required, true);
    });

    it('asks needs-restarting where it is installed', async () => {
        assert.deepEqual(await detectRebootRequired(system({}, {}, {}, true)), { required: true, packages: [] });
        assert.deepEqual(await detectRebootRequired(system({}, {}, {}, false)), { required: false, packages: [] });
    });
});

describe('lib/controller/host/systemChecks: reboot required and OS upgrades', () => {
    const HOST = 'system.host.test';

    /**
     * System checks on stand-ins
     *
     * @param options what the test replaces
     */
    function setup(options: Partial<SystemChecksOptions> = {}): {
        checks: SystemChecks;
        states: Map<string, ioBroker.State>;
        setState: sinon.SinonSpy;
        addMessage: sinon.SinonStub;
        clearNotifications: sinon.SinonStub;
    } {
        const states = new Map<string, ioBroker.State>();
        const setState = sinon.spy((id: string, state: Partial<ioBroker.State>) => {
            states.set(id, state as ioBroker.State);
            return Promise.resolve(id);
        });
        const addMessage = sinon.stub().resolves();
        const clearNotifications = sinon.stub().resolves();
        const checks = new SystemChecks({
            objects: {},
            states: { getState: (id: string) => Promise.resolve(states.get(id) ?? null), setState },
            logger: silentLogger(),
            hostLogPrefix: 'host.test',
            hostObjectPrefix: HOST,
            hostname: 'test',
            notificationHandler: { addMessage, clearNotifications },
            autoUpgradeManager: {},
            blocklistManager: {},
            createPacketManager: () =>
                ({
                    ready: () => Promise.resolve(),
                    listUpgradeablePackages: () => Promise.resolve([]),
                }) as unknown as OsPacketManager,
            ...options,
        } as unknown as SystemChecksOptions);
        return { checks, states, setState, addMessage, clearNotifications };
    }

    function detect(...results: (RebootRequirement | null)[]): () => Promise<RebootRequirement | null> {
        let i = 0;
        return () => Promise.resolve(results[Math.min(i++, results.length - 1)]);
    }

    afterEach(() => sinon.restore());

    it('writes the states and notifies once while the same packages need the restart', async () => {
        const { checks, states, addMessage, clearNotifications } = setup({
            detectRebootRequired: detect(
                { required: true, packages: ['libc6'] },
                { required: true, packages: ['libc6'] },
                { required: true, packages: ['libc6', 'kernel 6.1.0-29-amd64'] },
            ),
        });

        await checks.checkRebootRequired();
        assert.equal(states.get(`${HOST}.rebootRequired`)?.val, true);
        assert.equal(states.get(`${HOST}.rebootRequiredPackages`)?.val, '["libc6"]');
        assert.equal(addMessage.callCount, 1);
        assert.match(addMessage.firstCall.args[0].message, /require a restart of the system: libc6$/);
        assert.equal(addMessage.firstCall.args[0].category, 'systemRebootRequired');

        await checks.checkRebootRequired();
        assert.equal(addMessage.callCount, 1, 'not again for the same packages');

        await checks.checkRebootRequired();
        assert.equal(addMessage.callCount, 2, 'again when another package needs it');
        assert.equal(clearNotifications.callCount, 0);
    });

    it('removes the notification when the restart is no longer required', async () => {
        const { checks, states, clearNotifications } = setup({
            detectRebootRequired: detect({ required: true, packages: [] }, { required: false, packages: [] }),
        });

        await checks.checkRebootRequired();
        await checks.checkRebootRequired();

        assert.equal(states.get(`${HOST}.rebootRequired`)?.val, false);
        assert.deepEqual(clearNotifications.firstCall.args, ['system', 'systemRebootRequired', 'system.host.test']);
    });

    it('writes nothing where it is not checked', async () => {
        const { checks, setState, addMessage } = setup({ detectRebootRequired: detect(null) });

        assert.equal(await checks.checkRebootRequired(), null);
        assert.equal(setState.callCount, 0);
        assert.equal(addMessage.callCount, 0);
    });

    it('upgradeOs writes its status, checks the restart again and answers with the result', async () => {
        const upgradeAll = sinon.stub().resolves({ packages: ['libc6'], output: 'line 1\nline 2\n' });
        const fullUpgrade = sinon.stub();
        const { checks, states, setState } = setup({
            detectRebootRequired: detect({ required: true, packages: ['libc6'] }),
            createPacketManager: () => ({
                ready: () => Promise.resolve(),
                listUpgradeablePackages: () => Promise.resolve([]),
                upgradeAll,
                fullUpgrade,
            }),
        });

        const result = await checks.upgradeOs({ full: false });

        assert.deepEqual(result, {
            packages: ['libc6'],
            output: 'line 1\nline 2',
            rebootRequired: true,
            rebootRequiredPackages: ['libc6'],
        });
        assert.equal(fullUpgrade.callCount, 0);
        const statuses = setState
            .getCalls()
            .filter(call => call.args[0] === `${HOST}.osUpgradeStatus`)
            .map(call => JSON.parse(call.args[1].val));
        assert.equal(statuses[0].status, 'running');
        assert.equal(statuses.at(-1).status, 'done');
        assert.deepEqual(statuses.at(-1).packages, ['libc6']);
        assert.equal(states.get(`${HOST}.osPackageUpdates`)?.val, '[]', 'the updates are listed again');
    });

    it('upgradeOs runs the full upgrade only if asked for', async () => {
        const fullUpgrade = sinon.stub().resolves({ packages: [], output: '' });
        const { checks } = setup({
            detectRebootRequired: detect(null),
            createPacketManager: () =>
                ({
                    ready: () => Promise.resolve(),
                    listUpgradeablePackages: () => Promise.resolve([]),
                    fullUpgrade,
                }) as unknown as OsPacketManager,
        });

        assert.deepEqual(await checks.upgradeOs({ full: true }), {
            packages: [],
            output: '',
            rebootRequired: false,
            rebootRequiredPackages: [],
        });
        assert.equal(fullUpgrade.callCount, 1);
    });

    it('upgradeOs keeps the error and the output in its status', async () => {
        const failure = Object.assign(new Error('E: Could not get lock'), {
            stdout: 'Reading package lists...',
            stderr: 'E: Could not get lock',
        });
        const { checks, states } = setup({
            createPacketManager: () => ({ upgradeAll: () => Promise.reject(failure) }) as unknown as OsPacketManager,
        });

        await assert.rejects(checks.upgradeOs({ full: false }), /Could not get lock/);

        const status = JSON.parse(states.get(`${HOST}.osUpgradeStatus`)?.val as string);
        assert.equal(status.status, 'error');
        assert.equal(status.error, 'E: Could not get lock');
        assert.equal(status.output, 'Reading package lists...\nE: Could not get lock');
    });

    it('upgradeOs runs only once at a time', async () => {
        const running: ((value: unknown) => void)[] = [];
        const upgradeAll = sinon.stub().callsFake(() => new Promise(resolve => running.push(resolve)));
        const { checks } = setup({
            detectRebootRequired: detect(null),
            createPacketManager: () =>
                ({
                    ready: () => Promise.resolve(),
                    listUpgradeablePackages: () => Promise.resolve([]),
                    upgradeAll,
                }) as unknown as OsPacketManager,
        });
        const untilRunning = async (count: number): Promise<void> => {
            while (running.length < count) {
                await new Promise(resolve => setImmediate(resolve));
            }
        };

        const first = checks.upgradeOs({ full: false });
        await untilRunning(1);
        await assert.rejects(checks.upgradeOs({ full: true }), /already running/);
        running[0]({ packages: [], output: '' });
        await first;

        // and again once the first one is done
        const second = checks.upgradeOs({ full: false });
        await untilRunning(2);
        running[1]({ packages: [], output: '' });
        await second;
        assert.equal(upgradeAll.callCount, 2);
    });

    it('marks an upgrade that was running when the controller stopped as failed', async () => {
        const { checks, states } = setup();
        states.set(`${HOST}.osUpgradeStatus`, {
            val: JSON.stringify({ status: 'running', full: true, start: 1 }),
        } as ioBroker.State);

        await checks.checkInterruptedOsUpgrade();

        const status = JSON.parse(states.get(`${HOST}.osUpgradeStatus`)?.val as string);
        assert.equal(status.status, 'error');
        assert.equal(status.full, true);
        assert.match(status.error, /restarted while the upgrade ran/);
    });

    it('leaves a finished upgrade alone', async () => {
        const { checks, setState, states } = setup();
        states.set(`${HOST}.osUpgradeStatus`, {
            val: JSON.stringify({ status: 'done', full: false, start: 1, end: 2 }),
        } as ioBroker.State);

        await checks.checkInterruptedOsUpgrade();

        assert.equal(setState.callCount, 0);
    });

    it('lastLines keeps the end of a long output', () => {
        assert.equal(lastLines('a\nb\nc\n', 2), 'b\nc');
        assert.equal(lastLines(''), '');
    });
});
