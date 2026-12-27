import type { Socket } from 'node:net';
import { Resp } from './resp.js';
import { EventEmitter } from 'node:events';
import { QUEUED_STR_BUF, OK_STR_BUF } from './constants.js';
import type { InternalLogger } from '@iobroker/js-controller-common-db/tools';

type NestedArray<T> = T[] | NestedArray<T>[];

interface RedisHandlerOptions {
    // Logger object
    log: InternalLogger;
    // log prefix
    logScope?: string;
    // if data should be handled as buffer
    handleAsBuffers: boolean;
    // additional debug information
    enhancedLogging?: boolean;
    // commands that change the database
    writeCommands?: string[];
    // if the database refuses changes at the moment
    isReadOnly?: () => boolean;
    // Get a promise if the answer to a change has to wait until another host has it. If it is rejected, the change may
    // be lost and the client gets an error
    waitForCopy?: () => Promise<void> | null;
}

interface WriteQueueElement {
    // response id
    id: ResponseId;
    // response data, temporary false if not ready to sent yet
    data: false | Buffer;
}

interface FullWriteQueueElement extends WriteQueueElement {
    // response data
    data: Buffer;
}

interface MultiCallElement {
    // all response ids of the multi call
    responseIds: ResponseId[];
    // indicator if exec already called
    execCalled: boolean;
    // number of responses which are already ready
    responseCount: number;
    // all responses as a map in correct order, key is responseId, value is null if no response there yet
    responseMap: Map<ResponseId, Buffer | null>;
    // id of the exec response
    execId?: ResponseId;
    // if it has changed something
    hasChange?: boolean;
    // if a change was refused
    isRefused?: boolean;
}

interface FullMultiCallElement extends MultiCallElement {
    // id of the exec response
    execId: ResponseId;
}

// null if send without id
type ResponseId = number | null;

/** Answer to a change that is refused, with the same text as Redis */
const READ_ONLY_BUF = Resp.encodeError(new Error("READONLY You can't write against a read only replica."));

/** Time a client has to confirm the end of its connection, in ms */
const CLOSE_TIMEOUT = 500;

/**
 * Class to handle a redis connection and provide events to react on for
 * all incoming Redis commands
 */
export class RedisHandler extends EventEmitter {
    private readonly socket: Socket;
    private readonly logScope: string;
    private readonly handleBuffers;
    private readonly options: RedisHandlerOptions;
    private readonly log: InternalLogger;
    private readonly socketId: string;
    private initialized = false;
    private stop = false;
    private readonly activeMultiCalls: MultiCallElement[] = [];
    private readonly writeQueue: WriteQueueElement[] = [];
    private responseId: number = 0;
    private readonly resp: Resp;
    // the change that is just being executed, if its answer may have to wait
    private changeId: ResponseId = null;

    /**
     * Initialize and register all data handlers to send out events on new commands
     *
     * @param socket Network Socket/Connection
     * @param options options objects, currently mainly for logger
     */
    constructor(socket: Socket, options: RedisHandlerOptions) {
        super();

        options ||= {} as RedisHandlerOptions;
        this.options = options;
        this.log = options.log || console;
        this.logScope = options.logScope || '';
        if (this.logScope.length) {
            this.logScope += ' ';
        }
        this.socket = socket;

        this.socketId = `${this.logScope + socket.remoteAddress}:${socket.remotePort}`;

        this.handleBuffers = false;
        const respOptions: { bufBulk?: boolean } = {};
        if (options.handleAsBuffers) {
            this.handleBuffers = true;
            respOptions.bufBulk = true;
        }
        this.resp = new Resp(respOptions);

        this.resp.on('error', (err: Error) => {
            this.log.error(`${this.socketId} (Init=${this.initialized}) Redis error: ${err}`);
            if (this.initialized) {
                this.sendError(null, new Error(`PARSER ERROR ${err}`)); // TODO
            } else {
                this.close();
            }
        });

        this.resp.on('data', (data: any) => this._handleCommand(data));

        socket.on('data', data => {
            if (this.options.enhancedLogging) {
                this.log.silly(
                    `${this.socketId} New Redis request: ${
                        data.length > 1024
                            ? `${data
                                  .toString()
                                  .replace(/[\r\n]+/g, '')
                                  .substring(0, 100)} -- ${data.length} bytes`
                            : data.toString().replace(/[\r\n]+/g, '')
                    }`,
                );
            }
            this.resp.write(data);
        });

        socket.on('error', err => {
            if (!this.stop) {
                this.log.debug(`${this.socketId} Redis Socket error: ${err.stack}`);
            }
            if (this.socket) {
                this.socket.destroy();
            }
        });
    }

