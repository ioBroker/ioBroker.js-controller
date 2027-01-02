import { createHmac, timingSafeEqual } from 'node:crypto';
import dgram from 'node:dgram';
import type { RedundancyPath } from '@/lib/redundancy/config.js';
import type { Heartbeat } from '@/lib/redundancy/election.js';

const SIGNATURE_LENGTH = 32;
/** Pause before the next attempt if the address of this host does not exist, e.g. without a cable, in ms */
const RETRY_INTERVAL = 1_000;

/**
 * Sign a heartbeat, so that nobody else can send it
 *
 * @param heartbeat the heartbeat
 * @param key key both hosts know
 */
export function encodeHeartbeat(heartbeat: Heartbeat, key: Buffer): Buffer {
    const content = Buffer.from(JSON.stringify(heartbeat));
    return Buffer.concat([createHmac('sha256', key).update(content).digest(), content]);
}

/**
 * Check and read a heartbeat
 *
 * @param message the received message
 * @param key key both hosts know
 * @returns the heartbeat, or null if it was not sent by the partner
 */
export function decodeHeartbeat(message: Buffer, key: Buffer): Heartbeat | null {
    const content = message.subarray(SIGNATURE_LENGTH);
    const signature = createHmac('sha256', key).update(content).digest();
    if (message.length <= SIGNATURE_LENGTH || !timingSafeEqual(signature, message.subarray(0, SIGNATURE_LENGTH))) {
        return null;
    }
    return JSON.parse(content.toString());
}

/** A connection for heartbeats */
export interface HeartbeatLink {
    /**
     * Send a message to the partner. If this is not possible, the partner just does not hear this host
     *
     * @param message the message
     */
    send: (message: Buffer) => void;
    /** Do not send and receive anymore */
    close: () => void;
}

/** Sends and receives heartbeats on one path. It opens itself again after every failure */
export class HeartbeatSocket implements HeartbeatLink {
    readonly #path: RedundancyPath;
    readonly #port: number;
    readonly #onMessage: (message: Buffer) => void;
    #socket: dgram.Socket | null = null;
    #isBound = false;
    #timer: NodeJS.Timeout | null = null;
    #isClosed = false;

    /**
     * @param path addresses of both hosts
     * @param port UDP port of both hosts
     * @param onMessage called with every message of the partner
     */
    constructor(path: RedundancyPath, port: number, onMessage: (message: Buffer) => void) {
        this.#path = path;
        this.#port = port;
        this.#onMessage = onMessage;
        this.#open();
    }

    /**
     * Send a message to the partner. If this is not possible, the partner just does not hear this host
     *
     * @param message the message
     */
    send(message: Buffer): void {
        if (this.#isBound) {
            this.#socket!.send(message, this.#port, this.#path.partner, e => e && this.#reopen());
        }
    }

    /** Do not send and receive anymore */
    close(): void {
        this.#isClosed = true;
        this.#timer && clearTimeout(this.#timer);
        this.#closeSocket();
    }

    #open(): void {
        const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
        this.#socket = socket;
        socket.on('error', () => this.#reopen());
        socket.on('message', (message, { address }) => address === this.#path.partner && this.#onMessage(message));
        socket.bind(this.#port, this.#path.address, () => (this.#isBound = this.#socket === socket));
    }

    #reopen(): void {
        this.#closeSocket();
        if (!this.#timer && !this.#isClosed) {
            this.#timer = setTimeout(() => {
                this.#timer = null;
                this.#open();
            }, RETRY_INTERVAL);
        }
    }

    #closeSocket(): void {
        const socket = this.#socket;
        this.#socket = null;
        this.#isBound = false;
        if (socket) {
            socket.removeAllListeners();
            socket.on('error', () => {});
            try {
                socket.close();
            } catch {
                // was not open
            }
        }
    }
}
