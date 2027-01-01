import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';

import fs from 'fs-extra';

import { tools } from '@iobroker/js-controller-common';
import { getWindowsServiceInstallation } from '@iobroker/js-controller-common-db/tools';
import { getCertificates } from '@/lib/certificates.js';
import { silentLogger } from '@/lib/controller/testing.test-utils.js';
import {
    getUpgradeStatusEndpoint,
    isUpgradeStatusRequest,
    mayFinalizeUpgradeStatusRequest,
    restartControllerAndCleanup,
    runUpgrade,
    sanitizeUpgradeOutput,
    sendUpgradeResponse,
    UpgradeManager,
} from './upgradeManager.js';

describe('lib/upgradeManager: status request', () => {
    it('accepts the legacy root path and the dedicated status endpoint', () => {
        assert.strictEqual(isUpgradeStatusRequest('/controller-upgrade-status'), true);
        assert.strictEqual(isUpgradeStatusRequest('/controller-upgrade-status?cacheBust=1'), true);
        assert.strictEqual(isUpgradeStatusRequest('/'), true);
        assert.strictEqual(isUpgradeStatusRequest('/?cacheBust=1'), true);
        assert.strictEqual(isUpgradeStatusRequest('/socket.io/?EIO=4&transport=polling'), false);
        assert.strictEqual(isUpgradeStatusRequest('/favicon.ico'), false);
        assert.strictEqual(isUpgradeStatusRequest(undefined), false);
    });

    it('lets the dedicated endpoint exclusively consume the final response after it was seen', () => {
        assert.strictEqual(mayFinalizeUpgradeStatusRequest('legacy', false), true);
        assert.strictEqual(mayFinalizeUpgradeStatusRequest('dedicated', true), true);
        assert.strictEqual(mayFinalizeUpgradeStatusRequest('legacy', true), false);
        assert.strictEqual(getUpgradeStatusEndpoint('/controller-upgrade-status'), 'dedicated');
        assert.strictEqual(getUpgradeStatusEndpoint('/'), 'legacy');
    });
});

describe('lib/upgradeManager: status response', () => {
    it('waits until the final response was flushed before invoking the shutdown callback', () => {
        const emitter = new EventEmitter();
        let statusCode: number | undefined;
        let headers: http.OutgoingHttpHeaders | undefined;
        let body: string | undefined;
        let finalResponseDelivered = false;
        const res = Object.assign(emitter, {
            writeHead: (code: number, responseHeaders: http.OutgoingHttpHeaders): void => {
                statusCode = code;
                headers = responseHeaders;
            },
            end: (responseBody: string): void => {
                body = responseBody;
            },
        }) as unknown as http.ServerResponse;

        sendUpgradeResponse(
            res,
            { running: false, stderr: [], stdout: ['done'], success: true },
            () => (finalResponseDelivered = true),
        );

        assert.strictEqual(statusCode, 200);
        assert.strictEqual(headers?.Connection, 'close');
        assert.strictEqual(headers?.['Content-Type'], 'application/json');
        assert.deepStrictEqual(JSON.parse(body!), {
            running: false,
            stderr: [],
            stdout: ['done'],
            success: true,
        });
        assert.strictEqual(finalResponseDelivered, false);

        emitter.emit('finish');

        assert.strictEqual(finalResponseDelivered, true);
    });

    it('does not invoke the shutdown callback for an intermediate response', () => {
        const emitter = new EventEmitter();
        let headers: http.OutgoingHttpHeaders | undefined;
        let finalResponseDelivered = false;
        const res = Object.assign(emitter, {
            writeHead: (_code: number, responseHeaders: http.OutgoingHttpHeaders): void => {
                headers = responseHeaders;
            },
            end: (): void => undefined,
        }) as unknown as http.ServerResponse;

        sendUpgradeResponse(res, { running: true, stderr: [], stdout: [] }, () => (finalResponseDelivered = true));
        emitter.emit('finish');

        assert.strictEqual(headers?.Connection, undefined);
        assert.strictEqual(finalResponseDelivered, false);
    });
});

describe('lib/upgradeManager: shutdown cleanup', () => {
    it('cleans up the Windows helper even if restarting the controller fails', async () => {
        const messages: Array<{ error?: boolean; message: string }> = [];
        let cleanedUp = false;

        await restartControllerAndCleanup(
            () => Promise.reject(new Error('start failed')),
            () => {
                cleanedUp = true;
                return Promise.resolve();
            },
            (message, error) => messages.push({ error, message }),
        );

        assert.strictEqual(cleanedUp, true);
        assert.deepStrictEqual(messages, [{ error: true, message: 'Could not start js-controller: start failed' }]);
    });
});

/**
 * An objects DB which holds the certificates and the admin instance
 *
 * @param certificates `native.certificates` of `system.certificates`
 * @param adminNative `native` of `system.adapter.admin.0`
 */
