import assert from 'node:assert/strict';
import cp, { type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';
import { getRedundancyMode, isAllowedOnThisHost } from './instanceMode.js';
import { StandbyInstances } from './standbyInstances.js';

/**
 * Build an instance
 *
 * @param number its number
 * @param common the interesting part of `common`
 */
function createInstance(number: number, common: Partial<ioBroker.InstanceCommon> = {}): ioBroker.InstanceObject {
    return {
        _id: `system.adapter.test.${number}`,
        type: 'instance',
        common: {
            name: 'test',
            host: 'pair',
            enabled: true,
            mode: 'daemon',
            redundancy: { supportedModes: ['cold', 'warm'], mode: 'warm' },
            ...common,
        } as ioBroker.InstanceCommon,
        native: {},
        instanceObjects: [],
        objects: [],
    };
}

describe('Mode of an instance in a redundant pair', () => {
    it('is cold unless the adapter is prepared for something else', () => {
        const get = (common: Partial<ioBroker.InstanceCommon>): string =>
            getRedundancyMode(createInstance(0, common).common);
        assert.equal(get({ redundancy: undefined }), 'cold');
        assert.equal(get({}), 'warm');
        assert.equal(get({ redundancy: { mode: 'warm' } }), 'cold');
        assert.equal(get({ redundancy: { mode: 'hot', supportedModes: ['warm'] } }), 'cold');
        assert.equal(get({ redundancy: { mode: 'none' } }), 'none');
        assert.equal(get({ mode: 'schedule' }), 'cold');
        assert.equal(get({ platform: 'Python' }), 'cold');
    });

    it('can bind an instance to one host', () => {
        const config = {
            redundancy: { enabled: true, main: { address: '192.168.1.11', partner: '192.168.1.12' } },
        } as Pick<ioBroker.IoBrokerJson, 'redundancy'>;
        const isAllowed = (redundancy: ioBroker.InstanceRedundancy, settings = config): boolean =>
            isAllowedOnThisHost({ redundancy }, settings);
        assert.equal(isAllowed({ mode: 'none', host: '192.168.1.11' }), true);
        assert.equal(isAllowed({ mode: 'none', host: '192.168.1.12' }), false);
        assert.equal(isAllowed({ mode: 'none' }), true);
        assert.equal(isAllowed({ mode: 'cold', host: '192.168.1.12' }), true, 'only for the mode none');
        assert.equal(isAllowed({ mode: 'none', host: '192.168.1.12' }, {}), true, 'only in a pair');
    });
});

describe('Instances on the slave of a redundant pair', function () {
    this.timeout(10_000);

    let instances: ioBroker.InstanceObject[];
    let revision: number;
    let isSynchronized: boolean;
    let isInstalling: boolean;
    let started: { id: string; child: ChildProcess; messages: unknown[] }[];
    let warnings: string[];
    let standby: StandbyInstances;

    beforeEach(() => {
        instances = [createInstance(0)];
        revision = 1;
        isSynchronized = true;
        isInstalling = false;
        started = [];
        warnings = [];
        standby = new StandbyInstances({
            source: { getInstances: () => instances, getRevision: () => ({ seq: revision }) },
            hostname: 'pair',
            isSynchronized: () => isSynchronized,
            isInstalling: () => isInstalling,
            logger: { silly() {}, debug() {}, info() {}, warn: message => warnings.push(message), error() {} },
            logPrefix: 'host.pair',
            startProcess: ({ _id }) => {
                const child = cp.fork('-e', ['process.on("message", m => process.send(m))'], {
                    execArgv: [],
                    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
                });
                const messages: unknown[] = [];
                child.on('message', message => messages.push(message));
                started.push({ id: _id.split('.').at(-1)!, child, messages });
                return Promise.resolve(child);
            },
        });
    });

    afterEach(() => {
        standby.kill();
        started.forEach(({ child }) => child.kill('SIGKILL'));
    });

    /** Get the numbers of all instances that were started so far */
    const getStarted = (): string => started.map(({ id }) => id).join(' ');
    const isRunning = ({ child }: { child: ChildProcess }): boolean => child.exitCode === null && !child.signalCode;

    it('lets others know when a process ends that it does not need anymore', async () => {
        standby.start();
        await wait(1_200);
        const { child } = started[0];
        let ended = 0;
        child.on('exit', () => ended++);
        assert.equal(standby.take('system.adapter.test.0'), child);
        child.kill('SIGKILL');
        await once(child, 'exit');
        assert.equal(ended, 1);
        assert.deepEqual(warnings, []);
    });

    it('starts only the prepared ones, as soon as all data is there', async () => {
        instances.push(
            createInstance(1, { enabled: false }),
            createInstance(2, { redundancy: undefined }),
            createInstance(3, { host: 'other' }),
            createInstance(4),
        );
        isSynchronized = false;
        standby.start();
        await wait(1_200);
        assert.equal(getStarted(), '');
        isSynchronized = true;
        await wait(1_200);
        assert.equal(getStarted(), '0 4');
    });

    it('starts nothing as long as adapters are being installed', async () => {
        isInstalling = true;
        standby.start();
        await wait(1_200);
        assert.equal(getStarted(), '');
        isInstalling = false;
        await wait(1_200);
        assert.equal(getStarted(), '0');

        // what is running goes on
        isInstalling = true;
        await wait(1_200);
        assert.deepEqual(started.map(isRunning), [true]);
    });

    it('starts the instances again after they were ended, even if nothing has changed', async () => {
        standby.start();
        await wait(1_200);
        // the connection to the agent is lost for a moment
        standby.kill();
        standby.start();
        await wait(1_200);
        assert.equal(getStarted(), '0 0');
        await standby.stop();
        standby.start();
        await wait(1_200);
        assert.equal(getStarted(), '0 0 0');
        assert.deepEqual(started.map(isRunning), [false, false, true]);
    });

    it('starts an instance again if its settings change, and ends it if it is not needed', async () => {
        standby.start();
        await wait(1_200);
        instances = [{ ...createInstance(0), ts: 5 }];
        revision++;
        await wait(1_200);
        assert.equal(getStarted(), '0', 'nothing important has changed');

        instances = [{ ...createInstance(0), native: { interval: 5 } }];
        revision++;
        await wait(1_200);
        assert.equal(getStarted(), '0 0');
        assert.deepEqual(started.map(isRunning), [false, true]);

        instances = [];
        revision++;
        await wait(1_200);
        assert.deepEqual(started.map(isRunning), [false, false]);
    });

    it('tells the instances that this host is the master, and hands their processes over', async () => {
        instances.push(createInstance(1));
        standby.start();
        await wait(1_200);
        // the last change of the former master
        instances[1] = createInstance(1, { enabled: false });
        standby.activate();
        await wait(300);
        assert.deepEqual(started[0].messages, [{ type: 'redundancyRole', role: 'master' }]);
        assert.deepEqual(started.map(isRunning), [true, false]);

        assert.equal(standby.has('system.adapter.test.0'), true);
        assert.equal(standby.take('system.adapter.test.0'), started[0].child);
        assert.equal(standby.take('system.adapter.test.0'), null);
        assert.equal(standby.take('system.adapter.test.1'), null);
        await standby.stop();
        assert.equal(isRunning(started[0]), true, 'it belongs to the controller now');
    });

    it('starts an instance again if its adapter was installed, even in the same version', async () => {
        standby.start();
        await wait(1_200);
        assert.equal(started.length, 1);
        standby.adapterInstalled('other');
        standby.adapterInstalled('test');
        await once(started[0].child, 'exit');
        await wait(1_200);
        assert.equal(started.length, 2);
        assert.ok(standby.has('system.adapter.test.0'));
        assert.deepEqual(standby.errors, {});
    });

    it('says why an instance does not run', async () => {
        standby.start();
        await wait(1_200);
        assert.deepEqual(standby.errors, {});
        started[0].child.kill('SIGKILL');
        await once(started[0].child, 'exit');
        assert.deepEqual(standby.errors, { 'system.adapter.test.0': 'it has ended with SIGKILL' });
        assert.equal(warnings.length, 1);
        assert.equal(standby.has('system.adapter.test.0'), false);
    });

    it('ends all instances with the host', async () => {
        standby.start();
        await wait(1_200);
        await standby.stop();
        assert.deepEqual(started.map(isRunning), [false]);
    });
});
