import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import fs from 'fs-extra';
import { tools } from '@iobroker/js-controller-common';
import type { InternalLogger } from '@iobroker/js-controller-common-db/tools';
import { isRemoteInstallSource, isUrlInstallSource } from '@/lib/utils.js';
import type { InstanceSource } from './standbyInstances.js';

/** Milliseconds between two checks whether the master has other adapters now */
const CHECK_INTERVAL = 2_000;
/** Milliseconds until a failed installation is tried again */
const RETRY_DELAY = 10 * 60_000;

/** An adapter the instances of this host need */
export interface NeededAdapter {
    /** Name without `ioBroker.` */
    name: string;
    /** Version the master has */
    version: string;
    /** Where the master has it from */
    installedFrom?: string;
}

/** An adapter that is installed on this host */
export type InstalledAdapter = Pick<NeededAdapter, 'version' | 'installedFrom'>;

/** Options of the {@link AdapterPackages} */
export interface AdapterPackagesOptions {
    /** Where the instances come from */
    source: InstanceSource;
    /** Name of this host, it is the same on both hosts */
    hostname: string;
    /** Whether this host has all data of the master */
    isSynchronized: () => boolean;
    /** Called after an adapter was installed */
    onInstalled: () => void;
    /** Logger */
    logger: InternalLogger;
    /** Prefix of all log messages */
    logPrefix: string;
    /** Get an installed adapter, only for tests */
    getInstalled?: (name: string) => InstalledAdapter | null;
    /** Install an adapter, only for tests */
    install?: (adapter: NeededAdapter) => Promise<void>;
}

/**
 * Installs the adapters on the slave of a redundant pair in the versions the master has. Otherwise it could not start
 * them after it has taken over, e.g. as there is no connection to the internet then
 */
export class AdapterPackages {
    readonly #options: AdapterPackagesOptions;
    readonly #problems = new Map<string, { version: string; message: string; retryAt: number }>();
    #timer: NodeJS.Timeout | null = null;
    #revision: unknown = null;
    #needed: NeededAdapter[] = [];
    #isBusy = false;

    /**
     * @param options the options
     */
    constructor(options: AdapterPackagesOptions) {
        this.#options = options;
    }

    /** Why adapters are not installed as on the master, per ID of the adapter */
    get problems(): Record<string, string> {
        return Object.fromEntries(
            [...this.#problems].map(([name, { message }]) => [`system.adapter.${name}`, message]),
        );
    }

    /** Start to follow the master */
    start(): void {
        this.#timer ??= setInterval(() => void this.#check(), CHECK_INTERVAL);
    }

    /** This host is not the slave anymore. An installation that is running goes on */
    stop(): void {
        if (this.#timer) {
            clearInterval(this.#timer);
            this.#timer = null;
        }
    }

    /** Install what is missing, one adapter after another */
    async #check(): Promise<void> {
        const { source, isSynchronized, getInstalled = readInstalled } = this.#options;
        if (this.#isBusy || !isSynchronized()) {
            return;
        }
        this.#isBusy = true;
        try {
            const revision = source.getRevision();
            if (!isDeepStrictEqual(revision, this.#revision)) {
                this.#revision = structuredClone(revision);
                this.#needed = this.#getNeeded();
                for (const name of this.#problems.keys()) {
                    if (!this.#needed.some(adapter => adapter.name === name)) {
                        this.#problems.delete(name);
                    }
                }
            }
            for (const adapter of this.#needed) {
                const { name, version } = adapter;
                const problem = this.#problems.get(name);
                const isWaiting = problem?.version === version && Date.now() < problem.retryAt;
                if (this.#timer && !isWaiting && !isSame(getInstalled(name), adapter)) {
                    await this.#install(adapter);
                }
            }
        } finally {
            this.#isBusy = false;
        }
    }

    /** Get the adapters of all instances of this host */
    #getNeeded(): NeededAdapter[] {
        const { source, hostname } = this.#options;
        const needed = new Map<string, NeededAdapter>();
        for (const instance of source.getInstances()) {
            const { name, version, installedVersion, installedFrom } = instance.common ?? {};
            if (name && version && tools.isInstanceAssignedToHost(instance, hostname)) {
                needed.set(name, { name, version: installedVersion ?? version, installedFrom });
            }
        }
        return [...needed.values()];
    }

    /**
     * Install an adapter
     *
     * @param adapter the adapter
     */
    async #install(adapter: NeededAdapter): Promise<void> {
        const { logger, logPrefix, onInstalled, install = installAdapter } = this.#options;
        const { getInstalled = readInstalled } = this.#options;
        const { name, version, installedFrom } = adapter;
        const former = getInstalled(name);
        const describe = (from: InstalledAdapter): string => {
            const url = getUrl(from.installedFrom);
            return from.version + (url ? ` from ${url}` : '');
        };
        logger.info(
            `${logPrefix} Installing adapter "${name}" ${describe(adapter)} like on the master${former ? `, this host has ${describe(former)}` : ''}`,
        );
        this.#problems.set(name, { version, message: `version ${version} is being installed`, retryAt: 0 });
        try {
            await install(adapter);
            const installed = getInstalled(name);
            if (installed?.version !== version) {
                throw new Error(`got version ${installed?.version} instead`);
            }
            this.#problems.delete(name);
            logger.info(`${logPrefix} Adapter "${name}@${version}" is installed`);
            onInstalled();
            if (!isSame(installed, adapter)) {
                const message = `has the same version, but maybe other code: the master has it from ${installedFrom}, which this host cannot reach`;
                this.#problems.set(name, { version, message, retryAt: Date.now() + RETRY_DELAY });
                logger.warn(`${logPrefix} Adapter "${name}": ${message}`);
            }
        } catch (e) {
            const message = `cannot install version ${version}: ${e.message}`;
            this.#problems.set(name, { version, message, retryAt: Date.now() + RETRY_DELAY });
            logger.warn(`${logPrefix} Adapter "${name}": ${message}`);
        }
    }
}

