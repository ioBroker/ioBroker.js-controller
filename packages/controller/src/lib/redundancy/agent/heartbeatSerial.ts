import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';
import { promisify } from 'node:util';
import type { RedundancySerial } from '@/lib/redundancy/config.js';
import type { HeartbeatLink } from './heartbeatSocket.js';

/** Pause before the next attempt if the port cannot be used, e.g. as the USB adapter is not plugged in, in ms */
const RETRY_INTERVAL = 1_000;
/** Milliseconds between two looks for new data. The buffer of the system is large enough for more than 300 ms */
const READ_INTERVAL = 25;
/** More bytes than this without the end of a message are noise */
const MAX_MESSAGE_LENGTH = 8_192;

/** Serial Line Internet Protocol (RFC 1055): a byte that ends a message, and how this byte is written inside of one */
const END = 0xc0;
const ESCAPE = 0xdb;
const ESCAPED_END = 0xdc;
const ESCAPED_ESCAPE = 0xdd;

/**
 * Pack a message for a serial line
 *
 * @param message the message
 */
export function encodeFrame(message: Buffer): Buffer {
    // the one at the start ends the noise before it
    const bytes = [END];
    for (const byte of message) {
        if (byte === END) {
            bytes.push(ESCAPE, ESCAPED_END);
        } else if (byte === ESCAPE) {
            bytes.push(ESCAPE, ESCAPED_ESCAPE);
        } else {
            bytes.push(byte);
        }
    }
    bytes.push(END);
    return Buffer.from(bytes);
}

/** Finds the messages in what arrives on a serial line. Whoever gets them has to check whether they are complete */
export class FrameReader {
    readonly #onMessage: (message: Buffer) => void;
    #bytes: number[] = [];
    #isEscaped = false;

    /** @param onMessage called with every message */
    constructor(onMessage: (message: Buffer) => void) {
        this.#onMessage = onMessage;
    }

    /**
     * Handle what has arrived
     *
     * @param data the bytes, they can start and end anywhere
     */
    push(data: Uint8Array): void {
        for (const byte of data) {
            if (byte === END) {
                const message = Buffer.from(this.#bytes);
                this.#bytes = [];
                this.#isEscaped = false;
                if (message.length) {
                    this.#onMessage(message);
                }
            } else if (byte === ESCAPE) {
                this.#isEscaped = true;
            } else if (this.#bytes.length >= MAX_MESSAGE_LENGTH) {
                this.#bytes = [];
            } else {
                const isEnd = this.#isEscaped && byte === ESCAPED_END;
                const isEscape = this.#isEscaped && byte === ESCAPED_ESCAPE;
                this.#bytes.push(isEnd ? END : isEscape ? ESCAPE : byte);
                this.#isEscaped = false;
            }
        }
    }
}

/**
 * Sends and receives heartbeats on a serial line, e.g. three wires between two Raspberry Pi. It opens itself again after
 * every failure.
 *
 * Neither a native module nor a stream of Node.js is used: writing to a terminal can block the whole process, and then
 * this host would lose its role because of a loose cable.
 */
export class HeartbeatSerial implements HeartbeatLink {
    readonly #serial: RedundancySerial;
    readonly #onMessage: (message: Buffer) => void;
    readonly #onError: (error: string | null) => void;
    #file: FileHandle | null = null;
    #isWriting = false;
    #timer: NodeJS.Timeout | null = null;
    #isClosed = false;

    /**
     * @param serial the port
     * @param onMessage called with every message, also with damaged ones
     * @param onError called if the port cannot be used, and with null if it can be used again
     */
    constructor(
        serial: RedundancySerial,
        onMessage: (message: Buffer) => void,
        onError: (error: string | null) => void = () => {},
    ) {
        this.#serial = serial;
        this.#onMessage = onMessage;
        this.#onError = onError;
        void this.#run();
    }

    /**
     * Send a message to the partner. If this is not possible, the partner just does not hear this host
     *
     * @param message the message
     */
    send(message: Buffer): void {
        // a message that waits is worth nothing, the next one is newer
        if (!this.#file || this.#isWriting) {
            return;
        }
        this.#isWriting = true;
        // if there is not enough space for all of it, the partner drops it as damaged
        this.#file
            .write(encodeFrame(message))
            .catch(() => {})
            .finally(() => (this.#isWriting = false));
    }

    /** Do not send and receive anymore */
    close(): void {
        this.#isClosed = true;
        if (this.#timer) {
            clearTimeout(this.#timer);
            this.#timer = null;
            void this.#closeFile();
        }
        // else it is reading and notices it
    }

    /** Open the port, and read until it does not work anymore */
    async #run(): Promise<void> {
        const { port, baudRate } = this.#serial;
        try {
            const { O_RDWR, O_NOCTTY, O_NONBLOCK } = constants;
            const file = await open(port, O_RDWR | O_NOCTTY | O_NONBLOCK);
            this.#file = file;
            const settings = ['raw', '-echo', 'cs8', '-parenb', '-cstopb', '-crtscts', 'clocal', '-hupcl', 'min', '1'];
            await promisify(execFile)('stty', ['-F', port, `${baudRate}`, ...settings], { timeout: 5_000 });
            this.#onError(null);
            await this.#read(file);
        } catch (e) {
            this.#onError((e.stderr || e.message).trim());
        }
        await this.#closeFile();
        this.#wait(RETRY_INTERVAL, () => void this.#run());
    }

    /**
     * Read until this link is closed
     *
     * @param file the open port
     * @throws {Error} if the port does not work anymore
     */
    async #read(file: FileHandle): Promise<void> {
        const reader = new FrameReader(this.#onMessage);
        const buffer = Buffer.alloc(4_096);
        while (!this.#isClosed) {
            const length = await file.read(buffer, 0, buffer.length, null).then(
                ({ bytesRead }) => bytesRead,
                e => {
                    if (e.code === 'EAGAIN') {
                        return null;
                    }
                    throw e;
                },
            );
            if (length === 0) {
                throw new Error('the port does not exist anymore');
            }
            if (length) {
                reader.push(buffer.subarray(0, length));
            } else {
                await new Promise<void>(resolve => this.#wait(READ_INTERVAL, resolve));
            }
        }
    }

    #wait(time: number, run: () => void): void {
        if (!this.#isClosed) {
            this.#timer = setTimeout(() => {
                this.#timer = null;
                run();
            }, time);
        }
    }

    async #closeFile(): Promise<void> {
        const file = this.#file;
        this.#file = null;
        await file?.close().catch(() => {});
    }
}