    /**
     * Handle one incoming command, assign responseId and emit event to be handled
     *
     * @param data Array RESP data
     */
    _handleCommand(data: any[]): void {
        let command = data.splice(0, 1)[0];
        if (this.handleBuffers) {
            // Command and pot. first parameter should always be Buffer
            command = command.toString('utf-8');
            if (Buffer.isBuffer(data[0])) {
                data[0] = data[0].toString('utf-8');
            }
            // Binary data only relevant for GET and SET in our case
            if (command !== 'set' && data.length > 1) {
                for (let i = 1; i < data.length; i++) {
                    if (Buffer.isBuffer(data[i])) {
                        data[i] = data[i].toString('utf-8');
                    }
                }
            }
        }

        if (this.responseId === Number.MAX_VALUE) {
            this.responseId = 0;
        }
        const responseId = ++this.responseId;

        if (this.options.enhancedLogging) {
            this.log.silly(
                `${this.socketId} Parser result: id=${responseId}, command=${command}, data=${
                    JSON.stringify(data).length > 1024
                        ? `${JSON.stringify(data).substring(0, 100)} -- ${JSON.stringify(data).length} bytes`
                        : JSON.stringify(data)
                }`,
            );
        }

        if (command === 'multi') {
            if (this.activeMultiCalls.length && !this.activeMultiCalls[0].execCalled) {
                // should never happen
                this.log.warn(`${this.socketId} Conflicting multi call`);
            }
            this._handleMulti();
            return;
        }

        // multi active and exec not called yet
        if (this.activeMultiCalls.length && !this.activeMultiCalls[0].execCalled && command !== 'exec') {
            // store all response ids so we know which need to be in the multi call
            this.activeMultiCalls[0].responseIds.push(responseId);
            // add it for the correct order will be overwritten with correct response
            this.activeMultiCalls[0].responseMap.set(responseId, null);
        } else {
            // multi response ids should not be pushed - we will answer combined
            this.writeQueue.push({ id: responseId, data: false });
        }

        if (command === 'exec') {
            this._handleExec(responseId);
            return;
        }

        if (command === 'info') {
            this.initialized = true;
        }

        if (this.listenerCount(command) !== 0) {
            const isChange = !!this.options.writeCommands?.includes(command);
            setImmediate(() => {
                if (isChange && this.options.isReadOnly?.()) {
                    this._refuse(responseId);
                    return;
                }
                this.changeId = isChange ? responseId : null;
                try {
                    this.emit(command, data, responseId);
                } catch (e) {
                    // A command handler runs inside `setImmediate`, so anything it throws is an
                    // uncaught exception at the top of the event loop rather than a failed
                    // command: no reply reaches the client, and the process is at the mercy of
                    // whatever `uncaughtException` handling it happens to have. Since `data` comes
                    // off a socket, one client sending something a handler does not expect could
                    // take the whole database server with it. Answering with an error keeps the
                    // failure where it belongs -- with the command that caused it.
                    this.sendError(responseId, e instanceof Error ? e : new Error(String(e)));
                } finally {
                    this.changeId = null;
                }
            });
        } else {
            this.sendError(responseId, new Error(`${command} NOT SUPPORTED`));
        }
    }

