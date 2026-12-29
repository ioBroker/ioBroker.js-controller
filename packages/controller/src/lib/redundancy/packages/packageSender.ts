import type net from 'node:net';
import { setTimeout as wait } from 'node:timers/promises';
import { writeAndWait, writeFrame, type SlaveMessage } from '@/lib/redundancy/replication/frames.js';
import type { PackageSource } from './packageReader.js';

/** Milliseconds between two looks at the packages */
const CHECK_INTERVAL = 2_000;
/** The CLI still changes something after npm has ended, so an installation nobody tells about has to be this old, in ms */
const SETTLE_TIME = 10_000;
/** Milliseconds until a list is sent again if something has changed while it was copied */
const RETRY_INTERVAL = 500;
/** Milliseconds between two looks for npm while packages are sent */
const NPM_CHECK_INTERVAL = 500;
/** Size of the parts of a package, in bytes */
const PART_SIZE = 256 * 1024;

/** Options of the {@link PackageSender} */
export interface PackageSenderOptions {
    /** The connection */
    socket: net.Socket;
    /** The packages of this host */
    source: PackageSource;
    /** Milliseconds between two looks at the packages, only for tests */
    checkInterval?: number;
}

/** The connection of the slave for the installed adapters with their packages */
export class PackageSender {
    readonly #socket: net.Socket;
    readonly #source: PackageSource;
    readonly #interval: number;
    /** The list the slave has got */
    #sent: { id: string; revision: string } | null = null;
    /** Answers of the slave, per ID of the list. Null: it has everything */
    readonly #answers = new Map<string, string | null>();
    /** Called with every answer of the slave, and when the connection ends */
    #onChange: (() => void)[] = [];
    #isSending = false;

    /**
     * @param options the options
     */
    constructor(options: PackageSenderOptions) {
        this.#socket = options.socket;
        this.#source = options.source;
        this.#interval = options.checkInterval ?? CHECK_INTERVAL;
    }

    /** Send the list again and again when something was installed, until the connection ends */
    async run(): Promise<void> {
        while (!this.#socket.destroyed) {
            const { revision, age } = await this.#source.getRevision();
            const isNew = revision !== this.#sent?.revision && (!this.#sent || age >= SETTLE_TIME);
            if (isNew && !(await this.#source.isChanging())) {
                await this.#sendList(revision);
            }
            await wait(this.#interval, undefined, { ref: false });
        }
    }

    /**
     * Let the slave copy what was just installed, and wait until it has it
     *
     * @returns null if it has everything, else the reason
     */
    async sync(): Promise<string | null> {
        while (!this.#socket.destroyed) {
            const { revision } = await this.#source.getRevision();
            if (!(await this.#source.isChanging())) {
                const id = await this.#sendList(revision);
                while (!this.#socket.destroyed && !this.#answers.has(id) && this.#sent?.id === id) {
                    await this.#waitForChange();
                }
                if (this.#answers.has(id)) {
                    return this.#answers.get(id)!;
                }
            }
            // something has changed again meanwhile
            await wait(RETRY_INTERVAL);
        }
        return 'the connection has ended';
    }

    /** The connection has ended */
    close(): void {
        this.#notify();
    }

    /**
     * Handle a message of the slave
     *
     * @param message the message
     */
    receive(message: SlaveMessage): Promise<void> {
        if (message.type === 'packagesReady') {
            this.#answers.set(message.id, message.error ?? null);
            this.#notify();
        } else if (message.type === 'getPackages') {
            // the slave can say something else meanwhile
            this.#sendPackages(message.id, message.paths).catch(e => this.#socket.destroy(e));
        }
        return Promise.resolve();
    }

    /**
     * Send what is installed, if the slave does not know it yet
     *
     * @param revision revision of the packages
     * @returns ID of the list
     */
    async #sendList(revision: string): Promise<string> {
        if (revision !== this.#sent?.revision) {
            // After a power failure the list of npm could be there, but not the content of the packages. This host would
            // then look like it has the same as the other one
            await this.#source.flush();
        }
        const { id, list } = await this.#source.list();
        if (id !== this.#sent?.id) {
            this.#answers.clear();
            writeFrame(this.#socket, { type: 'packages', id, list });
        }
        this.#sent = { id, revision };
        return id;
    }

    /**
     * Send packages, one after another
     *
     * @param id ID of the list the slave wants them from
     * @param paths their paths
     */
    async #sendPackages(id: string, paths: string[]): Promise<void> {
        while (this.#isSending) {
            await this.#waitForChange();
        }
        this.#isSending = true;
        try {
            const { revision } = await this.#source.getRevision();
            let checkedAt = -Infinity;
            writeFrame(this.#socket, { type: 'packagesSize', id, size: await this.#source.getSize(paths) });
            for (const path of paths) {
                if (this.#socket.destroyed || id !== this.#sent?.id) {
                    // the slave has got another list meanwhile
                    return;
                }
                let files = 0;
                let parts: Buffer[] = [];
                let size = 0;
                const flush = async (): Promise<void> => {
                    const body = Buffer.concat(parts, size);
                    [parts, size] = [[], 0];
                    await writeAndWait(this.#socket, { type: 'package', id, path }, body);
                };
                try {
                    for await (const part of this.#source.read(path, () => files++)) {
                        parts.push(Buffer.from(part.buffer, part.byteOffset, part.length));
                        size += part.length;
                        if (size >= PART_SIZE) {
                            await flush();
                        }
                        if (this.#socket.destroyed) {
                            return;
                        }
                    }
                    await flush();
                } catch {
                    // a file has disappeared, so npm is changing it
                    files = -1;
                }
                let isSame = files >= 0 && (await this.#source.getRevision()).revision === revision;
                // what was sent before npm has started is right, so it is enough to know it before the last one ends
                if (isSame && (path === paths.at(-1) || performance.now() - checkedAt >= NPM_CHECK_INTERVAL)) {
                    checkedAt = performance.now();
                    isSame = !(await this.#source.isChanging());
                }
                await writeAndWait(this.#socket, { type: 'package', id, path, end: { files: isSame ? files : null } });
                if (!isSame) {
                    // the slave gets a new list
                    this.#sent = null;
                    return;
                }
            }
        } finally {
            this.#isSending = false;
            this.#notify();
        }
    }

    #waitForChange(): Promise<void> {
        return this.#socket.destroyed ? Promise.resolve() : new Promise(resolve => this.#onChange.push(resolve));
    }

    #notify(): void {
        const waiting = this.#onChange;
        this.#onChange = [];
        waiting.forEach(resolve => resolve());
    }
}
