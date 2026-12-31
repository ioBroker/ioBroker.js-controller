import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { setTimeout as wait } from 'node:timers/promises';

import { tools } from '@iobroker/js-controller-common';
import { AdapterUpgradeManager } from '@/lib/adapterUpgradeManager.js';
import { silentLogger } from '@/lib/controller/testing.test-utils.js';

/** A manager on stand-ins, with its progress server on a free port */
async function startManager(): Promise<{ manager: AdapterUpgradeManager; port: number; starts: () => number }> {
    const manager = new AdapterUpgradeManager({
        adapterName: 'admin',
        version: '8.3.29',
        logger: silentLogger(),
        objects: {} as any,
        states: {} as any,
        useHttps: false,
        port: 0,
    });
    let starts = 0;
    manager.startAdapter = (): Promise<void> => {
        starts++;
        return Promise.resolve();
    };
    manager.startInsecureWebServer({ port: 0, useHttps: false });
    const server = (manager as unknown as { server: http.Server }).server;
    if (!server.listening) {
        await once(server, 'listening');
    }
    return { manager, port: (server.address() as AddressInfo).port, starts: () => starts };
}

/**
 * Reads the progress like admin does
 *
 * @param port port of the progress server
 */
function request(port: number): Promise<string> {
    return new Promise((resolve, reject) => {
        http.get({ host: '127.0.0.1', port, path: '/', agent: false }, res => {
            let body = '';
            res.setEncoding('utf8');
            res.on('data', chunk => (body += chunk));
            res.on('end', () => resolve(body));
            res.on('error', reject);
        }).on('error', reject);
    });
}

describe('lib/adapterUpgradeManager: progress server', () => {
    it('answers the progress while the upgrade runs and keeps running', async () => {
        const { manager, port, starts } = await startManager();
        const response = JSON.parse(await request(port));
        assert.equal(response.running, true);
        assert.equal(starts(), 0);
        manager.shutdownServer();
        await wait(50);
        assert.equal(starts(), 1);
    });

    it('delivers the final answer completely before it shuts down and starts the adapter once', async () => {
        const { manager, port, starts } = await startManager();
        const state = manager as unknown as { response: { running: boolean; success?: boolean; stderr: string[] } };
        state.response.stderr.push('npm error code EBUSY');
        state.response.running = false;
        state.response.success = false;

        const response = JSON.parse(await request(port));
        assert.equal(response.running, false);
        assert.equal(response.success, false);
        assert.deepEqual(response.stderr, ['npm error code EBUSY']);

        await wait(50);
        assert.equal(starts(), 1);
        // the timeout after the end of the upgrade must not start it a second time
        manager.shutdownServer();
        await wait(50);
        assert.equal(starts(), 1);
    });
});

/**
 * A manager whose `system.certificates` object holds the given certificates
 *
 * @param certificates `native.certificates` of `system.certificates`
 */
function managerWithCertificates(certificates: Record<string, string>): AdapterUpgradeManager {
    return new AdapterUpgradeManager({
        adapterName: 'admin',
        version: '8.3.29',
        logger: silentLogger(),
        objects: { getObjectAsync: () => Promise.resolve({ native: { certificates } }) } as any,
        states: {} as any,
        useHttps: true,
        certPublicName: 'public',
        certPrivateName: 'private',
        port: 0,
    });
}

describe('lib/adapterUpgradeManager: certificates', () => {
    const names = { certPublicName: 'public', certPrivateName: 'private' };

    it('takes inline certificates as they are', async () => {
        const manager = managerWithCertificates({ public: 'public PEM', private: 'private PEM' });

        assert.deepEqual(await manager.getCertificates(names), {
            certPublic: 'public PEM',
            certPrivate: 'private PEM',
        });
    });

    it('reads certificates which are stored as file paths', async () => {
        const dir = await mkdtemp(path.join(tmpdir(), 'iob-certs-'));
        try {
            const publicFile = path.join(dir, 'iobroker.crt');
            const privateFile = path.join(dir, 'iobroker.key');
            await writeFile(publicFile, 'public PEM');
            await writeFile(privateFile, 'private PEM');
            const manager = managerWithCertificates({ public: publicFile, private: privateFile });

            assert.deepEqual(await manager.getCertificates(names), {
                certPublic: 'public PEM',
                certPrivate: 'private PEM',
            });
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    });
});

describe('lib/adapterUpgradeManager: stop of the adapter', () => {
    it('waits until the process of the instance has ended (#3511)', async function () {
        this.timeout(10_000);
        const hostname = tools.getHostName();
        const id = 'system.adapter.admin.0';
        const instance = { _id: id, common: { enabled: true, host: hostname, stopTimeout: 30_000 } };
        let readsLeft = 3;
        const manager = new AdapterUpgradeManager({
            adapterName: 'admin',
            version: '8.3.29',
            logger: silentLogger(),
            objects: {
                getObjectListAsync: () => Promise.resolve({ rows: [{ id, value: instance }] }),
                extendObject: (_id: string, obj: { common: { enabled: boolean } }) => {
                    instance.common.enabled = obj.common.enabled;
                    return Promise.resolve();
                },
            } as any,
            states: {
                getState: (stateId: string) => {
                    if (stateId === `${id}.alive` && --readsLeft > 0) {
                        return Promise.resolve({ val: true, from: id });
                    }
                    return Promise.resolve({ val: stateId !== `${id}.alive`, from: `system.host.${hostname}` });
                },
            } as any,
            useHttps: false,
            port: 0,
        });

        await manager.stopAdapter();
        assert.equal(instance.common.enabled, false);
        assert.equal(readsLeft, 0);

        await manager.startAdapter();
        assert.equal(instance.common.enabled, true);
    });
});
