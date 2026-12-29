import path from 'node:path';
import { createHash } from 'node:crypto';
import fs from 'fs-extra';
import { create } from 'tar';
import { flushToDisk, INSTALLED_LIST, isNpmRunning, readPackageList, type PackageList } from './packageList.js';

/** The installed adapters with their packages on the master */
export interface PackageSource {
    /** Get something that changes with every installation, and how long ago the last one was, in ms */
    getRevision: () => Promise<{ revision: string; age: number }>;
    /** Whether npm is working right now, so the packages may not be complete */
    isChanging: () => Promise<boolean>;
    /** Wait until everything npm has written is really on the disk */
    flush: () => Promise<void>;
    /** List what is installed, with an ID of its content */
    list: () => Promise<{ id: string; list: PackageList | null }>;
    /**
     * Get the size of packages
     *
     * @param paths their paths
     */
    getSize: (paths: string[]) => Promise<number>;
    /**
     * Read the files of a package, without the packages in it
     *
     * @param path its path
     * @param onFile called for every file
     */
    read: (path: string, onFile: () => void) => AsyncIterable<Uint8Array>;
}

/** Reads what npm has installed on this host */
export class PackageReader implements PackageSource {
    readonly #rootDir: string;
    readonly #controller: string;

    /**
     * @param rootDir root directory of ioBroker
     * @param controller version of js-controller
     */
    constructor(rootDir: string, controller: string) {
        this.#rootDir = rootDir;
        this.#controller = controller;
    }

    /** Get something that changes with every installation, and how long ago the last one was, in ms */
    async getRevision(): Promise<{ revision: string; age: number }> {
        const info = await fs.stat(path.join(this.#rootDir, INSTALLED_LIST)).catch(() => null);
        return info
            ? { revision: `${info.mtimeMs}/${info.size}`, age: Date.now() - info.mtimeMs }
            : { revision: 'none', age: Infinity };
    }

    /** Whether npm is working right now, so the packages may not be complete */
    isChanging(): Promise<boolean> {
        return isNpmRunning(this.#rootDir);
    }

    /** Wait until everything npm has written is really on the disk */
    flush(): Promise<void> {
        return flushToDisk(this.#rootDir);
    }

    /** List what is installed, with an ID of its content */
    async list(): Promise<{ id: string; list: PackageList | null }> {
        const list = await readPackageList(this.#rootDir, this.#controller);
        return { id: createHash('sha1').update(JSON.stringify(list)).digest('hex'), list };
    }

    /**
     * Get the size of packages
     *
     * @param paths their paths
     */
    async getSize(paths: string[]): Promise<number> {
        let sum = 0;
        for (const name of paths) {
            sum += await getDirectorySize(path.join(this.#rootDir, name));
        }
        return sum;
    }

    /**
     * Read the files of a package, without the packages in it
     *
     * @param name its path
     * @param onFile called for every file
     * @yields {Uint8Array} the parts of the archive
     */
    async *read(name: string, onFile: () => void): AsyncGenerator<Uint8Array> {
        const cwd = path.join(this.#rootDir, name);
        // what is outside of the package is not the same on the other host
        const links = new Set(await findOuterLinks(cwd));
        yield* create(
            {
                cwd,
                strict: true,
                filter: file => {
                    const inner = path.posix.normalize(file);
                    return inner !== 'node_modules' && !links.has(inner);
                },
                onWriteEntry: entry => {
                    if (entry.type !== 'Directory') {
                        onFile();
                    }
                },
            },
            ['.'],
        );
    }
}

/**
 * Find the links of a package that lead out of it, e.g. the one to Python that is left after a native module was built
 *
 * @param dir its directory
 * @param inner path of a directory in it
 * @returns the paths of the links, relative to the package
 */
async function findOuterLinks(dir: string, inner = ''): Promise<string[]> {
    const found: string[] = [];
    for (const entry of await fs.readdir(path.join(dir, inner), { withFileTypes: true }).catch(() => [])) {
        const name = path.posix.join(inner, entry.name);
        if (entry.isDirectory() && name !== 'node_modules') {
            found.push(...(await findOuterLinks(dir, name)));
        } else if (entry.isSymbolicLink()) {
            const target = path.relative(dir, path.resolve(dir, inner, await fs.readlink(path.join(dir, name))));
            if (target.startsWith('..') || path.isAbsolute(target)) {
                found.push(name);
            }
        }
    }
    return found;
}

/**
 * Get the size of all files of a package, without the packages in it
 *
 * @param dir its directory
 */
async function getDirectorySize(dir: string): Promise<number> {
    let sum = 0;
    for (const entry of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
        const file = path.join(dir, entry.name);
        if (entry.isFile()) {
            sum += (await fs.stat(file).catch(() => null))?.size ?? 0;
        } else if (entry.isDirectory()) {
            // only the ones directly in the package are packages of their own
            sum += entry.name === 'node_modules' ? 0 : await getDirectorySize(file);
        }
    }
    return sum;
}
