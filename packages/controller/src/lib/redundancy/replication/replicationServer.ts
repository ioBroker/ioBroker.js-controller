import { once } from 'node:events';
import type net from 'node:net';
import tls from 'node:tls';
import type { ChangePosition, ChangeRecord } from '@iobroker/db-base';
import type { InternalLogger } from '@iobroker/js-controller-common-db/tools';
import type { Channel } from '@/lib/redundancy/position.js';
import type { ReplicationChannel } from './channels.js';
import {
    KeepAlive,
    PROTOCOL_VERSION,
    readFrames,
    writeFrame,
    type MasterMessage,
    type SlaveMessage,
} from './frames.js';
import { getTlsOptions } from './security.js';

/** Changes of a message at most */
const RECORDS_PER_MESSAGE = 200;
/** How long the writer of an object waits for the slave, in ms */
const COPY_TIMEOUT = 1_000;

/** Options of the {@link ReplicationServer} */
export interface ReplicationServerOptions {
    /** What can be copied */
    channels: Record<Channel, ReplicationChannel>;
    /** Whether this host is the master, or was it and waits until the partner has all changes */
    isSource: () => boolean;
    /** Key both hosts know */
    key: Buffer;
    /** Logger */
    logger: InternalLogger;
    /** Prefix of all log messages */
    logPrefix: string;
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
    /** Number of a change the slave must have before it makes sense to wait for it, null during a whole copy */
    #liveFrom: number | null = 0;
    /** Called as soon as there is something new to send, or the connection ends */
    #wakeUp: (() => void) | null = null;
    /** Those who wait until the slave has a change */
    #waiting: { seq: number; resolve: () => void }[] = [];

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

    /** There is a new change to send, or the connection has ended */
    wakeUp(): void {
        this.#wakeUp?.();
    }

    /** Send everything the slave is missing until the connection ends */
    async run(): Promise<void> {
        while (!this.#socket.destroyed) {
            const records = this.channel.log.since(this.#sent, RECORDS_PER_MESSAGE);
            if (!records) {
                await this.#sendSnapshot();
            } else if (records.length) {
                await this.#sendRecords(records);
                const { epoch, epochId, seq } = records.at(-1)!;
                this.#sent = { epoch, epochId, seq };
            } else {
                await new Promise<void>(resolve => (this.#wakeUp = resolve));
                this.#wakeUp = null;
            }
        }
        this.#release();
    }

    /**
     * Handle a message of the slave
     *
     * @param message the message
     */
    async receive(message: SlaveMessage): Promise<void> {
        if (message.type === 'ack') {
            this.#acknowledged = message.position;
            this.#release(message.position.seq);
            this.wakeUp();
        } else if (message.type === 'get') {
            const content = await this.channel.readContent(message);
            const { id, name } = message;
            await this.#write({ type: 'content', id, name, hasContent: !!content }, content);
        }
    }

    /**
     * Get a promise that resolves as soon as the slave has all changes made so far
     *
     * @returns the promise, or null if there is no need to wait
     */
    waitForCopy(): Promise<void> | null {
        const { epochId, seq } = this.channel.log.position;
        const has = this.#acknowledged;
        if (
            this.#liveFrom === null ||
            !has ||
            has.seq < this.#liveFrom ||
            (has.epochId === epochId && has.seq >= seq)
        ) {
            return null;
        }
        return new Promise(resolve => {
            const timer = setTimeout(() => {
                // do not let every change wait for a slave that is too slow
                this.#liveFrom = this.channel.log.position.seq;
                this.#release();
            }, COPY_TIMEOUT);
            this.#waiting.push({
                seq,
                resolve: () => {
                    clearTimeout(timer);
                    resolve();
                },
            });
        });
    }

    /**
     * Let those go on who wait for the slave
     *
     * @param seq number of the last change the slave has
     */
    #release(seq = Infinity): void {
        while (this.#waiting.length && this.#waiting[0].seq <= seq) {
            this.#waiting.shift()!.resolve();
        }
    }

