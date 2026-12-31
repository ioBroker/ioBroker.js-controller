import os from 'node:os';
import path from 'node:path';
import fs from 'fs-extra';
import cp from 'node:child_process';
import decache from 'decache';
import semver from 'semver';
import { createRequire } from 'node:module';
import { isInstalledFromNpm, tools } from '@iobroker/js-controller-common';
import { REDUNDANCY_HOST_READY_MESSAGE, SYSTEM_HOST_PREFIX } from '@iobroker/js-controller-common-db/constants';
import { isAdapterEsmModule } from '@iobroker/js-controller-common-db/tools';
import { cleanErrors, determineRebuildArgsFromLog } from '@/lib/controller/helpers.js';
import { checkVersions } from '@/lib/controller/dependencyChecker.js';
import { createInstanceExitHandler, handleProcessEnd } from '@/lib/controller/instances/instanceExitHandler.js';
import { getProcessArguments } from '@/lib/controller/instances/processArguments.js';
import { forwardPythonAdapterOutput } from '@/lib/controller/instances/pythonOutput.js';
import {
    buildPythonEnv,
    checkPythonEnvironment,
    isPythonAdapter,
    readPythonMain,
    resolvePythonEntry,
    spawnPythonAdapter,
    unsupportedPythonDbConfig,
} from '@/lib/pythonRuntime.js';
import type { InstanceManager, InstanceManagerOptions } from '@/lib/controller/instances/instanceManager.js';
import type { Process } from '@/lib/controller/types.js';

/**
 * Determine in which mode an instance is started.
 *
 * Waking an instance up - by schedule or by message - runs it like a daemon, whatever its configured mode is.
 * An extension is the exception: it is loaded into a web server instance and has no main file of its own, so
 * starting it as a daemon would fork `undefined`.
 *
 * @param mode the configured mode of the instance
 * @param wakeUp whether the instance is being started because of a wake-up event
 * @returns the mode the instance is started in
 */
export function resolveStartMode(mode: ioBroker.InstanceMode, wakeUp: boolean): ioBroker.InstanceMode {
    return wakeUp && mode !== 'extension' ? 'daemon' : mode;
}

/**
 * Delete the `alive` of an instance if the copy which wrote it ran on a host that is dead now.
 *
 * Otherwise the start is refused with ADAPTER_ALREADY_RUNNING until that `alive` expires, and the restart delay
 * comes on top. A frozen copy which resumes later fences itself, because its own `alive` is gone then.
 * In every case which is not clear, nothing is changed.
 *
 * @param options the databases, the config and the logger of this host
 * @param id id of the instance, like `system.adapter.hm-rpc.0`
 */
export async function clearAliveOfDeadHost(
    options: Pick<
        InstanceStarterOptions,
        'objects' | 'states' | 'config' | 'logger' | 'hostLogPrefix' | 'hostObjectPrefix'
    >,
    id: ioBroker.ObjectIDs.Instance,
): Promise<void> {
    const { objects, states, config, logger, hostLogPrefix, hostObjectPrefix } = options;
    // no host count needed: the copy must come from another existing host
    if (config.system?.fence === false) {
        return;
    }
    try {
        // the controller which started the copy wrote its pid to sigKill
        const [alive, sigKill] = await states.getStates([`${id}.alive`, `${id}.sigKill`]);
        const from = sigKill?.from;
        if (alive?.val !== true || !from?.startsWith(SYSTEM_HOST_PREFIX) || from === hostObjectPrefix) {
            return;
        }
        const host = await objects.getObject(from);
        if (host?.type !== 'host') {
            return;
        }
        const [hostAlive] = await states.getStates([`${from}.alive`]);
        if (hostAlive?.val === true) {
            return;
        }
        await states.delState(`${id}.alive`);
        logger.info(
            `${hostLogPrefix} alive of ${id} from dead host ${from.substring(SYSTEM_HOST_PREFIX.length)} cleared before start`,
        );
    } catch (e) {
        logger.warn(`${hostLogPrefix} Cannot check whether the alive of ${id} is from a dead host: ${e.message}`);
    }
}

/** Everything the instance starter needs to do its work */
export type InstanceStarterOptions = Pick<
    InstanceManagerOptions,
    | 'objects'
    | 'states'
    | 'config'
    | 'logger'
    | 'hostLogPrefix'
    | 'hostObjectPrefix'
    | 'hostname'
    | 'ioPackage'
    | 'isCompactGroupController'
    | 'notificationHandler'
    | 'blocklistManager'
    | 'statistics'
    | 'state'
    | 'uploadAdapter'
    | 'requestRebuild'
    | 'standby'
    | 'instanceLink'
