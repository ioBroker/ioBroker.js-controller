import assert from 'node:assert/strict';
import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';
import {
    REDUNDANCY_PARTNER_ANSWER,
    REDUNDANCY_PARTNER_READY,
    REDUNDANCY_PARTNER_REQUEST,
    REDUNDANCY_RECORDS_MESSAGE,
} from '@iobroker/js-controller-common-db/constants';
import { InstanceLink } from './instanceLink.js';
import { ReplicationClient } from './replicationClient.js';
import { ReplicationServer } from './replicationServer.js';

const ID = 'system.adapter.sql.0';
const logger: any = { silly() {}, debug() {}, info() {}, warn() {}, error() {} };

/** The process of an instance */
class Instance extends EventEmitter {
    connected = true;
    exitCode: number | null = null;
    signalCode = null;
    /** What it has got from the controller */
    received: any[] = [];
    #lastId = 1_000;
    readonly #answer: ((data: string) => string | Promise<string>) | null;

    /**
     * @param answer answers the requests of the other host
     */
    constructor(answer: ((data: string) => string | Promise<string>) | null = null) {
        super();
        this.#answer = answer;
    }

    send(message: any): void {
        this.received.push(message);
        if (message.type === REDUNDANCY_PARTNER_REQUEST && this.#answer) {
            void Promise.resolve()
                .then(() => this.#answer!(message.data))
                .then(
                    data => this.say({ type: REDUNDANCY_PARTNER_ANSWER, id: message.id, data }),
                    e => this.say({ type: REDUNDANCY_PARTNER_ANSWER, id: message.id, error: e.message }),
                );
        }
    }

    say(message: object): void {
        this.emit('message', message);
    }

    /**
     * Ask the other host
     *
     * @param data
     */
    async ask(data: string): Promise<{ data?: string; error?: string }> {
        const id = ++this.#lastId;
        this.say({ type: REDUNDANCY_PARTNER_REQUEST, id, data });
        for (let i = 0; i < 300; i++) {
            const answer = this.received.find(
                message => message.type === REDUNDANCY_PARTNER_ANSWER && message.id === id,
            );
            if (answer) {
                return { data: answer.data, error: answer.error };
            }
            await wait(10);
        }
        throw new Error('No answer');
    }
}

describe('InstanceLink', function () {
    this.timeout(20_000);

    const key = Buffer.alloc(32, 7);
    let master: InstanceLink;
    let slave: InstanceLink;
    let server: ReplicationServer;
    let client: ReplicationClient;

    const attach = (link: InstanceLink, instance: Instance, isReady = true): Instance => {
        link.attach(ID, instance as unknown as ChildProcess);
        isReady && instance.say({ type: REDUNDANCY_PARTNER_READY });
        return instance;
    };

    beforeEach(async () => {
        master = new InstanceLink();
        slave = new InstanceLink();
        const options = { channels: {}, key, logger, logPrefix: 'test' };
        server = new ReplicationServer({
            ...options,
            instances: master,
            isSource: () => true,
            canSlaveTakeOver: () => true,
        });
        const port = await server.listen(0, '127.0.0.1');
        client = new ReplicationClient({ ...options, instances: slave, addresses: [{ host: '127.0.0.1', port }] });
        client.start();
        await wait(200);
    });

    afterEach(async () => {
        await client.close();
        await server.close();
    });

    it('lets the instances of both hosts ask each other', async () => {
        const large = 'ä'.repeat(500_000);
        const a = attach(
            master,
            new Instance(async data => {
                await wait(data === '1' ? 50 : 0);
                return `a${data}`;
            }),
        );
        const b = attach(slave, new Instance(data => (data === 'large' ? large : `b${data}`)));
        const answers = await Promise.all([b.ask('1'), a.ask('2'), a.ask('large')]);
        assert.deepEqual([answers[0].data, answers[1].data], ['a1', 'b2']);
        // not the text itself, a failure would show all of it
        assert.ok(answers[2].data === large, `${answers[2].data?.length} characters`);
        assert.equal((await b.ask('3')).data, 'a3');
    });

    it('says why there is no answer', async () => {
        const b = attach(slave, new Instance());
        assert.match((await b.ask('1')).error!, /does not run there/);
        // an adapter that does not know anything about it
        const old = attach(master, new Instance(), false);
        assert.match((await b.ask('1')).error!, /does not run there/);
        assert.deepEqual(old.received, []);

        const failing = attach(master, new Instance(() => Promise.reject(new Error('no database'))));
        assert.equal((await b.ask('1')).error, 'no database');
        failing.emit('exit');
        assert.match((await b.ask('1')).error!, /does not run there/);

        const dying = attach(
            master,
            new Instance(() => {
                dying.emit('exit');
                return new Promise(() => {});
            }),
        );
        assert.match((await b.ask('1')).error!, /has ended/);
    });

    it('works again after an interruption', async () => {
        attach(master, new Instance(data => (data === '1' ? new Promise(() => {}) : data)));
        const b = attach(slave, new Instance());
        const answer = b.ask('1');
        await wait(100);
        server.disconnect();
        assert.match((await answer).error!, /interrupted/);
        assert.match((await b.ask('2')).error!, /not connected/);
        await wait(1_000);
        assert.equal((await b.ask('3')).data, '3');
    });

    it('knows how far the instances are', () => {
        const b = attach(slave, new Instance());
        assert.deepEqual(slave.progress, {});
        b.say({ type: REDUNDANCY_RECORDS_MESSAGE, progress: { state: 'same', values: 3 } });
        assert.deepEqual(slave.progress, { [ID]: { state: 'same', values: 3 } });
        b.emit('exit');
        assert.deepEqual(slave.progress, {});
        // its last messages can come later
        b.exitCode = 0;
        b.say({ type: REDUNDANCY_PARTNER_READY });
        b.say({ type: REDUNDANCY_RECORDS_MESSAGE, progress: { state: 'same', values: 3 } });
        assert.deepEqual(slave.progress, {});
    });

    it('knows that an instance cannot answer yet, as its database is not connected', async () => {
        const progress = { state: 'waiting', values: 0, reason: 'The database is not connected' };
        const a = attach(master, new Instance(), false);
        a.say({ type: REDUNDANCY_RECORDS_MESSAGE, progress });
        assert.deepEqual(master.progress, { [ID]: progress });
        const b = attach(slave, new Instance());
        assert.match((await b.ask('1')).error!, /does not run there/);
        assert.deepEqual(a.received, []);
    });
});
