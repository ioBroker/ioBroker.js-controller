import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sinon from 'sinon';
import {
    checkUpgradeFile,
    checkUpgradeTarget,
    createUpgradeCommands,
    type UpgradeCommandsDeps,
} from '@/lib/controller/messages/commands/upgrade.js';
import type { AdapterUpgradeManagerOptions } from '@/lib/adapterUpgradeManager.js';
import { silentLogger } from '@/lib/controller/testing.test-utils.js';

/**
 * A received host message
 *
 * @param message its payload
 */
function request(message: unknown): ioBroker.SendableMessage {
    return {
        command: 'upgradeAdapterWithWebserver',
        message,
        from: 'system.adapter.admin.0',
        callback: { id: 7 },
    } as ioBroker.SendableMessage;
}

/** The command on stand-ins */
function setup(): {
    upgradeAdapterWithWebserver: ReturnType<typeof createUpgradeCommands>['upgradeAdapterWithWebserver'];
    sendTo: sinon.SinonStub;
    createUpgradeManager: sinon.SinonStub;
    calls: string[];
} {
    const sendTo = sinon.stub().resolves();
    const calls: string[] = [];
    const createUpgradeManager = sinon.stub().callsFake(() => ({
        stopAdapter: () => {
            calls.push('stop');
            return Promise.resolve();
        },
        startWebServer: () => {
            calls.push('webserver');
            return Promise.resolve();
        },
        performUpgrade: () => {
            calls.push('upgrade');
            return Promise.resolve();
        },
    }));
    const deps = {
        objects: {},
        states: {},
        messages: { sendTo },
        logger: silentLogger(),
        hostLogPrefix: 'host.testhost',
        createUpgradeManager,
    } as unknown as UpgradeCommandsDeps;

    return {
        upgradeAdapterWithWebserver: createUpgradeCommands(deps).upgradeAdapterWithWebserver,
        sendTo,
        createUpgradeManager,
        calls,
    };
}

/**
 * What the command answered
 *
 * @param sendTo the stub the answer went to
 */
function answer(sendTo: sinon.SinonStub): unknown {
    assert.equal(sendTo.callCount, 1, 'exactly one answer');
    assert.equal(sendTo.firstCall.args[0], 'system.adapter.admin.0');
    assert.equal(sendTo.firstCall.args[1], 'upgradeAdapterWithWebserver');
    return sendTo.firstCall.args[2];
}

