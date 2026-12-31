import type { ChildProcess } from 'node:child_process';
import type { Socket } from 'node:net';
import {
    REDUNDANCY_PARTNER_ANSWER,
    REDUNDANCY_PARTNER_READY,
    REDUNDANCY_PARTNER_REQUEST,
    REDUNDANCY_RECORDS_MESSAGE,
    type RecordsProgress,
} from '@iobroker/js-controller-common-db/constants';
import { PROTOCOL_VERSION, writeFrame, type MasterMessage, type SlaveMessage } from './frames.js';

/** Message between the controller and the process of an instance */
interface InstanceMessage {
    /** One of the constants above */
    type?: string;
    /** Number of the request */
    id?: number;
    /** The request or the answer */
    data?: string;
    /** Why there is no answer */
    error?: string;
    /** How far the instance is */
    progress?: RecordsProgress;
}

/** An instance that wants to talk to the same one on the other host */
interface LinkedInstance {
    /** Its process */
    process: ChildProcess;
    /** It answers the other host */
    isReady: boolean;
    /** What it says about its values */
    progress: RecordsProgress | null;
}

/** Whoever waits for an answer */
type OnAnswer = (data: string | null, error?: string) => void;

/**
 * Connects each instance with the same one on the other host. Both hosts can ask, and the instances have to run on both,
 * so with the mode `warm` or `hot`. The controller does not know what they talk about
 */
export class InstanceLink {
    readonly #instances = new Map<string, LinkedInstance>();
    readonly #known = new WeakSet<ChildProcess>();
    #socket: Socket | null = null;
    #lastId = 0;
    /** Requests of the instances of this host, by the number for the other host */
    readonly #sent = new Map<number, OnAnswer>();
    /** Requests of the other host, by the number for the instance */
    readonly #received = new Map<number, { instance: string; onAnswer: OnAnswer }>();

    /** What the instances say about their values, per ID */
    get progress(): Record<string, RecordsProgress> {
        return Object.fromEntries(
            [...this.#instances].flatMap(([id, { progress }]) => (progress ? [[id, progress]] : [])),
        );
    }

    /**
     * Listen to the process of an instance. It has to be called for every process, most of them never say anything
     *
     * @param instance ID of the instance
     * @param process its process
     */
    attach(instance: string, process: ChildProcess): void {
        if (this.#known.has(process)) {
            return;
        }
        this.#known.add(process);
        process.on('message', message => this.#handleInstance(instance, process, (message ?? {}) as InstanceMessage));
        process.once('exit', () => {
            if (this.#instances.get(instance)?.process === process) {
                this.#instances.delete(instance);
                for (const [id, request] of this.#received) {
                    if (request.instance === instance) {
                        this.#received.delete(id);
                        request.onAnswer(null, 'The instance has ended');
                    }
                }
            }
        });
    }

    /**
     * Use a connection to the other host
     *
     * @param socket the connection
     */
    connect(socket: Socket): void {
        this.#socket = socket;
        socket.once('close', () => this.disconnect(socket));
    }

    /**
     * Do not use a connection anymore
     *
     * @param socket the connection
     */
    disconnect(socket: Socket): void {
        if (this.#socket === socket) {
            this.#socket = null;
            for (const onAnswer of this.#sent.values()) {
                onAnswer(null, 'The connection to the other host was interrupted');
            }
            this.#sent.clear();
        }
    }

    /**
     * Handle a message of the other host
     *
     * @param message the message
     * @param body what the instances say
     */
    handle(message: SlaveMessage | MasterMessage, body: Buffer): void {
        if (message.type === 'instanceAnswer') {
            const { id, error } = message;
            const onAnswer = this.#sent.get(id);
            this.#sent.delete(id);
            onAnswer?.(error === undefined ? body.toString() : null, error);
        } else if (message.type === 'instanceRequest') {
            const { id, instance } = message;
            const socket = this.#socket;
            const onAnswer: OnAnswer = (data, error) => {
                if (socket && !socket.destroyed) {
                    writeFrame(
                        socket,
                        { type: 'instanceAnswer', id, ...(error !== undefined && { error }) },
                        Buffer.from(data ?? ''),
                    );
                }
            };
            const linked = this.#instances.get(instance);
            if (!linked?.isReady || !linked.process.connected) {
                onAnswer(null, 'The instance does not run there');
                return;
            }
            const number = ++this.#lastId;
            this.#received.set(number, { instance, onAnswer });
            linked.process.send({ type: REDUNDANCY_PARTNER_REQUEST, id: number, data: body.toString() }, () => {
                // if it has just ended, `exit` answers
            });
        }
    }

    /**
     * Handle a message of an instance
     *
     * @param instance ID of the instance
     * @param process its process
     * @param message the message
     */
    #handleInstance(instance: string, process: ChildProcess, message: InstanceMessage): void {
        const { type, id = 0, data = '', error, progress } = message;
        // the last messages of a process can come after its end
        const isRunning = process.exitCode === null && process.signalCode === null;
        if (type === REDUNDANCY_PARTNER_READY || type === REDUNDANCY_RECORDS_MESSAGE) {
            if (isRunning) {
                const known = this.#instances.get(instance);
                const linked = known?.process === process ? known : { process, isReady: false, progress: null };
                linked.isReady ||= type === REDUNDANCY_PARTNER_READY;
                linked.progress = progress ?? linked.progress;
                this.#instances.set(instance, linked);
            }
        } else if (type === REDUNDANCY_PARTNER_ANSWER) {
            const request = this.#received.get(id);
            if (request?.instance === instance) {
                this.#received.delete(id);
                request.onAnswer(error === undefined ? data : null, error);
            }
        } else if (type === REDUNDANCY_PARTNER_REQUEST) {
            const onAnswer: OnAnswer = (answer, reason) => {
                const content = reason === undefined ? { data: answer } : { error: reason };
                if (process.connected) {
                    process.send({ type: REDUNDANCY_PARTNER_ANSWER, id, ...content }, () => {
                        // it has just ended
                    });
                }
            };
            if (!this.#socket) {
                onAnswer(null, 'The other host is not connected');
                return;
            }
            const number = ++this.#lastId;
            this.#sent.set(number, onAnswer);
            writeFrame(this.#socket, { type: 'instanceRequest', id: number, instance }, Buffer.from(data));
        }
    }
}

/** What happens on the slave during one connection for the instances */
export class InstanceSession {
    readonly #socket: Socket;
    readonly #link: InstanceLink;

    /**
     * @param socket the connection
     * @param link connects the instances of this host
     */
    constructor(socket: Socket, link: InstanceLink) {
        this.#socket = socket;
        this.#link = link;
        writeFrame(socket, { type: 'helloInstances', version: PROTOCOL_VERSION });
        link.connect(socket);
    }

    /**
     * Handle a message of the master
     *
     * @param message the message
     * @param body binary data that belongs to it
     */
    handle(message: MasterMessage, body: Buffer): Promise<void> {
        if (message.type === 'refused') {
            throw new Error(message.reason);
        }
        this.#link.handle(message, body);
        return Promise.resolve();
    }

    /** The connection has ended */
    close(): Promise<void> {
        this.#link.disconnect(this.#socket);
        return Promise.resolve();
    }
}
