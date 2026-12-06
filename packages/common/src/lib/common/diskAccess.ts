/**
 * What a path selected on the disk of the host is for, and whether it may be selected for that
 *
 * `readDiskDir` lists what the user of ioBroker may read. Which of it may be selected depends on what the adapter does
 * with the path, given as `access` of the request:
 *
 * - `read` (default): every listed entry. The adapter reads it with the rights of the user of ioBroker anyway.
 * - `write`: a folder or a file the adapter writes to, and maybe cleans up, e.g. a folder for recordings, backups or a
 *   temporary folder. It must be writable for the user of ioBroker, and it must not be the installation of ioBroker
 *   (except the data directory of the own instance), a folder of the operating system or a folder that contains one of
 *   them, e.g. `/`, `/opt` or the home directory of the user of ioBroker: cleaning it up would delete them.
 * - `execute`: a program the adapter runs, e.g. ffmpeg. A file the user of ioBroker may execute, not in the file
 *   storage `iobroker-data/files`, to which users upload files.
 *
 * This keeps a user from selecting a path by mistake that the adapter then destroys, or a program that others can
 * replace. It is no access control: an administrator may type any path, and the adapter has to check it again.
 */
import { constants as fsConstants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { isInside } from './diskPaths.js';

/** What a selected path is for: read by the adapter, written to (and maybe cleaned up) or executed */
export type DiskAccess = 'read' | 'write' | 'execute';

/** All values of {@link DiskAccess} */
export const DISK_ACCESSES: readonly DiskAccess[] = ['read', 'write', 'execute'];

/** Where the installation of ioBroker is on this host, as the rules of {@link checkDiskAccess} need it */
export interface DiskAccessDirs {
    /** The `iobroker-data` directory */
    dataDir: string;
    /** The directory of the installation, e.g. `/opt/iobroker` */
    rootDir: string;
    /** The home directory of the user ioBroker runs as */
    homeDir: string;
}

/** The directories the rules of {@link checkDiskAccess} compare with, all as real paths */
export interface DiskAccessContext {
    /** Nothing in these may be written to, and no folder that contains one of them */
    protectedDirs: string[];
    /** Exceptions inside the protected directories: the data directories of the own instance */
    writableDirs: string[];
    /** No program may be executed from these */
    noExecuteDirs: string[];
}

const isWindows = process.platform === 'win32';

/** Namespace of an instance, e.g. `myAdapter.0` */
const INSTANCE_NAMESPACE = /^[a-z0-9_-]+\.\d+$/i;

/**
 * The folders of the operating system that no adapter writes to
 */
function getSystemDirs(): string[] {
    if (isWindows) {
        return [
            process.env.SystemRoot || 'C:\\Windows',
            process.env.ProgramFiles || 'C:\\Program Files',
            process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)',
        ];
    }
    return [
        '/bin',
        '/boot',
        '/dev',
        '/etc',
        '/lib',
        '/lib32',
        '/lib64',
        '/libx32',
        '/proc',
        '/root',
        '/run',
        '/sbin',
        '/sys',
        '/usr',
    ];
}

/**
 * The real path of a directory, the path itself if it does not exist
 *
 * @param dir absolute path
 */
async function realDir(dir: string): Promise<string> {
    try {
        return await fs.realpath(dir);
    } catch {
        return path.resolve(dir);
    }
}

/**
 * Collect the directories the rules compare with
 *
 * @param dirs where the installation of ioBroker is on this host
 * @param instance namespace of the instance the path is selected for, e.g. `myAdapter.0`: its data directories may be
 *        written to
 */
