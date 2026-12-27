import net from 'node:net';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import type { ChangePosition } from '@iobroker/db-base';
import type { ObjectsInMemoryFileDB } from '@iobroker/db-objects-file';
import type { StatesInMemoryFileDB } from '@iobroker/db-states-file';
import { tools } from '@iobroker/js-controller-common';
import type { InternalLogger } from '@iobroker/js-controller-common-db/tools';
import {
    AGENT_SOCKET,
    REPORT_INTERVAL,
    STATUS_INTERVAL,
    receiveMessages,
    sendMessage,
    type AgentMessage,
    type PairStatus,
} from './agent/messages.js';
import type { RedundancyConfig } from './config.js';
import { AdapterPackages } from './adapterPackages.js';
import { NO_DATA_EPOCH, positionToString, type Channel, type PairPosition } from './position.js';
import { createChannels, type ReplicationChannel } from './replication/channels.js';
import type { SlaveInfo } from './replication/frames.js';
import { FolderReceiver, getInstanceFolders, listFolders, readFolderFile } from './replication/folders.js';
import { ReplicationClient } from './replication/replicationClient.js';
import { ReplicationServer } from './replication/replicationServer.js';
import { StandbyInstances, createInstanceSource } from './standbyInstances.js';

/** Pause before the next attempt to connect to the agent, in ms */
const RECONNECT_INTERVAL = 1_000;
/** Changes of the position are reported after this time, all changes of it together, in ms */
const REPORT_DELAY = 20;
/** The positions are stored this often, so a host that crashes knows approximately how old its data is, in ms */
const STORE_INTERVAL = 10_000;
/**
 * The agent has to report within this time. If it hangs, the other host takes over, and this one has to stop before, in
 * ms
 */
const AGENT_TIMEOUT = 1_500;
/** After a short hang the agent does not know for a moment who is the master. The instances go on that long, in ms */
const DECISION_TIME = 1_500;
/** The agent answers within this time, in ms */
const MOVE_TIMEOUT = 1_000;
/** The other host gets the last files of the instances within this time, in ms */
const FOLDERS_TIMEOUT = 5_000;
/** The other host gets the last changes within this time, else this one ends without it, in ms */
const HANDOVER_TIMEOUT = 12_000;

/** The databases of this host in this process */
export interface RedundantDatabases {
    /** Objects and files */
    objects: ObjectsInMemoryFileDB<any>;
    /** States */
    states: StatesInMemoryFileDB<any>;
}

/** Options of the {@link RedundancyManager} */
export interface RedundancyManagerOptions {
    /** Settings of the pair */
    config: RedundancyConfig;
    /** The content of iobroker.json */
    iobJson: ioBroker.IoBrokerJson;
    /** Logger */
    logger: InternalLogger;
    /** Close the logger, called if another one is used from then on */
    closeLogger?: () => void;
    /** Prefix of all log messages */
    logPrefix: string;
    /** Version of js-controller */
    version: string;
    /** Path of the socket of the agent */
    socketPath?: string;
}

/**
 * Keeps the databases of this host the same as the ones of the master, or gives them to the slave if this host is the
 * master itself. The agent decides about the role.
 *
 * As a slave this host only runs its databases, clients can read them but not change them. The controller starts as soon
 * as this host is the master. If it loses the role, the process has to be started again: nothing of the time as the
 * master may be left.
 */
export class RedundancyManager {
    readonly #options: RedundancyManagerOptions;
    #logger: InternalLogger;
    /** Logs into the current logger, for everything that is created here */
    readonly #forwardingLogger: InternalLogger;
    #databases!: RedundantDatabases;
    #channels!: Record<Channel, ReplicationChannel>;
    #server!: ReplicationServer;
    #client: ReplicationClient | null = null;
    #agent: net.Socket | null = null;
    #role: Extract<AgentMessage, { type: 'role' }> | null = null;
    #isClosed = false;
    readonly #timers: NodeJS.Timeout[] = [];
    #lastPosition = '';
    #reportTimer: NodeJS.Timeout | null = null;
    /** Messages of the agent are handled one after another */
    #queue: Promise<void> = Promise.resolve();
    #resolveMaster!: () => void;
    readonly #master = new Promise<void>(resolve => (this.#resolveMaster = resolve));
    #wasMaster = false;
    /** Last message of the agent */
    #agentAliveAt = 0;
    #lostTimer: NodeJS.Timeout | null = null;
    #standby!: StandbyInstances;
    #packages!: AdapterPackages;
    #folders!: FolderReceiver;
    #takeoverReason: string | null = null;
    #formerRole: string | null = null;

