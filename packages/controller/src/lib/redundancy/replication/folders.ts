import path from 'node:path';
import fs from 'fs-extra';
import { tools } from '@iobroker/js-controller-common';
import { getRedundancyMode } from '@/lib/redundancy/instanceMode.js';
import type { FolderProgress } from '@/lib/redundancy/progress.js';
import { createBackupDir } from './backups.js';
import type { FolderSource } from './folderSender.js';

/** A larger file is not copied, as the controller has to keep it in memory and could not do anything else */
export const MAX_FILE_SIZE = 64 * 1024 * 1024;
/** Whole seconds of a file system without fractions must not look like a change, in ms */
const TIME_TOLERANCE = 1_000;
/** What js-controller has in its data directory. Everything in it is copied in another way or belongs to one host */
const OWN_FILES =
    /^(iobroker\.json|vendor.*\.json|states.*|objects.*|files|backup.*|redundancy.*|notifications\.json|pids\.txt)$/i;
/** Adapters that have their data at a place `common.dataFolder` does not tell */
const KNOWN_FOLDERS: Record<string, (native: Record<string, any>) => string> = {
    history: ({ storeDir }) => storeDir || 'history',
};
/** Directory for files that are not complete yet, on the same file system as the others */
const TEMP_DIR = 'redundancy-folders.tmp';

/** A file of an instance on the disk */
export interface FolderFile {
    /** Path below the data directory, with slashes */
    path: string;
    /** Size in bytes */
    size: number;
    /** Time of the last change in ms */
    mtime: number;
    /** Permissions */
    mode: number;
}

/** What the master has in the directories of its instances */
export interface FolderList {
    /** Directories and files that were read, paths below the data directory. Everything else in them was deleted */
    folders: string[];
    /** All files in them */
    files: FolderFile[];
    /** Directories and files that cannot be read, and links. The slave keeps what it has there */
    unreadable?: string[];
}

/** What a host has in the directories of the instances */
export interface FolderListing extends Omit<FolderList, 'unreadable'> {
    /** Why something cannot be read, per path */
    unreadable: Record<string, string>;
    /** Links in the directories. Nothing follows them */
    links: string[];
}

/**
 * How long the slave copies files until it asks for a new list, in ms. The files of an adapter that was changed meanwhile
 * must not wait for hours until all values of the adapter history are here
 */
const MAX_ROUND_TIME = 20_000;
/** Number of files that are looked at together */
const LIST_PARALLEL = 32;
/** Milliseconds until the master tries again to read a file that cannot be read */
const READ_RETRY_DELAY = 10 * 60_000;
/** Only the administrator can read it. It is on every disk, so also in a directory that is a whole one */
const LOST_AND_FOUND = 'lost+found';

/**
 * Get a path below the data directory
 *
 * @param folder path of a directory or file from the settings of an adapter
 * @returns the path with slashes, or null if it is somewhere else or belongs to js-controller
 */
export function normalizeFolder(folder: string): string | null {
    const normalized = path.posix.normalize(folder.replace(/\\/g, '/')).replace(/\/+$/, '');
    const [first] = normalized.split('/');
    return !first || first === '.' || first === '..' || OWN_FILES.test(first) ? null : normalized;
}

/**
 * Get the directories and files where the instances of a host store data besides the databases
 *
 * @param instances all instances
 * @param hostname name of the host
 * @param dataDir the data directory
 * @returns the paths below the data directory, and the ones that are somewhere else
 */
