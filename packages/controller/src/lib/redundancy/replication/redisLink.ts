import { once } from 'node:events';
import net from 'node:net';
import type { ChangePosition } from '@iobroker/db-base';
import type { InternalLogger } from '@iobroker/js-controller-common-db/tools';
import type { MasterLink } from '@/lib/redundancy/databases/redisNode.js';
import {
    KeepAlive,
    PROTOCOL_VERSION,
    readFrames,
    writeFrame,
    type DatabaseName,
    type MasterMessage,
    type SlaveMessage,
} from './frames.js';
import { connectToPartner, type PartnerAddress } from './partner.js';

/**
 * Passes the data between a Redis server and the connection to the other host in both directions. The Redis servers do
 * not have to be reachable from outside, and nobody can listen
 */
export class RedisPipe {
    readonly #socket: net.Socket;
    readonly #redis: net.Socket;

    /**
     * @param socket connection to the other host
     * @param redis connection to the Redis server of this host
     */
    constructor(socket: net.Socket, redis: net.Socket) {
        this.#socket = socket;
        this.#redis = redis;
        redis.setNoDelay(true);
        redis.on('error', () => {});
        redis.on('data', data => {
            if (!writeFrame(socket, { type: 'data' }, data)) {
                redis.pause();
                socket.once('drain', () => redis.resume());
            }
        });
        redis.on('close', () => socket.destroy());
        // everything that has arrived still gets to the server
        socket.on('close', () => redis.destroySoon());
        redis.resume();
    }

    /** The data is sent as soon as it arrives */
    run(): Promise<void> {
        return Promise.resolve();
    }

    /** Nothing waits here */
    wakeUp(): void {
        // see above
    }

    /**
     * Handle a message of the other host
     *
     * @param message the message
     * @param body the data for the Redis server
     */
    async receive(message: SlaveMessage | MasterMessage, body: Buffer): Promise<void> {
        if (message.type === 'data' && !this.#redis.destroyed && !this.#redis.write(body)) {
            await Promise.race([once(this.#redis, 'drain'), once(this.#redis, 'close'), once(this.#socket, 'close')]);
        }
    }
}

/** Options of a {@link RedisLink} */
export interface RedisLinkOptions {
    /** Which database of the master */
    database: DatabaseName;
    /** Addresses of the partner, the best one first */
    addresses: PartnerAddress[];
    /** Key both hosts know */
    key: Buffer;
    /** Get the position of the data before the copy */
    getPosition: () => ChangePosition;
    /** Store the data of this host before it is replaced, as it has changes the master does not know */
    saveCopy: () => Promise<void>;
    /** Logger */
    logger: InternalLogger;
    /** Prefix of all log messages */
    logPrefix: string;
}

/**
 * A port on the slave that leads to the Redis server of the master. The Redis server of the slave connects to it and
 * tries it again and again
 */
export class RedisLink implements MasterLink {
    readonly #options: RedisLinkOptions;
    readonly #sockets = new Map<net.Socket, PartnerAddress | null>();
    #server: net.Server | null = null;
    #lastError = '';

    /**
     * @param options the options
     */
    constructor(options: RedisLinkOptions) {
        this.#options = options;
    }

    /** Wait for the Redis server of this host */
    async open(): Promise<number> {
        if (!this.#server) {
            const server = net.createServer(socket => void this.#connect(socket));
            // only for this host
            server.listen(0, '127.0.0.1');
            await once(server, 'listening');
            this.#server = server;
        }
        return (this.#server.address() as net.AddressInfo).port;
    }

    /** The partner can be reached at another address now. End the connections that do not work anymore */
    checkAddresses(): void {
        const { addresses } = this.#options;
        if (addresses.some(({ isReachable }) => isReachable?.())) {
            for (const [socket, address] of this.#sockets) {
                if (address?.isReachable && !address.isReachable()) {
                    socket.destroy();
                }
            }
        }
    }

    /** End all connections */
    async close(): Promise<void> {
        const server = this.#server;
        this.#server = null;
        const isClosed = server && new Promise(resolve => server.close(resolve));
        this.#sockets.forEach((_, socket) => socket.destroy());
        await isClosed;
    }

    /**
     * Connect the Redis server of this host with the one of the master
     *
     * @param redis connection of the Redis server of this host
     */
    async #connect(redis: net.Socket): Promise<void> {
        const { addresses, key, database, logger, logPrefix } = this.#options;
        redis.on('error', () => {});
        redis.pause();
        const reachable = addresses.filter(({ isReachable }) => isReachable?.() ?? true);
        for (const address of reachable.length ? reachable : addresses) {
            if (redis.destroyed || !this.#server) {
                break;
            }
            let socket: net.Socket | null = null;
            try {
                // known from the beginning, so `close` can end the attempt
                socket = await connectToPartner(address, key, created => this.#sockets.set(created, address));
                await this.#pass(socket, redis, database);
                this.#lastError = '';
                break;
            } catch (e) {
                const message = `Cannot copy the ${database} from ${address.host}: ${e.message}`;
                logger[message === this.#lastError ? 'debug' : 'info'](`${logPrefix} ${message}`);
                this.#lastError = message;
            } finally {
                socket?.destroy();
                for (const [created] of this.#sockets) {
                    created.destroyed && this.#sockets.delete(created);
                }
            }
        }
        redis.destroySoon();
    }

    /**
     * Pass the data until one of the connections ends
     *
     * @param socket connection to the master
     * @param redis connection of the Redis server of this host
     * @param database which database of the master
     */
    async #pass(socket: net.Socket, redis: net.Socket, database: DatabaseName): Promise<void> {
        const keepAlive = new KeepAlive(socket);
        const { getPosition, saveCopy } = this.#options;
        writeFrame(socket, { type: 'helloRedis', version: PROTOCOL_VERSION, database, position: getPosition() });
        let pipe: RedisPipe | null = null;
        for await (const [message, body] of readFrames<MasterMessage>(socket)) {
            if (message.type === 'refused') {
                throw new Error(message.reason);
            } else if (message.type === 'redisReady') {
                if (message.isConflict) {
                    await keepAlive.handle(saveCopy);
                }
                pipe = new RedisPipe(socket, redis);
            } else {
                await keepAlive.handle(() => pipe?.receive(message, body) ?? Promise.resolve());
            }
        }
    }
}
