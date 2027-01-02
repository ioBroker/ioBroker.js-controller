import { once } from 'node:events';
import type net from 'node:net';
import tls from 'node:tls';
import type { ChangePosition, ChangeRecord } from '@iobroker/db-base';
import type { InternalLogger } from '@iobroker/js-controller-common-db/tools';
import type { PackageSource } from '@/lib/redundancy/packages/packageReader.js';
import { PackageSender } from '@/lib/redundancy/packages/packageSender.js';
import { isConflict, type Channel } from '@/lib/redundancy/position.js';
import type { PairAction, SlaveProgress } from '@/lib/redundancy/progress.js';
import type { BackupSource } from './backupFiles.js';
import type { ReplicationChannel } from './channels.js';
import { FolderSender, type FolderSource } from './folderSender.js';
import {
    KeepAlive,
    PROTOCOL_VERSION,
    readFrames,
    writeAndWait,
    writeFrame,
    type DatabaseName,
    type SlaveInfo,
    type SlaveMessage,
} from './frames.js';
import type { InstanceLink } from './instanceLink.js';
import { RedisPipe } from './redisLink.js';
import { getTlsOptions } from './security.js';

/** Changes of a message at most */
const RECORDS_PER_MESSAGE = 200;
/** Milliseconds between two checks whether the writer of an object still has to wait for the slave */
const COPY_CHECK_INTERVAL = 100;

/** A Redis server of this host that the slave copies */
export interface RedisSource {
    /** Connect to the server */
    connect: () => net.Socket;
    /** Whether it still has the data of the master. It has lost it if it was restarted without storing it */
    isIntact: () => Promise<boolean>;
    /**
     * Whether the slave has changes this server does not know
     *
     * @param position position of the slave
     */
    isConflict: (position: ChangePosition) => boolean;
}

/** Options of the {@link ReplicationServer} */
export interface ReplicationServerOptions {
    /** What can be copied. A database that copies itself is missing */
    channels: Partial<Record<Channel, ReplicationChannel>>;
    /** The directories of the instances */
    folders?: FolderSource;
    /** The backups. They are copied together with `folders` */
    backups?: BackupSource;
    /** The installed adapters */
    packages?: PackageSource;
    /** Connects the instances that run on both hosts */
    instances?: InstanceLink;
    /** The Redis servers of this host */
    redis?: Partial<Record<DatabaseName, RedisSource>>;
    /** Called if data of the slave is replaced that has changes this host does not know */
    onConflict?: (name: Channel) => void;
    /** Called after the slave has got a whole copy, with the time it took in ms */
    onCopied?: (name: Channel, time: number) => void;
    /** Whether this host is the master, or was it and waits until the partner has all changes */
    isSource: () => boolean;
    /**
     * Whether the slave could become the master right now. As long as it can, nothing is confirmed that it does not
     * have: it would be lost
     */
    canSlaveTakeOver: () => boolean;
    /** Key both hosts know */
    key: Buffer;
    /** Logger */
    logger: InternalLogger;
    /** Prefix of all log messages */
    logPrefix: string;
}

/** How the changes of a channel get to the slave */
export interface ChannelInfo {
    /** Number of changes the slave does not have yet, null if it needs a whole copy */
    behind: number | null;
    /** Whether it is getting a whole copy */
    isCopying: boolean;
    /** When the last change was sent, null if there was none during this connection */
    sentAt: number | null;
}

/** Handles the messages of a connection */
interface MessageReceiver {
    /**
     * Handle a message of the slave
     *
     * @param message the message
     * @param body binary data that belongs to it
     */
    receive: (message: SlaveMessage, body: Buffer) => Promise<void>;
}

/** A connection of the slave for one channel */
class Sender {
    readonly channel: ReplicationChannel;
    readonly #socket: net.Socket;
    readonly #options: ReplicationServerOptions;
    /** Everything up to this position was sent */
    #sent: ChangePosition;
    /** What the slave has confirmed */
    #acknowledged: ChangePosition | null = null;
    /** When the last change was sent, null if there was none */
    #sentAt: number | null = null;
    #isCopying = false;
    /** Called as soon as there is something new to send, or the connection ends */
    #wakeUp: (() => void) | null = null;

