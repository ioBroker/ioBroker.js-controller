import assert from 'node:assert/strict';
import type { Client as StatesClient } from '@iobroker/db-states-redis';
import { sendToHostFromCli } from '@/lib/cli/cliTools.js';

/** A states DB that records the messages sent and lets the test answer them */
class FakeStates {
    onChange: ((id: string, msg: any) => void) | null = null;
    subscribed: string[] = [];
    unsubscribed: string[] = [];
    pushed: { id: string; message: any }[] = [];

    /** @param id the message box */
    subscribeMessage(id: string): Promise<void> {
        this.subscribed.push(id);
        return Promise.resolve();
    }

    /** @param id the message box */
    unsubscribeMessage(id: string): Promise<void> {
        this.unsubscribed.push(id);
        return Promise.resolve();
    }

    /**
     * @param id the message box
     * @param message the message
     */
    pushMessage(id: string, message: any): Promise<void> {
        this.pushed.push({ id, message });
        return Promise.resolve();
    }

    /**
     * Deliver a message into the message box of the CLI run
     *
     * @param msg the message
     */
    answer(msg: any): void {
        this.onChange?.(`messagebox.${this.pushed[0].message.from}`, msg);
    }
}

/** Wait until the message has been sent */
function sent(): Promise<void> {
    return new Promise(resolve => setImmediate(resolve));
}

describe('cliTools: sendToHostFromCli', () => {
    const consoleLog = console.log;
    let logged: string[];

    beforeEach(() => {
        logged = [];
        console.log = (text: string) => void logged.push(text);
    });

    afterEach(() => {
        console.log = consoleLog;
    });

    it('sends the command to the host and resolves with its answer', async () => {
        const states = new FakeStates();
        const answer = sendToHostFromCli(
            states as unknown as StatesClient,
            'system.host.raspi',
            'moveInstance',
            { instance: 'mqtt.0' },
            1_000,
        );
        await sent();

        assert.equal(states.pushed.length, 1);
        assert.equal(states.pushed[0].id, 'system.host.raspi');
        assert.equal(states.pushed[0].message.command, 'moveInstance');
        assert.deepEqual(states.pushed[0].message.message, { instance: 'mqtt.0' });
        assert.deepEqual(states.subscribed, [states.pushed[0].message.from]);

        states.answer({ command: 'moveInstance', message: { result: 'ok' } });

        assert.deepEqual(await answer, { result: 'ok' });
        assert.deepEqual(states.unsubscribed, states.subscribed);
        assert.equal(states.onChange, null);
    });

    it('prints what the host logs meanwhile and ignores other commands', async () => {
        const states = new FakeStates();
        const answer = sendToHostFromCli(
            states as unknown as StatesClient,
            'system.host.raspi',
            'upload',
            'mqtt',
            1_000,
        );
        await sent();

        states.answer({ command: 'log', text: 'Uploading files' });
        states.answer({ command: 'somethingElse', message: { result: 'wrong' } });
        states.answer({ command: 'upload', message: { result: 'done' } });

        assert.deepEqual(await answer, { result: 'done' });
        assert.deepEqual(logged, ['system.host.raspi -> Uploading files']);
    });

    it('resolves with null and unsubscribes if the host does not answer in time', async () => {
        const states = new FakeStates();

        assert.equal(
            await sendToHostFromCli(states as unknown as StatesClient, 'system.host.raspi', 'upload', 'mqtt', 20),
            null,
        );
        assert.deepEqual(states.unsubscribed, states.subscribed);
        assert.equal(states.onChange, null);
    });
});
