import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import fs from 'fs-extra';

/** The list npm keeps of everything it has installed, relative to the root directory of ioBroker */
export const INSTALLED_LIST = 'node_modules/.package-lock.json';
/** The files npm needs for the next installation, relative to the root directory of ioBroker */
export const ROOT_FILES = ['package.json', 'package-lock.json', INSTALLED_LIST] as const;
/** Every host updates js-controller by itself. The packages in these ones are compared like all others */
const CONTROLLER = /^node_modules\/(iobroker\.js-controller|@iobroker\/(js-controller|db)-[^/]+)$/;
const CONTROLLER_NAME = 'iobroker.js-controller';
/** Path of a package, e.g. `node_modules/a/node_modules/@scope/b`. Nothing else is accepted from the other host */
const PACKAGE_PATH = /^node_modules\/(@[\w.~-]+\/)?[\w~-][\w.~-]*(\/node_modules\/(@[\w.~-]+\/)?[\w~-][\w.~-]*)*$/;
const ADAPTER_PATH = /^node_modules\/iobroker\.([a-z0-9_-]+)$/;
/** A command of npm that changes the packages, as Linux shows it */
const NPM_COMMAND =
    /(^|\/|\0)npm(-cli\.js)?[ \0](.*[ \0])?(install|i|add|ci|uninstall|un|remove|rm|update|rebuild)([ \0]|$)/;
/** Packages that are looked at together */
const READ_AT_ONCE = 32;
/** Longest time to wait for a slow disk, in ms */
const FLUSH_TIMEOUT = 60_000;

/** A package in the list of npm, as far as it is needed here */
export interface PackageEntry {
    /** Its version */
    version?: string;
    /** Where npm has got it */
    resolved?: string;
    /** Checksum of its archive */
    integrity?: string;
    /** It is a part of the archive of the package it is in */
    inBundle?: boolean;
    /** It is only a link to another directory */
    link?: boolean;
    /** Programs, they get a link in `.bin` */
    bin?: Record<string, string>;
    /** The packages it needs */
    dependencies?: Record<string, string>;
    /** The packages it can use */
    optionalDependencies?: Record<string, string>;
    /** The packages that have to be there with it */
    peerDependencies?: Record<string, string>;
    /** Only for this operating system */
    os?: string[];
    /** Only for this processor */
    cpu?: string[];
    /** Only for this C library */
    libc?: string[];
}

/** The packages, per path below the root directory of ioBroker */
export type Packages = Record<string, PackageEntry>;

/** What decides whether programs of one host work on the other one */
export interface SystemInfo {
    /** Operating system */
    platform: string;
    /** Processor */
    arch: string;
    /** Version of the interface for native modules, it changes with the major version of Node.js */
    abi: string;
    /** Version of Node.js, only for the user */
    node: string;
    /** Version of the C library, null if it is not known */
    libc: string | null;
    /** Version of js-controller. Its packages are in the same directory as the ones of the adapters */
    controller: string;
}

/** Everything a host says about its packages */
export interface PackageList {
    /** The system they were installed for */
    system: SystemInfo;
    /** Versions of the installed adapters */
    adapters: Record<string, string>;
    /** Content of the {@link ROOT_FILES}, null if there is no such file */
    files: Record<(typeof ROOT_FILES)[number], string | null>;
}

/** What has to be done to have the packages of the other host */
export interface PackageDifference {
    /** Paths of the packages that are missing or different */
    changed: string[];
    /** Paths of the packages the other host does not have */
    removed: string[];
}

/** What {@link getLibcVersion} needs of `process.report` */
interface ProcessReport {
    /** The types of Node.js do not know it yet */
    excludeNetwork?: boolean;
    getReport: () => object;
}

/**
 * Get the version of the C library
 *
 * @param report creates a report about this process
 * @returns null if it is not known
 */
export function getLibcVersion(report: ProcessReport | undefined = process.report): string | null {
    if (!report) {
        return null;
    }
    const { excludeNetwork } = report;
    // Else it asks the DNS server for the name of every device this process is connected to, and the whole process waits
    // for the answers. If the server does not answer, this takes many seconds
    report.excludeNetwork = true;
    try {
        const { header } = report.getReport() as { header?: { glibcVersionRuntime?: string } };
        return header?.glibcVersionRuntime ?? null;
    } finally {
        report.excludeNetwork = excludeNetwork;
    }
}

/** It stays the same as long as this process runs */
let libc: string | null | undefined;

/**
 * Get what decides whether the packages of this host work on another one
 *
 * @param controller version of js-controller
 */
export function getSystemInfo(controller: string): SystemInfo {
    libc ??= getLibcVersion();
    return {
        platform: process.platform,
        arch: process.arch,
        abi: process.versions.modules,
        node: process.versions.node,
        libc,
        controller,
    };
}

/**
 * Get why the packages of another host do not work here
 *
 * @param own this host
 * @param other the other host
 * @returns the reason, null if they work
 */
