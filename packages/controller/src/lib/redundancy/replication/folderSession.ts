import type { Socket } from 'node:net';
import { isDeepStrictEqual } from 'node:util';
import type { SlaveProgress } from '@/lib/redundancy/progress.js';
import type { FolderFile, FolderReceiver } from './folders.js';
import { PROTOCOL_VERSION, writeFrame, type MasterMessage, type SlaveInfo } from './frames.js';

/** Pause between two reports about this host, in ms */
const INFO_INTERVAL = 5_000;
/** Milliseconds between two looks at what this host does. The user can see it while something is copied */
const PROGRESS_INTERVAL = 500;

/** What happens on the slave during one connection for the directories of the instances */
export class FolderSession {
    readonly #socket: Socket;
    readonly #receiver: FolderReceiver;
    /** Called with the content of the file that was requested */
    #onContent: ((content: Buffer | null) => void) | null = null;
    #copying: Promise<void> = Promise.resolve();
    /** ID of the last list. An older one is not worth to be finished */
    #lastId = 0;
    #isClosed = false;
    readonly #timers: NodeJS.Timeout[] = [];

    /**
     * @param socket the connection
     * @param receiver writes the files
     * @param getInfo get what the master shows about this host
     * @param getProgress get what this host does right now
     */
    constructor(
        socket: Socket,
        receiver: FolderReceiver,
        getInfo?: () => Promise<SlaveInfo>,
        getProgress?: () => SlaveProgress,
    ) {
        this.#socket = socket;
        this.#receiver = receiver;
        writeFrame(socket, { type: 'helloFolders', version: PROTOCOL_VERSION });
        if (getInfo) {
            const send = (): Promise<void> =>
                getInfo().then(
                    info => void (!this.#isClosed && writeFrame(socket, { type: 'info', info })),
                    e => void socket.destroy(e),
                );
            void send();
            this.#timers.push(setInterval(send, INFO_INTERVAL));
        }
        if (getProgress) {
            let last: SlaveProgress | null = null;
            const send = (): void => {
                const progress = getProgress();
                if (!isDeepStrictEqual(progress, last)) {
                    last = structuredClone(progress);
                    writeFrame(socket, { type: 'progress', progress });
                }
            };
            send();
            this.#timers.push(setInterval(send, PROGRESS_INTERVAL));
        }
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
        } else if (message.type === 'folders') {
            const { id, list } = message;
            this.#lastId = id;
            const isOutdated = (): boolean => id !== this.#lastId || this.#isClosed;
            // the contents arrive with the next messages, so nobody can wait for it here
            this.#copying = this.#copying
                .then(() => this.#receiver.apply(list, file => this.#fetch(file), isOutdated))
                .then(({ hasMore }) => void writeFrame(this.#socket, { type: 'foldersCopied', id, hasMore }))
                .catch(e => void this.#socket.destroy(e));
        } else if (message.type === 'folderFile') {
            this.#onContent?.(message.hasContent ? body : null);
        }
        return Promise.resolve();
    }

    /** Wait until nothing is written anymore */
    async close(): Promise<void> {
        this.#isClosed = true;
        this.#timers.forEach(timer => clearInterval(timer));
        this.#onContent?.(null);
        await this.#copying;
    }

    /**
     * Get the content of a file from the master, one after another
     *
     * @param file the file
     */
    #fetch(file: FolderFile): Promise<Buffer | null> {
        if (this.#isClosed) {
            return Promise.resolve(null);
        }
        return new Promise(resolve => {
            this.#onContent = content => {
                this.#onContent = null;
                resolve(content);
            };
            writeFrame(this.#socket, { type: 'getFolderFile', file });
        });
    }
}
