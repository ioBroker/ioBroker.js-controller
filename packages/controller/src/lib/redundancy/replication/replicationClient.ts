import { once } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';
import tls from 'node:tls';
import type { ChangePosition } from '@iobroker/db-base';
import type { InternalLogger } from '@iobroker/js-controller-common-db/tools';
import { CHANNELS, type Channel } from '@/lib/redundancy/position.js';
import type { ContentRequest, ReplicationChannel, SnapshotReceiver } from './channels.js';
import type { FolderReceiver } from './folders.js';
import { FolderSession } from './folderSession.js';
import {
    KeepAlive,
    PROTOCOL_VERSION,
    SILENCE_TIMEOUT,
    readFrames,
    writeFrame,
    type MasterMessage,
    type SlaveInfo,
} from './frames.js';
import { getTlsOptions } from './security.js';

/** Pause before the next attempt to connect, in ms */
const RECONNECT_INTERVAL = 500;
/** How long to try one address, in ms */
const CONNECT_TIMEOUT = 2_000;
/** Pause between two reports about this host, in ms */
const INFO_INTERVAL = 5_000;
/** Contents of files that are requested at the same time */
const MAX_REQUESTS = 8;

/** Address of the partner */
export interface PartnerAddress {
    /** Name or IP */
    host: string;
    /** Port of its replication server */
    port: number;
    /** Whether the partner can be reached there right now, as far as this is known */
    isReachable?: () => boolean;
}

/** Options of the {@link ReplicationClient} */
export interface ReplicationClientOptions {
    /** What is copied */
    channels: Record<Channel, ReplicationChannel>;
    /** Writes the directories of the instances */
    folders?: FolderReceiver;
    /** Addresses of the partner, the best one first */
    addresses: PartnerAddress[];
    /** Key both hosts know */
    key: Buffer;
    /** Logger */
    logger: InternalLogger;
    /** Prefix of all log messages */
    logPrefix: string;
    /** Called after every change of a position */
    onProgress?: () => void;
    /** Get what the master shows about this host */
    getInfo?: () => SlaveInfo;
}

/** Creates what handles the messages of a connection */
type SessionFactory = (socket: tls.TLSSocket) => {
    /**
     * Handle a message of the master
     *
     * @param message the message
     * @param body binary data that belongs to it
     */
    handle: (message: MasterMessage, body: Buffer) => Promise<void>;
    /** The connection has ended */
    close: () => Promise<void>;
};

/** What happens on the slave during one connection for one channel */
class Session {
    readonly #socket: tls.TLSSocket;
    readonly #channel: ReplicationChannel;
    readonly #options: ReplicationClientOptions;
    #infoTimer: NodeJS.Timeout | null = null;
    /** The whole copy that is just being received */
    #copy: {
        receiver: SnapshotReceiver;
        position: ChangePosition;
        /** Contents to request */
        requests: ContentRequest[];
        /** Number of requested contents that are not here yet */
        openRequests: number;
        /** Whether the master has sent everything that was not requested */
        isEnd: boolean;
    } | null = null;

    /**
     * @param socket the connection
     * @param channel the channel
     * @param options options of the client
     */
    constructor(socket: tls.TLSSocket, channel: ReplicationChannel, options: ReplicationClientOptions) {
        this.#socket = socket;
        this.#channel = channel;
        this.#options = options;
        const { name, log } = channel;
        writeFrame(socket, { type: 'hello', version: PROTOCOL_VERSION, channel: name, position: log.position });
        // if nothing is missing, the master will not send anything
        this.#acknowledge();
        if (name === 'objects' && options.getInfo) {
            this.#sendInfo();
            this.#infoTimer = setInterval(() => this.#sendInfo(), INFO_INTERVAL);
        }
    }

    #sendInfo(): void {
        writeFrame(this.#socket, { type: 'info', info: this.#options.getInfo!() });
    }

    /**
     * Handle a message of the master
     *
     * @param message the message
     * @param body binary data that belongs to it
     */
    async handle(message: MasterMessage, body: Buffer): Promise<void> {
        const { name } = this.#channel;
        switch (message.type) {
            case 'refused':
                throw new Error(message.reason);
            case 'records':
                message.records.forEach(record => this.#channel.apply(record, null));
                this.#acknowledge();
                return;
            case 'file':
                this.#channel.apply(message.record, message.hasContent ? body : null);
                this.#acknowledge();
                return;
            case 'snapshot':
                this.#log(`The master has other data, getting a whole copy of the ${name}`);
                this.#copy = {
                    receiver: this.#channel.receiveSnapshot(),
                    position: message.position,
                    requests: [],
                    openRequests: 0,
                    isEnd: false,
                };
                return;
            case 'block':
            case 'content':
            case 'end':
                await this.#continueCopy(message, body);
                return;
            default:
            // ping
        }
    }

    /** Remove what was received of a whole copy that is not complete */
    async close(): Promise<void> {
        if (this.#infoTimer) {
            clearInterval(this.#infoTimer);
        }
        await this.#copy?.receiver.close();
        this.#copy = null;
    }

    /**
     * Handle a message that belongs to a whole copy
     *
     * @param message the message
     * @param body binary data that belongs to it
     */
    async #continueCopy(
        message: Extract<MasterMessage, { type: 'block' | 'content' | 'end' }>,
        body: Buffer,
    ): Promise<void> {
        const copy = this.#copy;
        if (!copy) {
            throw new Error(`Unexpected message ${message.type}`);
        }
        if (message.type === 'block') {
            copy.requests.push(...(await copy.receiver.add(message.items)));
        } else if (message.type === 'content') {
            await copy.receiver.addContent(message, message.hasContent ? body : null);
            copy.openRequests--;
        } else {
            copy.isEnd = true;
        }

        while (copy.requests.length && copy.openRequests < MAX_REQUESTS) {
            const { id, name } = copy.requests.shift()!;
            writeFrame(this.#socket, { type: 'get', id, name });
            copy.openRequests++;
        }
        if (copy.isEnd && !copy.openRequests) {
            await copy.receiver.finish(copy.position);
            await this.close();
            this.#log(`This host has a whole copy of the ${this.#channel.name} now`);
            this.#acknowledge();
        }
    }

    /** Tell the master what this host has */
    #acknowledge(): void {
        writeFrame(this.#socket, { type: 'ack', position: this.#channel.log.position });
        this.#options.onProgress?.();
    }

    #log(message: string): void {
        this.#options.logger.info(`${this.#options.logPrefix} ${message}`);
    }
}

