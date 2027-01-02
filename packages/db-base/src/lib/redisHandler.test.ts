import assert from 'node:assert/strict';
import { once } from 'node:events';
import net from 'node:net';
import { setTimeout as wait } from 'node:timers/promises';
import { RedisHandler } from './redisHandler.js';

describe('RedisHandler', () => {
    it('ends the connection of a client that does not answer anymore', async () => {
        const server = net.createServer().listen(0, '127.0.0.1');
        await once(server, 'listening');
        const { port } = server.address() as net.AddressInfo;
        // it never confirms the end, as a host that is off
        const client = net.connect({ port, host: '127.0.0.1', allowHalfOpen: true });
        const [socket] = (await once(server, 'connection')) as [net.Socket];
        const log = { silly() {}, debug() {}, info() {}, warn() {}, error() {} };
        const handler = new RedisHandler(socket, { log, handleAsBuffers: true });
        try {
            handler.close();
            const start = Date.now();
            await new Promise(resolve => server.close(resolve));
            assert.ok(Date.now() - start < 1_500);
        } finally {
            client.destroy();
        }
    });

    it('refuses a transaction as a whole, and lets its writer wait until the other host has the changes', async () => {
        const server = net.createServer().listen(0, '127.0.0.1');
        await once(server, 'listening');
        const { port } = server.address() as net.AddressInfo;
        const client = net.connect({ port, host: '127.0.0.1' });
        const [socket] = (await once(server, 'connection')) as [net.Socket];
        const log = { silly() {}, debug() {}, info() {}, warn() {}, error() {} };
        let isReadOnly = true;
        let confirm!: () => void;
        const copied = new Promise<void>(resolve => (confirm = resolve));
        const handler = new RedisHandler(socket, {
            log,
            handleAsBuffers: true,
            writeCommands: ['set'],
            isReadOnly: () => isReadOnly,
            waitForCopy: () => copied,
        });
        for (const command of ['set', 'get']) {
            handler.on(command, (_data, id) => handler.sendString(id, 'OK'));
        }
        let answer = '';
        client.on('data', data => (answer += data.toString()));
        const send = (...commands: string[]): void => {
            for (const command of ['multi', ...commands, 'exec']) {
                client.write(`*1\r\n$${command.length}\r\n${command}\r\n`);
            }
        };
        const until = async (end: RegExp): Promise<string> => {
            for (const limit = Date.now() + 1_000; !end.test(answer); await wait(5)) {
                assert.ok(Date.now() < limit, `only got ${JSON.stringify(answer)}`);
            }
            return answer;
        };
        try {
            send('get', 'set');
            assert.match(await until(/replica\.\r\n$/), /^\+OK\r\n\+QUEUED\r\n\+QUEUED\r\n-[^\r]*READONLY [^\r]+\r\n$/);

            answer = '';
            isReadOnly = false;
            send('get');
            await until(/^\+OK\r\n\+QUEUED\r\n\*1\r\n\+OK\r\n$/);

            answer = '';
            send('set');
            await wait(100);
            assert.equal(answer, '');
            confirm();
            await until(/^\+OK\r\n\+QUEUED\r\n\*1\r\n\+OK\r\n$/);
        } finally {
            client.destroy();
            handler.close();
            server.close();
        }
    });
});