export function getSystemDifference(own: SystemInfo, other: SystemInfo): string | null {
    const names: Record<Exclude<keyof SystemInfo, 'node'>, string> = {
        controller: 'js-controller',
        platform: 'operating system',
        arch: 'processor',
        abi: 'version of Node.js',
        libc: 'version of the C library',
    };
    const different = (Object.keys(names) as (keyof typeof names)[]).find(name => own[name] !== other[name]);
    if (!different) {
        return null;
    }
    const name = different === 'abi' ? 'node' : different;
    return `not the same ${names[different]}: ${own[name] ?? 'unknown'} here, ${other[name] ?? 'unknown'} on the master`;
}

/**
 * Whether a package is a part of js-controller, so it is never copied
 *
 * @param name path of the package
 */
export function isControllerPackage(name: string): boolean {
    return CONTROLLER.test(name);
}

/**
 * Get the packages of the list of npm
 *
 * @param text content of the list
 */
export function parsePackages(text: string | null): Packages {
    const { packages = {} } = text ? (JSON.parse(text) as { packages?: Packages }) : {};
    return Object.fromEntries(Object.entries(packages).filter(([name]) => PACKAGE_PATH.test(name)));
}

/**
 * Get the name of the adapter in a directory
 *
 * @param name path of the package
 * @returns the name, null if it is not an adapter
 */
export function getAdapterName(name: string): string | null {
    return isControllerPackage(name) ? null : (ADAPTER_PATH.exec(name)?.[1] ?? null);
}

/**
 * Get the directory in the first `node_modules` a package is in. It is replaced as a whole
 *
 * @param name path of the package
 */
export function getUnit(name: string): string {
    return name.split('/node_modules/')[0];
}

/**
 * Read what is installed on this host
 *
 * @param rootDir root directory of ioBroker
 * @param controller version of js-controller
 * @returns the list, null if npm has not left one
 */
export async function readPackageList(rootDir: string, controller: string): Promise<PackageList | null> {
    const contents = await Promise.all(
        ROOT_FILES.map(async file => [file, await fs.readFile(path.join(rootDir, file), 'utf8').catch(() => null)]),
    );
    const files = Object.fromEntries(contents) as PackageList['files'];
    if (!files[INSTALLED_LIST] || !files['package.json']) {
        return null;
    }
    const adapters: PackageList['adapters'] = {};
    for (const name of Object.keys(parsePackages(files[INSTALLED_LIST]))) {
        const adapter = getAdapterName(name);
        const version = adapter && (await readAdapterVersion(path.join(rootDir, name)));
        if (version) {
            adapters[adapter] = version;
        }
    }
    return { system: getSystemInfo(controller), adapters, files };
}

/**
 * Get the version of an adapter
 *
 * @param dir its directory
 * @returns the version, null if there is no adapter
 */
export async function readAdapterVersion(dir: string): Promise<string | null> {
    try {
        return (await fs.readJSON(path.join(dir, 'io-package.json'))).common.version ?? null;
    } catch {
        return null;
    }
}

/**
 * Get the packages of this host that are really there. The list of npm does not know it if someone has deleted a
 * directory
 *
 * @param rootDir root directory of ioBroker
 * @param packages the packages in the list
 */
export async function getExistingPackages(rootDir: string, packages: Packages): Promise<Packages> {
    const names = Object.keys(packages);
    const existing: Packages = {};
    for (let i = 0; i < names.length; i += READ_AT_ONCE) {
        await Promise.all(
            names.slice(i, i + READ_AT_ONCE).map(async name => {
                const { version } = await fs.readJSON(path.join(rootDir, name, 'package.json')).catch(() => ({}));
                if (version !== undefined && version === packages[name].version) {
                    existing[name] = packages[name];
                }
            }),
        );
    }
    return existing;
}

/**
 * Find out what is different on this host
 *
 * @param master the packages of the master
 * @param own the packages of this host
 * @param isOtherSystem whether the hosts have different systems, so some packages only exist on one of them
 */
export function comparePackages(master: Packages, own: Packages, isOtherSystem = false): PackageDifference {
    const isIgnored = (name: string, { link, os, cpu, libc }: PackageEntry): boolean =>
        !!link || isControllerPackage(name) || (isOtherSystem && !!(os || cpu || libc));
    const changed = new Set<string>();
    // the packages around come first, so it is known whether the archive with a bundled one is another one
    for (const name of Object.keys(master).sort((a, b) => a.length - b.length)) {
        if (!isIgnored(name, master[name]) && !isSamePackage(name, master[name], own[name], changed)) {
            changed.add(name);
        }
    }
    const removed = Object.keys(own).filter(name => !master[name] && !isIgnored(name, own[name]));
    return { changed: [...changed], removed };
}

/**
 * Whether both hosts have the same content
 *
 * @param name path of the package
 * @param master the package of the master
 * @param own the package of this host, if there is one
 * @param changed the packages around it that are different
 */