> & {
    /** The instances of this host */
    instances: InstanceManager;
};

// eslint-disable-next-line unicorn/prefer-module
const require = createRequire(import.meta.url || `file://${__filename}`);

/** Everything which is needed to start the process of an instance */
interface DaemonLaunchContext {
    /** The id of the instance, like `system.adapter.hm-rpc.0` */
    id: ioBroker.ObjectIDs.Instance;
    /** The instance object */
    instance: ioBroker.InstanceObject;
    /** Name of the adapter */
    name: string;
    /** Number of the instance as string */
    instanceNo: string;
    /** The mode the instance is started with */
    mode: string;
    /** If the instance is only started to be woken up */
    wakeUp: boolean;
    /** Args passed to the actual adapter code */
    args: string[];
    /** Args passed to Node.js */
    execArgv: string[];
    /** Directory of the adapter */
    adapterDir: string;
    /** Full path of the main file of the adapter */
    adapterMainFile: string;
    /** Called as soon as the process of the instance has exited */
    exitHandler: (code: number, signal: string) => void;
}

/** Limit the collected stderr output of an instance to this number of messages */
const MAX_STORED_ERRORS = 300;

/**
 * Performs all checks which are needed to start an instance and finally starts its process
 */
export class InstanceStarter {
    readonly #options: InstanceStarterOptions;

    /**
     * @param options Everything the instance starter needs to do its work
     */
    constructor(options: InstanceStarterOptions) {
        this.#options = options;
    }

    /**
     * Start given instance
     *
     * @param id - id of instance, like 'system.adapter.hm-rpc.0'
     * @param wakeUp Whether the instance is being started because of a wake-up (scheduled or message) event
     */
    async startInstance(id: ioBroker.ObjectIDs.Instance, wakeUp = false): Promise<void> {
        try {
            await this.#startInstance(id, wakeUp);
        } finally {
            // It was running while this host was the slave, but something speaks against its start. Nobody would stop it
            this.#options.standby?.discard(id);
        }
    }

    /**
     * Check everything an instance needs and start it
     *
     * @param id ID of the instance
     * @param wakeUp Whether the instance is being started because of a wake-up (scheduled or message) event
     */
    async #startInstance(id: ioBroker.ObjectIDs.Instance, wakeUp: boolean): Promise<void> {
        const { config, logger, hostLogPrefix, hostname, ioPackage, instances, state } = this.#options;
        const { objects, notificationHandler, blocklistManager } = this.#options;
        const { procs } = instances;

        if (state.isStopping || !state.connected) {
            return;
        }

        const proc = procs[id];

        if (!proc) {
            logger.error(`${hostLogPrefix} startInstance ${id}: object not found!`);
            return;
        }

        // procs[id] survives configuration changes, so the interpreter has to be re-derived on every start rather
        // than left over from a previous one: an adapter switched back from Python to Node.js would otherwise keep
        // being spawned through the Python path, since that is chosen by the presence of this field. It happens
        // before anything below can return early - a pending upload, a blocked version, a failed dependency check -
        // because a scheduled run branches on the field alone and would then use a stale one.
        delete proc.pythonInterpreter;
        delete proc.pythonMain;

        const instance = proc.config;
        const name = id.split('.')[2];
        let mode = instance.common.mode;

        if (proc.restartTimer) {
            clearTimeout(proc.restartTimer);
            delete proc.restartTimer;
        }

        proc.restartExpected = false;

        mode = resolveStartMode(mode, wakeUp);

        // Check if all required adapters installed and have a valid version
        if (instance.common.dependencies || instance.common.globalDependencies) {
            try {
                await checkVersions({
                    objects,
                    id,
                    deps: instance.common.dependencies,
                    globalDeps: instance.common.globalDependencies,
                    hostname,
                    controllerVersion: ioPackage.common.version,
                    logger,
                    logPrefix: hostLogPrefix,
                });
            } catch (e) {
                logger.error(`${hostLogPrefix} startInstance ${id} ${e.message}`);
                // Do not start this instance
                return;
            }
        }

