import fs from 'fs-extra';
import deepClone from 'deep-clone';
import { setTimeout as wait } from 'node:timers/promises';
import { getInstancesOrderedByStartPrio, tools } from '@iobroker/js-controller-common';
import { HIGHEST_UNICODE_SYMBOL, SYSTEM_ADAPTER_PREFIX } from '@iobroker/js-controller-common-db/constants';
import { InstallQueue } from '@/lib/controller/instances/installQueue.js';
import { InstanceStarter } from '@/lib/controller/instances/instanceStarter.js';
import { countCrash, MAX_CRASHES } from '@/lib/controller/instances/instanceExitHandler.js';
import { CompactGroupManager } from '@/lib/controller/instances/compactGroupManager.js';
import { ScheduleRunner } from '@/lib/controller/instances/scheduleRunner.js';
import { UsedResourcesManager } from '@/lib/controller/instances/usedResourcesManager.js';
import { WebExtensionProvider } from '@/lib/controller/instances/webExtensionProvider.js';
import { isPythonAdapter } from '@/lib/pythonRuntime.js';
import { isAllowedOnThisHost } from '@/lib/redundancy/instanceMode.js';
import type { NotificationHandler } from '@iobroker/js-controller-common';
import type { Client as ObjectsClient } from '@iobroker/db-objects-redis';
import type { Client as StatesClient } from '@iobroker/db-states-redis';
import type { BlocklistManager } from '@/lib/blocklistManager.js';
import type { MessageBus } from '@/lib/controller/messages/messageBus.js';
import type { ControllerState } from '@/lib/controller/state.js';
import type { InstanceLink } from '@/lib/redundancy/replication/instanceLink.js';
import type { StandbyInstances } from '@/lib/redundancy/standbyInstances.js';
import type { Statistics } from '@/lib/controller/statistics.js';
import type {
    CompactProcess,
    ControllerLogger,
    Process,
    ScheduledInstanceEntry,
    StopTimeoutObject,
    UploadTask,
} from '@/lib/controller/types.js';
import type { IoPackageFile } from '@iobroker/plugin-base';

/** Pause between the start of two instances */
const DEFAULT_INSTANCE_START_INTERVAL = 2_000;
/** The same in a redundant pair, where the devices are waiting */
const DEFAULT_TAKEOVER_START_INTERVAL = 500;
/** How often we check if all instances have been stopped */
const WAIT_FOR_INSTANCES_INTERVAL = 200;

/** Everything the instance manager and the managers it creates need to do their work */
export interface InstanceManagerOptions {
    /** The connected objects database client */
    objects: ObjectsClient;
    /** The connected states database client */
    states: StatesClient;
    /** The configuration of this host (iobroker.json) */
    config: ioBroker.IoBrokerJson;
    /** The logger of this controller */
    logger: ControllerLogger;
    /** Prefix of all log messages of this controller */
    hostLogPrefix: string;
    /** The id of the host object of this controller */
    hostObjectPrefix: ioBroker.ObjectIDs.Host;
    /** Name of this host */
    hostname: string;
    /** The raw content of the io-package.json of the js-controller */
    ioPackage: IoPackageFile;
    /** If this controller runs as a daemon in the background */
    isDaemon: boolean;
    /** If this controller is a compact group controller */
    isCompactGroupController: boolean;
    /** The compact group this controller is responsible for */
    compactGroup: number | null;
    /** Handles the notifications of this host */
    notificationHandler: NotificationHandler;
    /** Checks adapters against the block list */
    blocklistManager: BlocklistManager;
    /** Sends messages to the instances, e.g. to ask them to stop themselves */
    messages: MessageBus;
    /** The counters of the received and written states */
    statistics: Statistics;
    /** Lifecycle state of the controller */
    state: ControllerState;
    /** Run fire-and-forget database writes in parallel and log any that reject */
    logWriteErrors: (writes: Promise<unknown>[], errorText: string) => void;
    /** Uploads an adapter whose files are missing in the database */
    uploadAdapter: (task: UploadTask) => Promise<void>;
    /** Requests the rebuild of the native modules of an adapter */
    requestRebuild: (msg: ioBroker.SendableMessage) => void;
    /** Instances that are already running, as this host was the slave of a redundant pair until now */
    standby?: Pick<StandbyInstances, 'has' | 'take' | 'discard'>;
    /** Connects the instances with the same ones on the other host of a redundant pair */
    instanceLink?: Pick<InstanceLink, 'attach'>;
}

/**
 * Knows all instances which are handled by this host and takes care of starting and stopping them
 */
export class InstanceManager {
    readonly #options: InstanceManagerOptions;
    /** All instances which are handled by this controller */
    readonly procs: Record<string, Process> = {};
    /** All compact group controllers of this host */
    readonly compactProcs: Record<string, CompactProcess> = {};
    /** All instances which are currently being stopped */
    readonly stopTimeouts: Record<string, StopTimeoutObject> = {};
    /** All states which wake up an instance, mapped to the instances which are woken up */
    readonly subscribe: Record<string, ioBroker.ObjectIDs.Instance[]> = {};
    /** All instances of type `schedule` which are waiting to be started */
    readonly scheduledInstances: Record<string, ScheduledInstanceEntry> = {};
    /** If all instances of this host are stopped */
    allInstancesStopped = true;

    /** Installs and rebuilds adapters */
    readonly installQueue: InstallQueue;
    /** Starts the processes of the instances */
    readonly #starter: InstanceStarter;
    /** Manages the compact group controllers */
    readonly compactGroups: CompactGroupManager;
    /** Starts the instances of type `schedule` */
    readonly scheduler: ScheduleRunner;
    /** Keeps the registry of the resources the instances of this host occupy */
    readonly usedResources: UsedResourcesManager;
    /** Installs the code of web extensions of other hosts which the web servers of this host load */
    readonly webExtensions: WebExtensionProvider;