    /**
     * Check if the response to a certain command can be sent out directly or
     * if it needs to wait till earlier responses are ready
     *
     * @param responseId ID of the response
     * @param data Buffer to send out
     */
    _sendQueued(responseId: ResponseId, data: Buffer): void {
        let idx = 0;

        while (this.writeQueue.length && idx < this.writeQueue.length) {
            // we found the queue entry that matches with the responseId, so store the data so be sent out
            if (this.writeQueue[idx].id === responseId) {
                this.writeQueue[idx].data = data;
                // if we found it not on first index we are done because we can not send it out,
                // need to wait for index 0 to have a complete answer
                if (idx > 0) {
                    break;
                }
            }
            // when data for queue entry 0 are preset (!== false) we can send it, remove the first entry
            // and check the other entries if they have completed responses too
            if (idx === 0 && this.writeQueue[idx].data !== false) {
                const response = this.writeQueue.shift() as FullWriteQueueElement;
                if (this.options.enhancedLogging) {
                    this.log.silly(
                        `${this.socketId} Redis response (${response.id}): ${
                            response.data.length > 1024
                                ? `${data.length} bytes`
                                : response.data.toString().replace(/[\r\n]+/g, '')
                        }`,
                    );
                }

                this._write(response.data);
                // We sended out first queue entry but no further response is ready
                // and we do not need to check the whole queue, so we are done here
                if (this.writeQueue.length && this.writeQueue[idx].data === false) {
                    break;
                }
            } else {
                // we have not found the response on the current index, try next one
                idx++;
            }
        }

        if (idx > 0) {
            if (this.options.enhancedLogging) {
                this.log.silly(`${this.socketId} Redis response (${responseId}): Response queued`);
            }
        }
    }

    /**
     * Really write out a response to the network connection
     *
     * @param data Buffer to send out
     */
    _write(data: Buffer): void {
        this.socket.write(data);
    }

    /**
     * Guard to make sure a response is valid to be sent out
     *
     * @param responseId ID of the response
     * @param data Buffer to send out
     */
    sendResponse(responseId: ResponseId, data: Buffer): void {
        // handle responses without a specific request like publishing data, so send directly
        if (responseId === null) {
            if (this.options.enhancedLogging) {
                this.log.silly(`${this.socketId} Redis response DIRECT: ${data.toString().replace(/[\r\n]+/g, '')}`);
            }
            return this._write(data);
        }
        if (!responseId) {
            throw new Error('Invalid implementation: no responseId provided!');
        }
        if (!data) {
            this.log.warn(`${this.socketId} Not able to write ${JSON.stringify(data)}`);
            data = Resp.encodeError(new Error(`INVALID RESPONSE: ${JSON.stringify(data)}`));
        }

        // every command that changes something answers before its handler returns
        const copied = responseId === this.changeId ? this.options.waitForCopy?.() : null;
        if (copied) {
            copied.then(
                () => this._sendQueued(responseId, data),
                () => this._sendQueued(responseId, READ_ONLY_BUF),
            );
            return;
        }
        setImmediate(() => this._sendQueued(responseId, data));
    }

    /**
     * Refuse a change
     *
     * @param responseId ID of the response
     */
    private _refuse(responseId: ResponseId): void {
        const index = this.activeMultiCalls.findIndex(({ responseIds }) => responseIds.includes(responseId));
        if (index === -1) {
            this._sendQueued(responseId, READ_ONLY_BUF);
        } else {
            this.activeMultiCalls[index].isRefused = true;
            this._handleMultiResponse(responseId, index, READ_ONLY_BUF);
        }
    }

    /**
     * Close network connection
     */
    close(): void {
        this.log.silly(`${this.socketId} close Redis connection`);
        this.stop = true;
        this.socket.end();
        // The other side may not answer anymore, e.g. as its host is off. Without this the server would wait for it for
        // minutes, and with it the end of js-controller
        setTimeout(() => this.socket.destroy(), CLOSE_TIMEOUT).unref();
    }

    /**
     * Return if socket/handler active or closed
     *
     * @returns is Handler/Connection active (not closed)
     */
    isActive(): boolean {
        return !this.stop;
    }

    /**
     * Encode RESP's Null value to RESP buffer and send out
     *
     * @param responseId ID of the response
     */
    sendNull(responseId: ResponseId): void {
        for (let i = 0; i < this.activeMultiCalls.length; i++) {
            if (this.activeMultiCalls[i].responseIds.includes(responseId)) {
                this._handleMultiResponse(responseId, i, Resp.encodeNull());
                return;
            }
        }

        this.sendResponse(responseId, Resp.encodeNull());
    }