/**
 * Gets everything that changes on the master. It connects again and again until it is closed, and goes on where it was
 */
export class ReplicationClient {
    readonly #options: ReplicationClientOptions;
    readonly #abort = new AbortController();
    readonly #sockets = new Map<tls.TLSSocket, PartnerAddress>();
    #running: Promise<unknown> | null = null;

    /**
     * @param options the options
     */
    constructor(options: ReplicationClientOptions) {
        this.#options = options;
    }

    /** Start to copy all channels */
    start(): void {
        const { channels, folders } = this.#options;
        this.#running ??= Promise.all([
            ...CHANNELS.map(name => this.#copy(name, socket => new Session(socket, channels[name], this.#options))),
            ...(folders ? [this.#copy('folders', socket => new FolderSession(socket, folders))] : []),
        ]);
    }

    /** End all connections. Everything received so far is in the databases afterwards */
    async close(): Promise<void> {
        this.#abort.abort();
        this.#sockets.forEach((_, socket) => socket.destroy());
        await this.#running;
    }

    /** The partner can be reached at another address now. End the connections that do not work anymore */
    checkAddresses(): void {
        const { addresses } = this.#options;
        if (addresses.some(({ isReachable }) => isReachable?.())) {
            this.#sockets.forEach(({ isReachable }, socket) => {
                if (isReachable && !isReachable()) {
                    socket.destroy(new Error('The master is not reachable there anymore'));
                }
            });
        }
    }

    /**
     * Copy something until this client is closed
     *
     * @param name what, for the log
     * @param createSession handles a connection
     */
    async #copy(name: string, createSession: SessionFactory): Promise<void> {
        const { logger, logPrefix } = this.#options;
        let lastError = '';
        while (!this.#abort.signal.aborted) {
            for (const address of this.#getAddresses()) {
                const start = Date.now();
                try {
                    await this.#connect(address, createSession);
                } catch (e) {
                    if (this.#abort.signal.aborted) {
                        break;
                    }
                    const message = `Cannot copy the ${name} from ${address.host}: ${e.message}`;
                    // not every attempt while the partner is off
                    logger[message === lastError ? 'debug' : 'info'](`${logPrefix} ${message}`);
                    lastError = message;
                }
                // it worked for some time, so this is still the best address
                if (Date.now() - start > SILENCE_TIMEOUT + CONNECT_TIMEOUT) {
                    lastError = '';
                    break;
                }
            }
            await wait(RECONNECT_INTERVAL, undefined, { signal: this.#abort.signal }).catch(() => {});
        }
    }

    /** Get the addresses to try, only the ones that work if this is known */
    #getAddresses(): PartnerAddress[] {
        const { addresses } = this.#options;
        const reachable = addresses.filter(({ isReachable }) => isReachable?.() ?? true);
        return reachable.length ? reachable : addresses;
    }

    /**
     * Connect to the partner until the connection ends
     *
     * @param address address of the partner
     * @param createSession handles the connection
     */
    async #connect(address: PartnerAddress, createSession: SessionFactory): Promise<void> {
        const socket = tls.connect({
            ...getTlsOptions(),
            host: address.host,
            port: address.port,
            // there are no certificates, only who knows the key can answer
            checkServerIdentity: () => undefined,
            pskCallback: () => ({ psk: this.#options.key, identity: 'iobroker' }),
        });
        this.#sockets.set(socket, address);
        let session: ReturnType<SessionFactory> | null = null;
        try {
            socket.on('error', () => {});
            socket.setNoDelay(true);
            await once(socket, 'secureConnect', { signal: AbortSignal.timeout(CONNECT_TIMEOUT) });

            const keepAlive = new KeepAlive(socket);
            const current = createSession(socket);
            session = current;
            for await (const [message, body] of readFrames<MasterMessage>(socket)) {
                await keepAlive.handle(() => current.handle(message, body));
            }
        } finally {
            socket.destroy();
            this.#sockets.delete(socket);
            await session?.close();
        }
    }
}
