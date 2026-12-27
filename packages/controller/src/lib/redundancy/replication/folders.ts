import path from 'node:path';
import fs from 'fs-extra';
import { tools } from '@iobroker/js-controller-common';
import { createBackupDir } from './backups.js';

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
}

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
 */
export function getInstanceFolders(instances: ioBroker.InstanceObject[], hostname: string): string[] {
    const folders = new Set<string>();
    for (const instance of instances) {
        if (!instance.common || !tools.isInstanceAssignedToHost(instance, hostname)) {
            continue;
        }
        const number = instance._id.split('.').at(-1)!;
        const { name, dataFolder, redundancy } = instance.common;
        const known = KNOWN_FOLDERS[name]?.(instance.native ?? {});
        for (const folder of [`${name}.${number}`, dataFolder, known, ...(redundancy?.files ?? [])]) {
            const normalized = folder && normalizeFolder(folder.replace(/%INSTANCE%/g, number));
            if (normalized) {
                folders.add(normalized);
            }
        }
    }
    return [...folders].sort();
}

/**
 * List all files of the instances
 *
 * @param dataDir the data directory
 * @param folders directories and files below it
 */
export async function listFolders(dataDir: string, folders: string[]): Promise<FolderList> {
    const files = new Map<string, FolderFile>();
    const add = async (name: string): Promise<void> => {
        const info = await fs.lstat(path.join(dataDir, name)).catch(() => null);
        if (info?.isDirectory()) {
            for (const entry of await fs.readdir(path.join(dataDir, name)).catch(() => [])) {
                await add(`${name}/${entry}`);
            }
        } else if (info?.isFile()) {
            const { size, mtimeMs, mode } = info;
            files.set(name, { path: name, size, mtime: Math.floor(mtimeMs), mode: mode & 0o777 });
        }
    };
    for (const folder of folders) {
        await add(folder);
    }
    return { folders, files: [...files.values()] };
}

/**
 * Read a file that was not changed meanwhile
 *
 * @param dataDir the data directory
 * @param file the file as it was listed
 * @returns the content, or null if it has changed since then. The next list has it again
 */
export async function readFolderFile(dataDir: string, file: FolderFile): Promise<Buffer | null> {
    const isSame = async (): Promise<boolean> => {
        const info = await fs.lstat(path.join(dataDir, file.path));
        return info.isFile() && info.size === file.size && Math.floor(info.mtimeMs) === file.mtime;
    };
    try {
        if (!normalizeFolder(file.path) || !(await isSame())) {
            return null;
        }
        const content = await fs.readFile(path.join(dataDir, file.path));
        return content.length === file.size && (await isSame()) ? content : null;
    } catch {
        return null;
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

    /**
     * @param dataDir the data directory
     */
    constructor(dataDir: string) {
        this.#dataDir = dataDir;
    }

    /** Why files are missing, per file */
    get problems(): Record<string, string> {
        return Object.fromEntries(
            this.#tooLarge.map(({ path: name, size }) => [
                name,
                `the file is too large to be copied (${Math.round(size / 1024 / 1024)} MB)`,
            ]),
        );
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
     * @returns whether this host has everything now
     */
    async apply(list: FolderList, fetch: (file: FolderFile) => Promise<Buffer | null>): Promise<boolean> {
        const folders = list.folders.filter(folder => normalizeFolder(folder) === folder);
        const local = new Map((await listFolders(this.#dataDir, folders)).files.map(file => [file.path, file]));
        const isBelow = (name: string): boolean =>
            normalizeFolder(name) === name && folders.some(folder => name === folder || name.startsWith(`${folder}/`));
        const files = list.files.filter(file => isBelow(file.path));
        this.#tooLarge = files.filter(({ size }) => size > MAX_FILE_SIZE);
        let isComplete = true;

        const names = new Set(files.map(file => file.path));
        for (const name of local.keys()) {
            if (!names.has(name)) {
                await this.#remove(name);
            }
        }
        for (const file of files) {
            const own = local.get(file.path);
            const isSame = own?.size === file.size && Math.abs(own.mtime - file.mtime) < TIME_TOLERANCE;
            if (isSame || file.size > MAX_FILE_SIZE) {
                continue;
            }
            const content = await fetch(file);
            if (content) {
                await this.#write(file, content, !!own);
            } else {
                isComplete = false;
            }
        }
        await fs.remove(path.join(this.#dataDir, TEMP_DIR));
        if (isComplete) {
            this.#isFirst = false;
            if (this.#isConflict) {
                await this.#moveBackup();
            }
        }
        return isComplete;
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
        await fs.rename(temporary, target);
    }

    /**
     * Remove a file, or move it to the backup if it is not from the master
     *
     * @param name path of the file
     */
    async #remove(name: string): Promise<void> {
        const file = path.join(this.#dataDir, name);
        if (this.#isFirst) {
            this.#backupDir ??= await createBackupDir(this.#dataDir, 'folders');
            await fs.move(file, path.join(this.#backupDir, name), { overwrite: true });
        } else {
            await fs.remove(file);
        }
    }
}