describe('host command upgradeAdapterWithWebserver', () => {
    let dir: string;
    let file: string;

    before(async () => {
        dir = await mkdtemp(join(tmpdir(), 'upgrade-file-'));
        file = join(dir, 'iobroker.admin-8.3.29.tgz');
        await writeFile(file, 'not really a package');
        await mkdir(join(dir, 'folder.tgz'));
    });

    after(async () => {
        await rm(dir, { recursive: true, force: true });
    });

    describe('checkUpgradeFile', () => {
        it('accepts an existing .tgz file given by its absolute path', async () => {
            assert.equal(await checkUpgradeFile(file), null);
        });

        it('refuses everything else', async () => {
            assert.match((await checkUpgradeFile(undefined))!, /must be the path of a \.tgz file/);
            assert.match((await checkUpgradeFile(''))!, /must be the path of a \.tgz file/);
            assert.match((await checkUpgradeFile(42))!, /must be the path of a \.tgz file/);
            assert.match((await checkUpgradeFile('iobroker.admin-8.3.29.tgz'))!, /not an absolute path/);
            assert.match((await checkUpgradeFile('https://example.com/iobroker.admin.tgz'))!, /not an absolute path/);
            assert.match((await checkUpgradeFile('ioBroker/ioBroker.admin'))!, /not an absolute path/);
            assert.match((await checkUpgradeFile(join(dir, 'iobroker.admin.zip')))!, /not an absolute path/);
            assert.match((await checkUpgradeFile(join(dir, 'missing.tgz')))!, /does not exist/);
            assert.match((await checkUpgradeFile(join(dir, 'folder.tgz')))!, /is not a file/);
        });
    });

    it('takes only the name of an adapter and a version, nothing else that npm would install', async () => {
        assert.equal(checkUpgradeTarget('admin', '8.3.29'), null);
        assert.equal(checkUpgradeTarget('vis-2', '3.0.0-alpha.1'), null);
        for (const [name, version] of [
            ['admin', 'npm:other@1.0.0'],
            ['admin', 'https://example.com/a.tgz'],
            ['admin', 'latest'],
            ['admin', undefined],
            ['admin', { version: '1.0.0' }],
            ['../admin', '1.0.0'],
            ['admin@npm:other', '1.0.0'],
            [undefined, '1.0.0'],
        ]) {
            assert.ok(checkUpgradeTarget(name, version), JSON.stringify([name, version]));
        }

        const { upgradeAdapterWithWebserver, sendTo, createUpgradeManager } = setup();
        await upgradeAdapterWithWebserver(
            request({ version: 'npm:other@1.0.0', adapterName: 'admin', port: 8081, useHttps: false }),
        );
        assert.equal(createUpgradeManager.callCount, 0);
        assert.deepEqual(answer(sendTo), { result: false, error: '"npm:other@1.0.0" is not a version' });
    });

    it('upgrades to the version of the repository as before', async () => {
        const { upgradeAdapterWithWebserver, sendTo, createUpgradeManager, calls } = setup();

        await upgradeAdapterWithWebserver(
            request({ version: '8.3.29', adapterName: 'admin', port: 8081, useHttps: false }),
        );

        const options: AdapterUpgradeManagerOptions = createUpgradeManager.firstCall.args[0];
        assert.equal(options.adapterName, 'admin');
        assert.equal(options.version, '8.3.29');
        assert.equal(options.url, undefined);
        assert.equal(options.port, 8081);
        assert.deepEqual(answer(sendTo), { result: true });
        assert.deepEqual(calls, ['stop', 'webserver', 'upgrade']);
    });

    it('installs from a file on the host', async () => {
        const { upgradeAdapterWithWebserver, sendTo, createUpgradeManager, calls } = setup();

        await upgradeAdapterWithWebserver(
            request({ version: '8.3.29', adapterName: 'admin', port: 8081, useHttps: false, url: file }),
        );

        const options: AdapterUpgradeManagerOptions = createUpgradeManager.firstCall.args[0];
        assert.equal(options.url, file);
        assert.deepEqual(answer(sendTo), { result: true });
        assert.deepEqual(calls, ['stop', 'webserver', 'upgrade']);
    });

    it('stops nothing and answers with the error for a file it does not take', async () => {
        const { upgradeAdapterWithWebserver, sendTo, createUpgradeManager, calls } = setup();

        await upgradeAdapterWithWebserver(
            request({
                version: '8.3.29',
                adapterName: 'admin',
                port: 8081,
                useHttps: false,
                url: 'https://example.com/iobroker.admin-8.3.29.tgz',
            }),
        );

        assert.equal(createUpgradeManager.callCount, 0);
        assert.deepEqual(calls, []);
        assert.deepEqual(answer(sendTo), {
            result: false,
            error: '"https://example.com/iobroker.admin-8.3.29.tgz" is not an absolute path of a .tgz file',
        });
    });
});

describe('host commands upgradeOs and rebootSystem', () => {
    /**
     * The commands on stand-ins
     *
     * @param systemChecks what the commands call of the system checks
     */
    function setupOs(systemChecks: Record<string, unknown>): {
        commands: ReturnType<typeof createUpgradeCommands>;
        sendTo: sinon.SinonStub;
    } {
        const sendTo = sinon.stub().resolves();
        const deps = {
            objects: {},
            states: {},
            messages: { sendTo },
            systemChecks,
            logger: silentLogger(),
            hostLogPrefix: 'host.testhost',
        } as unknown as UpgradeCommandsDeps;
        return { commands: createUpgradeCommands(deps), sendTo };
    }

    function osRequest(command: string, message?: unknown): ioBroker.SendableMessage {
        return { command, message, from: 'system.adapter.admin.0', callback: { id: 9 } } as ioBroker.SendableMessage;
    }

    afterEach(() => sinon.restore());

    it('upgradeOs upgrades the listed packages by default and answers with the result', async () => {
        const result = {
            packages: ['libc6', 'tzdata'],
            output: 'done',
            rebootRequired: true,
            rebootRequiredPackages: ['libc6'],
        };
        const upgradeOs = sinon.stub().resolves(result);
        const { commands, sendTo } = setupOs({ upgradeOs });

        await commands.upgradeOs(osRequest('upgradeOs', {}));

        assert.deepEqual(upgradeOs.firstCall.args[0], { full: false, requestedBy: 'system.adapter.admin.0' });
        assert.equal(sendTo.callCount, 1);
        assert.equal(sendTo.firstCall.args[1], 'upgradeOs');
        assert.deepEqual(sendTo.firstCall.args[2], { success: true, ...result });
    });

    it('upgradeOs does a full upgrade only if asked for with full: true', async () => {
        const upgradeOs = sinon
            .stub()
            .resolves({ packages: [], output: '', rebootRequired: false, rebootRequiredPackages: [] });
        const { commands } = setupOs({ upgradeOs });

        await commands.upgradeOs(osRequest('upgradeOs', { full: true }));
        await commands.upgradeOs(osRequest('upgradeOs', { full: 'yes' }));

        assert.equal(upgradeOs.firstCall.args[0].full, true);
        assert.equal(upgradeOs.secondCall.args[0].full, false);
    });

    it('upgradeOs answers with the error', async () => {
        const { commands, sendTo } = setupOs({
            upgradeOs: sinon.stub().rejects(new Error('An upgrade of the operating system is already running')),
        });

        await commands.upgradeOs(osRequest('upgradeOs'));

        assert.deepEqual(sendTo.firstCall.args[2], {
            success: false,
            error: 'An upgrade of the operating system is already running',
        });
    });

    it('rebootSystem answers with the error and does not restart if it may not', async () => {
        const rebootSystem = sinon.stub();
        const { commands, sendTo } = setupOs({
            checkMayReboot: sinon.stub().rejects(new Error('The system can only be restarted from ioBroker on Linux')),
            rebootSystem,
        });

        await commands.rebootSystem(osRequest('rebootSystem'));

        assert.deepEqual(sendTo.firstCall.args[2], {
            success: false,
            error: 'The system can only be restarted from ioBroker on Linux',
        });
        assert.equal(rebootSystem.callCount, 0);
    });

    it('rebootSystem answers first and restarts the system afterwards', async () => {
        const clock = sinon.useFakeTimers({ toFake: ['setTimeout'] });
        const events: string[] = [];
        const sendTo = sinon.stub().callsFake(() => {
            events.push('answer');
            return Promise.resolve();
        });
        const deps = {
            messages: { sendTo },
            systemChecks: {
                checkMayReboot: () => Promise.resolve(),
                rebootSystem: () => events.push('reboot'),
            },
            logger: silentLogger(),
            hostLogPrefix: 'host.testhost',
        } as unknown as UpgradeCommandsDeps;

        const done = createUpgradeCommands(deps).rebootSystem(osRequest('rebootSystem'));
        await clock.tickAsync(1_000);
        await done;

        assert.deepEqual(events, ['answer', 'reboot']);
        assert.deepEqual(sendTo.firstCall.args[2], { success: true });
    });
});

