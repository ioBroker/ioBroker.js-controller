import assert from 'node:assert/strict';
import sinon from 'sinon';
import type { PairStatus } from './agent/messages.js';
import { PairStatusReporter, getPairObjects, type ReportedPair } from './pairStatusReporter.js';

const HOST = 'system.host.pair';
const MINUTE = 60_000;

/**
 * Build what the agent says about a healthy pair
 *
 * @param change what is different
 */
function createStatus(change: Partial<PairStatus> = {}): PairStatus {
    const position = { epoch: 1, epochId: 'a', seq: 1 };
    return {
        role: 'master',
        isSynchronized: false,
        canPartnerTakeOver: true,
        isRouterVisible: true,
        partner: {
            role: 'slave',
            isRouterVisible: true,
            position: { objects: position, states: position, files: position },
        },
        paths: { main: true, direct: true },
        ...change,
    };
}

describe('Status of a redundant pair', () => {
    let clock: sinon.SinonFakeTimers;
    let states: Record<string, ioBroker.StateValue>;
    let writes: number;
    let messages: string[];
    let moves: number;
    let pair: ReportedPair;
    let reporter: PairStatusReporter;

    beforeEach(() => {
        clock = sinon.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'performance'] });
        states = {};
        writes = 0;
        messages = [];
        moves = 0;
        pair = {
            status: createStatus(),
            slaveInfo: { version: '8.1.0', problems: {} },
            behind: 0,
            takeoverReason: null,
        };
        reporter = new PairStatusReporter({
            pair,
            address: '192.168.1.11',
            partner: '192.168.1.12',
            version: '8.1.0',
            hostObjectPrefix: HOST,
            states: {
                setState: (id: string, { val }: ioBroker.SettableState) => {
                    states[id.substring(`${HOST}.redundancy.`.length)] = val!;
                    writes++;
                    return Promise.resolve(id);
                },
                subscribe: () => Promise.resolve(),
            } as any,
            notificationHandler: {
                addMessage: ({ message }: { message: string }) => Promise.resolve(void messages.push(message)),
                clearNotifications: () => Promise.resolve(void messages.push('cleared')),
            } as any,
            move: () => Promise.resolve(void moves++),
            logger: { info() {}, warn() {}, error() {} },
            logPrefix: 'host.pair',
        });
    });

    afterEach(() => {
        reporter.stop();
        clock.restore();
    });

    it('is written if it changes, and every state has an object', () => {
        reporter.start();
        const expected = {
            master: '192.168.1.11',
            synchronized: true,
            partner: true,
            mainNetwork: true,
            directLine: true,
            router: true,
            behind: 0,
            problems: '{}',
        };
        assert.deepEqual(states, expected);
        const ids = getPairObjects(HOST).map(({ _id }) => _id!.substring(`${HOST}.redundancy.`.length));
        assert.deepEqual(ids, [...Object.keys(expected), 'move']);

        writes = 0;
        clock.tick(3_000);
        assert.equal(writes, 0);

        pair.status = createStatus({ paths: { main: true, direct: false } });
        pair.behind = 5;
        clock.tick(1_000);
        assert.deepEqual(states, { ...expected, directLine: false, behind: 5 });
        assert.equal(writes, 2);
    });

    it('shows what does not work on the slave', () => {
        pair.slaveInfo = { version: '8.0.0', problems: { 'system.adapter.mqtt.0': 'no memory' } };
        reporter.start();
        assert.deepEqual(JSON.parse(states.problems as string), {
            'js-controller': 'The other host has version 8.0.0, this one 8.1.0',
            'system.adapter.mqtt.0': 'no memory',
        });
    });

    it('warns once if there is no slave for some time, but not after a restart', () => {
        reporter.start();
        pair.status = createStatus({ canPartnerTakeOver: false, partner: undefined });
        clock.tick(4 * MINUTE);
        pair.status = createStatus();
        clock.tick(MINUTE);
        assert.deepEqual(messages, []);

        pair.status = createStatus({ canPartnerTakeOver: false, partner: undefined });
        clock.tick(20 * MINUTE);
        assert.deepEqual(messages, [
            'The other host 192.168.1.12 cannot take over if this one fails: It does not answer',
        ]);
        pair.status = createStatus();
        clock.tick(MINUTE);
        assert.equal(messages.at(-1), 'cleared');
    });

    it('tells the user that this host has replaced the other one', () => {
        pair.takeoverReason = 'The master does not answer';
        reporter.start();
        assert.deepEqual(messages, [
            '192.168.1.11 has replaced 192.168.1.12 as the master: The master does not answer',
        ]);
    });

    it('only gives the role away if the other host is ready', async () => {
        const press = (ack = false): Promise<void> =>
            reporter.handleMoveState({ val: true, ack, ts: 0, lc: 0, from: '' });
        await press(true);
        assert.equal(moves, 0);
        await press();
        assert.equal(moves, 1);

        pair.status = createStatus({ canPartnerTakeOver: false });
        await press();
        assert.equal(moves, 1);
        await assert.rejects(reporter.move(), /192\.168\.1\.12 is not ready/);
    });
});
