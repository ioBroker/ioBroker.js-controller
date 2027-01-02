import path from 'node:path';
import fs from 'node:fs/promises';
import type { FolderProgress } from '@/lib/redundancy/progress.js';
import { isMissing } from './folders.js';
import { findNetworkDrive } from './networkDrive.js';

/** What js-controller and the adapter backitup store in the directory for backups. Everything else in it is temporary */
const BACKUP_FILE = /^[^./\\][^/\\]*\.(tar\.gz(\.enc)?|tgz|zip)$/i;
/** A backup that was changed a moment ago is not complete yet, in ms */
export const SETTLE_TIME = 30_000;
/** Size of the parts of a backup, in bytes. It can be larger than the memory, and everything else has to get through */
export const PART_SIZE = 256 * 1024;
/** After so many bytes the slave waits for its disk. Otherwise everything else would have to do it later, all at once */
const FLUSH_SIZE = 8 * 1024 * 1024;
/** Bytes that stay free on the disk of the slave. Its databases are more important */
export const MIN_FREE_SPACE = 512 * 1024 * 1024;
/** Some file systems only store every other second */
const TIME_TOLERANCE = 2_000;
/** A backup that is not complete yet. Nobody lists it, as its name begins with a dot */
const TEMP_FILE = '.redundancy-backup.tmp';
/** This host had another backup with the same name before it has followed the master */
const FORMER_PREFIX = 'former_';

/** A backup on the disk */
export interface BackupFile {
    /** Name of the file */
    name: string;
    /** Size in bytes */
    size: number;
    /** Time of the last change in ms */
    mtime: number;
    /** Permissions */
    mode: number;
}

/** The backups of the master */
export interface BackupList {
    /** All backups that are complete */
    files: BackupFile[];
    /** The ones that are just being written. The slave keeps what it has with these names */
    changing: string[];
}

/** Access to the backups on the master */
export interface BackupSource {
    /**
     * List all backups
     *
     * @returns the backups, or null if this is not possible right now, so the slave keeps what it has
     */
    list: () => Promise<BackupList | null>;
    /**
     * Get a part of a backup
     *
     * @param file the backup as it was listed
     * @param offset where the part begins
     * @returns the part, or null if the backup has changed since then or cannot be read
     */
    read: (file: BackupFile, offset: number) => Promise<Buffer | null>;
}

/** What the slave remembers of the backups it had the same as the master, per name */
type SharedBackups = Record<string, Pick<BackupFile, 'size' | 'mtime'>>;

/**
 * List the backups in a directory
 *
 * @param dir the directory
 * @returns the backups, nothing if the directory does not exist
 */
async function listBackups(dir: string): Promise<BackupFile[]> {
    let names: string[];
    try {
        names = await fs.readdir(dir);
    } catch (e) {
        if (isMissing(e)) {
            return [];
        }
        throw e;
    }
    const files: BackupFile[] = [];
    for (const name of names.filter(name => BACKUP_FILE.test(name))) {
        const info = await fs.lstat(path.join(dir, name)).catch(e => {
            if (!isMissing(e)) {
                throw e;
            }
            return null;
        });
        if (info?.isFile()) {
            files.push({ name, size: info.size, mtime: Math.floor(info.mtimeMs), mode: info.mode & 0o777 });
        }
    }
    return files;
}

/**
 * Whether two files with the same name are the same backup
 *
 * @param a a backup
 * @param b the other one
 */
function isSame(a: Pick<BackupFile, 'size' | 'mtime'>, b: Pick<BackupFile, 'size' | 'mtime'> | undefined): boolean {
    return a.size === b?.size && Math.abs(a.mtime - b.mtime) < TIME_TOLERANCE;
}

/** The backups on the master */
export class BackupReader implements BackupSource {
    readonly #dir: string;
    #hasList = false;
    #networkDrive: string | null = null;
    #error: string | null = null;

    /**
     * @param dir the directory with the backups
     */
    constructor(dir: string) {
        this.#dir = dir;
    }

    /** Whether the backups are on a network drive, so there is nothing to copy */
    get isOnNetworkDrive(): boolean {
        // The adapter backitup connects the network drive only while it makes a backup. The ones on this host are listed
        // again afterwards
        return !!this.#networkDrive && !this.#hasList;
    }

    /** What does not work, with the reason */
    get problems(): Record<string, string> {
        return this.#error ? { [this.#dir]: `cannot be read on the master, so it is not copied: ${this.#error}` } : {};
    }