        const adapterDir = tools.getAdapterDir(name);
        if (adapterDir === null || !fs.existsSync(adapterDir)) {
            proc.downloadRetry = proc.downloadRetry || 0;
            logger.debug(`${hostLogPrefix} startInstance Queue ${id} for installation`);
            instances.installQueue.push({
                id,
                version: instance.common.installedVersion || instance.common.version,
                installedFrom: instance.common.installedFrom,
                wakeUp,
            });
            return;
        }

        const instanceNo = instance._id.split('.').pop() || '0';
        const { args, execArgv } = getProcessArguments(instance);

        if (Array.isArray(instance.common.nodeProcessParams) && instance.common.nodeProcessParams.length) {
            if (instance.common.compact) {
                instance.common.compact = false;
                logger.warn(
                    `${hostLogPrefix} Adapter ${instance.common.name} has "compact=true" as well as "nodeProcessParams" specified, this is not supported, please report to developer`,
                );
            }
        }

        try {
            // check if the io-package content is uploaded to the database
            const ioPack = fs.readJSONSync(path.join(adapterDir, 'io-package.json'));

            // An upload of the older version would undo the update that was done on the other host of the pair
            if (this.#options.standby && semver.lt(ioPack.common.version, instance.common.version)) {
                logger.warn(
                    `${hostLogPrefix} startInstance ${id}: this host still has version ${ioPack.common.version} of the adapter, the other one had ${instance.common.version}. Updating it before the start`,
                );
                instances.installQueue.push({
                    id,
                    isUpdate: true,
                    version: instance.common.version,
                    installedFrom: instance.common.installedFrom,
                    wakeUp,
                });
                return;
            }

            if (ioPack.common.version !== instance.common.version) {
                logger.warn(`${hostLogPrefix} Detected missing upload of adapter "${name}" - starting upload now.`);
                await this.#options.uploadAdapter({ adapter: name });
                return;
            }
        } catch (e) {
            logger.error(
                `${hostLogPrefix} startInstance ${name}.${instanceNo}: Error while ensuring adapter is uploaded: ${e.message}`,
            );
        }

        const isBlocked = await blocklistManager.isAdapterVersionBlocked({
            version: instance.common.version,
            adapterName: instance.common.name,
        });

        if (isBlocked) {
            const message = `Do not start instance "${id}", because the version "${instance.common.version}" has been blocked by the developer`;
            logger.error(`${hostLogPrefix} ${message}`);

            await notificationHandler.addMessage({
                scope: 'system',
                category: 'blockedVersions',
                message,
                instance: SYSTEM_HOST_PREFIX + hostname,
            });
            return;
        }

        // workaround for old vis
        if (instance.common.onlyWWW && name === 'vis') {
            instance.common.onlyWWW = false;
        }

        // www-only adapters have no start file
        if (instance.common.onlyWWW) {
            logger.debug(`${hostLogPrefix} startInstance ${name}.${instanceNo} only WWW files. Nothing to start`);
            return;
        }

        let adapterMainFile: string;
        // Web extensions have a separate field for the main file. We don't need to search it in that case
        if (instance.common.mode !== 'extension') {
            try {
                adapterMainFile = await tools.resolveAdapterMainFile(name);
            } catch {
                logger.error(`${hostLogPrefix} startInstance ${name}.${instanceNo}: cannot find start file!`);
                return;
            }
        }

        proc.downloadRetry = 0;

        const isPython = isPythonAdapter(instance.common);