    /**
     * Encode RESP's Null Array value to RESP buffer and send out
     *
     * @param responseId ID of the response
     */
    sendNullArray(responseId: ResponseId): void {
        for (let i = 0; i < this.activeMultiCalls.length; i++) {
            if (this.activeMultiCalls[i].responseIds.includes(responseId)) {
                this._handleMultiResponse(responseId, i, Resp.encodeNullArray());
                return;
            }
        }

        this.sendResponse(responseId, Resp.encodeNullArray());
    }

    /**
     * Encode string to RESP buffer and send out
     *
     * @param responseId ID od the response
     * @param str String to encode
     */
    sendString(responseId: ResponseId, str: string): void {
        for (let i = 0; i < this.activeMultiCalls.length; i++) {
            if (this.activeMultiCalls[i].responseIds.includes(responseId)) {
                this._handleMultiResponse(responseId, i, Resp.encodeString(str));
                return;
            }
        }

        this.sendResponse(responseId, Resp.encodeString(str));
    }

    /**
     * Encode error object to RESP buffer and send out
     *
     * @param responseId ID of the response
     * @param error Error object with error details to send out
     */
    sendError(responseId: ResponseId, error: Error): void {
        this.log.warn(`${this.socketId} Error from InMemDB: ${error.stack}`);

        // A RESP error is one line, and `Resp.encodeError` writes the message as it is. Parts of it come from
        // the client - the id of a command, the payload quoted back by a JSON parser - so a CR or LF in there
        // would end the frame and turn the rest into what looks like the answer to another command. The client
        // then reads a truncated error, an answer nobody asked for and finally a fragment that starts with a
        // byte which is no RESP type, and tears the connection down. That is the failure this is meant to
        // prevent, so the line stays one line.
        const singleLine = new Error(error.message.replace(/[\r\n]+/g, ' '));

        // This is the last line of defence - it runs from `catch` blocks, which are outside the `try` that
        // would have caught anything thrown here. Answering twice while a MULTI is open, for instance, lets
        // `_sendExecResponse` encode a response that was never filled in, and that exception would arrive
        // uncaught at the top of the event loop: the failure this method exists to avoid.
        try {
            for (let i = 0; i < this.activeMultiCalls.length; i++) {
                if (this.activeMultiCalls[i].responseIds.includes(responseId)) {
                    this._handleMultiResponse(responseId, i, Resp.encodeError(singleLine));
                    return;
                }
            }

            this.sendResponse(responseId, Resp.encodeError(singleLine));
        } catch (e) {
            this.log.warn(`${this.socketId} Cannot send error response: ${e.message}`);
        }
    }

    /**
     * Encode integer to RESP buffer and send out
     *
     * @param responseId ID of the response
     * @param num Integer to send out
     */
    sendInteger(responseId: ResponseId, num: number): void {
        for (let i = 0; i < this.activeMultiCalls.length; i++) {
            if (this.activeMultiCalls[i].responseIds.includes(responseId)) {
                this._handleMultiResponse(responseId, i, Resp.encodeInteger(num));
                return;
            }
        }

        this.sendResponse(responseId, Resp.encodeInteger(num));
    }

    /**
     * Encode RESP's bulk string to RESP buffer and send out
     *
     * @param responseId ID of the response
     * @param str String to send out
     */
    sendBulk(responseId: ResponseId, str: string): void {
        for (let i = 0; i < this.activeMultiCalls.length; i++) {
            if (this.activeMultiCalls[i].responseIds.includes(responseId)) {
                this._handleMultiResponse(responseId, i, Resp.encodeBulk(str));
                return;
            }
        }

        this.sendResponse(responseId, Resp.encodeBulk(str));
    }

    /**
     * Encode RESP's bulk buffer to RESP buffer.
     *
     * @param responseId ID of the response
     * @param buf Buffer to send out
     */
    sendBufBulk(responseId: ResponseId, buf: Buffer): void {
        for (let i = 0; i < this.activeMultiCalls.length; i++) {
            if (this.activeMultiCalls[i].responseIds.includes(responseId)) {
                this._handleMultiResponse(responseId, i, Resp.encodeBufBulk(buf));
                return;
            }
        }

        this.sendResponse(responseId, Resp.encodeBufBulk(buf));
    }