describe('host commands updateDockerImage and checkDockerImage', () => {
    function setupDocker(dockerAgent?: Record<string, unknown>): {
        commands: ReturnType<typeof createUpgradeCommands>;
        sendTo: sinon.SinonStub;
    } {
        const sendTo = sinon.stub().resolves();
        const deps = {
            objects: {},
            states: {},
            messages: { sendTo },
            systemChecks: {},
            dockerAgent,
            logger: silentLogger(),
            hostLogPrefix: 'host.testhost',
        } as unknown as UpgradeCommandsDeps;
        return { commands: createUpgradeCommands(deps), sendTo };
    }

    function dockerRequest(command: string, message?: unknown): ioBroker.SendableMessage {
        return { command, message, from: 'system.adapter.admin.0', callback: { id: 11 } } as ioBroker.SendableMessage;
    }

    it('updateDockerImage asks the agent, with a backup only if asked for, and answers with the request ID', async () => {
        const requestUpdate = sinon.stub().resolves('req-1');
        const { commands, sendTo } = setupDocker({ requestUpdate });

        await commands.updateDockerImage(dockerRequest('updateDockerImage', { backup: true }));
        await commands.updateDockerImage(dockerRequest('updateDockerImage', { backup: 'yes' }));

        assert.deepEqual(requestUpdate.firstCall.args[0], { backup: true, requestedBy: 'system.adapter.admin.0' });
        assert.equal(requestUpdate.secondCall.args[0].backup, false);
        assert.deepEqual(sendTo.firstCall.args[2], { success: true, requestId: 'req-1' });
    });

    it('updateDockerImage answers with the error of the agent client', async () => {
        const { commands, sendTo } = setupDocker({
            requestUpdate: sinon.stub().rejects(new Error('An update of the container runs already')),
        });
        await commands.updateDockerImage(dockerRequest('updateDockerImage'));
        assert.deepEqual(sendTo.firstCall.args[2], {
            success: false,
            error: 'An update of the container runs already',
        });
    });

    it('updateDockerImage and checkDockerImage refuse outside of Docker', async () => {
        const { commands, sendTo } = setupDocker();
        await commands.updateDockerImage(dockerRequest('updateDockerImage'));
        await commands.checkDockerImage(dockerRequest('checkDockerImage'));
        assert.deepEqual(sendTo.firstCall.args[2], { success: false, error: 'This host does not run in Docker' });
        assert.deepEqual(sendTo.secondCall.args[2], { success: false, error: 'This host does not run in Docker' });
    });

    it('checkDockerImage asks the agent to look for a newer image', async () => {
        const requestCheck = sinon.stub().resolves('req-2');
        const { commands, sendTo } = setupDocker({ requestCheck });
        await commands.checkDockerImage(dockerRequest('checkDockerImage'));
        assert.equal(requestCheck.firstCall.args[0], 'system.adapter.admin.0');
        assert.deepEqual(sendTo.firstCall.args[2], { success: true, requestId: 'req-2' });
    });
});
