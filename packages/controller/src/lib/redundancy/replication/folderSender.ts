import type net from 'node:net';
import { setTimeout as wait } from 'node:timers/promises';
import type { PairAction } from '@/lib/redundancy/progress.js';
import type { BackupSource } from './backupFiles.js';
import type { FolderFile, FolderList } from './folders.js';
import { writeFrame, type SlaveMessage } from './frames.js';

/** Milliseconds between two copies of the directories of the instances */
const FOLDERS_INTERVAL = 10_000;
/** With many files, e.g. of the adapter history, the pause is this much longer than the time to list them */
const PAUSE_FACTOR = 20;
/** Milliseconds between two looks at the backups */
const BACKUPS_INTERVAL = 30_000;
/** The slave checks first whether it may restart. Milliseconds until it must have answered */
const RESTART_TIMEOUT = 20_000;

/** Access to the directories of the instances on the master */
export interface FolderSource {
    /** List all files */
    list: () => Promise<FolderList>;
    /**
     * Get the content of a file
     *
     * @param file the file as it was listed
     * @returns the content, or null if it has changed since then
     */
    read: (file: FolderFile) => Promise<Buffer | null>;
}

/** The connection of the slave for the directories of the instances and the backups */
export class FolderSender {
    readonly #socket: net.Socket;
    readonly #source: FolderSource;
    readonly #backups: BackupSource | null;
    #timer: NodeJS.Timeout | null = null;
    #wakeUp: (() => void) | null = null;
    #lastId = 0;
    #copiedAt: number | null = null;
    /** Milliseconds it took to list all files */
    #listTime = 0;
    /** Called when the slave has the list with this ID */
    readonly #waiting = new Map<number, (hasMore: boolean) => void>();
    /** The last files are copied before the role is moved, nothing may interrupt it */
    #isUrgent = false;
    /** Called with the answer to the restart, undefined if it restarts */
    #onRestart: ((error?: string) => void) | null = null;

    /**
     * @param socket the connection
     * @param source the directories
     * @param backups the backups, if they are copied too
     */
    constructor(socket: net.Socket, source: FolderSource, backups?: BackupSource) {
        this.#socket = socket;
        this.#source = source;
        this.#backups = backups ?? null;
    }

    /** When the slave had everything the last time, null if it had not yet */
    get copiedAt(): number | null {
        return this.#copiedAt;
    }

    /** Send what has changed again and again until the connection ends */
    async run(): Promise<void> {
        while (!this.#socket.destroyed) {
            if (!this.#isUrgent && (await this.#send(false))) {
                continue;
            }
            await new Promise<void>(resolve => {
                this.#wakeUp = resolve;
                this.#timer = setTimeout(resolve, Math.max(FOLDERS_INTERVAL, PAUSE_FACTOR * this.#listTime));
            });
        }
    }

    /** Tell the slave again and again which backups there are, until the connection ends. Nothing waits for them */
    async runBackups(): Promise<void> {
        while (this.#backups && !this.#socket.destroyed) {
            const list = await this.#backups.list();
            if (list && !this.#socket.destroyed) {
                writeFrame(this.#socket, { type: 'backups', list });
            }
            await wait(BACKUPS_INTERVAL, undefined, { ref: false });
        }
    }

    /** The connection has ended */
    close(): void {
        if (this.#timer) {
            clearTimeout(this.#timer);
        }
        this.#wakeUp?.();
        this.#waiting.forEach(resolve => resolve(false));
        this.#waiting.clear();
        this.#onRestart?.('The connection has ended');
    }

    /**
     * Let the slave restart its system or update js-controller
     *
     * @param action what to do
     * @throws {Error} if it does not do it
     */
    async restart(action: PairAction): Promise<void> {
        const error = await new Promise<string | undefined>(resolve => {
            const timer = setTimeout(resolve, RESTART_TIMEOUT, 'It does not answer');
            this.#onRestart = reason => {
                this.#onRestart = null;
                clearTimeout(timer);
                resolve(reason);
            };
            writeFrame(this.#socket, { type: 'restart', action });
        });
        if (error) {
            throw new Error(error);
        }
    }

    /** Let the slave copy everything that is different, and wait until it has done it or the connection ends */
    async sync(): Promise<void> {
        this.#isUrgent = true;
        try {
            let hasMore = true;
            while (hasMore) {
                hasMore = await this.#send(true);
            }
        } finally {
            this.#isUrgent = false;
        }
    }

    /**
     * Send a list and wait until the slave has copied everything or does not go on with it
     *
     * @param isUrgent whether it is the last copy before the role is moved
     * @returns whether the slave needs another list
     */
    async #send(isUrgent: boolean): Promise<boolean> {
        const start = performance.now();
        const list = await this.#source.list();
        this.#listTime = performance.now() - start;
        if (this.#socket.destroyed || this.#isUrgent !== isUrgent) {
            return false;
        }
        const id = ++this.#lastId;
        return new Promise<boolean>(resolve => {
            this.#waiting.set(id, resolve);
            writeFrame(this.#socket, { type: 'folders', id, list });
        });
    }

    /**
     * Handle a message of the slave
     *
     * @param message the message
     */
    async receive(message: SlaveMessage): Promise<void> {
        if (message.type === 'getFolderFile') {
            const content = await this.#source.read(message.file);
            writeFrame(this.#socket, { type: 'folderFile', hasContent: !!content }, content ?? undefined);
        } else if (message.type === 'getBackup') {
            const part = (await this.#backups?.read(message.file, message.offset)) ?? null;
            writeFrame(this.#socket, { type: 'backupPart', hasContent: !!part }, part ?? undefined);
        } else if (message.type === 'foldersCopied') {
            if (!message.hasMore) {
                this.#copiedAt = Date.now();
            }
            this.#waiting.get(message.id)?.(!!message.hasMore);
            this.#waiting.delete(message.id);
        } else if (message.type === 'restartAnswer') {
            this.#onRestart?.(message.error);
        }
    }
}