    async #sendRecords(records: ChangeRecord[]): Promise<void> {
        if (!this.channel.hasContent) {
            await this.#write({ type: 'records', records });
            return;
        }
        for (const record of records) {
            // read as late as possible: a file that was written several times is only sent as it is now
            const content = this.channel.getContent(record);
            await this.#write({ type: 'file', record, hasContent: !!content }, content);
        }
    }

    /** Send everything and wait until the slave has it. The changes made meanwhile are kept in the log */
    async #sendSnapshot(): Promise<void> {
        this.#liveFrom = null;
        const { position } = this.channel.log;
        const start = Date.now();
        this.#options.logger.info(
            `${this.#options.logPrefix} The slave has other data, sending it a whole copy of the ${this.channel.name}`,
        );
        this.#acknowledged = null;
        await this.#write({ type: 'snapshot', position });
        for await (const items of this.channel.createSnapshot()) {
            await this.#write({ type: 'block', items });
            if (this.#socket.destroyed) {
                return;
            }
        }
        await this.#write({ type: 'end' });

        const isCopied = (): boolean =>
            this.#acknowledged?.epochId === position.epochId && this.#acknowledged.seq === position.seq;
        while (!this.#socket.destroyed && !isCopied()) {
            await new Promise<void>(resolve => (this.#wakeUp = resolve));
            this.#wakeUp = null;
        }
        if (isCopied()) {
            this.#sent = position;
            this.#liveFrom = position.seq;
            this.#options.logger.info(
                `${this.#options.logPrefix} The slave has a copy of the ${this.channel.name} after ${Date.now() - start} ms`,
            );
        }
    }

    /**
     * Send a message and wait if the connection is not fast enough
     *
     * @param message the message
     * @param body binary data that belongs to it
     */
    async #write(message: MasterMessage, body?: Buffer | null): Promise<void> {
        if (!this.#socket.destroyed && !writeFrame(this.#socket, message, body ?? undefined)) {
            const abort = new AbortController();
            const { signal } = abort;
            await Promise.race([
                once(this.#socket, 'drain', { signal }),
                once(this.#socket, 'close', { signal }),
            ]).catch(() => {});
            abort.abort();
        }
    }
}

/** Sends everything that changes on the master to the slave. The slave connects once for each channel */
export class ReplicationServer {
    readonly #options: ReplicationServerOptions;
    readonly #servers: tls.Server[] = [];
    readonly #sockets = new Set<net.Socket>();
    readonly #senders = new Map<Channel, Sender>();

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
            socket.on('close', () => this.#sockets.delete(socket));
            socket.on('error', e => this.#debug(`Connection of the slave failed: ${e.message}`));
            this.#serve(socket)
                .catch(e => this.#debug(`Connection of the slave has ended: ${e.message}`))
                .finally(() => socket.destroy());
        });
        server.on('tlsClientError', (e, socket) =>
            this.#options.logger.warn(
                `${this.#options.logPrefix} Refused a connection of ${socket.remoteAddress}, it does not know the key of this pair: ${e.message}`,
            ),
        );
        server.listen(port, host);
        await once(server, 'listening');
        this.#servers.push(server);
        return (server.address() as net.AddressInfo).port;
    }

    /**
     * Get a promise that resolves as soon as the slave has all changes made so far, or if this takes too long
     *
     * @param channel name of the channel
     * @returns the promise, or null if there is no need to wait
     */
    waitForCopy(channel: Channel): Promise<void> | null {
        return this.#senders.get(channel)?.waitForCopy() ?? null;
    }

    /** End all connections. A slave connects again */
    disconnect(): void {
        this.#sockets.forEach(socket => socket.destroy());
    }

    /** End all connections and do not accept new ones */
    async close(): Promise<void> {
        this.disconnect();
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

        let sender: Sender | null = null;
        let isRefused = false;
        for await (const [message] of readFrames<SlaveMessage>(socket)) {
            if (sender) {
                const current = sender;
                await keepAlive.handle(() => current.receive(message));
                continue;
            }
            if (isRefused) {
                continue;
            }
            if (message.type !== 'hello') {
                throw new Error(`Unexpected message ${message.type}`);
            }
            const channel = this.#options.channels[message.channel];
            const reason = !this.#options.isSource()
                ? 'This host is not the master'
                : message.version !== PROTOCOL_VERSION || !channel
                  ? 'The other host has another version of js-controller'
                  : null;
            if (reason) {
                // the slave ends the connection as soon as it has read this
                writeFrame(socket, { type: 'refused', reason });
                isRefused = true;
                continue;
            }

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
