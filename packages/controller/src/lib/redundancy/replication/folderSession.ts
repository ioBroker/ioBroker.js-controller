import type { Socket } from 'node:net';
import type { FolderFile, FolderReceiver } from './folders.js';
import { PROTOCOL_VERSION, writeFrame, type MasterMessage } from './frames.js';

/** What happens on the slave during one connection for the directories of the instances */
export class FolderSession {
    readonly #socket: Socket;
    readonly #receiver: FolderReceiver;
    /** Called with the content of the file that was requested */
    #onContent: ((content: Buffer | null) => void) | null = null;
    #copying: Promise<void> = Promise.resolve();
    #isClosed = false;

    /**
     * @param socket the connection
     * @param receiver writes the files
     */
    constructor(socket: Socket, receiver: FolderReceiver) {
        this.#socket = socket;
        this.#receiver = receiver;
        writeFrame(socket, { type: 'helloFolders', version: PROTOCOL_VERSION });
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
            // the contents arrive with the next messages, so nobody can wait for it here
            this.#copying = this.#copying
                .then(() => this.#receiver.apply(list, file => this.#fetch(file)))
                .then(() => void writeFrame(this.#socket, { type: 'foldersCopied', id }))
                .catch(e => void this.#socket.destroy(e));
        } else if (message.type === 'folderFile') {
            this.#onContent?.(message.hasContent ? body : null);
        }
        return Promise.resolve();
    }

    /** Wait until nothing is written anymore */
    async close(): Promise<void> {
        this.#isClosed = true;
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
