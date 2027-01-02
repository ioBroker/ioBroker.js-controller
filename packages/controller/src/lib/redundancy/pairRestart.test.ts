import assert from 'node:assert/strict';
import sinon from 'sinon';
import { PairRestart, type RestartedPair } from './pairRestart.js';
import type { PairAction, PairRestartStatus, SlaveProgress, SystemRestartDetails } from './progress.js';

const A = '192.168.1.11';
const B = '192.168.1.12';
const MINUTE = 60_000;
const SYSTEM: PairAction = { type: 'system' };
const UPDATE: PairAction = { type: 'controller', version: '8.2.0', adminInstance: 0 };

/**
 * Create what a host says about the restart of its system
 *
 * @param bootId ID of the start of its system
 */
function createDetails(bootId: string): SystemRestartDetails {
    return { bootId, isRequired: true, packages: [] };
}

describe('Restart of both hosts of a redundant pair', () => {
    let clock: sinon.SinonFakeTimers;
    /** What was done, in the order */
    let actions: string[];
    let isReady: boolean;
    /** What both hosts have in the database */
    let stored: string;
    let progress: SlaveProgress;

    /**
     * Create the part of the master
     *
     * @param address its address
     * @param partner address of the slave
     * @param bootId ID of the start of its system, and of its js-controller
     * @param version version of its js-controller
     */
    function createMaster(
        address: string,
        partner: string,
        bootId: string,
        version = '8.1.0',
    ): { pair: RestartedPair; restart: PairRestart } {
        const pair: RestartedPair = {
            version,
            processId: bootId,
            slaveInfo: null,
            progress,
            systemRestart: createDetails(bootId),
            restartSlave: ({ type }) =>
                Promise.resolve(
                    void actions.push(`${address} ${type === 'system' ? 'restarts' : 'updates'} ${partner}`),
                ),
            checkMayRestart: () => Promise.resolve(),
            restartOwnHost: ({ type }) =>
                Promise.resolve(void actions.push(`${address} ${type === 'system' ? 'restarts' : 'updates'} itself`)),
        };
        const restart = new PairRestart({
            pair,
            address,
            partner,
            canMove: () => isReady,
            isRedundant: () => isReady,
            onChanged: status => (stored = JSON.stringify(status)),
            onFailed: reason => actions.push(`failed: ${reason}`),
            logger: { info() {}, warn() {}, error() {} },
            logPrefix: 'host.pair',
        });
        return { pair, restart };
    }

    /**
     * Connect the slave
     *
     * @param pair the part of the master
     * @param bootId ID of the start of its system, and of its js-controller
     * @param version version of its js-controller
     */
    function connect(pair: RestartedPair, bootId: string, version = '8.1.0'): void {
        pair.slaveInfo = { version, host: { restart: createDetails(bootId), processId: bootId } as any };
    }

    /**
     * Let some time pass
     *
     * @param restart looks every second how far it is
     * @param time milliseconds
     */
    async function pass(restart: PairRestart, time: number): Promise<void> {
        for (let i = 0; i < time; i += 1_000) {
            await clock.tickAsync(1_000);
            restart.check();
        }
        await clock.tickAsync(0);
    }

    const getStates = (): string[] => (JSON.parse(stored) as PairRestartStatus).hosts.map(({ state }) => state);

    beforeEach(() => {
        clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
        actions = [];
        isReady = true;
        stored = '';
        progress = { copies: {}, folders: {}, packages: { state: 'same' } as any, running: ['admin.0'] };
    });

    afterEach(() => clock.restore());

    it('restarts the slave first, and the master as soon as the slave has everything again', async () => {
        const first = createMaster(A, B, 'a1');
        connect(first.pair, 'b1');
        await first.restart.start(SYSTEM);
        assert.deepEqual(actions, [`${A} restarts ${B}`]);
        assert.deepEqual(getStates(), ['restarting', 'waiting']);

        // it still answers for a moment, and is off afterwards
        await pass(first.restart, 5_000);
        first.pair.slaveInfo = null;
        isReady = false;
        await pass(first.restart, MINUTE);
        assert.deepEqual(getStates(), ['restarting', 'waiting']);

        connect(first.pair, 'b2');
        await pass(first.restart, MINUTE);
        assert.deepEqual(getStates(), ['copying', 'waiting']);
        isReady = true;
        progress.running = [];
        await pass(first.restart, MINUTE);
        assert.deepEqual(getStates(), ['copying', 'waiting'], 'an instance does not run on the slave yet');
        progress.running = ['admin.0', 'web.0'];
        await pass(first.restart, 2_000);
        assert.deepEqual(getStates(), ['done', 'restarting']);
        assert.equal(actions.length, 1, 'the user should see it first');
        await pass(first.restart, 3_000);
        assert.deepEqual(actions, [`${A} restarts ${B}`, `${A} restarts itself`]);

        // the former slave is the master now
        const second = createMaster(B, A, 'b2');
        isReady = false;
        second.restart.resume(JSON.parse(stored));
        assert.equal(second.restart.isRunning, true);
        await pass(second.restart, MINUTE);
        connect(second.pair, 'a2');
        isReady = true;
        await pass(second.restart, 15_000);
        assert.deepEqual(getStates(), ['done', 'done']);
        assert.equal(second.restart.isRunning, false);
        assert.ok((JSON.parse(stored) as PairRestartStatus).end);
        assert.equal(actions.length, 2);
    });

    it('does not restart the master if the slave does not come back or has not got everything', async () => {
        for (const [bootId, time, reason] of [
            [null, 20, 'has not come back'],
            ['b2', 60, 'is back, but does not have all data'],
        ] as const) {
            actions = [];
            isReady = true;
            const { pair, restart } = createMaster(A, B, 'a1');
            connect(pair, 'b1');
            await restart.start(SYSTEM);
            isReady = false;
            pair.slaveInfo = null;
            if (bootId) {
                connect(pair, bootId);
            }
            await pass(restart, (time - 1) * MINUTE);
            assert.equal(restart.isRunning, true);
            await pass(restart, 2 * MINUTE);
            assert.equal(restart.isRunning, false);
            assert.deepEqual(actions, [`${A} restarts ${B}`, `failed: ${B} ${reason}. Nothing was done on ${A}`]);
            assert.equal((JSON.parse(stored) as PairRestartStatus).error, `${B} ${reason}`);
        }
    });

    it('does not wait forever for an instance that does not run on the slave anymore', async () => {
        const { pair, restart } = createMaster(A, B, 'a1');
        connect(pair, 'b1');
        await restart.start(SYSTEM);
        connect(pair, 'b2');
        progress.running = [];
        await pass(restart, 3 * MINUTE);
        assert.deepEqual(actions, [`${A} restarts ${B}`, `${A} restarts itself`]);
    });

    it('can restart only one host', async () => {
        const { pair, restart } = createMaster(A, B, 'a1');
        connect(pair, 'b1');
        await restart.start(SYSTEM, 'slave');
        await assert.rejects(restart.start(SYSTEM), /already/);
        connect(pair, 'b2');
        await pass(restart, 15_000);
        assert.deepEqual(getStates(), ['done']);
        assert.equal(restart.isRunning, false);

        await restart.start(SYSTEM, 'master');
        await pass(restart, 5_000);
        assert.deepEqual(actions, [`${A} restarts ${B}`, `${A} restarts itself`]);
    });

    it('restarts nothing if it is not possible on one of the hosts', async () => {
        const { pair, restart } = createMaster(A, B, 'a1');
        await assert.rejects(restart.start(SYSTEM), /192\.168\.1\.12 is not connected/);
        pair.slaveInfo = { version: '8.1.0' };
        await assert.rejects(restart.start(SYSTEM), /cannot restart the system of 192\.168\.1\.12/);
        connect(pair, 'b1');
        pair.restartSlave = () => Promise.reject(new Error('not allowed'));
        await assert.rejects(restart.start(SYSTEM), /192\.168\.1\.12 does not restart: not allowed/);
        isReady = false;
        await assert.rejects(restart.start(SYSTEM), /not ready to be the master/);
        isReady = true;
        pair.checkMayRestart = () => Promise.reject(new Error('not allowed here'));
        await assert.rejects(restart.start(SYSTEM), /not allowed here/);
        pair.checkMayRestart = () => Promise.resolve();
        pair.systemRestart = null;
        await assert.rejects(restart.start(SYSTEM, 'master'), /cannot restart the system of 192\.168\.1\.11/);
        assert.equal(restart.isRunning, false);
        assert.deepEqual(actions, []);
        assert.equal(stored, '');
    });

    it('ends if the other host has become the master without the restart', async () => {
        const { pair, restart } = createMaster(A, B, 'a1');
        connect(pair, 'b1');
        await restart.start(SYSTEM);
        const second = createMaster(B, A, 'b2');
        second.restart.resume(JSON.parse(stored));
        // it was restarted itself, but the other one should not be restarted without a healthy pair
        await pass(second.restart, MINUTE);
        assert.equal(second.restart.isRunning, false);
        assert.ok(!actions.includes(`${B} restarts ${A}`), actions.join());
    });

    it('goes on after a restart of js-controller, and does nothing if there is nothing to do', async () => {
        const { pair, restart } = createMaster(A, B, 'a1');
        connect(pair, 'b1');
        await restart.start(SYSTEM);
        const again = createMaster(A, B, 'a1');
        again.restart.resume(JSON.parse(stored));
        connect(again.pair, 'b2');
        await pass(again.restart, 20_000);
        assert.deepEqual(actions, [`${A} restarts ${B}`, `${A} restarts itself`]);

        for (const status of [null, 'x', {}, { hosts: [] }, { ...JSON.parse(stored), end: 1 }]) {
            const other = createMaster(A, B, 'a1');
            other.restart.resume(status);
            assert.equal(other.restart.isRunning, false);
        }
    });

    it('updates js-controller in the same order', async () => {
        const first = createMaster(A, B, 'a1');
        connect(first.pair, 'b1');
        await first.restart.start(UPDATE);
        first.pair.slaveInfo = null;
        await pass(first.restart, MINUTE);
        connect(first.pair, 'b2', '8.2.0');
        await pass(first.restart, 20_000);
        assert.deepEqual(actions, [`${A} updates ${B}`, `${A} updates itself`]);

        const second = createMaster(B, A, 'b2', '8.2.0');
        second.restart.resume(JSON.parse(stored));
        connect(second.pair, 'a2', '8.2.0');
        await pass(second.restart, 15_000);
        assert.deepEqual(getStates(), ['done', 'done']);
        assert.equal((JSON.parse(stored) as PairRestartStatus).error, undefined);
        await assert.rejects(second.restart.start(UPDATE), /have this version already/);
    });

    it('does not update the master if it has not worked on the slave', async () => {
        const { pair, restart } = createMaster(A, B, 'a1');
        connect(pair, 'b1');
        await restart.start(UPDATE);
        connect(pair, 'b2');
        await pass(restart, 1_000);
        assert.equal(restart.isRunning, false);
        assert.equal(actions.length, 2);
        assert.match(
            actions[1],
            /js-controller of 192\.168\.1\.12 could not be updated to 8\.2\.0.*Nothing was done on 192\.168\.1\.11/,
        );

        // the slave has it already, so only the master is missing
        actions = [];
        connect(pair, 'b3', '8.2.0');
        await restart.start(UPDATE);
        await pass(restart, 5_000);
        assert.deepEqual(actions, [`${A} updates itself`]);
    });

    it('notices if a host does not restart at all', async () => {
        const { pair, restart } = createMaster(A, B, 'a1');
        connect(pair, 'b1');
        await restart.start(SYSTEM);
        await pass(restart, 6 * MINUTE);
        assert.equal(actions[1], `failed: ${B} does not restart. Nothing was done on ${A}`);

        await restart.start(SYSTEM, 'master');
        await pass(restart, 6 * MINUTE);
        assert.equal(actions.at(-1), `failed: ${A} does not restart`);
    });
});
