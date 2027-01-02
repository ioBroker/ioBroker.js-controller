import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import fs from 'fs-extra';
import { PacketManager } from '@iobroker/js-controller-cli';
import type { InternalLogger } from '@iobroker/js-controller-common-db/tools';

const execFileAsync = promisify(execFile);

/** Milliseconds between two checks */
const CHECK_INTERVAL = 30_000;
/** Milliseconds until an installation is tried again */
const RETRY_DELAY = 60 * 60_000;
/** A name of Debian, it can have a processor */
const PACKAGE_NAME = /^[a-z0-9][a-z0-9+.-]*(:[a-z0-9-]+)?$/;

/** Options of the {@link OsPackages} */
export interface OsPackagesOptions {
    /** Get the names of the adapters the instances of the master use, null if this is not known right now */
    getAdapters: () => string[] | null;
    /** Get the directory of an adapter */
    getAdapterDir: (name: string) => string | null;
    /** Logger */
    logger: InternalLogger;
    /** Prefix of all log messages */
    logPrefix: string;
    /** Find the packages that are not installed, only for tests */
    findMissing?: (names: string[]) => Promise<string[]>;
    /** Install packages, only for tests */
    install?: (names: string[]) => Promise<void>;
}

/**
 * Installs the packages of the operating system the adapters need (`common.osDependencies`) on the slave. On the master
 * the CLI does it together with the adapter
 */
export class OsPackages {
    readonly #options: OsPackagesOptions;
    /** What is still missing, per adapter */
    #missing: Record<string, string[]> = {};
    #timer: NodeJS.Timeout | null = null;
    #isBusy = false;
    /** The packages nobody could install, and when to try it again */
    #failed: { names: string; retryAt: number } | null = null;

    /**
     * @param options the options
     */
    constructor(options: OsPackagesOptions) {
        this.#options = options;
    }

    /** What the user has to install, per ID of the adapter */
    get problems(): Record<string, string> {
        return Object.fromEntries(
            Object.entries(this.#missing).map(([name, packages]) => [
                `system.adapter.${name}`,
                `needs packages of the operating system that are not installed: ${packages.join(' ')}`,
            ]),
        );
    }

    /** Start to follow the master */
    start(): void {
        this.#timer ??= setInterval(() => this.refresh(), CHECK_INTERVAL);
    }

    /** This host is not the slave anymore. An installation that is running goes on */
    stop(): void {
        if (this.#timer) {
            clearInterval(this.#timer);
            this.#timer = null;
        }
    }

    /** Look for missing packages now, e.g. as there is another adapter */
    refresh(): void {
        this.check().catch(e =>
            this.#options.logger.warn(
                `${this.#options.logPrefix} Cannot check the packages of the operating system: ${e.message}`,
            ),
        );
    }

    /** Install what is missing */
    async check(): Promise<void> {
        const { getAdapters, logger, logPrefix, install = installPackages } = this.#options;
        const adapters = getAdapters();
        if (this.#isBusy || !adapters) {
            return;
        }
        this.#isBusy = true;
        try {
            await this.#findMissing(adapters);
            const names = [...new Set(Object.values(this.#missing).flat())].sort();
            const key = names.join(' ');
            if (!names.length || (this.#failed?.names === key && performance.now() < this.#failed.retryAt)) {
                return;
            }
            logger.info(`${logPrefix} Installing the packages of the operating system the adapters need: ${key}`);
            await install(names).catch(e => logger.warn(`${logPrefix} Cannot install ${key}: ${e.message}`));
            await this.#findMissing(adapters);
            const left = Object.values(this.#missing).flat();
            this.#failed = left.length ? { names: key, retryAt: performance.now() + RETRY_DELAY } : null;
            if (left.length) {
                logger.warn(`${logPrefix} Please install these packages: ${[...new Set(left)].join(' ')}`);
            }
        } finally {
            this.#isBusy = false;
        }
    }

    /**
     * Find out what the adapters need and what is not here
     *
     * @param adapters names of the adapters
     */
    async #findMissing(adapters: string[]): Promise<void> {
        const { getAdapterDir, findMissing = findMissingPackages } = this.#options;
        const needed: Record<string, string[]> = {};
        for (const name of adapters) {
            const dir = getAdapterDir(name);
            const content = dir && (await fs.readJSON(path.join(dir, 'io-package.json')).catch(() => null));
            const names: unknown = content?.common?.osDependencies?.linux;
            if (Array.isArray(names) && names.length) {
                needed[name] = names.filter(item => typeof item === 'string' && PACKAGE_NAME.test(item));
            }
        }
        const all = [...new Set(Object.values(needed).flat())];
        const missing = all.length ? await findMissing(all) : [];
        this.#missing = Object.fromEntries(
            Object.entries(needed)
                .map(([name, names]): [string, string[]] => [name, names.filter(item => missing.includes(item))])
                .filter(([, names]) => names.length),
        );
    }
}

/**
 * Find the packages that are not installed. Without the tools of Debian nobody knows it, so it answers with nothing
 *
 * @param names names of the packages
 */
async function findMissingPackages(names: string[]): Promise<string[]> {
    // all of them, as another package can provide one, e.g. libasound2t64 instead of libasound2
    const format = '${db:Status-Status}|${Package}|${Provides}\n';
    const output = await execFileAsync('dpkg-query', ['-W', `-f=${format}`], { maxBuffer: 16 * 1024 * 1024 }).then(
        ({ stdout }) => stdout,
        () => null,
    );
    if (output === null) {
        return [];
    }
    const installed = new Set(
        output.split('\n').flatMap(line => {
            const [status, name, provides = ''] = line.split('|');
            return status === 'installed' ? [name, ...provides.split(',').map(item => item.trim().split(' ')[0])] : [];
        }),
    );
    return names.filter(name => !installed.has(name.split(':')[0]));
}

/**
 * Install packages of the operating system
 *
 * @param names names of the packages
 */
async function installPackages(names: string[]): Promise<void> {
    const manager = new PacketManager();
    await manager.update();
    await manager.install(names);
}