export function getInstanceFolders(
    instances: ioBroker.InstanceObject[],
    hostname: string,
    dataDir: string,
): { folders: string[]; skipped: string[]; shared: string[] } {
    const folders = new Set<string>();
    const skipped = new Set<string>();
    const shared = new Set<string>();
    /** The ones every host writes by itself */
    const own = new Set<string>();
    const needed = new Set<string>();
    for (const instance of instances) {
        if (!instance.common || !tools.isInstanceAssignedToHost(instance, hostname)) {
            continue;
        }
        const number = instance._id.split('.').at(-1)!;
        const { name, dataFolder, redundancy } = instance.common;
        const known = KNOWN_FOLDERS[name]?.(instance.native ?? {});
        // the settings can have the whole path
        const locate = (folder: string): string => path.resolve(dataDir, folder.replace(/%INSTANCE%/g, number));
        const isOnBoth = ['warm', 'hot'].includes(getRedundancyMode(instance.common));
        const ownOnes = new Set(isOnBoth ? (redundancy?.ownFiles ?? []).map(locate) : []);
        if (known && ownOnes.has(locate(KNOWN_FOLDERS[name]({})))) {
            // the one of the settings takes the place of the usual one
            ownOnes.add(locate(known));
        }
        for (const folder of [`${name}.${number}`, dataFolder, known, ...(redundancy?.files ?? [])]) {
            const location = folder && locate(folder);
            if (location && !ownOnes.has(location)) {
                needed.add(location);
            }
        }
        ownOnes.forEach(location => own.add(location));
    }
    for (const location of needed) {
        const relative = path.relative(dataDir, location).split(path.sep).join('/');
        const normalized = normalizeFolder(relative);
        if (own.has(location)) {
            // an instance with the mode `cold` uses the same one, but nobody may change it below the other instance
            shared.add(location);
        } else if (normalized) {
            folders.add(normalized);
        } else if (/^\.\.(\/|$)/.test(relative)) {
            skipped.add(location);
        }
    }
    return { folders: [...folders].sort(), skipped: [...skipped].sort(), shared: [...shared].sort() };
}

/**
 * List all files of the instances
 *
 * @param dataDir the data directory
 * @param folders directories and files below it
 */
export async function listFolders(dataDir: string, folders: string[]): Promise<FolderListing> {
    const files = new Map<string, FolderFile>();
    const links = new Set<string>();
    const unreadable: Record<string, string> = {};
    const add = async (name: string, isFolder: boolean): Promise<void> => {
        const file = path.join(dataDir, name);
        try {
            let info = await fs.lstat(file);
            if (info.isSymbolicLink()) {
                if (!isFolder) {
                    // it can lead anywhere, e.g. to a whole disk with videos
                    links.add(name);
                    return;
                }
                await checkLink(dataDir, file);
                info = await fs.stat(file);
            }
            if (info.isDirectory()) {
                const entries = (await fs.readdir(file)).filter(entry => !isFolder || entry !== LOST_AND_FOUND);
                for (let i = 0; i < entries.length; i += LIST_PARALLEL) {
                    await Promise.all(entries.slice(i, i + LIST_PARALLEL).map(entry => add(`${name}/${entry}`, false)));
                }
            } else if (info.isFile()) {
                const { size, mtimeMs, mode } = info;
                files.set(name, { path: name, size, mtime: Math.floor(mtimeMs), mode: mode & 0o777 });
            }
        } catch (e) {
            // everything that is not here is deleted on the slave, so only what really does not exist may be missing
            if (!isMissing(e)) {
                unreadable[name] = e.message;
            } else if (isFolder && (await hasDeadLink(dataDir, name))) {
                unreadable[name] = 'it is a link to something that does not exist';
            }
        }
    };
    for (const folder of folders) {
        await add(folder, true);
    }
    return { folders, files: [...files.values()], unreadable, links: [...links].sort() };
}

/**
 * Whether an error says that there is no such file
 *
 * @param e the error
 */
export function isMissing(e: NodeJS.ErrnoException): boolean {
    return e.code === 'ENOENT' || e.code === 'ENOTDIR';
}

/**
 * Whether a directory does not exist because it is a link, or is in one, that leads to nothing, e.g. to a disk that is
 * not there
 *
 * @param dataDir the data directory
 * @param folder path of the directory below it
 */
async function hasDeadLink(dataDir: string, folder: string): Promise<boolean> {
    let dir = dataDir;
    for (const part of folder.split('/')) {
        dir = path.join(dir, part);
        const info = await fs.lstat(dir).catch(() => null);
        if (info?.isSymbolicLink() && !(await fs.pathExists(dir))) {
            return true;
        }
    }
    return false;
}

/**
 * The directory of an instance can be a link to another disk, but not to the data directory itself or to something in it
 * that belongs to js-controller
 *
 * @param dataDir the data directory
 * @param file path of the link
 * @throws {Error} if it leads there, or to nothing
 */
async function checkLink(dataDir: string, file: string): Promise<void> {
    const [from, to] = await Promise.all([fs.realpath(dataDir), fs.realpath(file)]);
    const isIn = (dir: string, parent: string): boolean => !/^\.\.([\\/]|$)/.test(path.relative(parent, dir));
    if (isIn(from, to) || (isIn(to, from) && !normalizeFolder(path.relative(from, to)))) {
        throw new Error('it is a link to the data of js-controller');
    }
}