function fakeObjects(certificates: Record<string, string>, adminNative: Record<string, unknown> = {}): any {
    return {
        getObjectAsync: (id: string) =>
            Promise.resolve({ native: id === 'system.certificates' ? { certificates } : adminNative }),
    };
}

/**
 * A manager which records the steps of the upgrade instead of touching the system, only its web server is real
 *
 * @param objects the objects DB
 */
function createManager(objects: any): {
    manager: UpgradeManager;
    calls: string[];
    errors: string[];
    server: () => http.Server | undefined;
} {
    const calls: string[] = [];
    const errors: string[] = [];
    const manager = new UpgradeManager(
        { version: '8.0.6', adminInstance: 0, uid: 1000, gid: 1000 },
        silentLogger({ error: (message: string) => errors.push(message) }),
    );
    const record = (name: string) => (): Promise<any> => {
        calls.push(name);
        return Promise.resolve({});
    };

    manager.connectObjects = () => Promise.resolve(objects);
    manager.stopController = record('stopController');
    manager.startController = record('startController');
    manager.npmInstall = record('npmInstall');
    manager.setFinished = record('setFinished');
    manager.applyUser = () => {
        calls.push('applyUser');
    };
    const internals = manager as unknown as {
        cleanupWindowsUpgradeHelper: () => Promise<void>;
        server?: http.Server;
    };
    internals.cleanupWindowsUpgradeHelper = record('cleanupWindowsUpgradeHelper');

    return { manager, calls, errors, server: () => internals.server };
}

describe('lib/upgradeManager: certificates', () => {
    const names = { certPublicName: 'public', certPrivateName: 'private' };
    const adminNative = { secure: true, port: 0, certPublic: 'public', certPrivate: 'private' };
    let defaultPrivate: string;
    let defaultPublic: string;
    let tempDir: string;

    before(function () {
        this.timeout(30_000);
        ({ defaultPrivate, defaultPublic } = tools.generateDefaultCertificates('iobroker-test'));
    });

    beforeEach(async () => {
        tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'iobroker-certs-test-'));
    });

    afterEach(async () => {
        await fs.remove(tempDir);
    });

    it('takes inline certificates as they are', async () => {
        const objects = fakeObjects({ public: 'public PEM', private: 'private PEM' });

        assert.deepStrictEqual(await getCertificates({ objects, ...names }), {
            certPublic: 'public PEM',
            certPrivate: 'private PEM',
        });
    });

    it('performs the upgrade with certificates which are stored as file paths (#3825)', async () => {
        const publicFile = path.join(tempDir, 'iobroker.crt');
        const privateFile = path.join(tempDir, 'iobroker.key');
        await fs.writeFile(publicFile, defaultPublic);
        await fs.writeFile(privateFile, defaultPrivate);
        const { manager, calls, errors, server } = createManager(
            fakeObjects({ public: publicFile, private: privateFile }, adminNative),
        );

        assert.deepStrictEqual(await manager.collectWebServerParameters(), {
            useHttps: true,
            port: 0,
            certPublic: defaultPublic,
            certPrivate: defaultPrivate,
        });

        try {
            assert.strictEqual(await runUpgrade(manager), true);
            assert.strictEqual(server()?.listening, true);
            assert.deepStrictEqual(calls, ['stopController', 'applyUser', 'npmInstall', 'setFinished']);
            assert.deepStrictEqual(errors, []);
        } finally {
            server()?.close();
        }
    });

    it('does not stop the controller if a certificate is unusable', async () => {
        const { manager, calls, errors } = createManager(
            fakeObjects({ public: 'content of public', private: defaultPrivate }, adminNative),
        );

        assert.strictEqual(await runUpgrade(manager), false);
        assert.deepStrictEqual(calls, ['cleanupWindowsUpgradeHelper']);
        assert.strictEqual(errors.length, 1);
        assert.ok(errors[0].includes('"public" and "private"'), errors[0]);
        assert.ok(!errors[0].includes('content of public'), errors[0]);
        assert.ok(!errors[0].includes('PRIVATE KEY'), errors[0]);
    });

    it('does not stop the controller if a certificate is missing', async () => {
        const { manager, calls, errors } = createManager(fakeObjects({ public: defaultPublic }, adminNative));

        assert.strictEqual(await runUpgrade(manager), false);
        assert.deepStrictEqual(calls, ['cleanupWindowsUpgradeHelper']);
        assert.ok(errors[0].includes('the private certificate is missing'), errors[0]);
    });
});

