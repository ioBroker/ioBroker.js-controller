import os from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import fs from 'fs-extra';
import { tools } from '@iobroker/js-controller-common';
import type { InternalLogger } from '@iobroker/js-controller-common-db/tools';
import type { InstanceSource } from './standbyInstances.js';

/** Milliseconds between two checks whether something has to be read */
const CHECK_INTERVAL = 5_000;
/** Milliseconds until everything is read again, so that the system does not drop it in favor of other files */
const READ_INTERVAL = 15 * 60_000;
/** Part of the available memory that is used at most */
const MAX_MEMORY_SHARE = 0.5;
/** Files a program consists of. Declarations of types, maps and texts are not needed to run it */
const PROGRAM_FILE = /(?<!\.d)\.(?:[cm]?[jt]s|json|node|wasm)$/;
/** Folders of an adapter with files for the browser. They would be the biggest part, and it does not need them to start */
const WEB_FOLDERS = ['admin', 'adminWww', 'www', 'widgets'];
/** Bytes that are read at once */
const BUFFER_SIZE = 256 * 1024;
/** After this number of files there is a pause of `PAUSE` milliseconds, as this host has something else to do too */
const FILES_WITHOUT_PAUSE = 50;
const PAUSE = 20;
/** Reading must not count as an access, otherwise the system would write the time of it for each file once per day */
const READ_FLAGS = fs.constants.O_RDONLY | (fs.constants.O_NOATIME ?? 0);

/** Options of the {@link ProgramCache} */
export interface ProgramCacheOptions {
    /** Where the instances come from */
    source: InstanceSource;
    /** Name of this host, it is the same on both hosts */
    hostname: string;
    /** Whether this host has all data of the master */
    isSynchronized: () => boolean;
    /** Logger */
    logger: InternalLogger;
    /** Prefix of all log messages */
    logPrefix: string;
    /** Get the folders of the js-controller and of these adapters, only for tests */
    getFolders?: (adapters: string[]) => (string | null)[];
    /** Get the available memory in bytes, only for tests */
    getFreeMemory?: () => number;
    /** Milliseconds between two checks whether something has to be read, only for tests */
    checkInterval?: number;
}

/**
 * Reads the programs of all instances on the slave of a redundant pair from time to time. The system then has their
 * files in its memory, and they start much faster after this host has taken over: a hard disk or an SD card needs many
 * seconds for thousands of small files. It costs no memory that something else needs, as the system drops the files
 * then
 */
export class ProgramCache {
    readonly #options: ProgramCacheOptions;
    #timer: NodeJS.Timeout | null = null;
    #isBusy = false;
    /** The adapters that were read, null if they have to be read again in any case */
    #adapters: string | null = null;
    #readAt = -Infinity;
    /** Cancels the reading as soon as this host is not the slave anymore */
    #abort = new AbortController();

    /**
     * @param options the options
     */
    constructor(options: ProgramCacheOptions) {
        this.#options = options;
    }

    /** Read the programs as soon as this host has all data */
    start(): void {
        if (!this.#timer) {
            this.#abort = new AbortController();
            this.#timer = setInterval(() => void this.#check(), this.#options.checkInterval ?? CHECK_INTERVAL);
        }
    }

    /** This host is not the slave anymore, the disk is needed for something else now */
    stop(): void {
        if (this.#timer) {
            clearInterval(this.#timer);
            this.#timer = null;
        }
        this.#abort.abort();
    }

    /** Programs were installed, they have to be read again */
    refresh(): void {
        this.#adapters = null;
    }

    async #check(): Promise<void> {
        const { isSynchronized, logger, logPrefix } = this.#options;
        if (this.#isBusy || !isSynchronized()) {
            return;
        }
        const names = this.#getAdapters();
        const adapters = names.join();
        if (adapters === this.#adapters && performance.now() - this.#readAt < READ_INTERVAL) {
            return;
        }
        this.#isBusy = true;
        this.#adapters = adapters;
        try {
            const { files, size, isComplete } = await this.#read(names);
            logger.debug(
                `${logPrefix} Read ${files} files (${Math.round(size / 1024 / 1024)} MB) of the programs of ${names.length} adapters to start them faster${isComplete ? '' : ', there is not enough memory for the others'}`,
            );
        } catch (e) {
            logger.debug(`${logPrefix} Cannot read the programs of the adapters: ${e.message}`);
        } finally {
            this.#readAt = performance.now();
            this.#isBusy = false;
        }
    }