    /** Timer which delays the writing of the pids file */
    #storeTimer: NodeJS.Timeout | null = null;
    /** Instances stopped because they moved to another host, their offline states are not ours to write */
    readonly #stoppedAsMovedAway = new Set<string>();
    /** Stops in progress, so a second stop of the same instance waits for the first */
    readonly #runningStops = new Map<string, Promise<void>>();

    /**
     * @param options Everything the instance manager needs to do its work
     */
    constructor(options: InstanceManagerOptions) {
        this.#options = options;

        // the managers below work on the same instances, so they get this manager handed in
        const forChildren = { ...options, instances: this };

        this.installQueue = new InstallQueue(forChildren);
        this.#starter = new InstanceStarter(forChildren);
        this.compactGroups = new CompactGroupManager(forChildren);
        this.usedResources = new UsedResourcesManager(forChildren);
        this.scheduler = new ScheduleRunner(forChildren);
        this.webExtensions = new WebExtensionProvider(forChildren);
    }

    /**
     * Start given instance
     *
     * @param id - id of instance, like 'system.adapter.hm-rpc.0'
     * @param wakeUp Whether the instance is being started because of a wake-up (scheduled or message) event
     */
    async startInstance(id: ioBroker.ObjectIDs.Instance, wakeUp = false): Promise<void> {
        return this.#starter.startInstance(id, wakeUp);
    }

    /**
     * Start an instance after a delay, as its `restartTimer`, so that stopping, disabling or deleting it meanwhile
     * cancels the start. A start that throws must not reach the exception handler of the controller, which would stop
     * every instance of this host: it counts as a crash and is tried again until that is a restart loop.
     *
     * @param id id of the instance, like 'system.adapter.hm-rpc.0'
     * @param delay ms until the start
     */
    scheduleStart(id: ioBroker.ObjectIDs.Instance, delay: number): void {
        const proc = this.procs[id];
        if (!proc) {
            return;
        }

        if (proc.restartTimer) {
            clearTimeout(proc.restartTimer);
        }
        proc.restartTimer = setTimeout(() => {
            // disabled meanwhile, or deleted (then `procs` has another or no entry)
            if (this.procs[id] !== proc || !proc.config.common.enabled) {
                return;
            }
            this.startInstance(id).catch(e => this.#retryFailedStart(id, proc, e));
        }, delay);
    }

    /**
     * Try a start that failed again in 30 s, unless the instance has failed too often in a row
     *
     * @param id id of the instance
     * @param proc the process entry of the instance
     * @param error why the start failed
     */
    #retryFailedStart(id: ioBroker.ObjectIDs.Instance, proc: Process, error: Error): void {
        const { logger, hostLogPrefix, notificationHandler } = this.#options;

        logger.error(`${hostLogPrefix} Cannot start instance ${id}: ${error.message}`);

        if (countCrash(this.#options, id, proc) < MAX_CRASHES) {
            logger.info(`${hostLogPrefix} Try to start ${id} again in 30 seconds`);
            this.scheduleStart(id, 30_000);
            return;
        }

        logger.warn(`${hostLogPrefix} Do not restart adapter ${id} because restart loop detected`);
        notificationHandler
            .addMessage({ scope: 'system', category: 'restartLoop', message: 'Restart loop detected', instance: id })
            .catch(e => logger.error(`${hostLogPrefix} Cannot add notification for ${id}: ${e.message}`));
        proc.crashCount = 0;
        if (proc.crashResetTimer) {
            clearTimeout(proc.crashResetTimer);
            delete proc.crashResetTimer;
        }
    }

    /**
     * Collect all instances on this host and start them
     */
    async getInstances(): Promise<void> {
        const { objects, logger, hostLogPrefix, hostname, isCompactGroupController } = this.#options;

        const instances = await getInstancesOrderedByStartPrio(objects, logger, hostLogPrefix);

        if (instances.length === 0) {
            logger.info(`${hostLogPrefix} no instances found`);
        } else {
            if (!isCompactGroupController) {
                logger.info(`${hostLogPrefix} ${instances.length} instance${instances.length === 1 ? '' : 's'} found`);
            }
            let count = 0;

            // first mark all instances as disabled to detect disabled once
            for (const proc of Object.values(this.procs)) {
                if (proc.config?.common?.enabled) {
                    proc.config.common.enabled = false;
                }
            }

            for (const instance of instances) {
                // register all common fields that may not be deleted, like "mobile" or "history"
                if (instance.common.preserveSettings) {
                    objects.addPreserveSettings(instance.common.preserveSettings);
                }

                // @ts-expect-error is mode web valid, it is not in schema
                if (instance.common.mode === 'web' || instance.common.mode === 'none') {
                    await this.#reassignFromIp(instance);

                    if (tools.isInstanceAssignedToHost(instance, hostname)) {
                        const name = instance._id.split('.')[2];
                        const adapterDir = tools.getAdapterDir(name);
                        if (!fs.existsSync(adapterDir!)) {
                            // @ts-expect-error check if we already need to add the config here
                            this.procs[instance._id] = { downloadRetry: 0, config: { common: { enabled: false } } };
                            this.installQueue.push({
                                id: instance._id,
                                disabled: true,
                                version: instance.common.installedVersion || instance.common.version,
                                installedFrom: instance.common.installedFrom,
                            });
                        }
                    }
                    continue;
                }

                logger.debug(`${hostLogPrefix} check instance "${instance._id}" for host "${instance.common.host}"`);

                if (
                    (await this.checkAndAddInstance(instance)) &&
                    instance.common.enabled &&
                    (instance.common.mode !== 'extension' || !instance.native.webInstance)
                ) {
                    count++;
                }
            }

            if (count > 0) {
                logger.info(`${hostLogPrefix} starting ${count} instance${count > 1 ? 's' : ''}`);
            } else {
                logger.warn(`${hostLogPrefix} does not start any instances on this host`);
            }
        }

        this.initInstances();

        // after the instances of this host, so their own installations are queued first
        try {
            await this.webExtensions.setInstances(instances);
        } catch (e) {
            logger.error(`${hostLogPrefix} Cannot check the web extensions of other hosts: ${e.message}`);
        }
    }

    /**
     * Checks if an instance is relevant for this host to be considered or not
     *
     * @param instance Object of the instance
     * @returns true if instance needs to be handled by this host else false
     */
    #instanceRelevantForThisController(instance: ioBroker.InstanceObject): boolean {
        const { config, compactGroup, isCompactGroupController, logger, hostLogPrefix } = this.#options;

        // Compact mode loads an adapter into an existing Node.js process, which a Python adapter can
        // never be part of. Cleared here, where instances are first considered, rather than at start
        // time: everything below and in checkAndAddInstance reads the flag to decide compact group
        // membership, so a mistakenly published adapter would already have been claimed by a group
        // before the start path ever ran.
        if (instance.common.compact && isPythonAdapter(instance.common)) {
            instance.common.compact = false;
            logger.warn(
                `${hostLogPrefix} Adapter ${instance.common.name} is marked "compact" but runs on Python, ignoring compact mode`,
            );
        }

        // Normalize Compact group configuration
        if (config.system.compact && instance.common.compact) {
            if (instance.common.runAsCompactMode === undefined) {
                instance.common.runAsCompactMode = false;
            } // TODO repo logic!! -> someone can further specify this comment?
            if (instance.common.compactGroup === undefined) {
                instance.common.compactGroup = 1;
            } // run in controller by default
        }

        if (isCompactGroupController) {
            if (!config.system.compact || !instance.common.compact || !instance.common.runAsCompactMode) {
                return false;
            }
            if (instance.common.runAsCompactMode && instance.common.compactGroup !== compactGroup) {
                return false;
            }
        }
        return true;
    }