    /** List all backups, see {@link BackupSource} */
    async list(): Promise<BackupList | null> {
        this.#error = null;
        this.#networkDrive = await findNetworkDrive(this.#dir);
        if (this.#networkDrive) {
            // the backups are not on this host, so they are not lost with it
            return null;
        }
        try {
            // this host was switched off as the slave
            await fs.rm(path.join(this.#dir, TEMP_FILE), { force: true });
            const files = await listBackups(this.#dir);
            const isReady = ({ mtime }: BackupFile): boolean => Math.abs(Date.now() - mtime) >= SETTLE_TIME;
            this.#hasList = true;
            return {
                files: files.filter(isReady),
                changing: files.filter(file => !isReady(file)).map(({ name }) => name),
            };
        } catch (e) {
            this.#error = e.message;
            return null;
        }
    }

    /**
     * Get a part of a backup, see {@link BackupSource}
     *
     * @param file the backup as it was listed
     * @param offset where the part begins
     */
    async read(file: BackupFile, offset: number): Promise<Buffer | null> {
        if (!BACKUP_FILE.test(file.name)) {
            return null;
        }
        let handle: fs.FileHandle | null = null;
        try {
            handle = await fs.open(path.join(this.#dir, file.name));
            const { size, mtimeMs } = await handle.stat();
            if (size !== file.size || Math.floor(mtimeMs) !== file.mtime) {
                return null;
            }
            const part = Buffer.alloc(Math.max(0, Math.min(PART_SIZE, size - offset)));
            const { bytesRead } = await handle.read(part, 0, part.length, offset);
            return bytesRead === part.length ? part : null;
        } catch {
            // it was removed, or it is hidden while a network drive is connected. The next list tells it
            return null;
        } finally {
            await handle?.close();
        }
    }
}

/** Get a part of a backup from the master, null if this is not possible anymore */
type FetchPart = (file: BackupFile, offset: number) => Promise<Buffer | null>;

/** What does not work */
type Problem = [name: string, reason: string];

/** Options of the {@link BackupReceiver} */
export interface BackupReceiverOptions {
    /** The directory with the backups */
    dir: string;
    /** File that remembers which backups both hosts had */
    recordFile: string;
    /** Get the bytes that are free on the disk, only for tests */
    getFreeSpace?: (dir: string) => Promise<number>;
}

/**
 * Copies the backups of the master to the slave. A backup is only removed here if both hosts had it and the master has
 * removed it. So nothing is lost that only this host has, e.g. the ones it has made as the master itself
 */
export class BackupReceiver {
    readonly #dir: string;
    readonly #recordFile: string;
    readonly #getFreeSpace: (dir: string) => Promise<number>;
    #progress: FolderProgress | null = null;
    #currentFile: string | null = null;
    #problem: Problem | null = null;
    /** The former list, it can still be written although its connection has ended */
    #running: Promise<void> = Promise.resolve();

    /**
     * @param options the options
     */
    constructor(options: BackupReceiverOptions) {
        this.#dir = options.dir;
        this.#recordFile = options.recordFile;
        this.#getFreeSpace =
            options.getFreeSpace ??
            (async dir => {
                const { bavail, bsize } = await fs.statfs(dir);
                return bavail * bsize;
            });
    }

    /** The backups of the master and what is missing here, null as long as they have not been compared */
    get progress(): FolderProgress | null {
        return this.#progress;
    }

    /** The backup that is being copied, null if there is none */
    get currentFile(): string | null {
        return this.#currentFile;
    }

    /** What does not work, with the reason */
    get problems(): Record<string, string> {
        return this.#problem ? { [this.#problem[0]]: this.#problem[1] } : {};
    }

    /**
     * Take over what the master has. What does not work is in `problems`
     *
     * @param list the backups of the master
     * @param fetch get a part of a backup, null if it has changed meanwhile or the connection has ended
     * @param isOutdated whether there is a newer list or the connection has ended, so nothing new is started
     */
    apply(list: BackupList, fetch: FetchPart, isOutdated: () => boolean = () => false): Promise<void> {
        this.#running = this.#running.then(() => (isOutdated() ? undefined : this.#apply(list, fetch, isOutdated)));
        return this.#running;
    }

    async #apply(list: BackupList, fetch: FetchPart, isOutdated: () => boolean): Promise<void> {
        try {
            if (await findNetworkDrive(this.#dir)) {
                this.#problem = [this.#dir, 'it is on a network drive on this host, but not on the master'];
                return;
            }
            await fs.mkdir(this.#dir, { recursive: true });
            this.#problem = await this.#copyMissing(list, fetch, isOutdated);
        } catch (e) {
            this.#problem = [this.#currentFile ?? this.#dir, `the file cannot be copied: ${e.message}`];
        } finally {
            this.#currentFile = null;
            await fs.rm(path.join(this.#dir, TEMP_FILE), { force: true }).catch(() => {});
        }
    }

    /**
     * Remove what the master has removed, and get what is missing
     *
     * @param list the backups of the master
     * @param list.files
     * @param list.changing
     * @param fetch get a part of a backup
     * @param isOutdated whether nothing new may be started
     * @returns why something is not copied, null if there is no reason
     */
    async #copyMissing(
        { files, changing }: BackupList,
        fetch: FetchPart,
        isOutdated: () => boolean,
    ): Promise<Problem | null> {
        const wanted = files.filter(({ name }) => BACKUP_FILE.test(name));
        const local = new Map((await listBackups(this.#dir)).map(file => [file.name, file]));
        const former = await this.#readRecord();
        const shared: SharedBackups = {};
        for (const { name, size, mtime } of wanted) {
            if (isSame({ size, mtime }, local.get(name))) {
                shared[name] = { size, mtime };
            }
        }

        const names = new Set([...wanted.map(({ name }) => name), ...changing]);
        for (const [name, file] of Object.entries(former)) {
            const isUnchanged = isSame(file, local.get(name));
            // If the master has none at all, nobody has cleaned up: its disk is new, or somebody has made a mistake
            if (isUnchanged && !names.has(name) && names.size) {
                await fs.rm(path.join(this.#dir, name), { force: true });
            } else if (isUnchanged && !(name in shared)) {
                shared[name] = file;
            }
        }
        await this.#writeRecord(shared, former);

        // the last one is the most important one
        const missing = wanted.filter(file => !isSame(file, local.get(file.name))).sort((a, b) => b.mtime - a.mtime);
        const sum = (items: BackupFile[]): number => items.reduce((total, { size }) => total + size, 0);
        const progress: FolderProgress = {
            files: wanted.length,
            size: sum(wanted),
            missingFiles: missing.length,
            missingSize: sum(missing),
        };
        this.#progress = progress;

        for (const file of missing) {
            const { name, size, mtime } = file;
            if (isOutdated()) {
                return null;
            }
            const free = await this.#getFreeSpace(this.#dir);
            if (free - size < MIN_FREE_SPACE) {
                return [name, `there is not enough space for the backup (${toMegabytes(size)} MB)`];
            }
            this.#currentFile = name;
            if (!(await this.#copy(file, fetch, count => (progress.missingSize -= count)))) {
                // the next list says what has happened to it
                return null;
            }
            if (local.has(name) && !(name in former)) {
                await fs.rename(path.join(this.#dir, name), path.join(this.#dir, `${FORMER_PREFIX}${name}`));
            }
            await fs.rename(path.join(this.#dir, TEMP_FILE), path.join(this.#dir, name));
            progress.missingFiles--;
            await this.#writeRecord({ ...shared, [name]: { size, mtime } }, shared);
            shared[name] = { size, mtime };
        }
        return null;
    }

    /**
     * Copy a backup into the temporary file
     *
     * @param file the backup
     * @param fetch get a part of it
     * @param onPart called with the size of every part
     * @returns whether it is complete
     */
    async #copy(file: BackupFile, fetch: FetchPart, onPart: (size: number) => void): Promise<boolean> {
        const temporary = path.join(this.#dir, TEMP_FILE);
        await fs.rm(temporary, { force: true });
        const handle = await fs.open(temporary, 'wx', file.mode);
        try {
            let flushed = 0;
            for (let offset = 0; offset < file.size;) {
                const part = await fetch(file, offset);
                if (!part?.length) {
                    return false;
                }
                await handle.write(part, 0, part.length, offset);
                offset += part.length;
                onPart(part.length);
                if (offset - flushed >= FLUSH_SIZE) {
                    await handle.datasync();
                    flushed = offset;
                }
            }
            await handle.utimes(file.mtime / 1_000, file.mtime / 1_000);
            // a power failure must not leave a backup that only looks complete
            await handle.sync();
            return true;
        } finally {
            await handle.close();
        }
    }

    async #readRecord(): Promise<SharedBackups> {
        try {
            return JSON.parse(await fs.readFile(this.#recordFile, 'utf8'));
        } catch {
            // without it nothing is removed
            return {};
        }
    }

    /**
     * Store which backups both hosts have
     *
     * @param shared the backups
     * @param former what is stored already
     */
    async #writeRecord(shared: SharedBackups, former: SharedBackups): Promise<void> {
        const [content, formerContent] = [shared, former].map(record =>
            JSON.stringify(Object.fromEntries(Object.entries(record).sort(([a], [b]) => (a < b ? -1 : 1)))),
        );
        if (content !== formerContent) {
            await fs.writeFile(`${this.#recordFile}.tmp`, content);
            await fs.rename(`${this.#recordFile}.tmp`, this.#recordFile);
        }
    }
}

function toMegabytes(size: number): number {
    return Math.ceil(size / 1024 / 1024);
}