    /** Get the adapters that will be started on this host, admin first as the controller does it */
    #getAdapters(): string[] {
        const { source, hostname } = this.#options;
        const names = source
            .getInstances()
            .filter(instance => instance.common?.enabled && tools.isInstanceAssignedToHost(instance, hostname))
            .map(instance => instance.common.name);
        return [...new Set(names)].sort((a, b) => Number(b === 'admin') - Number(a === 'admin') || a.localeCompare(b));
    }

    /**
     * Read the programs of the js-controller and of adapters with everything they depend on
     *
     * @param names names of the adapters
     */
    async #read(names: string[]): Promise<{ files: number; size: number; isComplete: boolean }> {
        const { getFolders = getProgramFolders, getFreeMemory = os.freemem } = this.#options;
        const { signal } = this.#abort;
        const maxSize = getFreeMemory() * MAX_MEMORY_SHARE;
        const buffer = Buffer.allocUnsafe(BUFFER_SIZE);
        const known = new Set<string>();
        const result = { files: 0, size: 0, isComplete: true };
        for (const folder of getFolders(names)) {
            for await (const file of folder ? getProgramFiles(folder, known) : []) {
                if (signal.aborted || result.size >= maxSize) {
                    return { ...result, isComplete: false };
                }
                result.size += await readFile(file, buffer);
                result.files++;
                if (result.files % FILES_WITHOUT_PAUSE === 0) {
                    await wait(PAUSE);
                }
            }
        }
        return result;
    }
}

/**
 * Get the folders of the js-controller and of adapters
 *
 * @param adapters names of the adapters
 */
function getProgramFolders(adapters: string[]): (string | null)[] {
    return [tools.getControllerDir(), ...adapters.map(name => tools.getAdapterDir(name))];
}

/**
 * Get the files of a package and of all packages it depends on
 *
 * @param folder folder of the package
 * @param known the folders of all packages that do not have to be read anymore, new ones are added
 * @yields {string} paths of the files
 */
async function* getProgramFiles(folder: string, known: Set<string>): AsyncGenerator<string> {
    const waiting = [folder];
    for (let next = waiting.shift(); next; next = waiting.shift()) {
        let dir: string;
        let packageJson: { dependencies?: Record<string, string>; optionalDependencies?: Record<string, string> };
        try {
            dir = await fs.realpath(next);
            if (known.has(dir)) {
                continue;
            }
            known.add(dir);
            packageJson = await fs.readJSON(path.join(dir, 'package.json'));
        } catch {
            // it is just being installed
            continue;
        }
        yield* getFiles(dir, true);
        for (const name of Object.keys({ ...packageJson.dependencies, ...packageJson.optionalDependencies })) {
            const dependency = await findPackage(dir, name);
            dependency && waiting.push(dependency);
        }
    }
}

/**
 * Get the files of a folder that belong to the program
 *
 * @param dir the folder
 * @param isPackage whether it is the main folder of a package
 * @yields {string} paths of the files
 */
async function* getFiles(dir: string, isPackage: boolean): AsyncGenerator<string> {
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    const isAdapter = isPackage && entries.some(({ name }) => name === 'io-package.json');
    for (const entry of entries) {
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            if (entry.name !== 'node_modules' && !(isAdapter && WEB_FOLDERS.includes(entry.name))) {
                yield* getFiles(file, false);
            }
        } else if (entry.isFile() && PROGRAM_FILE.test(entry.name)) {
            yield file;
        }
    }
}

/**
 * Find a package like Node.js does it
 *
 * @param from folder of the package that needs it
 * @param name name of the package
 * @returns its folder, or null if it is not installed, e.g. an optional one
 */
async function findPackage(from: string, name: string): Promise<string | null> {
    for (let dir = from; ; dir = path.dirname(dir)) {
        const folder = path.join(dir, 'node_modules', name);
        if (await fs.pathExists(path.join(folder, 'package.json'))) {
            return folder;
        }
        if (dir === path.dirname(dir)) {
            return null;
        }
    }
}

/**
 * Read a file only to have it in the memory of the system
 *
 * @param file path of the file
 * @param buffer where to read it to
 * @returns its size
 */
async function readFile(file: string, buffer: Buffer): Promise<number> {
    let handle: number | null = null;
    let size = 0;
    try {
        // not counting the access is only allowed for own files
        handle = await fs.open(file, READ_FLAGS).catch(() => fs.open(file, fs.constants.O_RDONLY));
        let bytesRead: number;
        do {
            ({ bytesRead } = await fs.read(handle, buffer, 0, buffer.length, null));
            size += bytesRead;
        } while (bytesRead === buffer.length);
    } catch {
        // it is just being replaced
    } finally {
        handle !== null && (await fs.close(handle).catch(() => {}));
    }
    return size;
}
