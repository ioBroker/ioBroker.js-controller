import { execFile } from 'node:child_process';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { promisify } from 'node:util';
import fs from 'fs-extra';
import { extract } from 'tar';
import type { InternalLogger } from '@iobroker/js-controller-common-db/tools';
import type { AdapterProgress, CopyProgress, PackagesProgress } from '@/lib/redundancy/progress.js';
import {
    INSTALLED_LIST,
    ROOT_FILES,
    comparePackages,
    flushToDisk,
    getAdapterName,
    getAdaptersUsing,
    getExistingPackages,
    getSystemDifference,
    getUnit,
    isNpmRunning,
    mergeRootFiles,
    parsePackages,
    readAdapterVersion,
    readPackageList,
    type PackageDifference,
    type PackageList,
    type Packages,
} from './packageList.js';

const execFileAsync = promisify(execFile);

/** Directory for everything that is not in use yet or anymore. It is on the same disk, so nothing is copied twice */
const WORK_DIR = '.redundancy-packages';
/** Milliseconds between two looks whether the new packages can be used */
const CHECK_INTERVAL = 1_000;
/** Milliseconds until something that did not work is tried again */
const RETRY_DELAY = 60_000;
/** If the master has other versions than its database says, its packages are used after this time anyway, in ms */
const MAX_WAIT_TIME = 5 * 60_000;
/** After so many attempts npm installs the adapters */
const MAX_FAILURES = 3;
/** Milliseconds until the instances start even if the master has not said anything about its packages */
const COMPARE_TIMEOUT = 30_000;

/** What replaces the packages of this host */
interface Swap {
    /** Directories in `node_modules` that are replaced */
    units: string[];
    /** Directories in `node_modules` the master does not have */
    removed: string[];
    /** The files of npm */
    files: PackageList['files'];
}

/** Options of the {@link PackageReceiver} */
export interface PackageReceiverOptions {
    /** Root directory of ioBroker */
    rootDir: string;
    /** Version of js-controller */
    controller: string;
    /** Get the versions of the adapters the instances of the master use, null if this is not known right now */
    getVersions: () => Record<string, string> | null;
    /** Called after packages were replaced, with the names of the adapters that use them */
    onChanged: (adapters: string[]) => void;
    /** Logger */
    logger: InternalLogger;
    /** Prefix of all log messages */
    logPrefix: string;
    /** Whether npm is running, only for tests */
    isNpmRunning?: () => Promise<boolean>;
    /** Let npm install what its files say, only for tests */
    runNpm?: () => Promise<unknown>;
}

/** Asks the master for packages */
export type RequestPackages = (id: string, paths: string[]) => void;

/** What the master has, and what is different here */
interface Plan extends PackageDifference {
    id: string;
    list: PackageList;
    packages: Packages;
    /** The files of npm for this host */
    files: PackageList['files'];
    /** The packages of this host */
    own: Packages;
    /** The list of npm on this host when they were compared */
    ownList: string | null;
    /** Whether everything is here */
    isReady: boolean;
    readyAt: number;
    /** Whether npm can install the same packages from the files of the master, as this host has another system */
    canInstall: boolean;
}

/**
 * Gives the slave the same adapters and packages as the master has. Whatever is different is copied into a directory of
 * its own. It replaces the old packages when the database says that the master uses the new ones. If the master fails
 * before, the old ones still fit to the old database
 */
export class PackageReceiver {
    readonly #options: PackageReceiverOptions;
    readonly #workDir: string;
    #master: { id: string; list: PackageList | null } | null = null;
    #plan: Plan | null = null;
    #state: PackagesProgress['state'] = 'unknown';
    #reason: string | undefined;
    /** Packages that are here already, for the current list */
    readonly #received = new Set<string>();
    /** When adapters were replaced since the start, per name */
    readonly #replacedAt = new Map<string, number>();
    #copy: CopyProgress | null = null;
    /** The package that is being received */
    #current: { path: string; getFiles: () => number; stream: PassThrough; done: Promise<void> } | null = null;
    #request: RequestPackages | null = null;
    #answer: ((id: string, error?: string) => void) | null = null;
    #timer: NodeJS.Timeout | null = null;
    #retryTimer: NodeJS.Timeout | null = null;
    #startedAt = performance.now();
    #isActive = false;
    #isSwapping = false;
    /** npm works for minutes, nobody can wait for it then */
    #isInstalling = false;
    /** Attempts that did not work, one after another */
    #failures = 0;
    /** Ends what takes long when this host becomes the master */
    #abort = new AbortController();
    /** Versions of the adapters on this host */
    #installed: Record<string, string> = {};
    /** Lists npm could not install here */
    readonly #uninstallable = new Set<string>();
    /** Everything that changes something is done one after another */
    #queue: Promise<void> = Promise.resolve();