        if (isPython) {
            // Web extensions are loaded into the Node.js process of the hosting web server, which a
            // Python adapter cannot take part in. Saying so beats the silent fall-through of the mode
            // switch below -- the instance would simply never appear, with nothing in the log. Not
            // rejected by the io-package.json schema, because running extensions out of process (over
            // an internal socket) is a possible later extension of the runtime.
            if (instance.common.mode === 'extension') {
                logger.error(
                    `${hostLogPrefix} startInstance ${name}.${instanceNo}: web extensions run inside the ` +
                        'Node.js process of the hosting web server and are not supported for Python adapters yet',
                );
                return;
            }

            // Refuse configurations the environment variables cannot express (a unix socket). A
            // Python adapter started anyway would open a TCP connection to port 0 and fail looking
            // like a network problem.
            const unsupportedDb = unsupportedPythonDbConfig(config);

            if (unsupportedDb) {
                logger.error(`${hostLogPrefix} startInstance ${name}.${instanceNo}: ${unsupportedDb}`);
                return;
            }

            // Both of these end up in `execArgv`, which is handed to Node and not to an interpreter
            // that would not know what to do with it. Admin offers the memory limit for every instance
            // and has no way to know it does nothing here, so the log is where a user finds out --
            // silently ignoring a limit somebody set against an adapter they think is leaking is the
            // kind of thing that costs an evening.
            if (instance.common.memoryLimitMB && Math.round(instance.common.memoryLimitMB)) {
                logger.warn(
                    `${hostLogPrefix} startInstance ${name}.${instanceNo}: the memory limit ` +
                        `(${Math.round(instance.common.memoryLimitMB)} MB) applies to Node.js adapters only and is ignored here`,
                );
            }

            if (Array.isArray(instance.common.nodeProcessParams) && instance.common.nodeProcessParams.length) {
                logger.warn(
                    `${hostLogPrefix} startInstance ${name}.${instanceNo}: "nodeProcessParams" are Node.js ` +
                        'arguments and are ignored for a Python adapter',
                );
            }

            // A Python adapter needs its virtual environment before it can be started. Building that
            // environment is the job of the "py-controller" adapter, so all this side does is refuse to
            // start and say why -- py-controller watches for exactly this and triggers a restart once
            // the environment is in place.
            const env = await checkPythonEnvironment(name, instance.common.version);

            if (!env.ready) {
                logger.error(`${hostLogPrefix} startInstance ${name}.${instanceNo}: ${env.reason}`);
                return;
            }

            // The module to start is "main" of package.json, as for a Node.js adapter. Checked here rather
            // than left to the spawn, so a wrong entry is reported once with the reason instead of as a
            // failed start after the environment check passed.
            let pythonMain: string | undefined;
            try {
                pythonMain = await readPythonMain(adapterDir);
                resolvePythonEntry(adapterDir, pythonMain);
            } catch (e) {
                logger.error(`${hostLogPrefix} startInstance ${name}.${instanceNo}: ${e.message}`);
                return;
            }

            proc.pythonInterpreter = env.interpreter;
            proc.pythonMain = pythonMain;
        }

        // read node.js engine requirements -- not applicable to Python adapters. Their equivalent,
        // "requires-python" in pyproject.toml, is enforced by uv when the virtual environment is
        // created: it refuses to build one whose interpreter does not satisfy the constraint. Checking
        // it again here would mean parsing TOML in the core to re-verify something that has already
        // been decided, and by the component that owns it.
        try {
            // read directly from disk and not via require to allow "on the fly" updates of adapters.
            const packJSON = isPython ? undefined : fs.readJSONSync(path.join(adapterDir, 'package.json'));
            proc.engine = packJSON?.engines?.node;
        } catch {
            logger.error(
                `${hostLogPrefix} startInstance ${name}.${instanceNo}: Cannot read and parse "${adapterDir}/package.json"`,
            );
        }

        // check node.js version if defined in package.json
        if (proc.engine) {
            if (!tools.nodeVersionSatisfies(proc.engine)) {
                logger.warn(
                    `${hostLogPrefix} startInstance ${name}.${instanceNo}: required Node.js version ${proc.engine}, actual version ${process.version}`,
                );
                // disable instance
                const obj = await objects.getObject(id);
                if (obj?.common?.enabled) {
                    obj.common.enabled = false;
                    await objects.setObject(obj._id, obj);
                    logger.warn(
                        `${hostLogPrefix} startInstance ${name}.${instanceNo}: instance disabled because of Node.js version mismatch`,
                    );
                }
                return;
            }
        }

        await this.#checkAvailableMemory();

        proc.startedInCompactMode = false;
        proc.startedAsCompactGroup = false;

        if (proc.config?.notifications) {
            try {
                await notificationHandler.addConfig(proc.config.notifications);
                logger.debug(`${hostLogPrefix} added notifications configuration of ${id}`);
            } catch (e) {
                logger.error(`${hostLogPrefix} Could not add notifications config of ${id}: ${e.message}`);
            }
        }

        switch (mode) {
            case 'once':
            case 'daemon':
                await this.#startDaemon({
                    id,
                    instance,
                    name,
                    instanceNo,
                    mode,
                    wakeUp,
                    args,
                    execArgv,
                    adapterDir,
                    adapterMainFile: adapterMainFile!,
                    exitHandler: createInstanceExitHandler(this.#options, { id, instance, mode, wakeUp }),
                });
                break;

