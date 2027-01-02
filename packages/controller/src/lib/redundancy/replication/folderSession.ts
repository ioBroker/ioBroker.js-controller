import type { Socket } from 'node:net';
import { isDeepStrictEqual } from 'node:util';
import type { PairAction, SlaveProgress } from '@/lib/redundancy/progress.js';
import type { BackupFile, BackupReceiver } from './backupFiles.js';
import type { FolderFile, FolderReceiver } from './folders.js';
import { PROTOCOL_VERSION, writeFrame, type MasterMessage, type SlaveInfo } from './frames.js';

/** Pause between two reports about this host, in ms */
const INFO_INTERVAL = 5_000;
/** Milliseconds between two looks at what this host does. The user can see it while something is copied */
const PROGRESS_INTERVAL = 500;

/** Options of the {@link FolderSession} */
export interface FolderSessionOptions {
    /** Writes the directories of the instances */
    folders: FolderReceiver;
    /** Writes the backups, if they are copied too */
    backups?: BackupReceiver;
    /** Get what the master shows about this host */
    getInfo?: () => Promise<SlaveInfo>;
    /** Get what this host does right now */
    getProgress?: () => SlaveProgress;
    /** Restart this host or update it. It is rejected if this is not possible, and the restart follows a moment later */
    restart?: (action: PairAction) => Promise<void>;
}

/** What happens on the slave during one connection for the directories of the instances and the backups */
export class FolderSession {
    readonly #socket: Socket;
    readonly #receiver: FolderReceiver;
    readonly #backups: BackupReceiver | null;
    readonly #onRestart: ((action: PairAction) => Promise<void>) | null;
    /** Called with the content of the file that was requested */
    #onContent: ((content: Buffer | null) => void) | null = null;
    #copying: Promise<void> = Promise.resolve();
    /** Called with the part of the backup that was requested */
    #onPart: ((part: Buffer | null) => void) | null = null;
    /** Number of the last list of the backups */
    #lastBackups = 0;
    /** ID of the last list. An older one is not worth to be finished */
    #lastId = 0;
    #isClosed = false;
    readonly #timers: NodeJS.Timeout[] = [];

    /**
     * @param socket the connection
     * @param options what is copied, and what the master is told
     * @param options.folders
     * @param options.backups
     * @param options.getInfo
     * @param options.getProgress
     * @param options.restart
     */
    constructor(socket: Socket, { folders, backups, getInfo, getProgress, restart }: FolderSessionOptions) {
        this.#socket = socket;
        this.#receiver = folders;
        this.#backups = backups ?? null;
        this.#onRestart = restart ?? null;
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
        } else if (message.type === 'backups' && this.#backups) {
            const number = ++this.#lastBackups;
            const isOutdated = (): boolean => number !== this.#lastBackups || this.#isClosed;
            // it can take an hour, everything else goes on meanwhile
            void this.#backups.apply(message.list, (file, offset) => this.#fetchPart(file, offset), isOutdated);
        } else if (message.type === 'backupPart') {
            this.#onPart?.(message.hasContent ? body : null);
        } else if (message.type === 'restart') {
            void this.#restart(message.action);
        }
        return Promise.resolve();
    }

    /** Wait until nothing is written anymore */
    async close(): Promise<void> {
        this.#isClosed = true;
        this.#timers.forEach(timer => clearInterval(timer));
        this.#onContent?.(null);
        // This host may be the new master, and nobody needs an incomplete backup. So nothing waits for its end
        this.#onPart?.(null);
        await this.#copying;
    }

    /**
     * The user wants to restart or to update this host
     *
     * @param action what to do
     */
    async #restart(action: PairAction): Promise<void> {
        let error: string | undefined;
        try {
            if (!this.#onRestart) {
                throw new Error('This host cannot do it');
            }
            await this.#onRestart(action);
        } catch (e) {
            error = e.message;
        }
        if (!this.#isClosed) {
            writeFrame(this.#socket, { type: 'restartAnswer', ...(error && { error }) });
        }
    }

    /**
     * Get a part of a backup from the master
     *
     * @param file the backup
     * @param offset where the part begins
     */
    #fetchPart(file: BackupFile, offset: number): Promise<Buffer | null> {
        if (this.#isClosed) {
            return Promise.resolve(null);
        }
        return new Promise(resolve => {
            this.#onPart = part => {
                this.#onPart = null;
                resolve(part);
            };
            writeFrame(this.#socket, { type: 'getBackup', file, offset });
        });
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