/**
 * Read a file that was not changed meanwhile
 *
 * @param dataDir the data directory
 * @param file the file as it was listed
 * @param isFolder whether it is one of the directories and files of the instances, so it can be a link
 * @returns the content, or null if it has changed since then. The next list has it again
 * @throws {Error} if it cannot be read
 */
export async function readFolderFile(dataDir: string, file: FolderFile, isFolder = false): Promise<Buffer | null> {
    const isSame = async (): Promise<boolean> => {
        const info = await (isFolder ? fs.stat : fs.lstat)(path.join(dataDir, file.path));
        return info.isFile() && info.size === file.size && Math.floor(info.mtimeMs) === file.mtime;
    };
    try {
        if (!normalizeFolder(file.path) || !(await isSame())) {
            return null;
        }
        const content = await fs.readFile(path.join(dataDir, file.path));
        return content.length === file.size && (await isSame()) ? content : null;
    } catch (e) {
        if (isMissing(e)) {
            return null;
        }
        throw e;
    }
}

/** The directories of the instances on the master */
export class FolderReader implements FolderSource {
    readonly #dataDir: string;
    readonly #getFolders: () => string[];
    #folders: string[] = [];
    #unreadable: Record<string, string> = {};
    #links: string[] = [];
    /** Files that were listed, but could not be read */
    readonly #failed = new Map<string, { file: FolderFile; reason: string; retryAt: number }>();

    /**
     * @param dataDir the data directory
     * @param getFolders get the directories and files of the instances, paths below the data directory
     */
    constructor(dataDir: string, getFolders: () => string[]) {
        this.#dataDir = dataDir;
        this.#getFolders = getFolders;
    }