    /**
     * Encode an Array depending on the type of the elements
     *
     * @param arr Array to encode
     * @returns Array with Buffers with encoded values
     */
    encodeRespArray(arr: unknown[]): NestedArray<Buffer> {
        const returnArr: NestedArray<Buffer> = new Array(arr.length);
        arr.forEach((value, i) => {
            if (Array.isArray(value)) {
                returnArr[i] = this.encodeRespArray(value);
            } else if (Buffer.isBuffer(value)) {
                returnArr[i] = Resp.encodeBufBulk(value);
            } else if (value === null) {
                returnArr[i] = Resp.encodeNull();
            } else if (typeof value === 'number') {
                returnArr[i] = Resp.encodeInteger(value);
            } else {
                returnArr[i] = Resp.encodeBulk(value);
            }
        });

        return returnArr;
    }

    /**
     * Encode a array values to buffers and send out
     *
     * @param responseId ID of the response
     * @param arr Array to send out
     */
    sendArray(responseId: ResponseId, arr: any[]): void {
        for (let i = 0; i < this.activeMultiCalls.length; i++) {
            if (this.activeMultiCalls[i].responseIds.includes(responseId)) {
                this._handleMultiResponse(responseId, i, Resp.encodeArray(this.encodeRespArray(arr)));
                return;
            }
        }

        this.sendResponse(responseId, Resp.encodeArray(this.encodeRespArray(arr)));
    }

    /**
     * Handles a 'multi' command
     *
     */
    _handleMulti(): void {
        this.activeMultiCalls.unshift({
            responseIds: [],
            execCalled: false,
            responseCount: 0,
            responseMap: new Map(),
        });
    }

    /**
     * Handles an 'exec' command
     *
     * @param responseId ID of the response
     */
    _handleExec(responseId: ResponseId): void {
        if (!this.activeMultiCalls[0]) {
            this.sendError(responseId, new Error('EXEC without MULTI'));
            return;
        }

        this.activeMultiCalls[0].execId = responseId;
        this.activeMultiCalls[0].execCalled = true;

        // maybe we have all fullfilled yet
        if (this.activeMultiCalls[0].responseCount === this.activeMultiCalls[0].responseIds.length) {
            const multiRespObj = this.activeMultiCalls.shift() as FullMultiCallElement;
            this._sendExecResponse(multiRespObj);
        }
    }

    /**
     * Builds up the exec response and sends it
     *
     * @param multiObj the multi object to send out
     */
    _sendExecResponse(multiObj: FullMultiCallElement): void {
        // collect all 'QUEUED' answers
        const queuedStrArr = new Array(multiObj.responseCount).fill(QUEUED_STR_BUF);
        const send = (result: Buffer): void =>
            this._sendQueued(multiObj.execId, Buffer.concat([OK_STR_BUF, ...queuedStrArr, result]));

        if (multiObj.isRefused) {
            // the whole transaction fails, a client may not look at the result of every command
            send(READ_ONLY_BUF);
            return;
        }
        const result = Resp.encodeArray(Array.from(multiObj.responseMap.values()));
        const copied = multiObj.hasChange ? this.options.waitForCopy?.() : null;
        if (copied) {
            copied.then(
                () => send(result),
                () => send(READ_ONLY_BUF),
            );
        } else {
            send(result);
        }
    }

    /**
     * Handles a multi response
     *
     * @param responseId ID of the response
     * @param index index of the multi call
     * @param buf buffer to include in response
     */
    _handleMultiResponse(responseId: ResponseId, index: number, buf: Buffer): void {
        this.activeMultiCalls[index].responseMap.set(responseId, buf);
        this.activeMultiCalls[index].responseCount++;
        if (responseId === this.changeId) {
            this.activeMultiCalls[index].hasChange = true;
        }
        if (
            this.activeMultiCalls[index].execCalled &&
            this.activeMultiCalls[index].responseCount === this.activeMultiCalls[index].responseIds.length
        ) {
            const multiRespObj = this.activeMultiCalls.splice(index, 1)[0] as FullMultiCallElement;
            this._sendExecResponse(multiRespObj);
        }
    }
}
