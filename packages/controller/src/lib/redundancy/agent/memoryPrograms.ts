/**
 * If a host has too little memory, e.g. while an adapter is installed, Linux removes the code of running programs from
 * the memory and reads it again from the disk when it is needed. At this moment the disk has the most to do, so the agent
 * would hang for more than a second, and this host would lose its role although it works.
 *
 * So the agent starts itself again from a copy of its programs in a file system that only exists in the memory. Linux
 * cannot remove anything there.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Directory with the copy, only set in the process that was started from it */
const DIRECTORY_ENV = 'IOB_REDUNDANCY_PROGRAMS';
/** Name of the directories */
const DIRECTORY_PREFIX = 'iobroker-programs-';
/** Programs the agent starts */
const USED_PROGRAMS = ['ip', 'ping', 'arping'];
/** Where they can be. Many systems do not allow to start programs from the first one */
const LOCATIONS = ['/run/iobroker-redundancy', '/dev/shm'];
/** Type of a file system that is only in the memory */
const TMPFS_MAGIC = 0x01021994;
/** The copy needs about 130 MB, a host with less memory than this has nothing left for it, in bytes */
const MIN_MEMORY = 1.5 * 1024 ** 3;

/** A program with the arguments it always needs */
export type ProgramCall = [file: string, ...args: string[]];

/** Options for {@link copyPrograms} */
export interface CopyOptions {
    /** The program that loads all others with their libraries */
    loader: string;
    /** The programs. The first one is used to find out whether it works, and has to know `--version` */
    programs: string[];
    /** Directories that can be used, the first one that works is taken */
    locations?: string[];
}

/**
 * Get how a program is started, from the memory if there is a copy. Do not keep the answer, as Linux can remove the files
 * of a user who logs out
 *
 * @param name name of the program
 * @param directory directory with the copy, only for tests
 */
export function getProgramCall(name: string, directory = process.env[DIRECTORY_ENV]): ProgramCall {
    if (directory) {
        try {
            const files = fs.readdirSync(directory);
            const loader = files.find(file => isLoader(file));
            if (loader && files.includes(name)) {
                return [path.join(directory, loader), '--library-path', directory, path.join(directory, name)];
            }
        } catch {
            // it was removed
        }
    }
    return [name];
}

/**
 * Find a program like the shell does
 *
 * @param name name of the program
 * @returns null if it is not installed, or if another program does its work, e.g. BusyBox
 */
function findProgram(name: string): string | null {
    const file = (process.env.PATH ?? '')
        .split(path.delimiter)
        .map(directory => path.join(directory, name))
        .find(program => fs.existsSync(program));
    const realFile = file && fs.realpathSync(file);
    return realFile && path.basename(realFile) === name ? realFile : null;
}

/**
 * Whether a file is the loader, e.g. `ld-linux-aarch64.so.1`
 *
 * @param file name or path of the file
 */
export function isLoader(file: string): boolean {
    return /^ld[-\d].*\.so(\.\d+)*$/.test(path.basename(file));
}

/**
 * Get the libraries of a program
 *
 * @param loader the loader
 * @param program path of the program
 * @returns the name the program knows, with the path of the file
 */
function getLibraries(loader: string, program: string): [name: string, file: string][] {
    const output = execFileSync(loader, ['--list', program], { encoding: 'utf8', timeout: 10_000 });
    // `libc.so.6 => /lib/x86_64-linux-gnu/libc.so.6 (0x00007f...)`
    return [...output.matchAll(/^\s*(\S+) => (\/.*) \(0x\w+\)$/gm)].map(([, name, file]) => [name, file]);
}

/**
 * Copy programs with everything they need into the memory
 *
 * @param options what is needed
 * @returns the directory with the copy
 * @throws {Error} if it is not possible on this host
 */
export function copyPrograms(options: CopyOptions): string {
    const { loader, programs, locations = LOCATIONS } = options;
    const files = new Map<string, string>([[path.basename(loader), loader]]);
    for (const program of programs) {
        files.set(path.basename(program), program);
        getLibraries(loader, program).forEach(([name, file]) => files.set(path.basename(name), file));
    }
    const size = [...files.values()].reduce((sum, file) => sum + fs.statSync(file).size, 0);
    const reasons: string[] = [];
    for (const location of locations) {
        let directory: string | null = null;
        try {
            const { type, bavail, bsize } = fs.statfsSync(location);
            if (type !== TMPFS_MAGIC) {
                throw new Error('it is not in the memory');
            }
            if (bavail * bsize < size) {
                throw new Error('it has not enough space');
            }
            // nobody else can write into it
            directory = fs.mkdtempSync(path.join(location, DIRECTORY_PREFIX));
            for (const [name, file] of files) {
                const copy = path.join(directory, name);
                fs.copyFileSync(file, copy);
                fs.chmodSync(copy, 0o500);
            }
            const [call, ...args] = getProgramCall(path.basename(programs[0]), directory);
            const { error, status, signal } = spawnSync(call, [...args, '--version'], { timeout: 10_000 });
            if (error || status !== 0) {
                throw new Error(`programs cannot be started there, ${error?.message ?? `code ${status ?? signal}`}`);
            }
            return directory;
        } catch (e) {
            reasons.push(`${location}: ${e.message}`);
            directory && fs.rmSync(directory, { recursive: true, force: true });
        }
    }
    throw new Error(reasons.join(', '));
}

/**
 * Remove the copies of former processes of this user
 *
 * @param locations directories that can have some
 */
export function removeOldCopies(locations = LOCATIONS): void {
    for (const location of locations) {
        let names: string[] = [];
        try {
            names = fs.readdirSync(location).filter(name => name.startsWith(DIRECTORY_PREFIX));
        } catch {
            // it does not exist
        }
        for (const name of names) {
            const directory = path.join(location, name);
            try {
                if (fs.lstatSync(directory).uid === process.getuid?.()) {
                    fs.rmSync(directory, { recursive: true, force: true });
                }
            } catch {
                // the next start tries it again
            }
        }
    }
}

/** Whether this process was started from the memory */
export function isInMemory(): boolean {
    return !!process.env[DIRECTORY_ENV];
}

/**
 * Start this process again from the memory. It keeps its ID, so the service manager does not notice it
 *
 * @param log called with the reason if it stays as it is
 */
export function restartInMemory(log: (message: string) => void): void {
    if (isInMemory()) {
        return;
    }
    let directory: string | null = null;
    try {
        if (os.totalmem() < MIN_MEMORY) {
            throw new Error('this host has less than 2 GB');
        }
        const loader = fs.realpathSync('/proc/self/exe');
        if (!isLoader(loader)) {
            throw new Error('Node.js was not started by the loader');
        }
        const node = fs.realpathSync(process.argv0);
        const programs = USED_PROGRAMS.map(findProgram).filter(file => file !== null);
        directory = copyPrograms({ loader, programs: [node, ...programs] });
        const call = getProgramCall(path.basename(node), directory);
        process.execve!(call[0], [...call, ...process.execArgv, ...process.argv.slice(1)], {
            ...process.env,
            [DIRECTORY_ENV]: directory,
        });
    } catch (e) {
        directory && fs.rmSync(directory, { recursive: true, force: true });
        log(
            `The programs of this service stay on the disk, so it can hang if there is too little memory: ${e.message}`,
        );
    }
}
