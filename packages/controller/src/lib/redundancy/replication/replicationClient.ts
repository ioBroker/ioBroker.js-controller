import { setTimeout as wait } from 'node:timers/promises';
import type tls from 'node:tls';
import type { ChangePosition, EpochEnd } from '@iobroker/db-base';
import type { InternalLogger } from '@iobroker/js-controller-common-db/tools';
import type { PackageReceiver } from '@/lib/redundancy/packages/packageReceiver.js';
import { PackageSession } from '@/lib/redundancy/packages/packageSession.js';
import type { Channel } from '@/lib/redundancy/position.js';
import type { CopyProgress, SlaveProgress } from '@/lib/redundancy/progress.js';
import type { ContentRequest, ReplicationChannel, SnapshotReceiver } from './channels.js';
import type { BackupReceiver } from './backupFiles.js';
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
import { InstanceSession, type InstanceLink } from './instanceLink.js';
import { CONNECT_TIMEOUT, connectToPartner, type PartnerAddress } from './partner.js';

/** Pause before the next attempt to connect, in ms */
const RECONNECT_INTERVAL = 500;
/** Contents of files that are requested at the same time */
const MAX_REQUESTS = 8;

/** Options of the {@link ReplicationClient} */
export interface ReplicationClientOptions {
    /** What is copied. A database that copies itself is missing */
    channels: Partial<Record<Channel, ReplicationChannel>>;
    /** Writes the directories of the instances */
    folders?: FolderReceiver;
    /** Writes the backups. They are copied together with `folders` */
    backups?: BackupReceiver;
    /** Writes the installed adapters */
    packages?: PackageReceiver;
    /** Connects the instances that run on both hosts */
    instances?: InstanceLink;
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
    /** Called before data is replaced that has changes the master does not know */
    onConflict?: (channel: Channel) => void;
    /** Get what the master shows about this host. It is sent together with `folders` */
    getInfo?: () => Promise<SlaveInfo>;
    /** Get what this host does right now. It is sent together with `folders` */
    getProgress?: () => SlaveProgress;
    /** Restart the system of this host, because the master says it */
    restartSystem?: () => Promise<void>;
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
    /** The whole copy that is just being received */
    #copy: {
        receiver: SnapshotReceiver;
        position: ChangePosition;
        history: EpochEnd[];
        /** Contents to request */
        requests: ContentRequest[];
        /** Number of requested contents that are not here yet */
        openRequests: number;
        /** Number of entries, or of files whose content was requested */
        total: number;
        /** What was requested the last time */
        current?: string;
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
                if (message.isConflict) {
                    this.#options.onConflict?.(name);
                }
                this.#copy = {
                    receiver: this.#channel.receiveSnapshot(message.isConflict),
                    position: message.position,
                    history: message.history,
                    requests: [],
                    openRequests: 0,
                    total: 0,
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

    /** How far the whole copy is, null if there is none */
    get progress(): CopyProgress | null {
        if (!this.#copy) {
            return null;
        }
        const { requests, openRequests, total, isEnd, current } = this.#copy;
        return {
            done: total - requests.length - openRequests,
            total: isEnd ? total : null,
            unit: this.#channel.hasContent ? 'files' : 'entries',
            ...(current && { current }),
        };
    }

    /** Remove what was received of a whole copy that is not complete */
    async close(): Promise<void> {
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
            const requests = await copy.receiver.add(message.items);
            copy.requests.push(...requests);
            copy.total += this.#channel.hasContent ? requests.length : message.items.length;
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
            copy.current = `${id}/${name}`;
        }
        if (copy.isEnd && !copy.openRequests) {
            await copy.receiver.finish(copy.position, copy.history);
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
    /** What is handled right now, per channel */
    readonly #sessions = new Map<Channel, Session>();
    #running: Promise<unknown> | null = null;

    /**
     * @param options the options
     */
    constructor(options: ReplicationClientOptions) {
        this.#options = options;
    }

    /** The whole copies that are being received */
    get copies(): Partial<Record<Channel, CopyProgress>> {
        return Object.fromEntries(
            [...this.#sessions].flatMap(([name, { progress }]) => (progress ? [[name, progress]] : [])),
        );
    }

    /** Start to copy all channels */
    start(): void {
        const { channels, folders, backups, packages, instances, getInfo, getProgress, restartSystem } = this.#options;
        this.#running ??= Promise.all([
            ...Object.values(channels).map(channel =>
                this.#copy(channel.name, socket => {
                    const session = new Session(socket, channel, this.#options);
                    this.#sessions.set(channel.name, session);
                    return session;
                }),
            ),
            ...(folders
                ? [
                      this.#copy(
                          'folders',
                          socket =>
                              new FolderSession(socket, { folders, backups, getInfo, getProgress, restartSystem }),
                      ),
                  ]
                : []),
            ...(packages ? [this.#copy('packages', socket => new PackageSession(socket, packages))] : []),
            ...(instances ? [this.#copy('values', socket => new InstanceSession(socket, instances))] : []),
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
                const start = performance.now();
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
                if (performance.now() - start > SILENCE_TIMEOUT + CONNECT_TIMEOUT) {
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
        let session: ReturnType<SessionFactory> | null = null;
        let socket: tls.TLSSocket | null = null;
        try {
            // known from the beginning, so `close` can end the attempt
            socket = await connectToPartner(address, this.#options.key, created => this.#sockets.set(created, address));
            const keepAlive = new KeepAlive(socket);
            const current = createSession(socket);
            session = current;
            for await (const [message, body] of readFrames<MasterMessage>(socket)) {
                await keepAlive.handle(() => current.handle(message, body));
            }
        } finally {
            socket?.destroy();
            for (const [created] of this.#sockets) {
                created.destroyed && this.#sockets.delete(created);
            }
            await session?.close();
        }
    }
}