    /** What cannot be read, with the reason. The slave keeps what it has there */
    get problems(): Record<string, string> {
        const [first, ...others] = Object.entries(this.#unreadable);
        return first
            ? {
                  [first[0]]: `cannot be read on the master${others.length ? `, and ${others.length} others` : ''}, so it is not copied: ${first[1]}`,
              }
            : {};
    }

    /** Links in the directories, they are not copied */
    get links(): string[] {
        return this.#links;
    }

    /** List all files */
    async list(): Promise<FolderList> {
        this.#folders = this.#getFolders();
        const { folders, files, unreadable, links } = await listFolders(this.#dataDir, this.#folders);
        const readable = files.filter(({ path: name, size, mtime }) => {
            const failed = this.#failed.get(name);
            if (failed?.file.size === size && failed.file.mtime === mtime && performance.now() < failed.retryAt) {
                unreadable[name] = failed.reason;
                return false;
            }
            this.#failed.delete(name);
            return true;
        });
        this.#unreadable = unreadable;
        this.#links = links;
        return { folders, files: readable, unreadable: [...Object.keys(unreadable), ...links] };
    }

    /**
     * Get the content of a file
     *
     * @param file the file as it was listed
     * @returns the content, or null if it has changed since then or cannot be read
     */
    async read(file: FolderFile): Promise<Buffer | null> {
        try {
            return await readFolderFile(this.#dataDir, file, this.#folders.includes(file.path));
        } catch (e) {
            this.#failed.set(file.path, { file, reason: e.message, retryAt: performance.now() + READ_RETRY_DELAY });
            return null;
        }
    }
}

/** Makes the directories of the instances on the slave the same as on the master */
export class FolderReceiver {
    readonly #dataDir: string;
    #backupDir: string | null = null;
    /** What this host had before it followed the master goes to the backup, everything later comes from the master */
    #isFirst = true;
    /** Whether that backup has changes the master does not know */
    #isConflict = false;
    /** The files that are too large, with their size */
    #tooLarge: FolderFile[] = [];
    /** Files this host cannot write or remove, with the reason */
    #failed = new Map<string, string>();
    /** Files of the master that arrived since the first list. They must not replace the backup of the former ones */
    readonly #received = new Set<string>();
    #progress: Record<string, FolderProgress> | null = null;
    #currentFile: string | null = null;

    /**
     * @param dataDir the data directory
     */
    constructor(dataDir: string) {
        this.#dataDir = dataDir;
    }

    /** What is in the directories and what is missing, null as long as they have not been compared */
    get progress(): Record<string, FolderProgress> | null {
        return this.#progress;
    }

    /** The file that is being copied, null if there is none */
    get currentFile(): string | null {
        return this.#currentFile;
    }

    /** Why files are missing, per file */
    get problems(): Record<string, string> {
        const [first, ...others] = this.#failed;
        return {
            ...Object.fromEntries(
                this.#tooLarge.map(({ path: name, size }) => [
                    name,
                    `the file is too large to be copied (${Math.round(size / 1024 / 1024)} MB)`,
                ]),
            ),
            // with a full disk it can be all of them
            ...(first && {
                [first[0]]: `the file cannot be copied${others.length ? `, and ${others.length} others` : ''}: ${first[1]}`,
            }),
        };
    }

    /** What this host had before has changes the master does not know, so its backup must not be removed later */
    async keepBackup(): Promise<void> {
        this.#isConflict = true;
        if (!this.#isFirst) {
            await this.#moveBackup();
        }
    }

    /** Move the backup to the ones that are kept */
    async #moveBackup(): Promise<void> {
        const from = this.#backupDir;
        this.#backupDir = null;
        if (from) {
            await fs.move(from, await createBackupDir(this.#dataDir, 'folders', true));
        }
    }

    /**
     * Take over what the master has
     *
     * @param list what the master has
     * @param fetch get the content of a file, null if it has changed meanwhile
     * @param isOutdated whether there is a newer list, so this one ends
     * @returns whether this host has everything now, and whether it has stopped before the end
     */
    async apply(
        list: FolderList,
        fetch: (file: FolderFile) => Promise<Buffer | null>,
        isOutdated: () => boolean = () => false,
    ): Promise<{ isComplete: boolean; hasMore: boolean }> {
        const folders = list.folders.filter(folder => normalizeFolder(folder) === folder);
        const local = new Map((await listFolders(this.#dataDir, folders)).files.map(file => [file.path, file]));
        const isBelow = (name: string): boolean =>
            normalizeFolder(name) === name && folders.some(folder => name === folder || name.startsWith(`${folder}/`));
        const files = list.files.filter(file => isBelow(file.path));
        this.#tooLarge = files.filter(({ size }) => size > MAX_FILE_SIZE);
        const failed = new Map<string, string>();
        // one file must not stop the copy of all others
        const attempt = async (name: string, action: () => Promise<void>): Promise<void> => {
            try {
                await action();
            } catch (e) {
                failed.set(name, e.message);
            }
        };

        const names = new Set(files.map(file => file.path));
        const unreadable = list.unreadable ?? [];
        const isUnreadable = (name: string): boolean =>
            unreadable.some(item => name === item || name.startsWith(`${item}/`));
        for (const name of local.keys()) {
            if (!names.has(name) && !isUnreadable(name)) {
                await attempt(name, () => this.#remove(name));
            }
        }
        const different = files.filter(file => {
            const own = local.get(file.path);
            const isSame = own?.size === file.size && Math.abs(own.mtime - file.mtime) < TIME_TOLERANCE;
            return !isSame && file.size <= MAX_FILE_SIZE;
        });
        const progress = countFiles(folders, files, different);
        this.#progress = progress;
        let isComplete = true;
        let hasMore = false;
        let hasProgress = false;
        const checked = new Set<string>();
        const end = performance.now() + MAX_ROUND_TIME;
        // the ones that did not work the last time must not keep the others waiting
        const sorted = sortByFolder(different, folders);
        const [others, again] = [false, true].map(isFailed =>
            sorted.filter(({ path: name }) => this.#failed.has(name) === isFailed),
        );
        for (const file of [...others, ...again]) {
            if (isOutdated() || performance.now() >= end) {
                hasMore = true;
                break;
            }
            this.#currentFile = file.path;
            const content = await fetch(file);
            if (content) {
                await attempt(file.path, async () => {
                    await this.#removeLinks(file.path, folders, checked);
                    await this.#write(file, content, local.has(file.path));
                });
                hasProgress ||= !failed.has(file.path);
                if (!failed.has(file.path)) {
                    const entry = progress[getFolder(file.path, progress)!];
                    entry.missingFiles--;
                    entry.missingSize -= file.size;
                }
            } else {
                isComplete = false;
            }
        }
        this.#currentFile = null;
        await fs.remove(path.join(this.#dataDir, TEMP_DIR)).catch(() => {});
        if (hasMore) {
            // the others were not tried
            const isOpen = new Set(different.map(({ path: name }) => name));
            for (const [name, reason] of this.#failed) {
                if (isOpen.has(name) && !failed.has(name)) {
                    failed.set(name, reason);
                }
            }
        }
        this.#failed = failed;
        isComplete &&= !hasMore && !failed.size;
        // with a full disk nothing works, and it would start again and again without a pause
        hasMore &&= hasProgress || isOutdated();
        if (isComplete) {
            this.#isFirst = false;
            this.#received.clear();
            if (this.#isConflict) {
                await this.#moveBackup();
            }
        }
        return { isComplete, hasMore };
    }

    /**
     * Remove links from the path of a file. The master has directories there, and through a link nobody would see what is
     * different. What they lead to stays
     *
     * @param name path of the file
     * @param folders the directories of the instances, they can be links to another disk
     * @param checked directories without a link, new ones are added
     */
    async #removeLinks(name: string, folders: string[], checked: Set<string>): Promise<void> {
        if (folders.includes(name)) {
            return;
        }
        for (let dir = path.posix.dirname(name); dir !== '.' && !folders.includes(dir); dir = path.posix.dirname(dir)) {
            if (checked.has(dir)) {
                return;
            }
            checked.add(dir);
            const file = path.join(this.#dataDir, dir);
            const info = await fs.lstat(file).catch(() => null);
            if (info?.isSymbolicLink()) {
                await fs.unlink(file);
            }
        }
    }

    /**
     * Write a file so that nobody can see only a part of it
     *
     * @param file the file
     * @param content its content
     * @param isExisting whether this host has another version of it
     */
    async #write(file: FolderFile, content: Buffer, isExisting: boolean): Promise<void> {
        const target = path.join(this.#dataDir, file.path);
        const temporary = path.join(this.#dataDir, TEMP_DIR, 'file');
        const time = file.mtime / 1_000;
        await fs.outputFile(temporary, content, { mode: file.mode });
        await fs.utimes(temporary, time, time);
        if (isExisting && this.#isFirst) {
            await this.#remove(file.path);
        }
        await fs.ensureDir(path.dirname(target));
        // it cannot just be renamed if the directory is on another disk, or if an empty directory has this name
        await fs.rename(temporary, target).catch(async () => {
            await fs.rmdir(target).catch(() => {});
            await fs.move(temporary, target, { overwrite: true });
        });
        if (this.#isFirst) {
            this.#received.add(file.path);
        }
    }

    /**
     * Remove a file, or move it to the backup if it is not from the master
     *
     * @param name path of the file
     */
    async #remove(name: string): Promise<void> {
        const file = path.join(this.#dataDir, name);
        if (this.#isFirst && !this.#received.has(name)) {
            this.#backupDir ??= await createBackupDir(this.#dataDir, 'folders');
            await fs.move(file, path.join(this.#backupDir, name), { overwrite: true });
        } else {
            await fs.remove(file);
        }
    }
}

/**
 * Get the directory of an instance a file is in. If one is in another one, it is the inner one
 *
 * @param name path of the file
 * @param folders the directories, as attributes
 */
function getFolder(name: string, folders: Record<string, unknown>): string | null {
    for (let dir = name; ; dir = dir.slice(0, dir.lastIndexOf('/'))) {
        if (Object.hasOwn(folders, dir)) {
            return dir;
        }
        if (!dir.includes('/')) {
            return null;
        }
    }
}

/**
 * Count what there is in the directories of the instances, and what is missing here
 *
 * @param folders the directories
 * @param files the files of the master
 * @param different the ones that are not the same here
 */
function countFiles(folders: string[], files: FolderFile[], different: FolderFile[]): Record<string, FolderProgress> {
    const progress = Object.fromEntries(
        folders.map((folder): [string, FolderProgress] => [
            folder,
            { files: 0, size: 0, missingFiles: 0, missingSize: 0 },
        ]),
    );
    for (const { path: name, size } of files) {
        const entry = progress[getFolder(name, progress)!];
        entry.files++;
        entry.size += size;
    }
    for (const { path: name, size } of different) {
        const entry = progress[getFolder(name, progress)!];
        entry.missingFiles++;
        entry.missingSize += size;
    }
    return progress;
}

/**
 * Sort files so that the directories with the least data to copy are the first ones. Adapters with a few small files,
 * e.g. the devices of Zigbee, do not have to wait for the ones with thousands
 *
 * @param files the files
 * @param folders the directories, every file is in one of them
 */
function sortByFolder(files: FolderFile[], folders: string[]): FolderFile[] {
    const sorted = folders
        .map(folder => {
            const group = files.filter(({ path: name }) => name === folder || name.startsWith(`${folder}/`));
            return { group, size: group.reduce((sum, { size }) => sum + size, 0) };
        })
        .sort((a, b) => a.size - b.size)
        .flatMap(({ group }) => group);
    // a directory can be in another one
    return [...new Set(sorted)];
}
