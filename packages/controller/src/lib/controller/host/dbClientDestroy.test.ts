import assert from 'node:assert/strict';
import { once } from 'node:events';
import net from 'node:net';
import { setTimeout as wait } from 'node:timers/promises';
import { Client as ObjectsClient } from '@iobroker/db-objects-redis';
import { Client as StatesClient } from '@iobroker/db-states-redis';

/** A DB server that accepts connections, but does not answer the requests for some keys, like a busy controller */
class BusyServer {
    readonly #server: net.Server;
    readonly #silentKey: string;
    readonly #sockets = new Set<net.Socket>();
    #onSilent: () => void = () => {};
    /** Resolves as soon as a request came in that stays without an answer */
    readonly requested = new Promise<void>(resolve => (this.#onSilent = resolve));

    /**
     * @param silentKey requests for this key get no answer
     */
    constructor(silentKey: string) {
        this.#silentKey = silentKey;
        this.#server = net.createServer(socket => this.#onConnection(socket));
    }

    /** Listen on a free port and return it */
    async listen(): Promise<number> {
        this.#server.listen(0, '127.0.0.1');
        await once(this.#server, 'listening');
        return (this.#server.address() as net.AddressInfo).port;
    }

    /** Close all connections and the server */
    close(): void {
        this.#sockets.forEach(socket => socket.destroy());
        this.#server.close();
    }

    /**
     * Answer the commands of a client
     *
     * @param socket the connection
     */
    #onConnection(socket: net.Socket): void {
        this.#sockets.add(socket);
        socket.on('error', () => {});
        socket.on('data', data => {
            for (const [, command, key] of data
                .toString()
                .matchAll(/\*\d+\r\n\$\d+\r\n(\w+)\r\n(?:\$\d+\r\n([^\r]*)\r\n)?/g)) {
                switch (command.toLowerCase()) {
                    case 'info':
                        socket.write('$9\r\nloading:0\r\n');
                        break;
                    case 'quit':
                        socket.destroy();
                        break;
                    case 'get':
                        if (key === this.#silentKey) {
                            this.#onSilent();
                        } else {
                            socket.write('$-1\r\n');
                        }
                        break;
                    default:
                        socket.write('+OK\r\n');
                }
            }
        });
    }
}

/**
 * `dbConnect` of the CLI destroys a client that is not connected in time. The commands that still wait for an answer
 * fail then, which must not be taken for a problem with the protocol version: it ended the process.
 */
describe('DB clients destroyed while they connect', () => {
    for (const { name, Client, key } of [
        { name: 'states: protocol version', Client: StatesClient, key: 'meta.states.protocolVersion' },
        { name: 'objects: protocol version', Client: ObjectsClient, key: 'meta.objects.protocolVersion' },
        { name: 'objects: sets', Client: ObjectsClient, key: 'meta.objects.features.useSets' },
    ]) {
        it(`${name}: neither an error in the log nor an unhandled rejection`, async () => {
            const server = new BusyServer(key);
            const errors: string[] = [];
            const rejections: unknown[] = [];
            const onRejection = (e: unknown): unknown => rejections.push(e);
            // mocha listens as well and would only report that the test failed
            const mochaListeners = process.listeners('unhandledRejection');
            process.removeAllListeners('unhandledRejection');
            process.on('unhandledRejection', onRejection);

            try {
                const client = new Client({
                    connection: { type: 'jsonl', host: '127.0.0.1', port: await server.listen(), options: {} },
                    logger: {
                        silly: () => {},
                        debug: () => {},
                        info: () => {},
                        warn: () => {},
                        error: (msg: string) => errors.push(msg),
                    },
                    connected: () => assert.fail('must not be connected'),
                } as any);

                await server.requested;
                await client.destroy();
                await wait(50);

                assert.deepStrictEqual(errors, []);
                assert.deepStrictEqual(rejections, []);
            } finally {
                process.off('unhandledRejection', onRejection);
                mochaListeners.forEach(listener => process.on('unhandledRejection', listener));
                server.close();
            }
        });
    }
});
