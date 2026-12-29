import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import fs from 'fs-extra';
import { tools } from '@iobroker/js-controller-common';
import type { InternalLogger } from '@iobroker/js-controller-common-db/tools';
import { isRemoteInstallSource, isUrlInstallSource } from '@/lib/utils.js';
import type { AdapterProgress } from './progress.js';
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

/** What npm says about an installation */
export type InstallResult = Pick<
    Awaited<ReturnType<typeof tools.installNodeModule>>,
    'success' | 'stderr' | 'exitCode'
>;

/** Options of the {@link AdapterPackages} */
export interface AdapterPackagesOptions {
    /** Where the instances come from */
    source: InstanceSource;
    /** Name of this host, it is the same on both hosts */
    hostname: string;
    /** Whether this host has all data of the master */
    isSynchronized: () => boolean;
    /** Whether npm has to install the adapters, as they cannot be copied from the master */
    isNeeded?: () => boolean;
    /** Called after an adapter was installed, with its name */
    onInstalled: (name: string) => void;
    /** Logger */
    logger: InternalLogger;
    /** Prefix of all log messages */
    logPrefix: string;
    /** Get an installed adapter, only for tests */
    getInstalled?: (name: string) => InstalledAdapter | null;
    /** Install a package, only for tests */
    install?: (url: string, adapter: NeededAdapter) => Promise<InstallResult>;
}

/** Why an adapter is not the same as on the master */
interface AdapterProblem extends InstalledAdapter {
    state: AdapterProgress['state'];
    message: string;
    /** When to try the installation again */
    retryAt: number;
}

/**
 * Installs the adapters on the slave of a redundant pair in the versions the master has, if their files cannot be copied
 * from there. Otherwise it could not start them after it has taken over, e.g. as there is no connection to the internet
 * then
 */
export class AdapterPackages {
    readonly #options: AdapterPackagesOptions;
    readonly #problems = new Map<string, AdapterProblem>();
    #timer: NodeJS.Timeout | null = null;
    #revision: unknown = null;
    #needed: NeededAdapter[] = [];
    #isBusy = false;
    #hasChecked = false;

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

    /** What this host does with the adapters, per name */
    get adapters(): Record<string, AdapterProgress> {
        const { getInstalled = readInstalled } = this.#options;
        return Object.fromEntries(
            this.#needed.map(({ name, version }) => {
                const { state = 'same', message } = this.#problems.get(name) ?? {};
                return [
                    name,
                    {
                        version,
                        installed: getInstalled(name)?.version ?? null,
                        state,
                        ...(message && { reason: message }),
                    },
                ];
            }),
        );
    }

    /** Whether npm is running, or it is not known yet whether it has to */
    get isInstalling(): boolean {
        return this.#isBusy || (this.#isNeeded && !this.#hasChecked);
    }

    get #isNeeded(): boolean {
        return this.#options.isNeeded?.() ?? true;
    }

    /** Start to follow the master */
    start(): void {
        this.#hasChecked = false;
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
        if (!this.#isNeeded) {
            this.#problems.clear();
            this.#revision = null;
            this.#hasChecked = false;
            return;
        }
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
                const { name, version, installedFrom } = adapter;
                const installed = getInstalled(name);
                if (isSame(installed, adapter)) {
                    this.#problems.delete(name);
                    continue;
                }
                const problem = this.#problems.get(name);
                const isKnown = problem?.version === version && problem.installedFrom === installedFrom;
                if (!this.#timer || (isKnown && performance.now() < problem.retryAt)) {
                    continue;
                }
                const urls = getPackageUrls(adapter, installed?.version === version);
                if (urls.length) {
                    await this.#install(adapter, urls);
                } else {
                    this.#setDifferent(adapter, Infinity);
                }
            }
            this.#hasChecked = true;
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
     * This host has the version of the master, but from somewhere else
     *
     * @param adapter the adapter
     * @param adapter.name
     * @param adapter.version
     * @param adapter.installedFrom
     * @param retryAt when to try it again
     */
    #setDifferent({ name, version, installedFrom }: NeededAdapter, retryAt: number): void {
        const { logger, logPrefix } = this.#options;
        const message = `has the same version, but maybe other code: the master has it from ${installedFrom}, which this host cannot reach`;
        this.#problems.set(name, { state: 'different', version, installedFrom, message, retryAt });
        logger.warn(`${logPrefix} Adapter "${name}": ${message}`);
    }

    /**
     * Install an adapter
     *
     * @param adapter the adapter
     * @param urls what npm has to install, in the order to try it
     */
    async #install(adapter: NeededAdapter, urls: string[]): Promise<void> {
        const { logger, logPrefix, onInstalled } = this.#options;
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
        const setProblem = (state: AdapterProgress['state'], message: string, retryAt: number): void =>
            void this.#problems.set(name, { state, version, installedFrom, message, retryAt });
        setProblem('installing', `version ${version} is being installed`, 0);
        try {
            const hasOther = await this.#installFrom(adapter, urls);
            const installed = getInstalled(name);
            this.#problems.delete(name);
            logger.info(`${logPrefix} Adapter "${name}@${version}" is installed`);
            onInstalled(name);
            if (!isSame(installed, adapter)) {
                // if there is a newer version now, it would install that and the right one again and again
                this.#setDifferent(adapter, hasOther ? Infinity : performance.now() + RETRY_DELAY);
            }
        } catch (e) {
            const message = `cannot install version ${version}: ${e.message}`;
            setProblem('failed', message, performance.now() + RETRY_DELAY);
            logger.warn(`${logPrefix} Adapter "${name}": ${message}`);
        }
    }

    /**
     * Install an adapter from the first source that has the right version
     *
     * @param adapter the adapter
     * @param urls what npm has to install, in the order to try it
     * @returns whether a source has another version now, e.g. the branch of a developer
     * @throws {Error} if no source has it
     */
    async #installFrom(adapter: NeededAdapter, urls: string[]): Promise<boolean> {
        const { getInstalled = readInstalled, install = installPackage } = this.#options;
        let error = '';
        let hasOther = false;
        for (const url of urls) {
            const { success, stderr, exitCode } = await install(url, adapter);
            const version = getInstalled(adapter.name)?.version;
            if (success && version === adapter.version) {
                return hasOther;
            }
            if (success) {
                hasOther = true;
                error = `got version ${version} instead`;
                continue;
            }
            error = stderr.trim().split('\n')[0] || `npm has ended with code ${exitCode}`;
            if (version === adapter.version) {
                // it was here before, only the source is not reachable
                break;
            }
        }
        throw new Error(error);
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
 * @param hasVersion whether this host has the version already, but from somewhere else
 */
export function getPackageUrls({ name, version, installedFrom }: NeededAdapter, hasVersion = false): string[] {
    const fromNpm = `${tools.appNameLowerCase}.${name}@${version}`;
    const url = getUrl(installedFrom);
    // a file of the master is not here
    const isReachable = url ? isRemoteInstallSource(url) : !!installedFrom;
    const sources = isReachable ? [installedFrom!] : [];
    // npm does not have the code of the master then, and there is no need to install it again
    return url && hasVersion && !isReachable ? [] : [...new Set([...sources, fromNpm])];
}

/**
 * Install an adapter with npm
 *
 * @param url what to install
 * @param adapter the adapter the master has
 */
async function installPackage(url: string, adapter: NeededAdapter): Promise<InstallResult> {
    const result = await tools.installNodeModule(url);
    if (result.success && readInstalled(adapter.name)?.version === adapter.version) {
        await setInstalledFrom({ ...adapter, installedFrom: url });
    }
    return result;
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