describe('lib/upgradeManager: failure after the stop of the controller', () => {
    it('starts the controller again if the port of the web server is in use', async () => {
        const blocker = http.createServer();
        blocker.listen(0);
        await once(blocker, 'listening');

        try {
            const { port } = blocker.address() as AddressInfo;
            const { manager, calls, errors } = createManager(fakeObjects({}, { secure: false, port }));

            assert.strictEqual(await runUpgrade(manager), false);
            assert.deepStrictEqual(calls, ['stopController', 'startController', 'cleanupWindowsUpgradeHelper']);
            assert.ok(errors[0].includes('EADDRINUSE'), errors[0]);
        } finally {
            blocker.close();
        }
    });

    it('closes the web server before it starts the controller again', async () => {
        const { manager, calls, errors, server } = createManager(fakeObjects({}, { secure: false, port: 0 }));
        let listeningBefore: boolean | undefined;
        let listeningAtStart: boolean | undefined;
        manager.applyUser = () => {
            listeningBefore = server()?.listening;
            throw new Error('no permission');
        };
        manager.startController = () => {
            calls.push('startController');
            listeningAtStart = server()?.listening;
            return Promise.resolve({});
        };

        assert.strictEqual(await runUpgrade(manager), false);
        assert.strictEqual(listeningBefore, true);
        assert.strictEqual(listeningAtStart, false);
        assert.deepStrictEqual(calls, ['stopController', 'startController', 'cleanupWindowsUpgradeHelper']);
        assert.ok(errors[0].includes('no permission'), errors[0]);
    });

    it('starts the controller again if stopping it fails', async () => {
        const { manager, calls } = createManager(fakeObjects({}, { secure: false, port: 0 }));
        manager.stopController = () => Promise.reject(new Error('stop failed'));

        assert.strictEqual(await runUpgrade(manager), false);
        assert.deepStrictEqual(calls, ['startController', 'cleanupWindowsUpgradeHelper']);
    });
});

describe('lib/upgradeManager: Windows service detection', () => {
    let tempDir: string;

    beforeEach(async () => {
        tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'iobroker-winsw-test-'));
    });

    afterEach(async () => {
        await fs.remove(tempDir);
    });

    it('detects a same-named WinSW executable and XML configuration', async () => {
        const daemonDir = path.join(tempDir, 'daemon');
        const executable = path.join(daemonDir, 'iob_test.exe');
        const config = path.join(daemonDir, 'iob_test.xml');
        await fs.ensureDir(daemonDir);
        await fs.writeFile(executable, '');
        await fs.writeFile(config, '<service/>');

        assert.deepStrictEqual(getWindowsServiceInstallation(tempDir, {}), { executable, config });
    });

    it('does not accept an XML configuration without a same-named executable', async () => {
        const daemonDir = path.join(tempDir, 'daemon');
        await fs.ensureDir(daemonDir);
        await fs.writeFile(path.join(daemonDir, 'iob_test.xml'), '<service/>');

        assert.strictEqual(getWindowsServiceInstallation(tempDir, {}), undefined);
    });

    it('does not accept a main service running as a custom account', async () => {
        const daemonDir = path.join(tempDir, 'daemon');
        const executable = path.join(daemonDir, 'iob_test.exe');
        const config = path.join(daemonDir, 'iob_test.xml');
        await fs.ensureDir(daemonDir);
        await fs.writeFile(executable, '');
        await fs.writeFile(
            config,
            '<service><serviceaccount><username>.\\iobroker</username></serviceaccount></service>',
        );

        assert.strictEqual(getWindowsServiceInstallation(tempDir, {}), undefined);
    });

    it('accepts an explicitly configured LocalSystem main service', async () => {
        const daemonDir = path.join(tempDir, 'daemon');
        const executable = path.join(daemonDir, 'iob_test.exe');
        const config = path.join(daemonDir, 'iob_test.xml');
        await fs.ensureDir(daemonDir);
        await fs.writeFile(executable, '');
        await fs.writeFile(
            config,
            '<service><serviceaccount><username>LocalSystem</username></serviceaccount></service>',
        );

        assert.deepStrictEqual(getWindowsServiceInstallation(tempDir, {}), { executable, config });
    });
});

describe('lib/upgradeManager: output sanitizing', () => {
    it('replaces the complete generated certificate object', () => {
        const output = JSON.stringify(
            {
                defaultPrivate: '-----BEGIN PRIVATE KEY-----\nprivate\n-----END PRIVATE KEY-----',
                defaultPublic: '-----BEGIN CERTIFICATE-----\npublic\n-----END CERTIFICATE-----',
            },
            null,
            2,
        );

        assert.strictEqual(
            sanitizeUpgradeOutput(output),
            'Certificate configuration updated (certificate contents omitted)',
        );
    });

    it('redacts standalone private keys and certificates as a fallback', () => {
        const output = [
            '-----BEGIN PRIVATE KEY-----',
            'private',
            '-----END PRIVATE KEY-----',
            '-----BEGIN CERTIFICATE-----',
            'public',
            '-----END CERTIFICATE-----',
        ].join('\n');
        const sanitized = sanitizeUpgradeOutput(output);

        assert.ok(!sanitized.includes('private'));
        assert.ok(!sanitized.includes('public'));
        assert.ok(sanitized.includes('[REDACTED PRIVATE KEY]'));
        assert.ok(sanitized.includes('[REDACTED CERTIFICATE]'));
    });
});
