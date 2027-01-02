import cp, { type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import fs from 'fs-extra';
import { tools } from '@iobroker/js-controller-common';
import { REDUNDANCY_ROLE_ENV, REDUNDANCY_ROLE_MESSAGE } from '@iobroker/js-controller-common-db/constants';
import type { InternalLogger } from '@iobroker/js-controller-common-db/tools';
import { getProcessArguments } from '@/lib/controller/instances/processArguments.js';
import { getRedundancyMode } from './instanceMode.js';

/** Milliseconds between two checks whether the instances of the master have changed */
const UPDATE_INTERVAL = 1_000;
/** Milliseconds until an instance that has ended is started again */
const RESTART_DELAY = 30_000;
/** Milliseconds an instance has to end by itself if it does not say something else */
const DEFAULT_STOP_TIMEOUT = 500;
/** An instance gets some time more to write its last messages, in ms */
const STOP_GRACE_TIME = 500;

/** The databases, as far as they are needed here */
export interface InstanceSource {
    /** Get all instances */
    getInstances: () => ioBroker.InstanceObject[];
    /** Changes with every change of an object */
    getRevision: () => unknown;
}

/** Options of the {@link StandbyInstances} */
export interface StandbyInstancesOptions {
    /** Where the instances come from */
    source: InstanceSource;
    /** Name of this host, it is the same on both hosts */
    hostname: string;
    /** Whether this host has all data of the master */
    isSynchronized: () => boolean;
    /**
     * Whether an instance of an adapter has to wait, as adapters are being installed. An instance may install packages
     * too, like `javascript` for the scripts, and if npm runs twice at the same time, one of them loses what it has
     * installed
     */
    isInstalling?: (adapter: string) => boolean;
    /** Called with every new process */
    onStarted?: (id: string, process: ChildProcess) => void;
    /** Logger */
    logger: InternalLogger;
    /** Prefix of all log messages */
    logPrefix: string;
    /** Start a process, only for tests */
    startProcess?: (instance: ioBroker.InstanceObject) => Promise<ChildProcess>;
}

/** An instance with the mode `warm` or `hot` */
interface StandbyInstance {
    instance: ioBroker.InstanceObject;
    process: ChildProcess | null;
    /** Called if the process ends by itself. Others listen to it too */
    onExit?: (code: number | null, signal: NodeJS.Signals | null) => void;
    /** Why it does not run */
    error: string | null;
    /** When to try the next start */
    startAt: number;
}

/**
 * Runs the instances with the modes `warm` and `hot` while this host is the slave of a redundant pair. As soon as it is
 * the master, they get to know it, and the controller takes their processes over
 */
export class StandbyInstances {
    readonly #options: StandbyInstancesOptions;
    readonly #instances = new Map<string, StandbyInstance>();
    #timer: NodeJS.Timeout | null = null;
    #revision: unknown = null;
    #isUpdating = false;

    /**
     * @param options the options
     */
    constructor(options: StandbyInstancesOptions) {
        this.#options = options;
    }

    /** Why instances with the modes `warm` and `hot` do not run, per ID */
    get errors(): Record<string, string> {
        return Object.fromEntries([...this.#instances].flatMap(([id, { error }]) => (error ? [[id, error]] : [])));
    }

    /** IDs of the instances that are running */
    get running(): string[] {
        return [...this.#instances].flatMap(([id, { process }]) => (process ? [id] : []));
    }

    /** Start the instances as soon as this host has all data, and restart them if their settings change */
    start(): void {
        this.#timer ??= setInterval(() => void this.#update(), UPDATE_INTERVAL);
    }

    /**
     * An adapter was installed. Its instances start without waiting, the running ones again, as they have the old code
     *
     * @param name name of the adapter
     */
    adapterInstalled(name: string): void {
        for (const entry of this.#instances.values()) {
            if (entry.instance.common.name === name) {
                entry.startAt = 0;
                ignoreExit(entry);
                entry.process?.kill('SIGKILL');
                entry.process = null;
            }
        }
    }

    /** This host is the master now. The instances can control their devices, the controller takes them over */
    activate(): void {
        this.#stopTimer();
        // changed in the last moment
        this.#removeOutdated();
        for (const { process } of this.#instances.values()) {
            process?.send({ type: REDUNDANCY_ROLE_MESSAGE, role: 'master' }, () => {
                // it has just ended, the controller will start it
            });
        }
    }

    /**
     * Whether an instance is running
     *
     * @param id ID of the instance
     */
    has(id: string): boolean {
        return !!this.#instances.get(id)?.process;
    }

    /**
     * Take the process of an instance over
     *
     * @param id ID of the instance
     * @returns the process, or null if it does not run
     */
    take(id: string): ChildProcess | null {
        const entry = this.#instances.get(id);
        const child = entry?.process ?? null;
        this.#instances.delete(id);
        entry && ignoreExit(entry);
        child?.stderr?.removeAllListeners('data');
        return child;
    }

    /**
     * End an instance that was not taken over
     *
     * @param id ID of the instance
     */
    discard(id: string): void {
        this.take(id)?.kill('SIGKILL');
    }

    /** End all instances and wait until they have ended */
    async stop(): Promise<void> {
        this.#stopTimer();
        this.#revision = null;
        await Promise.all(
            [...this.#instances].map(async ([id, { instance }]) => {
                const child = this.take(id);
                if (child) {
                    child.kill('SIGTERM');
                    const timeout = (instance.common.stopTimeout || DEFAULT_STOP_TIMEOUT) + STOP_GRACE_TIME;
                    const timer = setTimeout(() => child.kill('SIGKILL'), timeout);
                    await once(child, 'exit');
                    clearTimeout(timer);
                }
            }),
        );
    }

    /** End all instances at once */
    kill(): void {
        this.#stopTimer();
        // they have to be started again, even if nothing has changed until then
        this.#revision = null;
        [...this.#instances.keys()].forEach(id => this.discard(id));
    }

    #stopTimer(): void {
        if (this.#timer) {
            clearInterval(this.#timer);
            this.#timer = null;
        }
    }

    /** Get all instances that have to run on the slave */
    #getExpected(): Map<string, ioBroker.InstanceObject> {
        const { source, hostname } = this.#options;
        return new Map(
            source
                .getInstances()
                .filter(
                    instance =>
                        instance.common?.enabled &&
                        tools.isInstanceAssignedToHost(instance, hostname) &&
                        ['warm', 'hot'].includes(getRedundancyMode(instance.common)),
                )
                .map(instance => [instance._id, instance]),
        );
    }

    /**
     * End the instances that have other settings now
     *
     * @returns all instances that have to run
     */
    #removeOutdated(): Map<string, ioBroker.InstanceObject> {
        const expected = this.#getExpected();
        for (const [id, { instance }] of this.#instances) {
            const { common, native } = expected.get(id) ?? {};
            if (!isDeepStrictEqual({ common, native }, { common: instance.common, native: instance.native })) {
                this.discard(id);
            }
        }
        return expected;
    }

    /** Start and end what is needed */
    async #update(): Promise<void> {
        // the instances go on if only the connection to the master is interrupted
        if (this.#isUpdating || !this.#options.isSynchronized()) {
            return;
        }
        this.#isUpdating = true;
        try {
            const revision = this.#options.source.getRevision();
            if (!isDeepStrictEqual(revision, this.#revision)) {
                this.#revision = structuredClone(revision);
                for (const [id, instance] of this.#removeOutdated()) {
                    if (!this.#instances.has(id)) {
                        const entry = { instance: structuredClone(instance), process: null, error: null, startAt: 0 };
                        this.#instances.set(id, entry);
                    }
                }
            }
            for (const [id, entry] of this.#instances) {
                const isWaiting = this.#options.isInstalling?.(entry.instance.common.name);
                if (!isWaiting && !entry.process && performance.now() >= entry.startAt && this.#timer) {
                    await this.#launch(id, entry);
                }
            }
        } finally {
            this.#isUpdating = false;
        }
    }

    /**
     * Start an instance
     *
     * @param id ID of the instance
     * @param entry the instance
     */
    async #launch(id: string, entry: StandbyInstance): Promise<void> {
        const { logger, logPrefix, startProcess = startStandbyProcess } = this.#options;
        const { instance } = entry;
        const fail = (message: string): void => {
            entry.process = null;
            entry.startAt = performance.now() + RESTART_DELAY;
            if (message !== entry.error) {
                entry.error = message;
                logger.warn(`${logPrefix} ${id} does not run on the slave: ${message}`);
            }
        };

        let child: ChildProcess;
        try {
            child = await startProcess(instance);
        } catch (e) {
            fail(e.message);
            return;
        }
        if (this.#instances.get(id) !== entry || !this.#timer) {
            // not needed anymore
            child.kill('SIGKILL');
            return;
        }
        entry.process = child;
        entry.error = null;
        this.#options.onStarted?.(id, child);
        logger.info(
            `${logPrefix} instance ${id} started as ${getRedundancyMode(instance.common)} on the slave with pid ${child.pid}`,
        );
        let output = '';
        child.stderr?.on('data', data => (output = `${output}${data}`.slice(-1_000)));
        child.on('error', () => {});
        entry.onExit = (code, signal) =>
            fail(`it has ended with ${signal ?? `code ${code}`}${output ? `: ${output.trim()}` : ''}`);
        child.on('exit', entry.onExit);
    }
}

/**
 * Do nothing if the process of an instance ends
 *
 * @param entry the instance
 */
function ignoreExit({ process, onExit }: StandbyInstance): void {
    if (onExit) {
        process?.off('exit', onExit);
    }
}

/**
 * Start the process of an instance on the slave
 *
 * @param instance the instance
 */
async function startStandbyProcess(instance: ioBroker.InstanceObject): Promise<ChildProcess> {
    const { name, version } = instance.common;
    const adapterDir = tools.getAdapterDir(name);
    if (!adapterDir) {
        throw new Error(`the adapter ${name} is not installed`);
    }
    const { common } = await fs.readJSON(path.join(adapterDir, 'io-package.json'));
    if (common.version !== version) {
        throw new Error(`version ${common.version} of the adapter is installed, but the master has ${version}`);
    }
    const mainFile = await tools.resolveAdapterMainFile(name);
    const { args, execArgv } = getProcessArguments(instance);
    return cp.fork(mainFile, args, {
        execArgv: [...tools.getDefaultNodeArgs(mainFile), ...execArgv],
        stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
        cwd: adapterDir,
        env: { ...process.env, [REDUNDANCY_ROLE_ENV]: 'slave' },
    });
}
