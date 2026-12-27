import assert from 'node:assert/strict';
import { once } from 'node:events';
import net from 'node:net';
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
});
