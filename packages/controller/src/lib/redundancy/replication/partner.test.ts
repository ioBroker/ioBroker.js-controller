import assert from 'node:assert/strict';
import { once } from 'node:events';
import net from 'node:net';
import { connectToPartner, CONNECT_TIMEOUT } from './partner.js';

describe('Connection to the partner', () => {
    const key = Buffer.alloc(32, 1);
    let server: net.Server;
    let port: number;

    beforeEach(async () => {
        // it accepts the connection, but says nothing, as a host that is hanging
        server = net.createServer(socket => socket.on('error', () => {}).resume());
        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
        ({ port } = server.address() as net.AddressInfo);
    });

    afterEach(() => void server.close());

    it('can be ended at any time while the partner does not answer', async () => {
        const start = performance.now();
        const attempt = connectToPartner({ host: '127.0.0.1', port }, key, socket =>
            setTimeout(() => socket.destroy(), 50),
        );
        await assert.rejects(attempt, /was ended/);
        assert.ok(performance.now() - start < CONNECT_TIMEOUT / 2);
    });

    it('says why it does not work', async () => {
        server.close();
        await once(server, 'close');
        await assert.rejects(connectToPartner({ host: '127.0.0.1', port }, key), /ECONNREFUSED/);
    });
});
