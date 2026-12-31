import {
    REDUNDANCY_PARTNER_ANSWER,
    REDUNDANCY_PARTNER_READY,
    REDUNDANCY_PARTNER_REQUEST,
    REDUNDANCY_RECORDS_MESSAGE,
    type RecordsProgress,
} from '@iobroker/js-controller-common-db/constants';

/** Milliseconds the other host has for an answer. Its database may be on an SD card */
const ANSWER_TIMEOUT = 60_000;

/** What the user sees if this host cannot use its database */
export const NOT_CONNECTED = 'The database is not connected';

/** The connection of this process to the controller */
export interface ControllerChannel {
    /** Send a message, missing if this process was not started by the controller */
    send?: (message: unknown) => unknown;
    /** Listen to its messages */
    on: (event: 'message', listener: (message: any) => void) => unknown;
    /** Do not listen anymore */
    off: (event: 'message', listener: (message: any) => void) => unknown;
}

/** The same instance on the other host of a redundant pair. The controllers of both hosts pass the messages on */
export class PartnerInstance {
    readonly #channel: ControllerChannel;
    readonly #onRequest: (request: any) => Promise<unknown>;
    readonly #waiting = new Map<number, { resolve: (answer: any) => void; reject: (e: Error) => void }>();
    #lastId = 0;
    readonly #listener = (message: any): void => this.#receive(message ?? {});

    /**
     * @param onRequest answers the requests of the other host
     * @param channel the connection to the controller, only for tests
     */
    constructor(onRequest: (request: any) => Promise<unknown>, channel: ControllerChannel = process) {
        this.#onRequest = onRequest;
        this.#channel = channel;
        channel.on('message', this.#listener);
        this.#send({ type: REDUNDANCY_PARTNER_READY });
    }

    /**
     * Ask the instance on the other host something
     *
     * @param request what, as JSON
     * @returns the answer
     * @throws {Error} if the instance does not run there or the host is not connected
     */
    request<T>(request: unknown): Promise<T> {
        if (!this.#channel.send) {
            return Promise.reject(new Error('This instance was not started by js-controller'));
        }
        const id = ++this.#lastId;
        return new Promise<T>((resolve, reject) => {
            const timer = setTimeout(() => this.#finish(id)?.reject(new Error('It does not answer')), ANSWER_TIMEOUT);
            timer.unref();
            this.#waiting.set(id, {
                resolve: answer => {
                    clearTimeout(timer);
                    resolve(answer);
                },
                reject: e => {
                    clearTimeout(timer);
                    reject(e);
                },
            });
            this.#send({ type: REDUNDANCY_PARTNER_REQUEST, id, data: JSON.stringify(request) });
        });
    }

    /**
     * Tell the controller how far this instance is. The user can see it
     *
     * @param progress how far
     */
    report(progress: RecordsProgress): void {
        this.#send({ type: REDUNDANCY_RECORDS_MESSAGE, progress });
    }

    /** Do not talk to the other host anymore */
    close(): void {
        this.#channel.off('message', this.#listener);
        for (const id of [...this.#waiting.keys()]) {
            this.#finish(id)?.reject(new Error('This instance ends'));
        }
    }

    #send(message: unknown): void {
        try {
            this.#channel.send?.(message);
        } catch {
            // the controller has ended
        }
    }

    /**
     * Get whoever waits for an answer
     *
     * @param id number of the request
     */
    #finish(id: number): { resolve: (answer: any) => void; reject: (e: Error) => void } | undefined {
        const waiting = this.#waiting.get(id);
        this.#waiting.delete(id);
        return waiting;
    }

    /**
     * Handle a message of the controller
     *
     * @param message the message
     * @param message.type its type
     * @param message.id number of the request
     * @param message.data the request or the answer
     * @param message.error why there is no answer
     */
    #receive({ type, id = 0, data, error }: { type?: string; id?: number; data?: string; error?: string }): void {
        if (type === REDUNDANCY_PARTNER_ANSWER) {
            const waiting = this.#finish(id);
            if (error !== undefined) {
                waiting?.reject(new Error(error));
            } else {
                waiting?.resolve(data ? JSON.parse(data) : undefined);
            }
        } else if (type === REDUNDANCY_PARTNER_REQUEST) {
            const answer = async (): Promise<unknown> => this.#onRequest(JSON.parse(data!));
            void answer().then(
                result => this.#send({ type: REDUNDANCY_PARTNER_ANSWER, id, data: JSON.stringify(result ?? null) }),
                (e: Error) => this.#send({ type: REDUNDANCY_PARTNER_ANSWER, id, error: e.message }),
            );
        }
    }
}