export async function createDiskAccessContext(dirs: DiskAccessDirs, instance?: string): Promise<DiskAccessContext> {
    const dataDir = await realDir(dirs.dataDir);
    const homeDir = await realDir(dirs.homeDir);
    const protectedDirs = await Promise.all(
        [
            ...getSystemDirs(),
            dirs.rootDir,
            dataDir,
            // the keys of the user ioBroker runs as
            path.join(homeDir, '.ssh'),
            path.join(homeDir, '.gnupg'),
        ].map(realDir),
    );

    const writableDirs: string[] = [];
    if (instance && INSTANCE_NAMESPACE.test(instance)) {
        // `iobroker-data/<namespace>` and the older `iobroker-data/<adapter>_<instance>`, as `iobdisk://` knows them
        writableDirs.push(path.join(dataDir, instance), path.join(dataDir, instance.replace('.', '_')));
    }

    return { protectedDirs, writableDirs, noExecuteDirs: [path.join(dataDir, 'files')] };
}

/**
 * Whether the user of ioBroker may execute a file
 *
 * @param file real path of a regular file
 */
async function isExecutable(file: string): Promise<boolean> {
    if (isWindows) {
        // X_OK is the same as F_OK on Windows: the extension decides
        const extensions = (process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD')
            .split(';')
            .map(extension => extension.trim().toLowerCase())
            .filter(Boolean);
        return extensions.includes(path.extname(file).toLowerCase());
    }
    try {
        await fs.access(file, fsConstants.X_OK);
        return true;
    } catch {
        return false;
    }
}

/**
 * Whether the user of ioBroker may write a file, or create files in a directory
 *
 * @param fullPath real path
 * @param isDir whether it is a directory
 */
async function isWritable(fullPath: string, isDir: boolean): Promise<boolean> {
    try {
        await fs.access(fullPath, isDir ? fsConstants.W_OK | fsConstants.X_OK : fsConstants.W_OK);
        return true;
    } catch {
        return false;
    }
}

/**
 * Why a path is no place to write to, undefined if it is one
 *
 * @param realPath real path
 * @param context the directories to compare with
 */
function getWriteProblem(realPath: string, context: DiskAccessContext): string | undefined {
    if (context.writableDirs.some(dir => isInside(realPath, dir))) {
        return;
    }
    for (const dir of context.protectedDirs) {
        if (isInside(realPath, dir)) {
            return `inside the protected folder "${dir}"`;
        }
        if (isInside(dir, realPath)) {
            return `contains the protected folder "${dir}"`;
        }
    }
}

/**
 * Check whether a path may be selected for what the adapter does with it
 *
 * @param fullPath absolute path of an existing file or directory; symbolic links are resolved
 * @param isDir whether it is a directory
 * @param access what the path is for
 * @param context the directories to compare with, see {@link createDiskAccessContext}
 * @returns why it may not be selected, undefined if it may
 */
export async function checkDiskAccess(
    fullPath: string,
    isDir: boolean,
    access: DiskAccess,
    context: DiskAccessContext,
): Promise<string | undefined> {
    if (access === 'read') {
        return;
    }

    let realPath: string;
    try {
        realPath = await fs.realpath(fullPath);
    } catch {
        return 'does not exist';
    }

    if (access === 'execute') {
        if (isDir) {
            return 'is a folder';
        }
        const noExecuteDir = context.noExecuteDirs.find(dir => isInside(realPath, dir));
        if (noExecuteDir) {
            return `inside the file storage "${noExecuteDir}", to which users upload files`;
        }
        return (await isExecutable(realPath)) ? undefined : 'not executable';
    }

    return getWriteProblem(realPath, context) ?? ((await isWritable(realPath, isDir)) ? undefined : 'not writable');
}

/**
 * Check the `access` of a request
 *
 * @param access the `access` as received
 * @throws {Error} if it is none of {@link DISK_ACCESSES}
 */
export function toDiskAccess(access: unknown): DiskAccess {
    if (access === undefined || access === null || access === '') {
        return 'read';
    }
    if (!DISK_ACCESSES.includes(access as DiskAccess)) {
        throw new Error(`Unknown access ${JSON.stringify(access)}, expected one of ${DISK_ACCESSES.join(', ')}`);
    }
    return access as DiskAccess;
}
