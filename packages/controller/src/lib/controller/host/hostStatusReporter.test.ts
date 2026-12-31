import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sinon from 'sinon';
import { HostStatusReporter } from '@/lib/controller/host/hostStatusReporter.js';
import { testConfig, testIdentity, testState, testStatistics } from '@/lib/controller/testing.test-utils.js';

const ALIVE = 'system.host.testhost.alive';

/**
 * A states client which keeps the written states in memory
 */
function fakeStates(): { store: Map<string, ioBroker.State>; client: any } {
    const store = new Map<string, ioBroker.State>();
    const client = {
        getStates: sinon.stub().callsFake((ids: string[]) => Promise.resolve(ids.map(id => store.get(id) ?? null))),
        setState: sinon.stub().callsFake((id: string, state: ioBroker.State) => {
            store.set(id, state);
            return Promise.resolve();
        }),
    };
    return { store, client };
}

/**
 * Create a reporter on the fake states
 *
 * @param client the states client
 * @param aliveExpired called if the own alive expired
 */
function createReporter(client: any, aliveExpired: () => void): HostStatusReporter {
    const config = testConfig();
    config.system.checkDiskInterval = 0;
    return new HostStatusReporter({
        states: client,
        config,
        isCompactGroupController: false,
        compactGroup: null,
        notificationHandler: {} as any,
        instances: { procs: {}, compactProcs: {} } as any,
        statistics: testStatistics(),
        state: testState(),
        logWriteErrors: () => {},
        stopController: async () => {},
        aliveExpired,
        ...testIdentity(),
    });
}

/** Let the alive write settle */
const settle = (): Promise<void> => new Promise(resolve => setImmediate(resolve));

describe('lib/controller/host/hostStatusReporter', () => {
    it('reports the CPU usage of the own process', async () => {
        const { store, client } = fakeStates();
        const reporter = createReporter(client, () => {});

        await reporter.reportStatus();

        const cpu = store.get('system.host.testhost.cpu')?.val as number;
        const cpuTime = store.get('system.host.testhost.cputime')?.val as number;
        assert.ok(cpu >= 0, `cpu is ${cpu}`);
        assert.ok(cpuTime > 0 && cpuTime <= process.cpuUsage().user / 1e6 + process.cpuUsage().system / 1e6 + 0.001);
    });

    it('enters its working directory again after npm has replaced it', async function () {
        if (process.platform === 'win32') {
            // Windows does not allow to delete the working directory of a process
            this.skip();
        }
        const reporter = createReporter(fakeStates().client, () => {});
        const originalDir = process.cwd();
        const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'host-status-')));

        try {
            process.chdir(dir);
            await reporter.reportStatus();
            fs.rmSync(dir, { recursive: true });
            fs.mkdirSync(dir);
            await reporter.reportStatus();

            const env = { ...process.env, NODE_OPTIONS: '' };
            const cwd = execFileSync(process.execPath, ['-p', 'process.cwd()'], { encoding: 'utf8', env });
            assert.equal(cwd.trim(), dir);
        } finally {
            process.chdir(originalDir);
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it('does not check the alive on the first renewal', async () => {
        const { client } = fakeStates();
        const expired = sinon.spy();
        const reporter = createReporter(client, expired);

        await reporter.reportStatus();

        assert.equal(client.getStates.callCount, 0);
        assert.equal(expired.callCount, 0);
    });

    it('does nothing while the own alive is the last write', async () => {
        const { client } = fakeStates();
        const expired = sinon.spy();
        const reporter = createReporter(client, expired);

        await reporter.reportStatus();
        await settle();
        await reporter.reportStatus();

        assert.equal(client.getStates.callCount, 1);
        assert.equal(expired.callCount, 0);
    });

    it('reports an expired alive once, after renewing it', async () => {
        const { store, client } = fakeStates();
        const expired = sinon.spy(() =>
            assert.equal(client.setState.withArgs(ALIVE).callCount, 2, 'renewed before the recheck'),
        );
        const reporter = createReporter(client, expired);

        await reporter.reportStatus();
        await settle();
        store.delete(ALIVE);
        await reporter.reportStatus();
        await settle();
        await reporter.reportStatus();

        assert.equal(expired.callCount, 1);
    });

    it('does not take a failed read for an expired alive', async () => {
        const { client } = fakeStates();
        const expired = sinon.spy();
        const reporter = createReporter(client, expired);

        await reporter.reportStatus();
        await settle();
        client.getStates.rejects(new Error('Reached the max retries per request limit (which is 0).'));
        await reporter.reportStatus();

        assert.equal(client.getStates.callCount, 1);
        assert.equal(expired.callCount, 0);
    });

    it('does not check after a failed write or when told to skip', async () => {
        const { store, client } = fakeStates();
        const expired = sinon.spy();
        const reporter = createReporter(client, expired);

        client.setState.withArgs(ALIVE).onFirstCall().rejects(new Error('no connection'));
        await reporter.reportStatus();
        await settle();
        await reporter.reportStatus();
        await settle();

        reporter.skipAliveCheck();
        store.delete(ALIVE);
        await reporter.reportStatus();

        assert.equal(client.getStates.callCount, 0);
        assert.equal(expired.callCount, 0);
    });
});