function isSamePackage(
    name: string,
    master: PackageEntry,
    own: PackageEntry | undefined,
    changed: Set<string>,
): boolean {
    if (!own || own.link || own.version !== master.version) {
        return false;
    }
    if (master.inBundle) {
        // it has no checksum of its own
        for (let end = name.lastIndexOf('/node_modules/'); end > 0; end = name.lastIndexOf('/node_modules/', end - 1)) {
            if (changed.has(name.slice(0, end))) {
                return false;
            }
        }
        return true;
    }
    return master.integrity || own.integrity ? master.integrity === own.integrity : master.resolved === own.resolved;
}

/**
 * Get the adapters that use at least one of some packages
 *
 * @param packages all packages
 * @param changed paths of the packages
 */
export function getAdaptersUsing(packages: Packages, changed: string[]): string[] {
    const isChanged = new Set(changed);
    return Object.keys(packages).flatMap(start => {
        const adapter = getAdapterName(start);
        if (!adapter) {
            return [];
        }
        const known = new Set([start]);
        for (const name of known) {
            if (isChanged.has(name)) {
                return [adapter];
            }
            const { dependencies, optionalDependencies, peerDependencies } = packages[name];
            for (const needed of Object.keys({ ...peerDependencies, ...optionalDependencies, ...dependencies })) {
                const found = resolvePackage(packages, name, needed);
                if (found) {
                    known.add(found);
                }
            }
        }
        return [];
    });
}

/**
 * Find a package like Node.js does it
 *
 * @param packages all packages
 * @param from path of the package that needs it
 * @param needed its name
 */
function resolvePackage(packages: Packages, from: string, needed: string): string | null {
    for (let dir = from; ; dir = dir.slice(0, Math.max(0, dir.lastIndexOf('/node_modules/')))) {
        const name = `${dir ? `${dir}/` : ''}node_modules/${needed}`;
        if (packages[name]) {
            return name;
        }
        if (!dir) {
            return null;
        }
    }
}

/**
 * Get the files of the master for this host. What they say about js-controller stays as it is here
 *
 * @param master the files of the master
 * @param own the files of this host
 */
export function mergeRootFiles(master: PackageList['files'], own: PackageList['files']): PackageList['files'] {
    const ownController = JSON.parse(own['package.json'] ?? '{}').dependencies?.[CONTROLLER_NAME] as string | undefined;
    const setController = (target: { dependencies?: Record<string, string> } | undefined): void => {
        if (target?.dependencies && ownController) {
            target.dependencies[CONTROLLER_NAME] = ownController;
        }
    };
    const merge = (file: (typeof ROOT_FILES)[number]): string | null => {
        const text = master[file];
        if (text === null) {
            // an old one would bring the old packages back with the next installation
            return null;
        }
        const content = JSON.parse(text);
        if (file === 'package.json') {
            setController(content);
        } else if (content.packages) {
            const former: Packages = JSON.parse(own[file] ?? own[INSTALLED_LIST] ?? '{}').packages ?? {};
            const others = Object.entries(content.packages as Packages).filter(([name]) => !isControllerPackage(name));
            const controller = Object.entries(former).filter(([name]) => isControllerPackage(name));
            // in the order of npm
            content.packages = Object.fromEntries(
                [...others, ...controller].sort(([a], [b]) => a.localeCompare(b, 'en')),
            );
            setController(content.packages['']);
        }
        const [, indent] = /^\{\r?\n(\s+)"/.exec(text) ?? [];
        return `${JSON.stringify(content, null, indent)}${text.endsWith('\n') ? '\n' : ''}`;
    };
    return Object.fromEntries(ROOT_FILES.map(file => [file, merge(file)])) as PackageList['files'];
}

/**
 * Write everything the operating system still has in its memory to the disk. A slow one may need some time, but it does
 * not have to stop everything
 *
 * @param dir a directory on the disk
 * @param signal stops waiting
 */
export async function flushToDisk(dir: string, signal?: AbortSignal): Promise<void> {
    await promisify(execFile)('sync', ['-f', dir], { signal, timeout: FLUSH_TIMEOUT }).catch(() => {});
}

/**
 * Whether npm is working in a directory. Then its content changes, and two writers would destroy it
 *
 * @param rootDir the directory
 */
export async function isNpmRunning(rootDir: string): Promise<boolean> {
    const root = await fs.realpath(rootDir).catch(() => rootDir);
    const pids = (await fs.readdir('/proc').catch(() => [])).filter(name => /^\d+$/.test(name));
    for (const pid of pids) {
        const command = await fs.readFile(`/proc/${pid}/cmdline`, 'utf8').catch(() => '');
        if (!NPM_COMMAND.test(command)) {
            continue;
        }
        // nobody can see the directory of another user, so this counts too
        const dir = await fs.readlink(`/proc/${pid}/cwd`).catch(() => root);
        if (dir === root) {
            return true;
        }
    }
    return false;
}