    /**
     * @param options the options
     */
    constructor(options: PackageReceiverOptions) {
        this.#options = options;
        this.#workDir = path.join(options.rootDir, WORK_DIR);
    }

    /** Finish what a crash has interrupted. No adapter may run yet */
    async open(): Promise<void> {
        const swap: Swap | null = await fs.readJSON(path.join(this.#workDir, 'swap.json')).catch(() => null);
        if (swap) {
            this.#options.logger.warn(
                `${this.#options.logPrefix} Finishing the replacement of the packages, it was interrupted`,
            );
            await this.#replace(swap);
        }
        await fs.remove(this.#workDir);
    }

    /** This host is the slave now */
    start(): void {
        this.#isActive = true;
        this.#startedAt = performance.now();
        this.#abort = new AbortController();
        this.#failures = 0;
        this.#setState('unknown');
        this.#timer ??= setInterval(() => void this.#enqueue(() => this.#check()), CHECK_INTERVAL);
    }

    /**
     * This host is not the slave anymore. If it has the packages of the versions in its database, they are used from now
     * on, before an instance starts
     */
    async stop(): Promise<void> {
        if (!this.#isActive) {
            return;
        }
        this.#isActive = false;
        this.#abort.abort();
        this.#timer && clearInterval(this.#timer);
        this.#retryTimer && clearTimeout(this.#retryTimer);
        this.#timer = this.#retryTimer = null;
        if (this.#isInstalling) {
            return;
        }
        await this.#enqueue(async () => {
            if (this.#plan?.isReady && this.#isUsedByMaster(this.#plan)) {
                await this.#swap(this.#plan);
            }
            this.#plan = null;
            this.#master = null;
        });
        // nobody has to wait for it
        fs.remove(this.#workDir).catch(() => {});
    }

    /** Whether the packages are changing right now, or it is not known yet whether they have to */
    get isBusy(): boolean {
        const isWaiting = this.#state === 'unknown' && performance.now() - this.#startedAt < COMPARE_TIMEOUT;
        return this.#isSwapping || this.#isInstalling || isWaiting;
    }

    /**
     * Whether the instances of an adapter have to wait, as its right version is not here yet
     *
     * @param name name of the adapter
     */
    isInstalling(name: string): boolean {
        const isOnTheWay =
            (this.#state === 'copying' || this.#state === 'ready') &&
            this.#plan?.list.adapters[name] !== undefined &&
            this.#installed[name] !== this.#options.getVersions()?.[name];
        return this.isBusy || isOnTheWay;
    }

    /** Whether npm has to install the adapters, as the packages of the master cannot be used */
    get needsNpm(): boolean {
        const plan = this.#plan;
        const isDifferent = !plan || plan.changed.length + plan.removed.length > 0;
        return (this.#state === 'npm' && isDifferent && !plan?.canInstall) || this.#failures >= MAX_FAILURES;
    }

    /** What this host does with the packages */
    get progress(): PackagesProgress {
        const plan = this.#plan;
        const versions = this.#options.getVersions() ?? {};
        const changed = new Set(plan ? getAdaptersUsing(plan.packages, plan.changed) : []);
        const states = { copying: 'copying', ready: 'ready', failed: 'failed' } as const;
        const adapters = Object.fromEntries(
            Object.keys({ ...versions, ...plan?.list.adapters }).map((name): [string, AdapterProgress] => {
                const installed = this.#installed[name] ?? null;
                const isChanged = changed.has(name) && this.#state in states;
                const state = isChanged
                    ? states[this.#state as keyof typeof states]
                    : versions[name] && versions[name] !== installed
                      ? 'failed'
                      : 'same';
                const reason = isChanged ? this.#reason : state === 'failed' ? 'it is not installed' : undefined;
                const version = plan?.list.adapters[name] ?? versions[name] ?? null;
                const replacedAt = this.#replacedAt.get(name);
                return [
                    name,
                    { version, installed, state, ...(reason && { reason }), ...(replacedAt && { replacedAt }) },
                ];
            }),
        );
        return {
            state: this.#state,
            ...(this.#reason && { reason: this.#reason }),
            total: plan ? Object.keys(plan.packages).length : 0,
            different: plan ? plan.changed.length + plan.removed.length : 0,
            ...(this.#copy && { copy: this.#copy }),
            adapters,
        };
    }

    /** What the user has to know */
    get problems(): Record<string, string> {
        return this.#state === 'failed' ? { adapters: `The packages cannot be copied: ${this.#reason}` } : {};
    }

    /**
     * Connect with the master
     *
     * @param request asks for packages
     * @param answer says that everything of a list is here, or why not
     */
    connect(request: RequestPackages, answer: (id: string, error?: string) => void): void {
        this.#request = request;
        this.#answer = answer;
    }

    /** The connection has ended. What is here already is used if the master still has the same list later */
    async disconnect(): Promise<void> {
        this.#request = this.#answer = null;
        await this.#enqueue(async () => {
            await this.#abortCurrent();
            this.#copy = null;
        });
    }

    /**
     * The master has this list now
     *
     * @param id its ID
     * @param list the list, null if npm has not left one there
     */
    receiveList(id: string, list: PackageList | null): Promise<void> {
        return this.#enqueue(async () => {
            if (this.#isActive) {
                await this.#abortCurrent();
                this.#master = { id, list };
                await this.#compare();
            }
        });
    }

    /**
     * The requested packages have this size
     *
     * @param id ID of the list
     * @param size size in bytes
     */
    receiveSize(id: string, size: number): Promise<void> {
        return this.#enqueue(() => {
            if (this.#copy && this.#plan?.id === id) {
                this.#copy.total = size;
            }
            return Promise.resolve();
        });
    }