    /** Called once if this host is not the master anymore. The instances must stop at once */
    onLost: ((reason: string) => void) | null = null;
    /** Last report of the agent */
    status: PairStatus | null = null;

    /**
     * @param options the options
     */
    constructor(options: RedundancyManagerOptions) {
        this.#options = options;
        this.#logger = options.logger;
        const forward =
            (level: 'silly' | 'debug' | 'info' | 'warn' | 'error') =>
            (message: string): void =>
                this.#logger[level](message);
        this.#forwardingLogger = {
            silly: forward('silly'),
            debug: forward('debug'),
            info: forward('info'),
            warn: forward('warn'),
            error: forward('error'),
        };
    }

    /** The databases, they are open after `start` */
    get databases(): RedundantDatabases {
        return this.#databases;
    }

    /** The instances that were already running before this host has become the master */
    get standby(): StandbyInstances {
        return this.#standby;
    }

    /** What the slave says about itself, null if it is not connected */
    get slaveInfo(): SlaveInfo | null {
        return this.#server.slaveInfo;
    }

    /** Number of changes the slave does not have yet, null if it is not connected */
    get behind(): number | null {
        return this.#server.behind;
    }

    /** What does not work on this host while it is the slave, with the reasons per instance or adapter */
    get #problems(): Record<string, string> {
        return { ...this.#standby.errors, ...this.#packages.problems, ...this.#folders.problems };
    }

    /** Why this host has become the master, if it was the slave and the former master has failed */
    get takeoverReason(): string | null {
        return this.#takeoverReason;
    }

    /** Where the databases of this host stand */
    get position(): PairPosition {
        const { isCopy } = this.#options.config;
        const get = ({ log: { position } }: ReplicationChannel): ChangePosition =>
            isCopy && !position.epoch ? { ...position, epoch: NO_DATA_EPOCH } : position;
        const { objects, states, files } = this.#channels;
        return { objects: get(objects), states: get(states), files: get(files) };
    }

    /** Open the databases and take part in the pair */
    async start(): Promise<void> {
        const { config, logPrefix } = this.#options;
        const logger = this.#forwardingLogger;
        this.#databases = await this.#openDatabases();
        const { objects, states } = this.#databases;
        this.#channels = createChannels(objects, states);

        const source = createInstanceSource(objects, () => this.#channels.objects.log.position);
        const hostname = tools.getHostName();
        const dataDir = path.dirname(tools.getConfigFileName());
        this.#folders = new FolderReceiver(dataDir);
        this.#server = new ReplicationServer({
            channels: this.#channels,
            folders: {
                list: () => listFolders(dataDir, getInstanceFolders(source.getInstances(), hostname)),
                read: file => readFolderFile(dataDir, file),
            },
            isSource: () => this.isMaster || !!this.#role?.yields,
            // until the agent has said something about it, everything waits
            canSlaveTakeOver: () => this.status?.canPartnerTakeOver ?? true,
            key: config.key,
            logger,
            logPrefix,
        });
        objects.waitForCopy = () => this.#server.waitForCopy('objects');
        const followerOptions = {
            source,
            hostname,
            isSynchronized: () => this.#role?.role === 'slave' && !!this.status?.isSynchronized,
            logger,
            logPrefix,
        };
        this.#standby = new StandbyInstances(followerOptions);
        this.#packages = new AdapterPackages({ ...followerOptions, onInstalled: () => this.#standby.retry() });
        await this.#listen(config.main.address);
        if (config.direct) {
            await this.#listen(config.direct.address);
        }

        this.#connectAgent();
        this.#timers.push(
            setInterval(() => this.#report(), REPORT_INTERVAL),
            setInterval(() => this.#storePositions(), STORE_INTERVAL),
            setInterval(() => this.#checkAgent(), STATUS_INTERVAL),
        );
    }

    /** Resolves as soon as this host is the master for the first time */
    waitForMaster(): Promise<void> {
        return this.#master;
    }

    /** Whether this host is the master, so its databases can be changed */
    get isMaster(): boolean {
        return this.#role?.role === 'master';
    }

    /**
     * Give the role to the other host and wait until it has all changes. Does nothing if this is not possible, e.g. if
     * the other host is off. All instances of this host must have stopped before
     */
    async handOver(): Promise<void> {
        this.onLost = null;
        if (this.isMaster && this.#agent && this.status?.partner) {
            await Promise.race([this.#server.syncFolders(), wait(FOLDERS_TIMEOUT)]);
            sendMessage(this.#agent, { type: 'move' });
            for (const end = Date.now() + MOVE_TIMEOUT; this.isMaster && Date.now() < end;) {
                await wait(20);
            }
        }
        for (const end = Date.now() + HANDOVER_TIMEOUT; this.#role?.yields && Date.now() < end;) {
            await wait(20);
        }
    }

    /**
     * Write into another log from now on, and close the one used so far
     *
     * @param logger the new logger
     */
    useLogger(logger: InternalLogger): void {
        this.#logger = logger;
        this.#options.closeLogger?.();
    }

    /** Do not take part in the pair anymore. The databases stay open, their positions are stored when they are closed */
    async close(): Promise<void> {
        this.#isClosed = true;
        this.#timers.forEach(timer => clearInterval(timer));
        this.#lostTimer && clearTimeout(this.#lostTimer);
        this.#reportTimer && clearTimeout(this.#reportTimer);
        this.#packages?.stop();
        await this.#standby?.stop();
        this.#agent?.destroy();
        await this.#queue;
        await this.#client?.close();
        await this.#server?.close();
    }

    /** Open the database servers of this host. Nobody can change anything until this host is the master */
    async #openDatabases(): Promise<RedundantDatabases> {
        const { iobJson, logPrefix } = this.#options;
        const logger = this.#forwardingLogger;
        const open = async (name: 'objects' | 'states'): Promise<any> => {
            const { DbServer } = await import(`@iobroker/db-${name}-${iobJson[name].type}`);
            return new Promise(resolve => {
                const db = new DbServer({
                    namespace: `${logPrefix}-Server`,
                    connection: iobJson[name],
                    logger,
                    hostname: tools.getHostName(),
                    connected: () => resolve(db),
                });
                db._setReadOnly(true);
            });
        };
        return { objects: await open('objects'), states: await open('states') };
    }

    /**
     * Wait for the slave on one address. The address can be missing, e.g. if the cable is not plugged in
     *
     * @param address the address
     */
    async #listen(address: string): Promise<void> {
        const { config, logPrefix } = this.#options;
        const logger = this.#forwardingLogger;
        try {
            await this.#server.listen(config.port, address);
        } catch (e) {
            logger.warn(`${logPrefix} Cannot listen on ${address}:${config.port}, trying again: ${e.message}`);
            this.#timers.push(setTimeout(() => void this.#listen(address), 10 * RECONNECT_INTERVAL));
        }
    }

    #connectAgent(): void {
        const { logPrefix, socketPath = AGENT_SOCKET } = this.#options;
        const logger = this.#forwardingLogger;
        const socket = net.connect(socketPath);
        let error = 'the connection was closed';
        socket.on('error', e => (error = e.message));
        socket.on('connect', () => {
            this.#agent = socket;
            this.#lastPosition = '';
            logger.info(`${logPrefix} Connected to the redundancy agent`);
            this.#report();
        });
        socket.on('close', () => {
            if (this.#isClosed) {
                return;
            }
            if (this.#agent === socket) {
                this.#agent = null;
                logger.error(`${logPrefix} Lost the connection to the redundancy agent: ${error}`);
                // without the agent this host does not have the shared address, and the other one takes over
                this.#lose('The redundancy agent does not work');
            } else {
                logger.warn(`${logPrefix} Cannot connect to the redundancy agent, trying again: ${error}`);
            }
            this.#timers.push(setTimeout(() => this.#connectAgent(), RECONNECT_INTERVAL));
        });
        receiveMessages<AgentMessage>(socket, message => {
            this.#agentAliveAt = performance.now();
            if (message.type === 'status') {
                ({ status: this.status } = message);
                this.#client?.checkAddresses();
            } else if (message.type === 'error') {
                logger.error(`${logPrefix} ${message.message}`);
            } else {
                // changes are refused at once, everything else has its order
                if (message.role !== 'master') {
                    this.#setReadOnly(true);
                }
                this.#role = message;
                this.#queue = this.#queue
                    .then(() => this.#changeRole(message))
                    .catch(e => logger.error(`${logPrefix} Cannot change the role: ${e.message}`));
            }
        });
    }

    /**
     * The agent has given this host another role
     *
     * @param change the message of the agent
     */
    async #changeRole(change: Extract<AgentMessage, { type: 'role' }>): Promise<void> {
        const { role, reason, epoch, epochId, yields } = change;
        const { logPrefix, config } = this.#options;
        const logger = this.#forwardingLogger;
        if (this.#role !== change) {
            // it has changed again meanwhile
            return;
        }
        logger.info(`${logPrefix} This host is ${role === 'starting' ? 'not the master' : `the ${role}`}: ${reason}`);
        // if the user has moved the role, the former master still answers
        const isTakeover = role === 'master' && this.#formerRole === 'slave' && !this.status?.partner;
        this.#takeoverReason = isTakeover ? reason : null;
        this.#formerRole = role;
        if (this.#lostTimer) {
            clearTimeout(this.#lostTimer);
            this.#lostTimer = null;
        }

        // Everything that has arrived is in the databases afterwards
        await this.#client?.close();
        this.#client = null;
        if (role === 'master') {
            this.#server.disconnect();
            this.#databases.objects._startEpoch(epoch, epochId);
            this.#databases.states._startEpoch(epoch, epochId);
            this.#storePositions();
            this.#setReadOnly(false);
            this.#clearAlive();
            this.#standby.activate();
            this.#packages.stop();
            this.#report();
            this.#wasMaster = true;
            this.#resolveMaster();
            return;
        }

        if (this.#wasMaster) {
            if (role === 'slave' || yields) {
                this.#lose(reason);
            } else {
                this.#lostTimer = setTimeout(() => this.#lose(reason), DECISION_TIME);
            }
            return;
        }
        if (role === 'slave') {
            this.#server.disconnect();
            this.#client = new ReplicationClient({
                channels: this.#channels,
                folders: this.#folders,
                // the direct line may be slow, it is only used if the main network does not work
                addresses: (['main', 'direct'] as const).flatMap(name => {
                    const path = config[name];
                    const isReachable = (): boolean => !!this.status?.paths[name];
                    return path ? [{ host: path.partner, port: config.port, isReachable }] : [];
                }),
                key: config.key,
                logger,
                logPrefix,
                onProgress: () => this.#reportSoon(),
                getInfo: () => ({ version: this.#options.version, problems: this.#problems }),
            });
            this.#client.start();
            this.#standby.start();
            this.#packages.start();
        }
    }

    /** Stop being the master if the agent hangs */
    #checkAgent(): void {
        const isSilent = (): boolean => this.isMaster && performance.now() - this.#agentAliveAt >= AGENT_TIMEOUT;
        if (isSilent()) {
            // If this process was busy itself, the messages of the agent are still waiting to be read
            setTimeout(() => isSilent() && this.#lose('The redundancy agent does not answer'), 50);
        }
    }

    /**
     * This host is not the master anymore
     *
     * @param reason why
     */
    #lose(reason: string): void {
        this.#setReadOnly(true);
        this.#standby.kill();
        const { onLost } = this;
        this.onLost = null;
        onLost?.(reason);
    }

    #setReadOnly(isReadOnly: boolean): void {
        this.#databases.objects._setReadOnly(isReadOnly);
        this.#databases.states._setReadOnly(isReadOnly);
    }

    /**
     * The instances of the former master do not run anymore, but their `alive` may not have expired yet. An instance
     * that finds it at its start would end and only start again after 30 seconds
     */
    #clearAlive(): void {
        const { objects, states } = this.#databases;
        for (const id of states._getKeys('system.adapter.*.alive')) {
            const instanceId = id.substring(0, id.length - '.alive'.length);
            const instance = objects._getObject(instanceId) as ioBroker.InstanceObject | undefined;
            // instances of other hosts, which only use the databases of the pair, go on
            if (instance?.common?.host === tools.getHostName()) {
                states._delState(id);
            }
        }
    }

    #storePositions(): void {
        this.#databases.objects._storePositions(false);
        this.#databases.states._storePositions(false);
    }

    /** Report a new position, but not every change */
    #reportSoon(): void {
        this.#reportTimer ??= setTimeout(() => {
            this.#reportTimer = null;
            if (positionToString(this.position) !== this.#lastPosition) {
                this.#report();
            }
        }, REPORT_DELAY);
    }

    /** Tell the agent that this controller works, and where its databases stand */
    #report(): void {
        if (this.#agent) {
            const { position } = this;
            this.#lastPosition = positionToString(position);
            sendMessage(this.#agent, { type: 'report', pid: process.pid, position });
        }
    }
}