    /**
     * @param socket the connection
     * @param channel the channel
     * @param position position of the slave
     * @param options options of the server
     */
    constructor(
        socket: net.Socket,
        channel: ReplicationChannel,
        position: ChangePosition,
        options: ReplicationServerOptions,
    ) {
        this.channel = channel;
        this.#socket = socket;
        this.#options = options;
        this.#sent = position;
    }

    /** What the slave has confirmed */
    get acknowledged(): ChangePosition | null {
        return this.#acknowledged;
    }

    /** When the last change was sent, null if there was none during this connection */
    get sentAt(): number | null {
        return this.#sentAt;
    }

    /** Whether the slave is getting a whole copy */
    get isCopying(): boolean {
        return this.#isCopying;
    }

    /** There is a new change to send, or the connection has ended */
    wakeUp(): void {
        this.#wakeUp?.();
    }

    /** Send everything the slave is missing until the connection ends */
    async run(): Promise<void> {
        while (!this.#socket.destroyed) {
            const records = this.channel.log.since(this.#sent, RECORDS_PER_MESSAGE);
            if (!records) {
                this.#isCopying = true;
                await this.#sendSnapshot();
                this.#isCopying = false;
                this.#sentAt = Date.now();
            } else if (records.length) {
                await this.#sendRecords(records);
                this.#sentAt = Date.now();
                const { epoch, epochId, seq } = records.at(-1)!;
                this.#sent = { epoch, epochId, seq };
            } else {
                await new Promise<void>(resolve => (this.#wakeUp = resolve));
                this.#wakeUp = null;
            }
        }
    }

    /**
     * Handle a message of the slave
     *
     * @param message the message
     */
    async receive(message: SlaveMessage): Promise<void> {
        if (message.type === 'ack') {
            this.#acknowledged = message.position;
            this.wakeUp();
        } else if (message.type === 'get') {
            const content = await this.channel.readContent(message);
            const { id, name } = message;
            await writeAndWait(this.#socket, { type: 'content', id, name, hasContent: !!content }, content);
        }
    }

    async #sendRecords(records: ChangeRecord[]): Promise<void> {
        if (!this.channel.hasContent) {
            await writeAndWait(this.#socket, { type: 'records', records });
            return;
        }
        for (const record of records) {
            // read as late as possible: a file that was written several times is only sent as it is now
            const content = this.channel.getContent(record);
            await writeAndWait(this.#socket, { type: 'file', record, hasContent: !!content }, content);
        }
    }

    /** Send everything and wait until the slave has it. The changes made meanwhile are kept in the log */
    async #sendSnapshot(): Promise<void> {
        const { name } = this.channel;
        const { position, history } = this.channel.log;
        const start = performance.now();
        this.#options.logger.info(
            `${this.#options.logPrefix} The slave has other data, sending it a whole copy of the ${name}`,
        );
        const isLost = isConflict(name, this.#sent, position, history);
        if (isLost) {
            this.#options.onConflict?.(name);
        }
        this.#acknowledged = null;
        await writeAndWait(this.#socket, { type: 'snapshot', position, history, isConflict: isLost });
        for await (const items of this.channel.createSnapshot()) {
            await writeAndWait(this.#socket, { type: 'block', items });
            if (this.#socket.destroyed) {
                return;
            }
        }
        await writeAndWait(this.#socket, { type: 'end' });

        const isCopied = (): boolean =>
            this.#acknowledged?.epochId === position.epochId && this.#acknowledged.seq === position.seq;
        while (!this.#socket.destroyed && !isCopied()) {
            await new Promise<void>(resolve => (this.#wakeUp = resolve));
            this.#wakeUp = null;
        }
        if (isCopied()) {
            this.#sent = position;
            const time = Math.round(performance.now() - start);
            this.#options.logger.info(
                `${this.#options.logPrefix} The slave has a copy of the ${this.channel.name} after ${time} ms`,
            );
            this.#options.onCopied?.(this.channel.name, time);
        }
    }
}

/** Sends everything that changes on the master to the slave. The slave connects once for each channel */
export class ReplicationServer {
    readonly #options: ReplicationServerOptions;
    readonly #servers: tls.Server[] = [];
    readonly #sockets = new Set<net.Socket>();
    readonly #senders = new Map<Channel, Sender>();
    /** Those who wait until the slave has a change */
    #waiting: { name: Channel; seq: number; resolve: () => void; reject: (e: Error) => void }[] = [];
    #timer: NodeJS.Timeout | null = null;
    #slaveInfo: SlaveInfo | null = null;
    #folderSender: FolderSender | null = null;
    #packageSender: PackageSender | null = null;
    #progress: SlaveProgress | null = null;
    /** Bytes sent on connections that have ended */
    #formerBytes = 0;

    /**
     * @param options the options
     */
    constructor(options: ReplicationServerOptions) {
        this.#options = options;
        for (const channel of Object.values(options.channels)) {
            channel.log.onAppend = () => this.#senders.get(channel.name)?.wakeUp();
        }
    }

    /** What the slave has, per channel. Without a connection it is missing */
    get acknowledged(): Partial<Record<Channel, ChangePosition>> {
        return Object.fromEntries(
            [...this.#senders].flatMap(([name, { acknowledged }]) => (acknowledged ? [[name, acknowledged]] : [])),
        );
    }

    /** What the slave says about itself, null if it is not connected */
    get slaveInfo(): SlaveInfo | null {
        return this.#slaveInfo;
    }

    /** What the slave does right now, null if it is not connected or does not say it */
    get progress(): SlaveProgress | null {
        return this.#progress;
    }

    /** Bytes sent to the slave so far */
    get bytesSent(): number {
        return [...this.#sockets].reduce((sum, { bytesWritten }) => sum + bytesWritten, this.#formerBytes);
    }

    /** When the directories of the instances were the same the last time, null if they were not yet */
    get foldersCopiedAt(): number | null {
        return this.#folderSender?.copiedAt ?? null;
    }

    /** How the changes get to the slave, per channel. Without a connection it is missing */
    get channels(): Partial<Record<Channel, ChannelInfo>> {
        return Object.fromEntries(
            [...this.#senders].map(([name, sender]): [Channel, ChannelInfo] => {
                const { epochId, seq } = this.#options.channels[name]!.log.position;
                const { acknowledged, isCopying, sentAt } = sender;
                const isKnown = !isCopying && acknowledged?.epochId === epochId;
                return [name, { behind: isKnown ? seq - acknowledged.seq : null, isCopying, sentAt }];
            }),
        );
    }

    /** Number of changes the slave does not have yet, null if it is not connected or needs a whole copy */
    get behind(): number | null {
        let sum = 0;
        for (const { name, log } of Object.values(this.#options.channels)) {
            const acknowledged = this.#senders.get(name)?.acknowledged;
            if (acknowledged?.epochId !== log.position.epochId) {
                return null;
            }
            sum += log.position.seq - acknowledged.seq;
        }
        return sum;
    }

    /** Let the slave copy the directories of the instances now, and wait until it has them or is not connected anymore */
    async syncFolders(): Promise<void> {
        await this.#folderSender?.sync();
    }

    /**
     * Let the slave restart its system or update js-controller
     *
     * @param action what to do
     * @throws {Error} if it does not do it
     */
    async restartSlave(action: PairAction): Promise<void> {
        if (!this.#folderSender) {
            throw new Error('It is not connected');
        }
        await this.#folderSender.restart(action);
    }

    /**
     * Let the slave copy the adapters that were just installed, and wait until it has them
     *
     * @returns null if it has everything, else the reason
     */
    async syncPackages(): Promise<string | null> {
        return this.#packageSender ? this.#packageSender.sync() : 'it is not connected';
    }

    /**
     * Wait for connections of the slave
     *
     * @param port the port
     * @param host address of this host
     * @returns the port
     */
    async listen(port: number, host?: string): Promise<number> {
        const server = tls.createServer({ ...getTlsOptions(), pskCallback: () => this.#options.key }, socket => {
            this.#sockets.add(socket);
            socket.on('close', () => {
                this.#sockets.delete(socket);
                this.#formerBytes += socket.bytesWritten;
            });
            socket.on('error', e => this.#debug(`Connection of the slave failed: ${e.message}`));
            this.#serve(socket)
                .catch(e => this.#debug(`Connection of the slave has ended: ${e.message}`))
                .finally(() => socket.destroy());
        });
        server.on('tlsClientError', (e: NodeJS.ErrnoException, socket) => {
            if (e.code === 'ECONNRESET') {
                // e.g. the CLI of the other host only wants to know whether this one is running
                this.#debug(`A connection has ended before it was established: ${e.message}`);
                return;
            }
            this.#options.logger.warn(
                `${this.#options.logPrefix} Refused a connection of ${socket.remoteAddress}, it does not know the key of this pair: ${e.message}`,
            );
        });
        server.listen(port, host);
        await once(server, 'listening');
        this.#servers.push(server);
        return (server.address() as net.AddressInfo).port;
    }

    /**
     * Get a promise that resolves as soon as the slave has all changes made so far or cannot become the master anymore.
     * It is rejected if this host stops being the master before
     *
     * @param name name of the channel
     * @returns the promise, or null if there is no need to wait
     */
    waitForCopy(name: Channel): Promise<void> | null {
        const { seq } = this.#options.channels[name]!.log.position;
        if (!this.#options.canSlaveTakeOver() || this.#hasCopy(name, seq)) {
            return null;
        }
        return new Promise((resolve, reject) => {
            this.#waiting.push({ name, seq, resolve, reject });
            this.#timer ??= setInterval(() => this.#checkWaiting(), COPY_CHECK_INTERVAL);
        });
    }

    /**
     * Whether the slave has a change
     *
     * @param name name of the channel
     * @param seq number of the change
     */
    #hasCopy(name: Channel, seq: number): boolean {
        const acknowledged = this.#senders.get(name)?.acknowledged;
        return acknowledged?.epochId === this.#options.channels[name]!.log.position.epochId && acknowledged.seq >= seq;
    }

    /** Answer everyone who does not have to wait anymore */
    #checkWaiting(): void {
        const isLost = !this.#options.isSource();
        const isAlone = !this.#options.canSlaveTakeOver();
        this.#waiting = this.#waiting.filter(({ name, seq, resolve, reject }) => {
            if (isLost) {
                reject(new Error('This host is not the master anymore'));
            } else if (isAlone || this.#hasCopy(name, seq)) {
                resolve();
            } else {
                return true;
            }
            return false;
        });
        if (!this.#waiting.length && this.#timer) {
            clearInterval(this.#timer);
            this.#timer = null;
        }
    }

    /** End all connections. A slave connects again */
    disconnect(): void {
        this.#sockets.forEach(socket => socket.destroy());
    }

    /** End all connections and do not accept new ones */
    async close(): Promise<void> {
        this.disconnect();
        this.#checkWaiting();
        await Promise.all(this.#servers.map(server => new Promise(resolve => server.close(resolve))));
    }

    /**
     * Handle a connection until it ends
     *
     * @param socket the connection
     */
    async #serve(socket: tls.TLSSocket): Promise<void> {
        socket.setNoDelay(true);
        const keepAlive = new KeepAlive(socket);

        let sender: MessageReceiver | null = null;
        let isRefused = false;
        for await (const [message, body] of readFrames<SlaveMessage>(socket)) {
            if (message.type === 'info') {
                if (sender) {
                    this.#slaveInfo = message.info;
                }
                continue;
            }
            if (message.type === 'progress') {
                if (sender) {
                    this.#progress = message.progress;
                }
                continue;
            }
            if (sender) {
                const current = sender;
                await keepAlive.handle(() => current.receive(message, body));
                if (message.type === 'ack' && this.#waiting.length) {
                    this.#checkWaiting();
                }
                continue;
            }
            if (isRefused) {
                continue;
            }
            if (
                message.type !== 'hello' &&
                message.type !== 'helloFolders' &&
                message.type !== 'helloPackages' &&
                message.type !== 'helloInstances' &&
                message.type !== 'helloRedis'
            ) {
                throw new Error(`Unexpected message ${message.type}`);
            }
            const { channels, folders, packages, instances, redis, isSource } = this.#options;
            const optional = { helloFolders: folders, helloPackages: packages, helloInstances: instances };
            const isKnown =
                message.type === 'hello'
                    ? !!channels[message.channel]
                    : message.type === 'helloRedis'
                      ? !!redis?.[message.database]
                      : !!optional[message.type];
            const reason = !isSource()
                ? 'This host is not the master'
                : message.version !== PROTOCOL_VERSION || !isKnown
                  ? 'The other host has another version of js-controller or other databases'
                  : null;
            if (reason) {
                // the slave ends the connection as soon as it has read this
                writeFrame(socket, { type: 'refused', reason });
                isRefused = true;
                continue;
            }

            if (message.type === 'helloFolders') {
                const folderSender = new FolderSender(socket, folders!, this.#options.backups);
                sender = folderSender;
                this.#folderSender = folderSender;
                socket.on('close', () => {
                    if (this.#folderSender === folderSender) {
                        this.#folderSender = null;
                        this.#slaveInfo = null;
                        this.#progress = null;
                    }
                    folderSender.close();
                });
                folderSender.run().catch(e => socket.destroy(e));
                folderSender.runBackups().catch(e => socket.destroy(e));
                continue;
            }

            if (message.type === 'helloPackages') {
                const packageSender = new PackageSender({ socket, source: packages! });
                sender = packageSender;
                this.#packageSender = packageSender;
                socket.on('close', () => {
                    if (this.#packageSender === packageSender) {
                        this.#packageSender = null;
                    }
                    packageSender.close();
                });
                packageSender.run().catch(e => socket.destroy(e));
                continue;
            }

            if (message.type === 'helloInstances') {
                const link = instances!;
                link.connect(socket);
                sender = { receive: (request, content) => Promise.resolve(link.handle(request, content)) };
                continue;
            }

            if (message.type === 'helloRedis') {
                const source = redis![message.database]!;
                // First the connection: if the server is restarted later, it ends. So the slave cannot get an empty one
                const connection = source.connect();
                connection.on('error', () => {});
                const isIntact = await once(connection, 'connect')
                    .then(() => source.isIntact())
                    .catch(() => false);
                if (!isIntact || connection.destroyed || !isSource()) {
                    connection.destroy();
                    writeFrame(socket, { type: 'refused', reason: 'Redis of the master does not have its data' });
                    isRefused = true;
                    continue;
                }
                const isLost = source.isConflict(message.position);
                if (isLost) {
                    this.#options.onConflict?.(message.database);
                }
                writeFrame(socket, { type: 'redisReady', isConflict: isLost });
                sender = new RedisPipe(socket, connection);
                continue;
            }

            const channel = channels[message.channel]!;
            const current: Sender = new Sender(socket, channel, message.position, this.#options);
            sender = current;
            this.#senders.set(channel.name, current);
            socket.on('close', () => {
                if (this.#senders.get(channel.name) === current) {
                    this.#senders.delete(channel.name);
                }
                current.wakeUp();
            });
            current.run().catch(e => socket.destroy(e));
        }
    }

    #debug(message: string): void {
        this.#options.logger.debug(`${this.#options.logPrefix} ${message}`);
    }
}