    /**
     * A part of a package has arrived
     *
     * @param id ID of the list
     * @param name path of the package
     * @param part the part
     * @param end the package is complete, with the number of its files. Null if the master has changed it meanwhile
     * @param end.files number of its files, null if the master has changed it meanwhile
     */
    receivePart(id: string, name: string, part: Buffer, end?: { files: number | null }): Promise<void> {
        return this.#enqueue(async () => {
            const plan = this.#plan;
            if (plan?.id !== id || this.#state !== 'copying' || !plan.changed.includes(name)) {
                return;
            }
            try {
                await this.#writePart(name, part, end);
                if (end && plan.changed.every(changed => this.#received.has(changed))) {
                    await this.#complete(plan);
                }
            } catch (e) {
                await this.#fail(e.message);
            }
        });
    }

    /**
     * Write a part of a package
     *
     * @param name path of the package
     * @param part the part
     * @param end the package is complete
     * @param end.files number of its files, null if the master has changed it meanwhile
     */
    async #writePart(name: string, part: Buffer, end?: { files: number | null }): Promise<void> {
        const dir = path.join(this.#workDir, name);
        if (this.#current?.path !== name) {
            await this.#abortCurrent();
            await fs.ensureDir(dir);
            const stream = new PassThrough();
            let files = 0;
            const done = extract({
                input: stream as AsyncIterable<Buffer>,
                cwd: dir,
                strict: true,
                // never write into a file that is also used somewhere else
                unlink: true,
                onEntry: entry => {
                    if (entry.type !== 'Directory') {
                        files++;
                    }
                },
            });
            stream.on('error', () => {});
            done.catch(() => {});
            this.#current = { path: name, stream, done, getFiles: () => files };
        }
        const { stream, done } = this.#current;
        if (part.length) {
            if (this.#copy) {
                this.#copy.done = Math.min(this.#copy.done + part.length, this.#copy.total ?? Infinity);
                this.#copy.current = name.replace(/^node_modules\//, '');
            }
            if (!stream.write(part)) {
                await Promise.race([new Promise<void>(resolve => stream.once('drain', resolve)), done]);
            }
        }
        if (end) {
            stream.end();
            await done;
            const files = this.#current.getFiles();
            this.#current = null;
            if (end.files === null) {
                // another list follows
                return;
            }
            const { version } = await fs.readJSON(path.join(dir, 'package.json'));
            if (files !== end.files || version !== this.#plan!.packages[name].version) {
                throw new Error(`the copy of ${name} is not complete`);
            }
            this.#received.add(name);
        }
    }

    /** Remove a package that is not complete */
    async #abortCurrent(): Promise<void> {
        const current = this.#current;
        this.#current = null;
        if (current) {
            current.stream.destroy(new Error('The connection has ended'));
            await current.done.catch(() => {});
            await fs.remove(path.join(this.#workDir, current.path));
            // packages in it can be gone now too
            [...this.#received]
                .filter(name => name.startsWith(`${current.path}/`))
                .forEach(name => this.#received.delete(name));
        }
    }

    /** Find out what is different, and get it */
    async #compare(): Promise<void> {
        const { rootDir, controller, logger, logPrefix } = this.#options;
        const { id, list } = this.#master!;
        const own = await readPackageList(rootDir, controller);
        await this.#setInstalled(own?.adapters ?? {});
        this.#copy = null;
        if (!list || !own) {
            this.#plan = null;
            this.#setState('npm', `${list ? 'this host' : 'the master'} has no list of its packages`);
            this.#answer?.(id, this.#reason);
            return;
        }
        const reason = getSystemDifference(own.system, list.system);
        const packages = parsePackages(list.files[INSTALLED_LIST]);
        const existing = await getExistingPackages(rootDir, parsePackages(own.files[INSTALLED_LIST]));
        const difference = comparePackages(packages, existing, !!reason);
        const files = mergeRootFiles(list.files, own.files);
        const isSameList = this.#plan?.id === id && this.#plan.ownList === own.files[INSTALLED_LIST];
        if (!isSameList) {
            this.#received.clear();
            await fs.remove(this.#workDir);
        }
        const plan: Plan = {
            ...difference,
            id,
            list,
            packages,
            files,
            own: existing,
            ownList: own.files[INSTALLED_LIST],
            isReady: false,
            readyAt: 0,
            canInstall:
                !!reason &&
                own.system.controller === list.system.controller &&
                !!files['package-lock.json'] &&
                difference.changed.length + difference.removed.length > 0 &&
                !this.#uninstallable.has(id),
        };
        this.#plan = plan;
        if (reason) {
            this.#setState('npm', reason);
            this.#answer?.(id, reason);
            return;
        }
        if (!difference.changed.length && !difference.removed.length) {
            if (ROOT_FILES.some(file => !isSameContent(files[file], own.files[file]))) {
                await writeRootFiles(rootDir, files);
                plan.ownList = files[INSTALLED_LIST];
            }
            this.#failures = 0;
            this.#setState('same');
            this.#answer?.(id);
            return;
        }
        const missing = difference.changed.filter(name => !this.#received.has(name));
        logger.info(
            `${logPrefix} ${difference.changed.length} of ${Object.keys(packages).length} packages are different on the master, ${difference.removed.length} do not exist there anymore`,
        );
        this.#setState('copying');
        if (missing.length) {
            this.#copy = { done: 0, total: null, unit: 'bytes' };
            this.#request?.(id, missing);
        } else {
            await this.#complete(plan).catch(e => this.#fail(e.message));
        }
    }

    /**
     * Everything has arrived. Complete the directories that are replaced, so nothing has to be done anymore later
     *
     * @param plan what is different
     */
    async #complete(plan: Plan): Promise<void> {
        const { rootDir, logger, logPrefix } = this.#options;
        const isChanged = new Set(plan.changed);
        const units = new Set(this.#getChangedUnits(plan));
        for (const name of Object.keys(plan.packages)) {
            if (!this.#isActive) {
                return;
            }
            if (units.has(getUnit(name)) && !isChanged.has(name) && !plan.packages[name].link && plan.own[name]) {
                await linkDirectory(path.join(rootDir, name), path.join(this.#workDir, name));
            }
        }
        // everything has to be on the disk before the old packages go
        await flushToDisk(this.#workDir, this.#abort.signal);
        if (!this.#isActive) {
            return;
        }
        this.#copy = null;
        plan.isReady = true;
        plan.readyAt = performance.now();
        this.#setState('ready');
        logger.info(`${logPrefix} This host has a copy of all different packages now`);
        this.#answer?.(plan.id);
        await this.#check();
    }

    /**
     * Get the directories in `node_modules` that have to be replaced
     *
     * @param plan what is different
     * @param plan.changed paths of the packages that are different
     * @param plan.removed paths of the packages the master does not have
     * @param plan.packages the packages of the master
     */
    #getChangedUnits({ changed, removed, packages }: Plan): string[] {
        const inUnits = [...changed, ...removed.filter(name => packages[getUnit(name)])];
        return [...new Set(inUnits.map(getUnit))];
    }

    /** Use the new packages if the master does it, and look for changes on this host */
    async #check(): Promise<void> {
        const { rootDir } = this.#options;
        const plan = this.#plan;
        if (!this.#isActive || !plan) {
            return;
        }
        await this.#setInstalled(this.#installed);
        if (this.#state === 'ready') {
            const isLate = performance.now() - plan.readyAt >= MAX_WAIT_TIME;
            if ((this.#isUsedByMaster(plan) || isLate) && !(await this.#isNpmRunning())) {
                if (plan.ownList !== (await readText(path.join(rootDir, INSTALLED_LIST)))) {
                    // npm has changed something here meanwhile, e.g. for a script
                    await this.#compare();
                } else {
                    await this.#swap(plan).catch(e => this.#fail(`cannot replace the packages: ${e.message}`));
                }
            }
        } else if (this.#state === 'same' || this.#state === 'npm') {
            const ownList = await readText(path.join(rootDir, INSTALLED_LIST));
            const isDifferent = ownList !== plan.ownList;
            const canInstall = plan.canInstall && this.#isUsedByMaster(plan);
            if ((isDifferent || canInstall) && !(await this.#isNpmRunning())) {
                await (isDifferent ? this.#compare() : this.#install(plan));
            }
        }
    }

    /**
     * Let npm install the same packages as on the master. It builds or downloads what this system needs
     *
     * @param plan what is different
     */
    async #install(plan: Plan): Promise<void> {
        const { rootDir, logger, logPrefix, onChanged, runNpm = () => runNpmInstall(rootDir) } = this.#options;
        const names = ['package.json', 'package-lock.json'] as const;
        const former = await Promise.all(names.map(name => readText(path.join(rootDir, name))));
        logger.info(`${logPrefix} Installing ${plan.changed.length} packages in the versions of the master with npm`);
        this.#isInstalling = true;
        try {
            for (const name of names) {
                await fs.outputFile(path.join(rootDir, name), plan.files[name]!);
            }
            await runNpm();
            await this.#compare();
            if (this.#plan?.canInstall) {
                throw new Error(`npm has left ${this.#plan.changed.length} packages in other versions`);
            }
            logger.info(`${logPrefix} This host has the same packages as the master now`);
        } catch (e) {
            for (const [i, name] of names.entries()) {
                await (former[i] === null
                    ? fs.remove(path.join(rootDir, name))
                    : fs.outputFile(path.join(rootDir, name), former[i]));
            }
            this.#uninstallable.add(plan.id);
            if (this.#plan) {
                this.#plan.canInstall = false;
            }
            logger.warn(
                `${logPrefix} Cannot install the same packages as on the master, installing only the adapters: ${e.message}`,
            );
        } finally {
            this.#isInstalling = false;
        }
        onChanged(getAdaptersUsing(plan.packages, plan.changed));
    }

    /**
     * Remember which adapters are installed. npm does not know the ones a developer has put there
     *
     * @param adapters versions of the adapters npm knows
     */
    async #setInstalled(adapters: Record<string, string>): Promise<void> {
        const installed = { ...adapters };
        for (const name of Object.keys(this.#options.getVersions() ?? {})) {
            const version = installed[name] ?? (await readAdapterVersion(getAdapterPath(this.#options.rootDir, name)));
            if (version) {
                installed[name] = version;
            }
        }
        this.#installed = installed;
    }

    /**
     * Whether the instances of the master use the versions of the new packages. Until then an update is running there,
     * and if it fails, this host has to work with the old ones
     *
     * @param plan what is different
     */
    #isUsedByMaster(plan: Plan): boolean {
        const versions = this.#options.getVersions();
        const names = [...plan.changed, ...plan.removed].flatMap(name => getAdapterName(name) ?? []);
        // without an instance nobody uses it
        return (
            !!versions &&
            names.every(name => versions[name] === undefined || versions[name] === plan.list.adapters[name])
        );
    }

    /**
     * Replace the packages
     *
     * @param plan what is different
     */
    async #swap(plan: Plan): Promise<void> {
        const { logger, logPrefix, onChanged } = this.#options;
        const start = performance.now();
        this.#isSwapping = true;
        try {
            const units = this.#getChangedUnits(plan);
            const removed = plan.removed.filter(name => !plan.packages[getUnit(name)]).map(getUnit);
            const swap: Swap = { units, removed: [...new Set(removed)], files: plan.files };
            await fs.outputJSON(path.join(this.#workDir, 'swap.json'), swap);
            await this.#replace(swap);
        } finally {
            this.#isSwapping = false;
        }
        const { adapters } = plan.list;
        const users = getAdaptersUsing(plan.packages, plan.changed);
        logger.info(
            `${logPrefix} This host has the packages of the master now, replaced in ${Math.round(performance.now() - start)} ms: ${users.map(name => `${name}@${adapters[name]}`).join(', ') || 'no adapter uses them'}`,
        );
        this.#failures = 0;
        this.#received.clear();
        plan.changed.forEach(name => {
            const adapter = getAdapterName(name);
            if (adapter) {
                this.#replacedAt.set(adapter, Date.now());
            }
        });
        await this.#setInstalled(adapters);
        this.#plan = { ...plan, changed: [], removed: [], isReady: false, ownList: plan.files[INSTALLED_LIST] };
        this.#setState('same');
        onChanged(users);
        await fs.remove(this.#workDir).catch(() => {});
    }

    /**
     * Replace the directories. It can be done again if it was interrupted
     *
     * @param swap what is replaced
     * @param swap.units directories that are replaced
     * @param swap.removed directories that are removed
     * @param swap.files the files of npm
     */
    async #replace({ units, removed, files }: Swap): Promise<void> {
        const { rootDir } = this.#options;
        const packages = parsePackages(files[INSTALLED_LIST]);
        const oldDir = path.join(this.#workDir, 'old');
        await fs.ensureDir(oldDir);
        const undo: (() => Promise<void>)[] = [];
        const move = async (from: string, to: string): Promise<void> => {
            if (await fs.pathExists(from)) {
                await moveDirectory(from, to);
                undo.unshift(() => moveDirectory(to, from));
            }
        };
        try {
            for (const [index, unit] of [...units, ...removed].entries()) {
                const target = path.join(rootDir, unit);
                const replacement = path.join(this.#workDir, unit);
                const isRemoved = index >= units.length;
                await fs.ensureDir(path.dirname(target));
                if (isRemoved || (await fs.pathExists(replacement))) {
                    await move(target, path.join(oldDir, `${index}`));
                }
                if (!isRemoved) {
                    await move(replacement, target);
                }
            }
        } catch (e) {
            // new packages do not work with old ones
            for (const action of undo) {
                await action();
            }
            throw e;
        }
        await updatePrograms(rootDir, packages);
        await writeRootFiles(rootDir, files);
        await fs.remove(path.join(this.#workDir, 'swap.json'));
    }

    /**
     * It did not work, try it again later
     *
     * @param reason why
     */
    async #fail(reason: string): Promise<void> {
        const { logger, logPrefix } = this.#options;
        const id = this.#plan?.id;
        this.#failures++;
        logger.warn(`${logPrefix} Cannot copy the packages of the master: ${reason}`);
        await this.#abortCurrent();
        this.#copy = null;
        this.#received.clear();
        await fs.remove(this.#workDir).catch(() => {});
        this.#setState('failed', reason);
        if (id) {
            this.#answer?.(id, reason);
        }
        this.#retryTimer ??= setTimeout(() => {
            this.#retryTimer = null;
            void this.#enqueue(async () => {
                if (this.#isActive && this.#state === 'failed' && this.#master && this.#request) {
                    await this.#compare();
                }
            });
        }, RETRY_DELAY);
    }

    #setState(state: PackagesProgress['state'], reason?: string): void {
        this.#state = state;
        this.#reason = reason;
    }

    #isNpmRunning(): Promise<boolean> {
        return this.#options.isNpmRunning?.() ?? isNpmRunning(this.#options.rootDir);
    }

    #enqueue(action: () => Promise<void>): Promise<void> {
        const { logger, logPrefix } = this.#options;
        this.#queue = this.#queue
            .then(action)
            .catch(e => logger.error(`${logPrefix} Cannot compare the packages with the master: ${e.message}`));
        return this.#queue;
    }
}

/**
 * Get the directory of an adapter
 *
 * @param rootDir root directory of ioBroker
 * @param name name of the adapter
 */
function getAdapterPath(rootDir: string, name: string): string {
    return path.join(rootDir, 'node_modules', `iobroker.${name}`);
}

/**
 * Read a text file
 *
 * @param file path of the file
 * @returns its content, null if it does not exist
 */
function readText(file: string): Promise<string | null> {
    return fs.readFile(file, 'utf8').catch(() => null);
}

/**
 * Move a directory
 *
 * @param from the directory
 * @param to its new path
 */
async function moveDirectory(from: string, to: string): Promise<void> {
    try {
        await fs.rename(from, to);
    } catch (e) {
        // in a container the directories of the image cannot be renamed
        if (e.code !== 'EXDEV') {
            throw e;
        }
        await fs.remove(to);
        await fs.move(from, to);
    }
}

/**
 * Whether two files of npm say the same
 *
 * @param text content of a file
 * @param other content of the other one
 */
function isSameContent(text: string | null, other: string | null): boolean {
    return (
        text === other || (!!text && !!other && JSON.stringify(JSON.parse(text)) === JSON.stringify(JSON.parse(other)))
    );
}

/**
 * Write the files of npm. The list of all packages has to be the last one, npm does not trust it if a package is newer
 *
 * @param rootDir root directory of ioBroker
 * @param files the files
 */
async function writeRootFiles(rootDir: string, files: PackageList['files']): Promise<void> {
    for (const name of ROOT_FILES) {
        const file = path.join(rootDir, name);
        const content = files[name];
        if (content === null) {
            await fs.remove(file);
        } else {
            await fs.outputFile(`${file}.tmp`, content);
            await fs.rename(`${file}.tmp`, file);
        }
    }
}

/**
 * Give a directory the same files as another one, without a copy of their contents. The packages in it are left out, as
 * they are packages of their own
 *
 * @param from the directory
 * @param to the new directory, it can exist already
 */
async function linkDirectory(from: string, to: string): Promise<void> {
    await fs.ensureDir(to);
    for (const entry of await fs.readdir(from, { withFileTypes: true })) {
        const [source, target] = [path.join(from, entry.name), path.join(to, entry.name)];
        if (entry.isDirectory()) {
            if (entry.name !== 'node_modules') {
                await linkDirectory(source, target);
            }
        } else if (entry.isSymbolicLink()) {
            await fs.symlink(await fs.readlink(source), target);
        } else {
            // not every file system can do it, and not with the files of another user
            await fs.link(source, target).catch(() => fs.copyFile(source, target));
        }
    }
}

/**
 * Create the links to the programs of the packages like npm does it, and remove the ones that lead nowhere
 *
 * @param rootDir root directory of ioBroker
 * @param packages all packages
 */
async function updatePrograms(rootDir: string, packages: Packages): Promise<void> {
    const dirs = new Set<string>();
    for (const [name, { bin, link }] of Object.entries(packages)) {
        const parent = path.join(rootDir, name.slice(0, name.lastIndexOf('node_modules/')), 'node_modules');
        const programs = Object.entries(bin ?? {});
        if (!programs.length || link) {
            continue;
        }
        const binDir = path.join(parent, '.bin');
        dirs.add(binDir);
        await fs.ensureDir(binDir);
        for (const [program, file] of programs) {
            const link = path.join(binDir, path.basename(program));
            const target = path.relative(binDir, path.join(rootDir, name, file));
            if ((await fs.readlink(link).catch(() => null)) !== target) {
                await fs.remove(link);
                await fs.symlink(target, link);
                await fs.chmod(link, 0o755).catch(() => {});
            }
        }
    }
    for (const dir of dirs) {
        for (const name of await fs.readdir(dir)) {
            const link = path.join(dir, name);
            if (!(await fs.pathExists(link))) {
                await fs.remove(link);
            }
        }
    }
}

/**
 * Let npm install what its files say
 *
 * @param rootDir root directory of ioBroker
 */
async function runNpmInstall(rootDir: string): Promise<void> {
    await execFileAsync('npm', ['install', '--omit=dev', '--no-audit', '--no-fund', '--loglevel=error'], {
        cwd: rootDir,
        maxBuffer: 16 * 1024 * 1024,
    });
}
