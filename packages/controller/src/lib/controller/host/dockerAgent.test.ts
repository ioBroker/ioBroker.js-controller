import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
    DOCKER_AGENT_PICKUP_MS,
    DOCKER_AGENT_STALE_MS,
    DockerAgentClient,
    type DockerAgentClientOptions,
    type DockerAgentFile,
    type DockerUpdateStatus,
} from './dockerAgent.js';
import { silentLogger } from '@/lib/controller/testing.test-utils.js';

const HOST = 'system.host.testhost' as ioBroker.ObjectIDs.Host;

/**
 * A client on a temporary mailbox, with states and notifications in memory and a clock that the test moves
 *
 * @param over options that replace the ones of the test
 */
async function setup(over: Partial<DockerAgentClientOptions> = {}): Promise<{
    client: DockerAgentClient;
    dir: string;
    states: Map<string, string>;
    notifications: { category: string; message: string }[];
    backups: number[];
    clock: { now: number };
    cleanUp: () => Promise<void>;
}> {
    const root = await mkdtemp(join(tmpdir(), 'iob-docker-agent-'));
    const dir = join(root, 'docker-agent');
    const states = new Map<string, string>();
    const notifications: { category: string; message: string }[] = [];
    const backups: number[] = [];
    const clock = { now: 1_800_000_000_000 };
    const client = new DockerAgentClient({
        states: {
            getState: (id: string) => Promise.resolve(states.has(id) ? { val: states.get(id) } : null),
            setState: (id: string, state: { val: string }) => {
                states.set(id, state.val);
                return Promise.resolve(id);
            },
        } as unknown as DockerAgentClientOptions['states'],
        notificationHandler: {
            addMessage: (options: { category: string; message: string }) => {
                notifications.push({ category: options.category, message: options.message });
                return Promise.resolve();
            },
        } as unknown as DockerAgentClientOptions['notificationHandler'],
        logger: silentLogger(),
        hostLogPrefix: 'host.testhost',
        hostObjectPrefix: HOST,
        hostname: 'testhost',
        mailboxDir: dir,
        controllerVersion: '8.1.0',
        runBackup: () => {
            backups.push(clock.now);
            return Promise.resolve();
        },
        now: () => clock.now,
        ...over,
    });
    return {
        client,
        dir,
        states,
        notifications,
        backups,
        clock,
        cleanUp: async () => {
            client.stop();
            await rm(root, { recursive: true, force: true });
        },
    };
}

function agentFile(seen: number, update?: DockerAgentFile['update']): DockerAgentFile {
    return {
        protocol: 1,
        agent: 'iob-docker-agent',
        version: '0.1.0',
        seen,
        commands: ['update', 'check'],
        container: { id: 'c1', name: 'iobroker', image: { ref: 'iobroker/iobroker:latest', id: 'sha256:old' } },
        update,
    };
}

/**
 * Writes a file as the agent does, with a new modification time
 *
 * @param dir the mailbox
 * @param name name of the file
 * @param data its content
 * @param mtime its modification time, ms
 */
async function writeAgentFile(dir: string, name: string, data: object, mtime: number): Promise<void> {
    const file = join(dir, name);
    await writeFile(file, JSON.stringify(data));
    await utimes(file, mtime / 1000, mtime / 1000);
}

async function waitForFile(file: string): Promise<string> {
    for (let i = 0; i < 100; i++) {
        try {
            return await readFile(file, 'utf8');
        } catch {
            await new Promise(resolve => setTimeout(resolve, 10));
        }
    }
    throw new Error(`${file} was not written`);
}