/**
 * Get an adapter that is installed on this host
 *
 * @param name name of the adapter
 */
function readInstalled(name: string): InstalledAdapter | null {
    try {
        const { common } = fs.readJSONSync(path.join(tools.getAdapterDir(name)!, 'io-package.json'));
        return { version: common.version, installedFrom: common.installedFrom };
    } catch {
        return null;
    }
}

/**
 * Get where an adapter is from if this is not npm, e.g. a version of GitHub
 *
 * @param installedFrom `common.installedFrom` of the adapter
 */
function getUrl(installedFrom?: string): string | null {
    return installedFrom && isUrlInstallSource(installedFrom) ? installedFrom : null;
}

/**
 * Whether an adapter is the same on both hosts. The number of a version on GitHub often stays the same
 *
 * @param installed the adapter on this host
 * @param needed the adapter on the master
 */
function isSame(installed: InstalledAdapter | null, needed: NeededAdapter): boolean {
    return installed?.version === needed.version && getUrl(installed.installedFrom) === getUrl(needed.installedFrom);
}

/**
 * Get what npm has to install, in the order to try it
 *
 * @param adapter the adapter
 * @param adapter.name
 * @param adapter.version
 * @param adapter.installedFrom
 */
export function getPackageUrls({ name, version, installedFrom }: NeededAdapter): string[] {
    const fromNpm = `${tools.appNameLowerCase}.${name}@${version}`;
    // a file of the master is not here
    const isReachable = !!installedFrom && (isRemoteInstallSource(installedFrom) || !isUrlInstallSource(installedFrom));
    return [...new Set([...(isReachable ? [installedFrom] : []), fromNpm])];
}

/**
 * Install an adapter with npm
 *
 * @param adapter the adapter
 */
async function installAdapter(adapter: NeededAdapter): Promise<void> {
    let error = '';
    for (const url of getPackageUrls(adapter)) {
        const { success, stderr, exitCode } = await tools.installNodeModule(url);
        if (success && readInstalled(adapter.name)?.version === adapter.version) {
            await setInstalledFrom({ ...adapter, installedFrom: url });
            return;
        }
        error = stderr.trim().split('\n')[0] || `npm has ended with code ${exitCode}`;
    }
    throw new Error(error);
}

/**
 * Remember where the adapter is from, as the installation with the CLI does it
 *
 * @param adapter the adapter
 * @param adapter.name
 * @param adapter.installedFrom
 */
async function setInstalledFrom({ name, installedFrom }: NeededAdapter): Promise<void> {
    if (installedFrom) {
        const file = path.join(tools.getAdapterDir(name)!, 'io-package.json');
        const content = await fs.readJSON(file);
        content.common.installedFrom = installedFrom;
        await fs.writeJSON(file, content, { spaces: 2 });
    }
}