    /**
     * Legacy: instances were assigned to a host by IP address, convert an own IP to the hostname
     *
     * @param instance instance object, it is updated in place
     */
    async #reassignFromIp(instance: ioBroker.InstanceObject): Promise<void> {
        const { logger, hostLogPrefix, hostname } = this.#options;

        if (!instance.common.host || !tools.findIPs().includes(instance.common.host)) {
            return;
        }

        const ip = instance.common.host;
        instance.common.host = hostname;

        try {
            await this.#options.objects.setObject(instance._id, instance);
            logger.info(`${hostLogPrefix} Reassign instance ${instance._id} from IP ${ip} to host ${hostname}`);
        } catch (e) {
            logger.error(`${hostLogPrefix} Cannot update hostname for ${instance._id}: ${e.message}`);
        }
    }

    /**
     * Check if an instance is handled by this host process and initialize internal data structures.
     * An instance assigned to one of the IP addresses of this host is reassigned to the hostname first.
     *
     * @param instance instance object
     * @returns true if instance needs to be handled by this host (true) or not
     */
    async checkAndAddInstance(instance: ioBroker.InstanceObject): Promise<boolean> {
        const { config, logger, hostLogPrefix, hostname, isCompactGroupController } = this.#options;

        await this.#reassignFromIp(instance);

        if (!this.#isAssignedHere(instance.common)) {
            return false;
        }
        // @ts-expect-error todo who does this? legacy or still needed?
        if (instance.deleted) {
            return false;
        }

        // update host name to current host if host name is empty
        if (!instance.common.host) {
            instance.common.host = hostname;

            try {
                await this.#options.objects.setObject(instance._id, instance);
                logger.info(`${hostLogPrefix} Set hostname ${hostname} for ${instance._id}`);
            } catch (e) {
                logger.error(`${hostLogPrefix} Cannot update hostname for ${instance._id}: ${e.message}`);
            }
        }

        if (!this.#instanceRelevantForThisController(instance)) {
            return false;
        }

        if (config.system.compact && instance.common.compact) {
            if (instance.common.runAsCompactMode) {
                // @ts-expect-error we need types if this can exist
                this.compactProcs[instance.common.compactGroup] = this.compactProcs[instance.common.compactGroup] || {
                    instances: [],
                };
            }
        }

        if (isCompactGroupController) {
            logger.debug(`${hostLogPrefix} instance ${instance._id} is managed by this controller`);
        }
        this.procs[instance._id] = this.procs[instance._id] || {};
        if (!this.procs[instance._id].config) {
            this.procs[instance._id].config = deepClone(instance);
        }
        return true;
    }

    /**
     * Start all enabled instances of this host, the admin instances first
     */
    initInstances(): void {
        const { config, logger, hostLogPrefix, standby } = this.#options;

        /** Pause after every start, 4 seconds by default */
        const pause = standby
            ? (config.redundancy?.instanceStartInterval ?? DEFAULT_TAKEOVER_START_INTERVAL)
            : 2 * (config.system?.instanceStartInterval || DEFAULT_INSTANCE_START_INTERVAL);
        let delay = 0;

        // Start first admin
        for (const [id, proc] of Object.entries(this.procs)) {
            if (
                proc.config.common.enabled &&
                (proc.config.common.mode !== 'extension' || !proc.config.native.webInstance)
            ) {
                if (id.startsWith(`${SYSTEM_ADAPTER_PREFIX}admin`)) {
                    // do not process if still running. It will be started when old one will be finished
                    if (proc.process) {
                        logger.info(`${hostLogPrefix} instance "${id}" was not started, because running.`);
                        continue;
                    }
                    if (!this.installQueue.find(id)) {
                        if (proc.restartTimer) {
                            clearTimeout(proc.restartTimer);
                        }
                        this.scheduleStart(id as ioBroker.ObjectIDs.Instance, delay);
                        delay += pause;
                    }
                }
            } else if (this.procs[id].process) {
                // stop instance if disabled
                this.stopInstance(id, false).catch(e =>
                    logger.error(`${hostLogPrefix} Cannot stop instance ${id}: ${e.message}`),
                );
            }
        }

        for (const [id, proc] of Object.entries(this.procs)) {
            if (
                proc.config.common.enabled &&
                (proc.config.common.mode !== 'extension' || !proc.config.native.webInstance)
            ) {
                if (!id.startsWith(`${SYSTEM_ADAPTER_PREFIX}admin`)) {
                    // Do not process if still running. It will be started when the old one is finished
                    if (proc.process) {
                        logger.info(`${hostLogPrefix} instance "${id}" was not started, because already running.`);
                        continue;
                    }

                    if (!this.installQueue.find(id)) {
                        if (proc.restartTimer) {
                            clearTimeout(proc.restartTimer);
                        }
                        // it is already running, only its process has to be taken over
                        const isRunning = !!standby?.has(id);
                        this.scheduleStart(id as ioBroker.ObjectIDs.Instance, isRunning ? 0 : delay);

                        if (!proc.config.common.onlyWWW && !isRunning) {
                            delay += pause;
                        }
                    }
                }
            } else {
                const name = id.split('.')[2];
                const adapterDir = tools.getAdapterDir(name);
                if (!fs.existsSync(adapterDir!)) {
                    proc.downloadRetry = proc.downloadRetry || 0;
                    this.installQueue.push({
                        // @ts-expect-error ts not knows that these are instance ids
                        id: id,
                        disabled: true,
                        version: proc.config.common.installedVersion || proc.config.common.version,
                        installedFrom: proc.config.common.installedFrom,
                    });
                }
            }
        }
    }

    /**
     * Store process IDS to make possible kill them all by restart
     */
    storePids(): void {
        const { logger, hostLogPrefix } = this.#options;

        if (this.#storeTimer) {
            return;
        }

        this.#storeTimer = setTimeout(() => {
            this.#storeTimer = null;
            const pids = [];
            for (const id of Object.keys(this.procs)) {
                const proc = this.procs[id];

                if (proc.process?.pid && !proc.startedAsCompactGroup) {
                    pids.push(proc.process.pid);
                }
            }
            for (const id of Object.keys(this.compactProcs)) {
                const compactProc = this.compactProcs[id];

                if (compactProc.process?.pid) {
                    pids.push(compactProc.process.pid);
                }
            }
            pids.push(process.pid);
            try {
                fs.writeFileSync(tools.getPidsFileName(), JSON.stringify(pids));
            } catch (err) {
                logger.error(
                    `${hostLogPrefix} could not store process id list in ${tools.getPidsFileName()}! Please check permissions and user ownership of this file. Was ioBroker started as a different user? Please also check left over processes when stopping ioBroker!\n${err}`,
                );
                logger.error(`${hostLogPrefix} Please consider running the installation fixer when on Linux.`);
            }
        }, 1_000);
    }

    /**
     * Stop the timer which writes the pids file
     */
    clearStoreTimer(): void {
        if (this.#storeTimer) {
            clearTimeout(this.#storeTimer);
        }
    }

    /**
     * Mark given adapter instance as offline on state level. For an instance that was deleted, its states without
     * object are deleted instead.
     *
     * @param id id of the instance
     */
    async setInstanceOfflineStates(id: ioBroker.ObjectIDs.Instance): Promise<void> {
        const { states, hostObjectPrefix, statistics } = this.#options;
        const adapterInstance = id.substring(SYSTEM_ADAPTER_PREFIX.length);

        try {
            if (await this.#isInstanceDeleted(id)) {
                await this.#deleteStatesOfDeletedInstance(id);
                return;
            }
            // these states now belong to the copy on the new host
            if (this.#stoppedAsMovedAway.delete(id)) {
                return;
            }

            statistics.countOutput(2);
            await states.setState(`${id}.alive`, { val: false, ack: true, from: hostObjectPrefix });
            await states.setState(`${id}.connected`, { val: false, ack: true, from: hostObjectPrefix });

            const connectionStateId = `${adapterInstance}.info.connection`;
            const state = await states.getState(connectionStateId);

            if (state?.val === true) {
                statistics.countOutput();
                await states.setState(connectionStateId, { val: false, ack: true, from: hostObjectPrefix });
            }
        } finally {
            // The instance is no longer running: keep its resource registrations but mark them as not actively
            // blocked. In a `finally`, because a status write that does not get through - a crash, an interrupted
            // database - must not leave the registry claiming that a stopped instance still holds its resources;
            // nothing would correct that afterwards. Persisting reports a failed write instead of rejecting, so
            // this cannot swallow the error of the block above either.
            await this.usedResources.markStopped(adapterInstance);
        }
    }

    /**
     * Whether the object of an instance is gone. It asks the database and not `procs`, because the object change
     * handler may have removed the entry already: it does not wait for the end of an instance it had to kill.
     *
     * Does not ask the database while the controller is stopping, because the databases may already be closing.
     *
     * @param id id of the instance
     * @returns false if this cannot be told, so that a database problem cannot look like a deleted instance, and
     * always false while the controller is stopping
     */
    async #isInstanceDeleted(id: ioBroker.ObjectIDs.Instance): Promise<boolean> {
        // the databases may already be closing, and the database client logs a failed call as error itself
        if (this.#options.state.isStopping) {
            return false;
        }

        try {
            return !(await this.#options.objects.objectExists(id));
        } catch {
            return false;
        }
    }

    /**
     * Whether an instance with the given host is handled by this host: assigned to it by hostname (see
     * `tools.isInstanceAssignedToHost`), or not assigned yet, which the controller claims on start. In a redundant pair
     * it can be bound to one of the hosts
     *
     * @param common `common` of the instance
     */
    #isAssignedHere(common: ioBroker.InstanceCommon): boolean {
        const { config, hostname } = this.#options;
        return (
            isAllowedOnThisHost(common, config) &&
            (!common.host || tools.isInstanceAssignedToHost({ common }, hostname))
        );
    }

    /**
     * Stop running instances which were moved, disabled or deleted while their object changes could not reach us,
     * e.g. during a reconnect
     *
     * @param reason why the check runs, for the log
     */
    async recheckInstances(reason: string): Promise<void> {
        const { objects, logger, hostLogPrefix } = this.#options;

        for (const [id, proc] of Object.entries(this.procs)) {
            // a pending restart would start an instance that was moved during the gap
            if ((!proc.process && !proc.schedule && !proc.restartTimer) || proc.stopping) {
                continue;
            }

            let obj: ioBroker.InstanceObject | null | undefined;
            try {
                obj = (await objects.getObject(id)) as ioBroker.InstanceObject | null | undefined;
            } catch (e) {
                logger.warn(`${hostLogPrefix} Cannot recheck ${id} after ${reason}: ${e.message}`);
                continue;
            }

            if (!obj || !obj.common.enabled || !this.#isAssignedHere(obj.common)) {
                logger.warn(`${hostLogPrefix} ${id} was moved, disabled or deleted during ${reason}, stopping it`);
                await this.handleObjectChange(id, obj ?? null);
            }
        }

        // the instances of other hosts may have changed during the gap too, e.g. an upgrade of a web extension
        await this.#refreshWebExtensions(reason);
    }

    /**
     * Read the instance objects of all hosts again for the web extensions of other hosts. The known objects are kept
     * if they cannot be read, so that a database problem cannot look like deleted instances.
     *
     * @param reason why the objects are read again, for the log
     */
    async #refreshWebExtensions(reason: string): Promise<void> {
        const { objects, logger, hostLogPrefix, isCompactGroupController } = this.#options;

        if (isCompactGroupController) {
            return;
        }

        try {
            const doc = await objects.getObjectViewAsync('system', 'instance', {
                startkey: SYSTEM_ADAPTER_PREFIX,
                endkey: `${SYSTEM_ADAPTER_PREFIX}${HIGHEST_UNICODE_SYMBOL}`,
            });
            await this.webExtensions.setInstances(doc.rows.map(row => row.value).filter(obj => obj?.common));
        } catch (e) {
            logger.warn(
                `${hostLogPrefix} Cannot check the web extensions of other hosts after ${reason}: ${e.message}`,
            );
        }
    }

    /**
     * Delete the states of a deleted instance which have no object. The CLI deletes the objects and states first, but
     * the instance writes its states until it ends (e.g. `info.connection` on unload), and this host writes `sigKill`
     * to stop it - all of them would remain without object. An instance with the same number may already exist again,
     * so only the states without object are deleted.
     *
     * @param id id of the deleted instance
     */
    async #deleteStatesOfDeletedInstance(id: ioBroker.ObjectIDs.Instance): Promise<void> {
        const { objects, states } = this.#options;
        const adapterInstance = id.substring(SYSTEM_ADAPTER_PREFIX.length);

        for (const pattern of [`${id}.*`, `${adapterInstance}.*`]) {
            for (const stateId of (await states.getKeys(pattern)) ?? []) {
                if (!(await objects.objectExists(stateId))) {
                    await states.delState(stateId);
                }
            }
        }
    }

    /**
     * Clean a single auto subscribe
     *
     * @param instance instance id without `system.adapter.` prefix
     * @param autoInstance instance id
     */
    async #cleanAutoSubscribe(instance: string, autoInstance: ioBroker.ObjectIDs.Instance): Promise<void> {
        const { states, logger, hostLogPrefix, statistics } = this.#options;
        if (this.#options.state.isStopping) {
            return;
        }

        statistics.countInput();
        const state = await states.getState(`${autoInstance}.subscribes`);

        if (!state || !state.val) {
            return;
        }

        let subs;
        try {
            subs = JSON.parse(state.val as string);
        } catch {
            logger.error(`${hostLogPrefix} Cannot parse subscribes: ${state.val}`);
            return;
        }

        let modified = false;
        // look for all subscribes from this instance
        for (const pattern of Object.keys(subs)) {
            for (const id of Object.keys(subs[pattern])) {
                if (id === instance) {
                    modified = true;
                    delete subs[pattern][id];
                }
            }

            // check if the array is now empty
            if (!Object.keys(subs[pattern]).length) {
                modified = true;
                delete subs[pattern];
            }
        }

        if (modified) {
            statistics.countOutput();
            await states.setState(`${autoInstance}.subscribes`, subs);
        }
    }

    /**
     * Clean all auto subscribes of the given instance
     *
     * Never rejects. Its callers are the lifecycle handlers of an instance, and everything they do after it -
     * counting the crash, arming the restart timer, storing the pids - has to happen even when the databases
     * hiccup. A subscription which stays behind is corrected the next time the subscribing instance writes its
     * list; a skipped restart would keep the adapter down until the next object change.
     *
     * Does nothing while the controller is stopping: all instances end anyway, and the databases may already be
     * closing.
     *
     * @param instanceID The full instance id (e.g. "system.adapter.admin.0")
     */
    async cleanAutoSubscribes(instanceID: ioBroker.ObjectIDs.Instance): Promise<void> {
        const { objects, logger, hostLogPrefix, state } = this.#options;
        if (state.isStopping) {
            return;
        }
        const instance = instanceID.substring(15); // get name.0

        let res;
        try {
            // read all instances
            res = await objects.getObjectViewAsync('system', 'instance', {
                startkey: SYSTEM_ADAPTER_PREFIX,
                endkey: `${SYSTEM_ADAPTER_PREFIX}${HIGHEST_UNICODE_SYMBOL}`,
            });
        } catch (e) {
            // the stop may have begun in the meantime and closed the databases
            logger[state.isStopping ? 'debug' : 'warn'](
                `${hostLogPrefix} Cannot read the instances to clean the subscribes of ${instanceID}: ${e.message}`,
            );
            return;
        }

        await Promise.all(
            res.rows
                // remove this instance from autoSubscribe
                .filter(row => row.value?.common.subscribable)
                .map(row =>
                    // one instance whose subscribes cannot be read or written must not stop the others either
                    this.#cleanAutoSubscribe(instance, row.id).catch(e =>
                        logger[state.isStopping ? 'debug' : 'warn'](
                            `${hostLogPrefix} Cannot clean the subscribes of ${row.id}: ${e.message}`,
                        ),
                    ),
                ),
        );
    }

    /**
     * Sends kill signal via sigKill state or a kill after timeouts or if forced
     *
     * A second call while a stop is running waits for it and ignores its own `force` and `movedAway`, so a forced
     * stop can come only after the running stop's `stopTimeout`.
     *
     * @param id instance id
     * @param force if forced we will kill the pid
     * @param options how to stop
     * @param options.movedAway the instance is now assigned to another host, so stop the own child only
     */
    async stopInstance(id: string, force: boolean, options: { movedAway?: boolean } = {}): Promise<void> {
        // a second call would replace the timer and resolver of the running one, which then never resolves
        const running = this.#runningStops.get(id);
        if (running) {
            return running;
        }
        const stop = this.#stopInstance(id, force, options).finally(() => this.#runningStops.delete(id));
        this.#runningStops.set(id, stop);
        return stop;
    }

    /**
     * Stop an instance, see stopInstance
     *
     * @param id instance id
     * @param force if forced we will kill the pid
     * @param options how to stop
     * @param options.movedAway the instance is now assigned to another host, so stop the own child only
     */
    async #stopInstance(id: string, force: boolean, options: { movedAway?: boolean }): Promise<void> {
        const { states, logger, hostLogPrefix, hostObjectPrefix, isCompactGroupController, state } = this.#options;
        const proc = this.procs[id];

        if (!proc) {
            logger.warn(`${hostLogPrefix} stopInstance unknown instance ${id}`);
            return;
        }

        logger.info(
            `${hostLogPrefix} stopInstance ${id} (force=${force}, process=${this.procs[id].process ? 'true' : 'false'})`,
        );

        const instance = proc.config;
        if (!instance?.common?.mode) {
            if (proc.process) {
                proc.stopping = true;
                if (!proc.startedAsCompactGroup) {
                    try {
                        proc.process.kill(); // call stop directly in adapter.js or call kill of a process
                    } catch (e) {
                        logger.error(`${hostLogPrefix} Cannot stop ${id}: ${JSON.stringify(e)}`);
                    }
                }
                delete proc.process;
            }

            if (proc.schedule) {
                proc.schedule.cancel();
                delete proc.schedule;
            }

            if (proc.subscribe) {
                // Remove this id from subscribed on this message
                if (this.subscribe[proc.subscribe] && this.subscribe[proc.subscribe].includes(id as any)) {
                    this.subscribe[proc.subscribe].splice(this.subscribe[proc.subscribe].indexOf(id as any), 1);

                    // If no one subscribed
                    if (!this.subscribe[proc.subscribe].length) {
                        // Delete item
                        delete this.subscribe[proc.subscribe];

                        // Unsubscribe
                        if (proc.subscribe.startsWith('messagebox.')) {
                            await states.unsubscribeMessage(proc.subscribe.substring('messagebox.'.length));
                        } else {
                            await states.unsubscribe(proc.subscribe);
                        }
                    }
                }
            }
            return;
        }

        const stopTimeout = this.stopTimeouts[id] || {};
        this.stopTimeouts[id] = stopTimeout;
        if (stopTimeout.timeout) {
            clearTimeout(stopTimeout.timeout);
            stopTimeout.timeout = null;
        }

        // sigKill, the stopInstance message and the offline states belong to the copy on the new host
        const movedAway = !!options.movedAway;
        if (movedAway) {
            this.#stoppedAsMovedAway.add(id);
        }

        switch (instance.common.mode) {
            case 'daemon':
                if (!proc.process) {
                    if (proc.config?.common.enabled && !proc.startedAsCompactGroup) {
                        !state.isStopping && logger.warn(`${hostLogPrefix} stopInstance ${instance._id} not running`);
                    }
                    return;
                }
                if (force && !proc.startedAsCompactGroup) {
                    logger.info(`${hostLogPrefix} stopInstance forced ${instance._id} killing pid ${proc.process.pid}`);
                    proc.stopping = true;
                    try {
                        proc.process.kill('SIGKILL'); // call stop directly in adapter.js or call kill of a process
                    } catch (e) {
                        logger.error(`${hostLogPrefix} Cannot stop ${id}: ${JSON.stringify(e)}`);
                    }
                    delete proc.process;
                } else if (
                    !movedAway &&
                    ((instance.common.messagebox && instance.common.supportStopInstance) ||
                        instance.common.supportedMessages?.stopInstance)
                ) {
                    /**
                     * Ask the instance to stop itself and kill it as soon as it has answered
                     */
                    const requestSelfStop = async (): Promise<void> => {
                        // Send to adapter signal "stopInstance" because on some systems SIGTERM does not work
                        const result = await this.#options.messages.sendToAndWait(instance._id, 'stopInstance', null);

                        const stopTimeout = this.stopTimeouts[id];
                        if (stopTimeout?.timeout) {
                            clearTimeout(stopTimeout.timeout);
                            stopTimeout.timeout = null;
                        }
                        logger.info(
                            `${hostLogPrefix} stopInstance self ${instance._id} killing pid ${
                                proc.process ? proc.process.pid : 'undefined'
                            }${result ? `: ${result}` : ''}`,
                        );
                        if (proc.process && !proc.startedAsCompactGroup) {
                            proc.stopping = true;
                            try {
                                proc.process.kill('SIGKILL'); // call stop directly in adapter.js or call kill of a process
                            } catch (e) {
                                logger.error(`${hostLogPrefix} Cannot stop ${id}: ${JSON.stringify(e)}`);
                            }
                            delete proc.process;
                        }

                        if (stopTimeout?.resolve) {
                            stopTimeout.resolve();
                            stopTimeout.resolve = null;
                        }
                    };

                    requestSelfStop().catch(e =>
                        logger.error(`${hostLogPrefix} Cannot request stop of ${id}: ${e.message}`),
                    );

                    const supportStopInstanceVal: boolean | number | undefined =
                        instance.common.supportStopInstance || instance.common.supportedMessages?.stopInstance;

                    const timeoutDuration = supportStopInstanceVal === true ? 1_000 : supportStopInstanceVal || 1_000;
                    return new Promise(resolve => {
                        // If no response from adapter, kill it in 1 second
                        stopTimeout.resolve = resolve;
                        stopTimeout.timeout = setTimeout(() => {
                            const stopTimeout = this.stopTimeouts[id];
                            const proc = this.procs[id];

                            if (stopTimeout) {
                                stopTimeout.timeout = null;
                            }
                            if (proc?.process && !proc.startedAsCompactGroup) {
                                logger.info(
                                    `${hostLogPrefix} stopInstance timeout ${timeoutDuration} ${instance._id} killing pid ${proc.process.pid}`,
                                );
                                proc.stopping = true;
                                try {
                                    proc.process.kill('SIGKILL'); // call stop directly in adapter.js or call kill of a process
                                } catch (e) {
                                    logger.error(`${hostLogPrefix} Cannot stop ${id}: ${JSON.stringify(e)}`);
                                }
                                delete proc.process;
                            } else if (!isCompactGroupController && proc?.process) {
                                // was compact mode in another group
                                delete proc.process; // we consider that the other group controller managed to stop it
                            }
                            if (stopTimeout?.resolve) {
                                stopTimeout.resolve();
                                stopTimeout.resolve = null;
                            }
                        }, timeoutDuration);
                    });
                } else if (!proc.startedAsCompactGroup) {
                    let err;
                    try {
                        if (movedAway) {
                            this.procs[id].process?.kill('SIGTERM');
                        } else {
                            // if started, let it end itself as first try
                            await states.setState(`${id}.sigKill`, { val: -1, ack: false, from: hostObjectPrefix });
                        }
                    } catch (e) {
                        err = e;
                    }
                    // send kill signal
                    logger.info(
                        `${hostLogPrefix} stopInstance ${instance._id} send ${movedAway ? 'SIGTERM, moved to another host' : 'kill signal'}`,
                    );
                    const proc = this.procs[id];
                    const stopTimeout = this.stopTimeouts[id];

                    if (!err) {
                        if (proc) {
                            proc.stopping = true;
                        }
                    }
                    const timeoutDuration = instance.common.stopTimeout || 1_000;

                    return new Promise(resolve => {
                        // If no response from adapter, kill it in 1 second
                        stopTimeout.resolve = resolve;
                        stopTimeout.timeout = setTimeout(() => {
                            const proc = this.procs[id];
                            const stopTimeout = this.stopTimeouts[id];

                            if (stopTimeout) {
                                stopTimeout.timeout = null;
                            }

                            if (proc?.process && !proc.startedAsCompactGroup) {
                                logger.info(
                                    `${hostLogPrefix} stopInstance timeout ${instance._id} killing pid ${proc.process.pid}`,
                                );
                                proc.stopping = true;
                                try {
                                    proc.process.kill('SIGKILL');
                                } catch (e) {
                                    logger.error(`${hostLogPrefix} Cannot stop ${id}: ${JSON.stringify(e)}`);
                                }
                                delete proc.process;
                            }
                            if (stopTimeout?.resolve) {
                                stopTimeout.resolve();
                                stopTimeout.resolve = null;
                            }
                        }, timeoutDuration);
                    });
                } else {
                    if (proc) {
                        delete proc.process;
                    }
                }

                break;

            case 'schedule':
                if (!proc.schedule) {
                    !state.isStopping && logger.debug(`${hostLogPrefix} stopInstance ${instance._id} not scheduled`);
                } else {
                    proc.schedule.cancel();
                    delete proc.schedule;
                    if (this.scheduledInstances[id]) {
                        delete this.scheduledInstances[id];
                    }
                    logger.info(`${hostLogPrefix} stopInstance canceled schedule ${instance._id}`);
                }
                break;

            default:
        }
    }

    /**
     * Stop all running instances
     *
     * @param forceStop Whether to force-stop the instances instead of waiting for a graceful shutdown
     * @param stopTimeout Maximum time to wait for the instances to stop
     * @returns true if the instances had to be terminated forcefully
     */
    async stopInstances(forceStop: boolean, stopTimeout: number): Promise<boolean> {
        const { logger, hostLogPrefix, isDaemon, state } = this.#options;
        let elapsed = 0;

        try {
            // sometimes a process receives SIGTERM twice, the timestamp of the first request is kept
            state.markStopping();
            this.webExtensions.stop();
            elapsed = Date.now() - state.isStopping!;
            logger.debug(
                `${hostLogPrefix} stop isStopping=${elapsed} isDaemon=${isDaemon} allInstancesStopped=${this.allInstancesStopped}`,
            );

            for (const id of Object.keys(this.procs)) {
                this.stopInstance(id, forceStop).catch(e =>
                    logger.error(`${hostLogPrefix} Cannot stop instance ${id}: ${e.message}`),
                );
            }

            if (forceStop || isDaemon) {
                // send instances SIGTERM, only needed if running in a background (isDaemon)
                // or slave lost connection to master
                for (const id of Object.keys(this.compactProcs)) {
                    const proc = this.compactProcs[id];

                    if (proc.process) {
                        proc.process.kill();
                    }
                }
                if (forceStop) {
                    this.allInstancesStopped = true;
                }
            }
        } catch (e) {
            logger.error(`${hostLogPrefix} ${e.message}`);
            return false;
        }

        if (elapsed >= stopTimeout) {
            return true;
        }

        // wait for the instances, but force the shutdown after the stop timeout
        const waitingSince = Date.now();
        while (!this.allInstancesStopped) {
            if (Date.now() - waitingSince >= stopTimeout) {
                return true;
            }
            await wait(WAIT_FOR_INSTANCES_INTERVAL);
        }

        return false;
    }

    /**
     * React on a change of an instance object, e.g. start, stop or move an instance
     *
     * @param _id The id of the changed object
     * @param _obj The changed object or null if it has been deleted
     */
    async handleObjectChange(_id: string, _obj: ioBroker.AnyObject | null | undefined): Promise<void> {
        const { logger, hostLogPrefix, compactGroup, isCompactGroupController, state } = this.#options;

        if (!state.started || !_id.match(/^system\.adapter\.[a-zA-Z0-9-_]+\.[0-9]+$/)) {
            return;
        }

        const { notificationHandler } = this.#options;

        const obj = _obj as ioBroker.InstanceObject | null;
        const id = _id as ioBroker.ObjectIDs.Instance;

        try {
            logger.debug(`${hostLogPrefix} object change ${id} (from: ${obj ? obj.from : null})`);

            // the configuration of an instance defines which resources it occupies, so keep the registry
            // in line with it - no matter whether the instance is known here, running, or was just deleted
            await this.usedResources.syncInstance(id, obj);

            // a web server of this host may load the web extension of an instance of another host
            this.webExtensions.handleObjectChange(id, obj);

            // known adapter
            const proc = this.procs[id];

            if (proc) {
                // if adapter deleted
                if (!obj) {
                    // deleted: also remove from an instance list of compactGroup
                    this.#removeFromCompactGroup(id, proc);

                    // instance removed -> remove all notifications
                    // (its used resources were already freed by usedResources.syncInstance above)
                    await notificationHandler.clearNotifications(null, null, id);
                    proc.config.common.enabled = false;
                    // @ts-expect-error check if we can handle it differently
                    proc.config.common.host = null;
                    // @ts-expect-error it is only used in checkAndAddInstance, find a way without modifying the InstanceObject
                    proc.config.deleted = true;
                    logger.info(`${hostLogPrefix} object deleted ${id}`);
                } else {
                    if (proc.config.common.enabled && !obj.common.enabled) {
                        logger.info(`${hostLogPrefix} "${id}" disabled`);
                    }
                    if (!proc.config.common.enabled && obj.common.enabled) {
                        logger.info(`${hostLogPrefix} "${id}" enabled`);
                        proc.downloadRetry = 0;
                    }

                    // Check if compactgroup or compact mode changed
                    if (
                        !isCompactGroupController &&
                        proc.config.common.compactGroup &&
                        (proc.config.common.compactGroup !== obj.common.compactGroup ||
                            proc.config.common.runAsCompactMode !== obj.common.runAsCompactMode) &&
                        this.compactProcs[proc.config.common.compactGroup]?.instances?.includes(id)
                    ) {
                        this.compactProcs[proc.config.common.compactGroup].instances.splice(
                            this.compactProcs[proc.config.common.compactGroup].instances.indexOf(id),
                            1,
                        );
                    }
                    proc.config = obj;
                }

                if (proc.process || proc.config.common.mode === 'schedule') {
                    proc.restartExpected = true;
                    await this.stopInstance(id, false, {
                        movedAway: !!obj && !this.#isAssignedHere(obj.common),
                    });
                    if (!this.procs[id]) {
                        return;
                    }
                    if (await this.checkAndAddInstance(proc.config)) {
                        if (
                            proc.config.common.enabled &&
                            (proc.config.common.mode !== 'extension' || !proc.config.native.webInstance)
                        ) {
                            if (proc.restartTimer) {
                                clearTimeout(proc.restartTimer);
                            }
                            const restartTimeout = 2_500;
                            this.scheduleStart(id, restartTimeout);
                        }
                    } else {
                        // moved: also remove from an instance list of compactGroup
                        this.#removeFromCompactGroup(id, proc);

                        if (proc.restartTimer) {
                            clearTimeout(proc.restartTimer);
                            delete proc.restartTimer;
                        }

                        // instance moved -> remove all notifications, new host has to take care
                        await notificationHandler.clearNotifications(null, null, id);

                        delete this.procs[id];
                    }
                } else if (this.installQueue.find(id)) {
                    // ignore object changes when still in the installation queue
                    logger.debug(
                        `${hostLogPrefix} ignore object change because the adapter is still in installation/rebuild queue`,
                    );
                } else {
                    if (proc.config && (await this.checkAndAddInstance(proc.config))) {
                        if (
                            proc.config.common.enabled &&
                            (proc.config.common.mode !== 'extension' || !proc.config.native.webInstance)
                        ) {
                            this.startInstance(id).catch(e =>
                                logger.error(`${hostLogPrefix} Cannot start instance ${id}: ${e.message}`),
                            );
                        }
                    } else {
                        // moved: also remove from an instance list of compactGroup
                        this.#removeFromCompactGroup(id, proc);

                        if (proc.restartTimer) {
                            clearTimeout(proc.restartTimer);
                            delete proc.restartTimer;
                        }

                        delete this.procs[id];
                    }
                }
            } else if (obj?.common) {
                // new adapter
                if (!(await this.checkAndAddInstance(obj))) {
                    return;
                }

                const proc = this.procs[id];
                if (
                    proc.config.common.enabled &&
                    (proc.config.common.mode !== 'extension' || !proc.config.native.webInstance)
                ) {
                    // We should give a slight delay to allow a potentially former existing process on another host to exit
                    const restartTimeout = (proc.config.common.stopTimeout || 500) + 2_500;
                    this.scheduleStart(id, restartTimeout);
                }
            }
        } catch (err) {
            if (
                !isCompactGroupController ||
                (obj?.common?.runAsCompactMode && obj.common.compactGroup === compactGroup)
            ) {
                logger.error(`${hostLogPrefix} cannot process: ${id}: ${err} / ${err.stack}`);
            }
        }
    }

    /**
     * Remove the given instance from the instance list of its compact group
     *
     * @param id The id of the instance
     * @param proc The process information of the instance
     */
    #removeFromCompactGroup(id: ioBroker.ObjectIDs.Instance, proc: Process): void {
        const { isCompactGroupController } = this.#options;

        if (
            !isCompactGroupController &&
            proc.config.common.compactGroup &&
            this.compactProcs[proc.config.common.compactGroup]?.instances?.includes(id)
        ) {
            this.compactProcs[proc.config.common.compactGroup].instances.splice(
                this.compactProcs[proc.config.common.compactGroup].instances.indexOf(id),
                1,
            );
        }
    }
}