describe('lib/controller/host/dockerAgent', () => {
    let cleanUp: (() => Promise<void>) | undefined;

    afterEach(async () => {
        await cleanUp?.();
        cleanUp = undefined;
    });

    it('creates the mailbox and tells the agent that js-controller has started', async () => {
        const test = await setup();
        cleanUp = test.cleanUp;
        await test.client.start();
        const controller = JSON.parse(await readFile(join(test.dir, 'controller.json'), 'utf8'));
        assert.deepEqual(controller, { protocol: 1, started: test.clock.now, version: '8.1.0' });
        assert.equal(test.client.isAgentAvailable(), false);
    });

    it('reports the agent and a newer image once', async () => {
        const test = await setup();
        cleanUp = test.cleanUp;
        await test.client.start();
        const update = { checked: test.clock.now, available: true, digest: `sha256:${'a'.repeat(64)}` };
        await writeAgentFile(test.dir, 'agent.json', agentFile(test.clock.now, update), 1_000_000);
        await test.client.poll();

        assert.equal(test.client.isAgentAvailable(), true);
        assert.equal(JSON.parse(test.states.get(`${HOST}.dockerAgent`)!).container.name, 'iobroker');
        assert.deepEqual(
            test.notifications.map(item => item.category),
            ['dockerUpdate'],
        );

        // the agent writes the file again an hour later: the same image is not reported again
        await writeAgentFile(test.dir, 'agent.json', agentFile(test.clock.now + 3_600_000, update), 2_000_000);
        await test.client.poll();
        assert.equal(test.notifications.length, 1);
    });

    it('counts an agent as gone when it did not write for two hours', async () => {
        const test = await setup();
        cleanUp = test.cleanUp;
        await test.client.start();
        await writeAgentFile(test.dir, 'agent.json', agentFile(test.clock.now), 1_000_000);
        await test.client.poll();
        assert.equal(test.client.isAgentAvailable(), true);
        test.clock.now += DOCKER_AGENT_STALE_MS + 1;
        assert.equal(test.client.isAgentAvailable(), false);
        await assert.rejects(test.client.requestUpdate({ backup: false }), /No iob-docker-agent/);
    });

    it('makes the backup first, then writes the request', async () => {
        const test = await setup();
        cleanUp = test.cleanUp;
        await test.client.start();
        await writeAgentFile(test.dir, 'agent.json', agentFile(test.clock.now), 1_000_000);
        await test.client.poll();

        const requestId = await test.client.requestUpdate({ backup: true, requestedBy: 'system.user.admin' });
        const request = JSON.parse(await waitForFile(join(test.dir, 'request.json')));
        assert.equal(test.backups.length, 1);
        assert.equal(request.id, requestId);
        assert.equal(request.command, 'update');
        assert.equal(request.by, 'system.user.admin');
        await new Promise(resolve => setTimeout(resolve, 20));
        const status = JSON.parse(test.states.get(`${HOST}.dockerUpdateStatus`)!) as DockerUpdateStatus;
        assert.equal(status.requestId, requestId);
        assert.equal(status.state, 'requested');
        await assert.rejects(test.client.requestUpdate({ backup: false }), /runs already/);
    });

    it('gives the agent its time to take the request after a long backup', async () => {
        const clock = { now: 1_800_000_000_000 };
        const test = await setup({
            now: () => clock.now,
            runBackup: () => {
                clock.now += 10 * 60_000;
                return Promise.resolve();
            },
        });
        cleanUp = test.cleanUp;
        await test.client.start();
        await writeAgentFile(test.dir, 'agent.json', agentFile(clock.now), 1_000_000);
        await test.client.poll();
        await test.client.requestUpdate({ backup: true });
        await waitForFile(join(test.dir, 'request.json'));
        await new Promise(resolve => setTimeout(resolve, 20));
        await test.client.poll();
        const status = JSON.parse(test.states.get(`${HOST}.dockerUpdateStatus`)!) as DockerUpdateStatus;
        assert.equal(status.state, 'requested');
    });

    it('reports a failed backup and does not ask the agent', async () => {
        const test = await setup({ runBackup: () => Promise.reject(new Error('disk full')) });
        cleanUp = test.cleanUp;
        await test.client.start();
        await writeAgentFile(test.dir, 'agent.json', agentFile(test.clock.now), 1_000_000);
        await test.client.poll();
        await test.client.requestUpdate({ backup: true });
        await new Promise(resolve => setTimeout(resolve, 50));
        const status = JSON.parse(test.states.get(`${HOST}.dockerUpdateStatus`)!) as DockerUpdateStatus;
        assert.equal(status.state, 'failed');
        assert.match(status.message ?? '', /backup failed: disk full/);
        assert.deepEqual(
            test.notifications.map(item => item.category),
            ['dockerImageUpdateFailed'],
        );
        await assert.rejects(readFile(join(test.dir, 'request.json')));
    });

    it('reports a request the agent did not take', async () => {
        const test = await setup();
        cleanUp = test.cleanUp;
        await test.client.start();
        await writeAgentFile(test.dir, 'agent.json', agentFile(test.clock.now), 1_000_000);
        await test.client.poll();
        await test.client.requestUpdate({ backup: false });
        await waitForFile(join(test.dir, 'request.json'));
        await new Promise(resolve => setTimeout(resolve, 20));
        test.clock.now += DOCKER_AGENT_PICKUP_MS + 1;
        await test.client.poll();
        const status = JSON.parse(test.states.get(`${HOST}.dockerUpdateStatus`)!) as DockerUpdateStatus;
        assert.equal(status.state, 'failed');
        assert.match(status.message ?? '', /did not take the request/);
    });

    it('reports the result of an update once, also after a restart of js-controller', async () => {
        const test = await setup();
        cleanUp = test.cleanUp;
        await test.client.start();
        const done: DockerUpdateStatus = {
            protocol: 1,
            requestId: 'r1',
            command: 'update',
            state: 'done',
            message: 'Updated to 10.1.0',
            start: test.clock.now,
            end: test.clock.now,
            from: { ref: 'iobroker/iobroker:latest', id: 'sha256:old', version: '10.0.0' },
            to: { ref: 'iobroker/iobroker:latest', id: 'sha256:new', version: '10.1.0' },
            log: [],
        };
        await writeAgentFile(test.dir, 'status.json', done, 1_000_000);
        await test.client.poll();
        assert.deepEqual(test.notifications, [
            { category: 'dockerImageUpdated', message: 'iobroker/iobroker:latest 10.1.0' },
        ]);

        // a new js-controller reads the same status.json: the state already has it
        const restarted = await setup();
        restarted.states.set(`${HOST}.dockerUpdateStatus`, JSON.stringify(done));
        await restarted.client.start();
        await writeAgentFile(restarted.dir, 'status.json', done, 1_000_000);
        await restarted.client.poll();
        assert.equal(restarted.notifications.length, 0);
        await restarted.cleanUp();
    });

    it('reports a rolled back update as failed', async () => {
        const test = await setup();
        cleanUp = test.cleanUp;
        await test.client.start();
        await writeAgentFile(
            test.dir,
            'status.json',
            {
                protocol: 1,
                requestId: 'r2',
                command: 'update',
                state: 'rolledBack',
                message: 'The new container stopped with exit code 1. The old container runs again',
                start: test.clock.now,
                log: [],
            },
            1_000_000,
        );
        await test.client.poll();
        assert.equal(test.notifications[0].category, 'dockerImageUpdateFailed');
        assert.match(test.notifications[0].message, /old container runs again/);
    });
});