            case 'schedule':
                instances.scheduler.scheduleInstance({
                    id,
                    instance,
                    proc,
                    adapterMainFile: adapterMainFile!,
                    adapterDir,
                    args,
                    execArgv,
                    wakeUp,
                });
                break;

            case 'extension':
                break;

            default:
                logger.error(`${hostLogPrefix} ${instance._id} has the invalid mode "${mode}"`);
        }
    }

    /**
     * Check how much memory is left and log a warning or error if it is critical
     */
    async #checkAvailableMemory(): Promise<void> {
        const { config, logger, hostLogPrefix, hostname, notificationHandler } = this.#options;

        let availableMemMB;

        if (fs.existsSync('/proc/meminfo')) {
            // on linux we read mem available
            try {
                const text = fs.readFileSync('/proc/meminfo', 'utf8');
                const m = text && text.match(/MemAvailable:\s*(\d+)/);
                if (m && m[1]) {
                    availableMemMB = Math.round(parseInt(m[1], 10) * 0.001024); // convert to MB
                }
            } catch (err) {
                logger.warn(`${hostLogPrefix} Cannot read /proc/meminfo: ${err}`);
            }
        } else {
            // else just use freemem
            availableMemMB = Math.round(os.freemem() / 1048576); // convert to MB
        }

        // default: if less than 100 MB log warning, less than 50 MB log error, but check config first
        if (
            availableMemMB === undefined ||
            availableMemMB >= (typeof config.system.memLimitWarn === 'number' ? config.system.memLimitWarn : 100)
        ) {
            return;
        }

        if (availableMemMB < (typeof config.system.memLimitError === 'number' ? config.system.memLimitError : 50)) {
            logger.error(
                `${hostLogPrefix} Your system has only ${availableMemMB} MB RAM left available and an additional adapter process is started. Please check your system, settings and active instances to prevent swapping and Out-Of-Memory situations!`,
            );
            logger.error(`${hostLogPrefix} In future versions, the adapter might not be started!`);
        } else {
            logger.warn(
                `${hostLogPrefix} Your system has only ${availableMemMB} MB RAM left available and an additional adapter process is started. Please check your system, settings and active instances to prevent swapping and Out-Of-Memory situations!`,
            );
        }

        // add it to notifications for popup
        try {
            await notificationHandler.addMessage({
                scope: 'system',
                category: 'memIssues',
                message: `Your system has only ${availableMemMB} MB RAM left available and an additional adapter process is started. Please check your system, settings and active instances to prevent swapping and Out-Of-Memory situations!`,
                instance: `system.host.${hostname}`,
            });
        } catch (e) {
            logger.warn(`${hostLogPrefix} Could not add OOM notification: ${e.message}`);
        }
    }

    /**
     * Start an instance of mode `daemon` or `once`
     *
     * @param ctx Everything which is needed to start the process of the instance
     */
    async #startDaemon(ctx: DaemonLaunchContext): Promise<void> {
        const { id, instance, name, instanceNo, wakeUp } = ctx;
        const { states, config, logger, hostLogPrefix, hostObjectPrefix, instances, isCompactGroupController } =
            this.#options;
        const proc = instances.procs[id];

        if (proc?.process) {
            if (!wakeUp && proc) {
                logger.warn(
                    `${hostLogPrefix} instance ${instance._id} ${
                        proc.stopping ? 'still' : 'already'
                    } running with pid ${proc.process.pid}`,
                );
            }
            if (proc.stopping) {
                delete proc.stopping;
            }
            return;
        }

        if (!proc) {
            return;
        }

        instances.allInstancesStopped = false;
        if (proc.stopping) {
            delete proc.stopping;
        }

        await instances.usedResources.markStarting(id, instance);
        // before this start writes sigKill, which still names the host of the previous copy
        await clearAliveOfDeadHost(this.#options, id);

        logger.debug(
            `${hostLogPrefix} startInstance ${name}.${instanceNo} loglevel=${instance.common.loglevel || 'info'}, compact=${
                instance.common.compact && instance.common.runAsCompactMode
                    ? `true (${instance.common.compactGroup})`
                    : 'false'
            }`,
        );

        const standbyProcess = this.#options.standby?.take(id);
        if (standbyProcess) {
            // It was already running while this host was the slave of a redundant pair, `sigKill` would stop it
            proc.process = standbyProcess;
            proc.startedInCompactMode = false;
            proc.startedAsCompactGroup = false;
            standbyProcess.send({ type: REDUNDANCY_HOST_READY_MESSAGE }, () => {
                // it has just ended and will be started again
            });
        } else if (
            // If system has compact mode enabled and adapter supports it and instance has it enabled
            config.system.compact &&
            instance.common.compact &&
            instance.common.runAsCompactMode
        ) {
            // compact group = 0 is executed by main js.controller, all others as own processes
            if (
                (!isCompactGroupController && instance.common.compactGroup === 0) ||
                (isCompactGroupController && instance.common.compactGroup !== 0)
            ) {
                await this.#startInCompactMode(ctx);
            } else {
                instances.compactGroups.startInstanceInGroup(id, instance, proc);
            }
        } else {
            try {
                // set to 0 to stop any pot. already running instances, especially broken compactModes
                await states.setState(`${id}.sigKill`, {
                    val: 0,
                    ack: false,
                    from: hostObjectPrefix,
                });
            } catch {
                // ignore
            }
        }

        this.#handleAdapterProcessStart(ctx);

        if (!instances.procs[id]?.process) {
            // the launch did not produce a process, so nothing will ever unblock the entries again
            await instances.usedResources.markNotStarted(id);
        }
    }

    /**
     * Start the adapter inside the process of this controller
     *
     * @param ctx Everything which is needed to start the instance
     */
    async #startInCompactMode(ctx: DaemonLaunchContext): Promise<void> {
        const { id, instance, name, adapterMainFile, exitHandler } = ctx;
        const { states, logger, hostLogPrefix, hostObjectPrefix, instances } = this.#options;

        try {
            // set to 0 to stop any pot. already running instances, especially broken compactModes
            await states.setState(`${id}.sigKill`, { val: 0, ack: false, from: hostObjectPrefix });
        } catch {
            // ignore
        }

        const proc = instances.procs[id];
        const _instance = instance?._id && instance.common ? instance._id.split('.').pop() || 0 : 0;
        const logLevel = instance?._id && instance.common ? instance.common.loglevel || 'info' : 'info';

        if (adapterMainFile) {
            try {
                // @ts-expect-error commonjs module TODO: validate
                decache(adapterMainFile);

                // Prior to requiring the main file, make sure that the require hook of tsx was loaded
                // if this is a TypeScript adapter, as `getDefaultNodeArgs` does for an own process
                if (adapterMainFile.endsWith('.ts')) {
                    require(tools.TS_REQUIRE_HOOK);
                }

                const module = (await isAdapterEsmModule(name))
                    ? (await import(`${adapterMainFile}?update=${Date.now()}`)).default
                    : require(adapterMainFile);

                proc.process = {
                    // @ts-expect-error TODO type compact processes too
                    logic: module({
                        logLevel,
                        compactInstance: _instance,
                        compact: true,
                    }),
                };

                // @ts-expect-error todo add types for compact adapter procs
                proc.process.logic.on('exit', exitHandler);

                proc.startedInCompactMode = true;
            } catch (e) {
                logger.error(
                    `${hostLogPrefix} Cannot start ${name}.${_instance} in compact mode. Fallback to normal start: ${e.message}`,
                );
                logger.error(e.stackTrace);
                if (proc.process) {
                    delete proc.process;
                }

                // if started, let it end itself
                await states.setState(`${id}.sigKill`, {
                    val: -1,
                    ack: false,
                    from: hostObjectPrefix,
                });
            }
        } else {
            logger.warn(`${hostLogPrefix} Cannot start ${name}.${_instance} in compact mode: Filename invalid`);
        }

        if (proc.process && !proc.process.kill) {
            proc.process.kill = () => {
                states
                    .setState(`${id}.sigKill`, {
                        val: -1,
                        ack: false,
                        from: hostObjectPrefix,
                    })
                    .catch(e => logger.error(`${hostLogPrefix} Cannot set ${id}.sigKill: ${e.message}`));

                return true;
            };
        }
    }

    /**
     * Some parts of the adapter start logic are async, so "the finalization" is put into this method
     *
     * @param ctx Everything which is needed to start the instance
     */
    #handleAdapterProcessStart(ctx: DaemonLaunchContext): void {
        const {
            id,
            instance,
            name,
            instanceNo,
            mode,
            wakeUp,
            args,
            execArgv,
            adapterDir,
            adapterMainFile,
            exitHandler,
        } = ctx;
        const { config, states, logger, hostLogPrefix, hostObjectPrefix, instances } = this.#options;

        const proc: Process = instances.procs[id];

        if (!proc) {
            return;
        }

        if (!proc.process) {
            // We were not able or should not start as compact mode
            try {
                if (proc.pythonInterpreter) {
                    proc.process = spawnPythonAdapter({
                        adapterName: name,
                        adapterDir,
                        main: proc.pythonMain,
                        interpreter: proc.pythonInterpreter,
                        args,
                        env: buildPythonEnv(config, instanceNo, instance.common.loglevel),
                    });
                } else {
                    proc.process = cp.fork(adapterMainFile, args, {
                        execArgv: [...tools.getDefaultNodeArgs(adapterMainFile), ...execArgv],
                        stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
                        windowsHide: true,
                        cwd: adapterDir,
                    });
                    this.#options.instanceLink?.attach(id, proc.process);
                }
            } catch (err) {
                logger.error(`${hostLogPrefix} instance ${instance._id} could not be started: ${err}`);
            }
        }

        // Both streams in one place. The error handler further down does Node.js rebuild detection on
        // stderr, which cannot match a Python process; letting it attach as well would log everything
        // twice and split the handling in two.
        if (proc.pythonInterpreter && proc.process) {
            forwardPythonAdapterOutput({ logger, hostLogPrefix }, proc.process, id);
        }

        if (!proc.startedInCompactMode && !proc.startedAsCompactGroup && proc.process) {
            states
                .setState(`${id}.sigKill`, {
                    val: proc.process.pid,
                    ack: true,
                    from: hostObjectPrefix,
                })
                .catch(e => logger.error(`${hostLogPrefix} Cannot set ${id}.sigKill: ${e.message}`));
        }

        // catch error output -- Node only, see above
        if (
            !proc.pythonInterpreter &&
            !proc.startedInCompactMode &&
            !proc.startedAsCompactGroup &&
            proc.process?.stderr
        ) {
            proc.process.stderr.on('data', data => {
                const proc = instances.procs[id];

                if (!data || !proc || !tools.isObject(proc)) {
                    return;
                }
                const text = data.toString();

                // show for debug
                console.error(text);
                if (
                    text.includes('NODE_MODULE_VERSION') ||
                    text.includes('npm rebuild') ||
                    text.includes("Error: The module '") ||
                    text.includes('Could not locate the bindings file.') ||
                    text.includes('Cannot find module')
                ) {
                    // only try this at second rebuild
                    if (proc.rebuildCounter === 1) {
                        proc.rebuildArgs = determineRebuildArgsFromLog({
                            text,
                            logger,
                            logPrefix: hostLogPrefix,
                        });
                    }
                    proc.needsRebuild = true;
                }
                proc.errors = proc.errors || [];
                const now = Date.now();
                proc.errors.push({ ts: now, text: text });
                // limit output to 300 messages
                if (proc.errors.length > MAX_STORED_ERRORS) {
                    proc.errors.splice(proc.errors.length - MAX_STORED_ERRORS);
                }
                cleanErrors({ procObj: proc, now, logger, logPrefix: hostLogPrefix });
            });
        }

        instances.storePids();

        if (!proc.startedInCompactMode && !proc.startedAsCompactGroup && proc.process) {
            handleProcessEnd(this.#options, id, proc.process, exitHandler);
        }

        if (
            !wakeUp &&
            proc?.process &&
            proc.config.common?.enabled &&
            (proc.config.common.mode !== 'extension' || !proc.config.native.webInstance) &&
            mode !== 'once'
        ) {
            if (proc.startedInCompactMode) {
                logger.info(`${hostLogPrefix} instance ${instance._id} started in COMPACT mode`);
            } else if (proc.startedAsCompactGroup) {
                logger.info(
                    `${hostLogPrefix} instance ${instance._id} is handled by compact group controller pid ${proc.process.pid}`,
                );
            } else {
                const isNpm = isInstalledFromNpm({
                    installedFrom: instance.common.installedFrom,
                    adapterName: instance.common.name,
                });

                logger.info(
                    `${hostLogPrefix} instance ${instance._id} in version "${instance.common.version}"${!isNpm ? ` (non-npm: ${instance.common.installedFrom})` : ''} started with pid ${proc.process.pid}`,
                );
            }
        }
    }
}
