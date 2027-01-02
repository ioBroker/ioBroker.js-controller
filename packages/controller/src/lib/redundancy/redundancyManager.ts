import { randomUUID } from 'node:crypto';
import net from 'node:net';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { setTimeout as wait } from 'node:timers/promises';
import type { ChangePosition } from '@iobroker/db-base';
import { tools } from '@iobroker/js-controller-common';
import { REDUNDANCY_AGENT_SOCKET } from '@iobroker/js-controller-common-db/constants';
import type { InternalLogger } from '@iobroker/js-controller-common-db/tools';
import {
    REPORT_INTERVAL,
    STATUS_INTERVAL,
    receiveMessages,
    sendMessage,
    type AgentMessage,
    type PairStatus,
} from './agent/messages.js';
import { getConflictProblems } from './agent/addressWatcher.js';
import type { RedundancyConfig } from './config.js';
import { REASON_OUTDATED } from './election.js';
import { isAllowedOnThisHost } from './instanceMode.js';
import { AdapterPackages } from './adapterPackages.js';
import { positionToString, type Channel, type PairPosition } from './position.js';
import { findMissingDevices, listDevices } from './deviceCheck.js';
import { getHostDetails } from './hostDetails.js';
import { OsPackages } from './osPackages.js';
import { PackageReader } from './packages/packageReader.js';
import { PackageReceiver } from './packages/packageReceiver.js';
import {
    detectSystemRebootRequired,
    startUpgradeManager,
    validateControllerUpgradeArguments,
} from '@/lib/controller/host/systemChecks.js';
import { checkMayRestartSystem, getBootId, restartSystem } from '@/lib/controller/host/systemRestart.js';
import type {
    ChannelDetails,
    HostDetails,
    PairAction,
    PairDetails,
    SlaveProgress,
    SystemRestartDetails,
} from './progress.js';
import { openFileObjects, openFileStates } from './databases/fileDatabase.js';
import type { PairDatabase, PairObjects, PairStates } from './databases/pairDatabase.js';
import { getRedisOptions, openRedisObjects, openRedisStates } from './databases/redisDatabase.js';
import { RedisNode } from './databases/redisNode.js';
import type { DatabaseName, SlaveInfo } from './replication/frames.js';
import { createBackupDir } from './replication/backups.js';
import { BackupReader, BackupReceiver } from './replication/backupFiles.js';
import { FolderReader, FolderReceiver, getInstanceFolders } from './replication/folders.js';
import { InstanceLink } from './replication/instanceLink.js';
import type { PartnerAddress } from './replication/partner.js';
import { RedisLink } from './replication/redisLink.js';
import { ReplicationClient } from './replication/replicationClient.js';
import { ReplicationServer, type RedisSource } from './replication/replicationServer.js';
import type { PageState } from './page/pageHtml.js';
import { SlavePage } from './page/slavePage.js';
import { ProgramCache } from './programCache.js';
import { StandbyInstances } from './standbyInstances.js';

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
/** The agent answers within this time whether the other host knows the end of the pair, in ms */
const END_TIMEOUT = 5_000;
/** The agent answers within this time what this host waits for, in ms */
const STATE_TIMEOUT = 1_000;
/** Redis does not tell how many changes are missing. It works if the other host is not more positions behind */
const MAX_REDIS_DELAY = 10;
/** The other host gets the last files of the instances within this time, in ms */
const FOLDERS_TIMEOUT = 10_000;
/** An installation waits so long for the other host, in ms */
const PACKAGES_TIMEOUT = 120_000;
/** The entries of the databases are counted this often at most, in ms */
const COUNT_INTERVAL = 30_000;
/** Milliseconds between two looks whether the system has to be restarted */
const SYSTEM_RESTART_INTERVAL = 5 * 60_000;
/** Milliseconds between the answer to the master and the restart of the system */
const RESTART_DELAY = 500;
/** The other host gets the last changes within this time, else this one ends without it, in ms */
const HANDOVER_TIMEOUT = 12_000;

/** The databases of this host */
export interface RedundantDatabases {
    /** Objects and files */
    objects: PairObjects;
    /** States */
    states: PairStates;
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
    /** The Redis servers of this host, per address. Both databases can use the same one */
    readonly #redisNodes = new Map<string, RedisNode>();
    /** Connect to the Redis servers of this host */
    readonly #redis: Partial<Record<DatabaseName, RedisSource>> = {};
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
    /** Connects the instances of this host with the same ones on the other host */
    readonly link = new InstanceLink();
    #packages!: AdapterPackages;
    #osPackages!: OsPackages;
    /** The installed adapters with everything they need, if this host is the slave */
    #receiver!: PackageReceiver;
    /** Versions of the adapters the instances use, and the revision of the instances they were read from */
    #versions: { revision: unknown; adapters: Record<string, string> } | null = null;
    /** Number of entries of the databases */
    #counts: Partial<Record<Channel, number>> = {};
    #countedAt = -Infinity;
    /** The whole copies the slave has got, until somebody asks for them */
    #copies: { name: Channel; time: number; ts: number }[] = [];
    #programs!: ProgramCache;
    readonly #dataDir = path.dirname(tools.getConfigFileName());
    readonly #folders = new FolderReceiver(this.#dataDir);
    /** The directories of the instances, if this host is the master */
    readonly #ownFolders = new FolderReader(this.#dataDir, () => this.#instanceFolders.folders);
    /** Where js-controller and the adapter backitup store the backups */
    readonly #backupDir = path.join(tools.getRootDir(), 'backups');
    readonly #backups = new BackupReceiver({
        dir: this.#backupDir,
        recordFile: path.join(this.#dataDir, 'redundancy-backups.json'),
    });
    /** The backups, if this host is the master */
    readonly #ownBackups = new BackupReader(this.#backupDir);
    #takeoverReason: string | null = null;
    /** The user has ended the pair, so nobody takes over when this host stops */
    #hasEnded = false;
    /** The user has ended the pair on the other host. This is what the agent says about it */
    #refusal: string | null = null;
    /** Says what this host does while admin does not run here */
    #page!: SlavePage;
    /** What this host waits for, while the agent is asked for it */
    #waiting: Promise<string | null> | null = null;
    /** Called with the answer to this */
    #onState: ((waiting: string | null) => void) | null = null;
    /** Called with the answer of the agent to the end of the pair, null if it is not possible */
    #onEnded: ((isPartnerInformed: boolean | null) => void) | null = null;
    /** The data of the other host that had changes this one does not know */
    readonly #replaced = new Set<Channel>();
    #formerRole: string | null = null;

    /** Called once if this host is not the master anymore. The instances must stop at once */
    onLost: ((reason: string) => void) | null = null;
    /** ID of this process, a new one at every start of js-controller */
    readonly processId = randomUUID();
    /** Last report of the agent */
    status: PairStatus | null = null;
    /** The restart of the system of this host, null if ioBroker cannot restart it */
    systemRestart: SystemRestartDetails | null = null;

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

    /** Version of js-controller of this host, with its pre-release */
    get version(): string {
        return this.#options.version;
    }

    /** What the slave says about itself, null if it is not connected */
    get slaveInfo(): SlaveInfo | null {
        return this.#server.slaveInfo;
    }

    /** Number of changes the slave does not have yet, null if it is not connected or needs a whole copy */
    get behind(): number | null {
        const { position } = this;
        for (const name of Object.keys(this.#redis) as DatabaseName[]) {
            const partner = this.status?.partner?.position[name];
            if (partner?.epochId !== position[name].epochId || position[name].seq - partner.seq > MAX_REDIS_DELAY) {
                return null;
            }
        }
        return this.#server.behind;
    }

    /** IDs of the enabled instances that only work on the other host, so nobody runs them while this one is the master */
    get instancesOfPartner(): string[] {
        return this.#databases.objects
            .getInstances()
            .filter(
                instance =>
                    instance.common?.enabled &&
                    tools.isInstanceAssignedToHost(instance, tools.getHostName()) &&
                    !isAllowedOnThisHost(instance.common, this.#options.iobJson),
            )
            .map(({ _id }) => _id);
    }

    /** Directories where the instances of this host store data */
    get #instanceFolders(): ReturnType<typeof getInstanceFolders> {
        return getInstanceFolders(this.#databases.objects.getInstances(), tools.getHostName(), this.#dataDir);
    }

    /** Directories of the instances that the other host does not get, with the reason */
    get foldersNotCopied(): string[] {
        const { skipped, shared } = this.#instanceFolders;
        return [
            ...skipped.map(folder => `${folder}, it is not in the data directory`),
            ...shared.map(folder => `${folder}, another instance writes into it on both hosts`),
            ...this.#ownFolders.links.map(link => `${link}, it is a link`),
        ];
    }

    /** What this host cannot read in the directories of the instances and of the backups, with the reason */
    get folderProblems(): Record<string, string> {
        return { ...this.#ownFolders.problems, ...this.#ownBackups.problems };
    }

    /** What the master shows about this host while it is the slave */
    async #getSlaveInfo(): Promise<SlaveInfo> {
        const own = this.#databases.objects
            .getInstances()
            .filter(instance => tools.isInstanceAssignedToHost(instance, tools.getHostName()));
        const { missingPrograms = [], addressConflicts = [] } = this.status ?? {};
        return {
            version: this.#options.version,
            missingPrograms,
            addressConflicts,
            problems: {
                ...getConflictProblems(addressConflicts),
                ...Object.fromEntries(missingPrograms.map(name => [name, 'is not installed'])),
                ...(await findMissingDevices(own, this.#options.iobJson.redundancy!)),
                ...this.#standby.errors,
                ...this.#packages.problems,
                ...this.#osPackages.problems,
                ...this.#receiver.problems,
                ...this.#folders.problems,
                ...this.#backups.problems,
            },
            devices: await listDevices(),
            host: await this.#getHostDetails(),
        };
    }

    async #getHostDetails(): Promise<HostDetails> {
        const details = await getHostDetails(this.#options.version, this.#dataDir, this.systemRestart);
        return { ...details, processId: this.processId };
    }

    /** Find out whether the system of this host has to be restarted */
    async #checkSystemRestart(): Promise<void> {
        const requirement = await detectSystemRebootRequired();
        if (this.systemRestart && requirement) {
            const { required, packages } = requirement;
            this.systemRestart = { ...this.systemRestart, isRequired: required, packages };
        }
    }

    /**
     * Check whether this host can restart its system or update js-controller
     *
     * @param action what to do
     * @throws {Error} if it cannot
     */
    async checkMayRestart(action: PairAction): Promise<void> {
        if (action.type === 'system') {
            await checkMayRestartSystem();
            return;
        }
        validateControllerUpgradeArguments(action.version, action.adminInstance);
        if (!tools.isControllerUiUpgradeSupported()) {
            throw new Error('js-controller can only update itself if it runs as a service');
        }
    }

    /**
     * Restart the system of this host or update js-controller. If it is the master, the role moves to the slave when
     * js-controller ends
     *
     * @param action what to do
     */
    async restartOwnHost(action: PairAction): Promise<void> {
        if (action.type === 'system') {
            restartSystem(reason =>
                this.#forwardingLogger.error(`${this.#options.logPrefix} Cannot restart the system: ${reason}`),
            );
            return;
        }
        const { version, adminInstance } = action;
        const [uid, gid] = [process.getuid?.() ?? 0, process.getgid?.() ?? 0];
        await startUpgradeManager({ version, adminInstance, uid, gid }, tools.getHostName());
    }

    /**
     * Let the slave restart its system or update js-controller, rejected if it does not do it
     *
     * @param action what to do
     */
    restartSlave(action: PairAction): Promise<void> {
        return this.#server.restartSlave(action);
    }

    /**
     * The master says that this host has to restart its system or to update js-controller
     *
     * @param action what to do
     */
    async #restartAsSlave(action: PairAction): Promise<void> {
        const { logPrefix } = this.#options;
        await this.checkMayRestart(action);
        this.#forwardingLogger.warn(
            `${logPrefix} The master says that this host has to ${action.type === 'system' ? 'restart its system' : `update js-controller to ${action.version}`}`,
        );
        // let the answer be sent
        setTimeout(() => {
            this.restartOwnHost(action).catch(e =>
                this.#forwardingLogger.error(`${logPrefix} Cannot do what the master says: ${e.message}`),
            );
        }, RESTART_DELAY);
    }

    /** What this host does right now while it is the slave */
    #getProgress(): SlaveProgress {
        const { objects, states } = this.#databases;
        const { currentFile } = this.#folders;
        const { currentFile: currentBackup } = this.#backups;
        const packages = this.#receiver.progress;
        return {
            copies: {
                ...this.#client?.copies,
                // Redis copies its data by itself
                ...(objects.copyProgress && { objects: objects.copyProgress }),
                ...(states.copyProgress && { states: states.copyProgress }),
            },
            folders: this.#folders.progress,
            ...(currentFile && { currentFile }),
            backups: this.#backups.progress,
            ...(currentBackup && { currentBackup }),
            packages: this.#receiver.needsNpm
                ? { ...packages, adapters: { ...packages.adapters, ...this.#packages.adapters } }
                : packages,
            running: this.#standby.running,
            records: this.link.progress,
        };
    }

    /**
     * Get the versions of the adapters the instances of this host use
     *
     * @returns the versions per name, null if this host does not know the ones of the master right now
     */
    #getVersions(): Record<string, string> | null {
        const { objects } = this.#databases;
        if (this.#role?.role === 'slave' && !this.status?.isSynchronized) {
            return null;
        }
        const revision = objects.getRevision();
        if (!isDeepStrictEqual(revision, this.#versions?.revision)) {
            const hostname = tools.getHostName();
            const adapters = Object.fromEntries(
                objects
                    .getInstances()
                    .filter(instance => tools.isInstanceAssignedToHost(instance, hostname) && instance.common.version)
                    .map(({ common }) => [common.name, common.version]),
            );
            this.#versions = { revision: structuredClone(revision), adapters };
        }
        return this.#versions!.adapters;
    }

    /**
     * Get everything the user can see about the pair. This host has to be the master
     */
    async getDetails(): Promise<PairDetails> {
        const { config, iobJson } = this.#options;
        const { address, partner } = config.main;
        const progress = this.#server.progress;
        if (performance.now() - this.#countedAt >= COUNT_INTERVAL) {
            this.#countedAt = performance.now();
            const counts = await Promise.all(this.#allDatabases.map(database => database.count().catch(() => ({}))));
            this.#counts = Object.assign({}, ...counts);
        }
        const slaveHost = this.slaveInfo?.host;
        const { position } = this;
        const { channels } = this.#server;
        const describe = (name: Channel, type: string): ChannelDetails => {
            const copy = progress?.copies[name];
            const count = this.#counts[name] ?? null;
            const channel = channels[name];
            const isRedis = name !== 'files' && !!this.#redis[name];
            // it counts its positions, not the changes
            const own = this.status?.partner?.position[name];
            const isFollowing = isRedis && own?.epochId === position[name].epochId;
            const behind = isRedis
                ? isFollowing && position[name].seq - own.seq <= MAX_REDIS_DELAY
                    ? 0
                    : null
                : (channel?.behind ?? null);
            const isCopying = !!copy || !!channel?.isCopying;
            const isConnected = isRedis ? !!own : !!channel;
            return {
                type,
                state: isCopying
                    ? 'copying'
                    : !isConnected || behind === null
                      ? 'disconnected'
                      : behind
                        ? 'behind'
                        : 'same',
                count,
                behind,
                ...(copy && { copy }),
                sentAt: channel?.sentAt ?? null,
            };
        };
        const records: PairDetails['records'] = {};
        for (const [host, own] of [
            [address, this.link.progress],
            [partner, progress?.records ?? {}],
        ] as const) {
            Object.entries(own).forEach(([id, value]) => ((records[id] ??= {})[host] = value));
        }
        return {
            time: Date.now(),
            master: address,
            slave: partner,
            bytesSent: this.#server.bytesSent,
            hosts: { [address]: await this.#getHostDetails(), ...(slaveHost && { [partner]: slaveHost }) },
            databases: {
                objects: describe('objects', iobJson.objects.type),
                states: describe('states', iobJson.states.type),
                ...(!this.#redis.objects && { files: describe('files', iobJson.objects.type) }),
            },
            folders: {
                copiedAt: this.#server.foldersCopiedAt,
                progress: progress?.folders ?? null,
                ...(progress?.currentFile && { current: progress.currentFile }),
                notCopied: this.foldersNotCopied,
            },
            ...(config.hasBackups && {
                backups: {
                    dir: this.#backupDir,
                    isOnNetworkDrive: this.#ownBackups.isOnNetworkDrive,
                    progress: progress?.backups ?? null,
                    ...(progress?.currentBackup && { current: progress.currentBackup }),
                },
            }),
            packages: progress?.packages ?? null,
            running: progress?.running ?? [],
            records,
        };
    }

    /** What the slave does right now, null if it is not connected or does not say it */
    get progress(): SlaveProgress | null {
        return this.#server.progress;
    }

    /** Get the whole copies the slave has got since the last call */
    takeCopies(): { name: Channel; time: number; ts: number }[] {
        const copies = this.#copies;
        this.#copies = [];
        return copies;
    }

    /**
     * Let the slave copy an adapter that was just installed, before the instances use it
     *
     * @returns null if it has everything, else the reason
     */
    async syncPackages(): Promise<string | null> {
        const abort = new AbortController();
        try {
            return await Promise.race([
                this.#server.syncPackages(),
                wait(PACKAGES_TIMEOUT, 'it takes too long, the other host goes on with it', { signal: abort.signal }),
            ]);
        } finally {
            abort.abort();
        }
    }

    /** Why this host has become the master, if it was the slave and the former master has failed */
    get takeoverReason(): string | null {
        return this.#takeoverReason;
    }

    /** Why this host has its role */
    get roleReason(): string {
        return this.#role?.reason ?? '';
    }

    /** Where the databases of this host stand */
    get position(): PairPosition {
        return { ...this.#databases.objects.position, ...this.#databases.states.position } as PairPosition;
    }

    /** What was replaced on the other host although it had changes this one does not know, null if this did not happen */
    get replacedData(): string | null {
        return this.#replaced.size ? [...this.#replaced].sort().join(', ') : null;
    }

    /** Open the databases and take part in the pair */
    async start(): Promise<void> {
        const { config, logPrefix } = this.#options;
        const logger = this.#forwardingLogger;
        this.#databases = await this.#openDatabases();
        const { objects, states } = this.#databases;

        const hostname = tools.getHostName();
        const channels = { ...objects.channels, ...states.channels };
        this.#server = new ReplicationServer({
            channels,
            redis: this.#redis,
            onConflict: name => {
                logger.warn(`${logPrefix} The ${name} of the other host had changes this one does not know`);
                this.#replaced.add(name);
            },
            onCopied: (name, time) => void this.#copies.push({ name, time, ts: Date.now() }),
            folders: this.#ownFolders,
            ...(config.hasBackups && { backups: this.#ownBackups }),
            packages: new PackageReader(tools.getRootDir(), this.#options.version),
            instances: this.link,
            isSource: () => this.isMaster || !!this.#role?.yields,
            // until the agent has said something about it, everything waits
            canSlaveTakeOver: () => this.status?.canPartnerTakeOver ?? true,
            key: config.key,
            logger,
            logPrefix,
        });
        objects.waitForCopy = () => this.#server.waitForCopy('objects');
        const followerOptions = {
            source: objects,
            hostname,
            isSynchronized: () => this.#role?.role === 'slave' && !!this.status?.isSynchronized,
            logger,
            logPrefix,
        };
        this.#standby = new StandbyInstances({
            ...followerOptions,
            isInstalling: name => this.#receiver.isInstalling(name) || this.#packages.isInstalling,
            onStarted: (id, process) => this.link.attach(id, process),
        });
        const onInstalled = (names: string[]): void => {
            names.forEach(name => this.#standby.adapterInstalled(name));
            this.#programs.refresh();
            this.#osPackages.refresh();
        };
        this.#packages = new AdapterPackages({
            ...followerOptions,
            isNeeded: () => this.#receiver.needsNpm,
            onInstalled: name => onInstalled([name]),
        });
        this.#receiver = new PackageReceiver({
            rootDir: tools.getRootDir(),
            controller: this.#options.version,
            getVersions: () => this.#getVersions(),
            onChanged: onInstalled,
            logger,
            logPrefix,
        });
        await this.#receiver.open();
        this.#osPackages = new OsPackages({
            getAdapters: () => {
                const versions = this.#getVersions();
                return versions && Object.keys(versions);
            },
            getAdapterDir: name => tools.getAdapterDir(name),
            logger,
            logPrefix,
        });
        this.#programs = new ProgramCache(followerOptions);
        await this.#listen(config.main.address);
        if (config.direct) {
            await this.#listen(config.direct.address);
        }

        this.#page = new SlavePage({
            addresses: { own: config.main.address, shared: config.sharedAddress },
            source: objects,
            hostname,
            getState: () => this.#getPageState(),
            logger,
            logPrefix,
        });
        this.#page.start();
        const checkSystemRestart = (): Promise<void> =>
            this.#checkSystemRestart().catch(e =>
                logger.warn(`${logPrefix} Cannot check whether the system has to be restarted: ${e.message}`),
            );
        const bootId = tools.isDocker() ? null : await getBootId();
        // whether the restart is needed can take a minute, but a new master has to know at once whether it was restarted
        this.systemRestart = bootId ? { bootId, isRequired: false, packages: [] } : null;
        void checkSystemRestart();
        this.#connectAgent();
        this.#timers.push(
            setInterval(checkSystemRestart, SYSTEM_RESTART_INTERVAL),
            setInterval(() => this.#report(), REPORT_INTERVAL),
            setInterval(() => this.#storePositions(), STORE_INTERVAL),
            setInterval(() => this.#checkAgent(), STATUS_INTERVAL),
        );
    }

    /** Close the database servers in this process. The controller does it itself if it has started completely */
    async destroyServers(): Promise<void> {
        for (const { server } of this.#allDatabases) {
            await (server as { destroy: () => Promise<void> } | undefined)?.destroy();
        }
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
     * End the pair, this host goes on alone after its next start. The settings have to say it already
     *
     * @returns whether the other host knows it. Otherwise it is told as soon as it is on again
     * @throws {Error} if this host is not the master
     */
    async end(): Promise<boolean> {
        const agent = this.#agent;
        if (!this.isMaster || !agent) {
            throw new Error('Only the master can end the pair');
        }
        const answer = await new Promise<boolean | null>(resolve => {
            this.#onEnded = resolve;
            sendMessage(agent, { type: 'end' });
            setTimeout(() => resolve(false), END_TIMEOUT);
        });
        this.#onEnded = null;
        if (answer === null) {
            throw new Error('This host is not the master anymore');
        }
        this.#hasEnded = true;
        return answer;
    }

    /**
     * Give the role to the other host and wait until it has all changes. Does nothing if this is not possible, e.g. if
     * the other host is off. All instances of this host must have stopped before
     */
    async handOver(): Promise<void> {
        this.onLost = null;
        if (this.isMaster && this.#agent && this.status?.partner && !this.#hasEnded) {
            const isCopied = this.#server.syncFolders().then(() => true);
            if (!(await Promise.race([isCopied, wait(FOLDERS_TIMEOUT)]))) {
                this.#forwardingLogger.warn(
                    `${this.#options.logPrefix} The other host may not have the last files of all instances, as there are too many. What is replaced here is kept in backup-redundancy`,
                );
            }
            // after the last change, so the other host knows what it has to wait for
            await Promise.all([...this.#redisNodes.values()].map(node => node.flush()));
            this.#report();
            sendMessage(this.#agent, { type: 'move' });
            for (const end = performance.now() + MOVE_TIMEOUT; this.isMaster && performance.now() < end;) {
                await wait(20);
            }
        }
        for (const end = performance.now() + HANDOVER_TIMEOUT; this.#role?.yields && performance.now() < end;) {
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
        this.#osPackages?.stop();
        this.#programs?.stop();
        await this.#standby?.stop();
        await this.#page?.stop();
        this.#agent?.destroy();
        await this.#queue;
        await this.#client?.close();
        await this.#receiver?.stop();
        await this.#server?.close();
        for (const database of this.#allDatabases) {
            await database.close();
        }
    }

    get #allDatabases(): PairDatabase[] {
        return this.#databases ? [this.#databases.objects, this.#databases.states] : [];
    }

    /** Open the databases of this host. Nobody can change anything until this host is the master */
    async #openDatabases(): Promise<RedundantDatabases> {
        const { objects, states } = this.#options.iobJson;
        const { logPrefix } = this.#options;
        const logger = this.#forwardingLogger;
        const namespace = (objects as { redisNamespace?: string }).redisNamespace ?? 'cfg';
        return {
            objects:
                objects.type === 'redis'
                    ? await openRedisObjects(
                          await this.#openRedis('objects', objects),
                          getRedisOptions(objects),
                          namespace,
                          logger,
                          logPrefix,
                      )
                    : await openFileObjects(objects, logger, logPrefix),
            states:
                states.type === 'redis'
                    ? openRedisStates(await this.#openRedis('states', states), getRedisOptions(states))
                    : await openFileStates(states, logger, logPrefix),
        };
    }

    /**
     * Open the Redis server of a database
     *
     * @param name which database
     * @param connection its settings in iobroker.json
     */
    async #openRedis(
        name: DatabaseName,
        connection: ioBroker.ObjectsDatabaseOptions | ioBroker.StatesDatabaseOptions,
    ): Promise<RedisNode> {
        const { config, logPrefix } = this.#options;
        const logger = this.#forwardingLogger;
        const options = getRedisOptions(connection);
        const { path: socketPath, host, port } = options;
        const address = socketPath ?? `${host}:${port}`;
        const addSource = (node: RedisNode): void => {
            this.#redis[name] = {
                connect: () => (socketPath ? net.connect(socketPath) : net.connect(port!, host)),
                isIntact: () => node.isIntact(),
                isConflict: position => node.isConflict(position),
            };
        };
        const existing = this.#redisNodes.get(address);
        if (existing) {
            addSource(existing);
            return existing;
        }
        const node: RedisNode = new RedisNode({
            connection: options,
            link: new RedisLink({
                database: name,
                addresses: this.#partnerAddresses,
                key: config.key,
                getPosition: () => node.position,
                saveCopy: async () => {
                    this.#onConflict(name);
                    await node.saveCopy(await createBackupDir(this.#dataDir, 'redis', true));
                },
                logger,
                logPrefix,
            }),
            onDataLost: (reason, rest) => {
                logger.error(`${logPrefix} ${reason}`);
                const { partner } = this.status ?? {};
                // even if it had not everything, it can have more than what is left here
                const isPartnerBetter = !!rest && !!partner && isNewer(partner.position[name], rest);
                // without any data nothing works here, so it is better to wait for the other host
                const isEmpty = rest?.epoch === 0;
                const mustStop = !!this.status?.canPartnerTakeOver || isPartnerBetter || isEmpty;
                if (mustStop) {
                    if (rest && this.#agent) {
                        sendMessage(this.#agent, { type: 'dataLost' });
                    }
                    this.#lose(reason);
                }
                return mustStop;
            },
            onProgress: () => this.#reportSoon(),
            logger,
            logPrefix,
        });
        this.#redisNodes.set(address, node);
        addSource(node);
        await node.open();
        return node;
    }

    /**
     * Data of this host is going to be replaced that has changes the master does not know
     *
     * @param name what is replaced
     */
    #onConflict(name: Channel): void {
        const { logPrefix } = this.#options;
        this.#forwardingLogger.warn(
            `${logPrefix} The ${name} of this host had changes the master does not know, they are kept in backup-redundancy/conflicts`,
        );
        this.#folders
            .keepBackup()
            .catch(e =>
                this.#forwardingLogger.error(`${logPrefix} Cannot keep the backup of the folders: ${e.message}`),
            );
    }

    /** Addresses of the other host. The direct line may be slow, it is only used if the main network does not work */
    get #partnerAddresses(): PartnerAddress[] {
        const { config } = this.#options;
        return (['main', 'direct'] as const).flatMap(name => {
            const connection = config[name];
            const isReachable = (): boolean => !!this.status?.paths[name];
            return connection ? [{ host: connection.partner, port: config.port, isReachable }] : [];
        });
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
        const { logPrefix, socketPath = REDUNDANCY_AGENT_SOCKET } = this.#options;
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
                // it starts again after an update of js-controller
                const level = this.isMaster ? 'error' : 'warn';
                logger[level](`${logPrefix} Lost the connection to the redundancy agent: ${error}`);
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
                this.#allDatabases.forEach(database => database.checkAddresses());
            } else if (message.type === 'error') {
                logger.error(`${logPrefix} ${message.message}`);
                this.#onEnded?.(null);
            } else if (message.type === 'ended') {
                this.#onEnded?.(message.isPartnerInformed);
            } else if (message.type === 'state') {
                this.#onState?.(message.waiting);
            } else if (message.type === 'refused') {
                this.#refusal = message.message;
                logger.error(`${logPrefix} ${message.message}`);
                // so a new pair of the other host does not find this one
                void this.#server.close();
            } else if (message.type === 'role') {
                // changes are refused at once, everything else has its order
                const isLocked = message.role === 'master' ? null : this.#setReadOnly(true);
                this.#role = message;
                this.#queue = this.#queue
                    .then(() => isLocked)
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
        this.#takeoverReason = isTakeover || reason === REASON_OUTDATED ? reason : null;
        this.#formerRole = role;
        if (this.#lostTimer) {
            clearTimeout(this.#lostTimer);
            this.#lostTimer = null;
        }

        const { objects, states } = this.#databases;
        // Everything that has arrived is in the databases afterwards
        await this.#client?.close();
        this.#client = null;
        if (role === 'master') {
            // before admin takes another port
            await this.#page.stop();
            this.#server.disconnect();
            for (const database of this.#allDatabases) {
                await database.stopFollowing();
                await database.startEpoch(epoch, epochId);
            }
            if (this.#role !== change) {
                // it has changed again meanwhile
                return;
            }
            // before an instance starts
            await this.#receiver.stop();
            await this.#setReadOnly(false);
            if (!this.#wasMaster) {
                // with only a newer epoch the instances of this host go on
                await this.#clearAlive();
            }
            this.#standby.activate();
            this.#packages.stop();
            this.#osPackages.stop();
            this.#programs.stop();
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
            for (const database of this.#allDatabases) {
                await database.follow();
            }
            this.#client = new ReplicationClient({
                channels: { ...objects.channels, ...states.channels },
                folders: this.#folders,
                ...(config.hasBackups && { backups: this.#backups }),
                packages: this.#receiver,
                instances: this.link,
                addresses: this.#partnerAddresses,
                key: config.key,
                logger,
                logPrefix,
                onProgress: () => this.#reportSoon(),
                onConflict: name => this.#onConflict(name),
                getInfo: () => this.#getSlaveInfo(),
                getProgress: () => this.#getProgress(),
                restart: action => this.#restartAsSlave(action),
            });
            this.#receiver.start();
            this.#client.start();
            this.#standby.start();
            this.#packages.start();
            this.#osPackages.start();
            this.#programs.start();
        }
    }

    /** Get what a user sees who opens the address of this host */
    async #getPageState(): Promise<PageState> {
        const { partner } = this.#options.config.main;
        const state = {
            partner,
            isRunningThere: this.status?.partner?.role === 'master',
            isSynchronized: !!this.status?.isSynchronized,
            details: null,
        };
        const agent = this.#agent;
        if (!agent) {
            return { ...state, type: 'noService', isRunningThere: false };
        }
        if (this.#refusal) {
            return { ...state, type: 'ended', isRunningThere: true, details: this.#refusal };
        }
        if (this.#role?.role === 'slave') {
            return { ...state, type: 'slave', isRunningThere: true };
        }
        // several browsers can ask at the same time
        this.#waiting ??= new Promise<string | null>(resolve => {
            this.#onState = resolve;
            sendMessage(agent, { type: 'getState' });
            setTimeout(() => resolve(null), STATE_TIMEOUT);
        }).finally(() => (this.#waiting = null));
        return { ...state, type: 'waiting', details: await this.#waiting };
    }

    /** Stop being the master if the agent hangs */
    #checkAgent(): void {
        const isSilent = (): boolean =>
            this.isMaster &&
            performance.now() - this.#agentAliveAt >= AGENT_TIMEOUT &&
            // Maybe only this process was hanging, e.g. as the host had no memory left. Then the messages of the agent
            // are still waiting to be read, but this file says already that it works
            !tools.hasRedundancyLease();
        if (isSilent()) {
            setTimeout(() => isSilent() && this.#lose('The redundancy agent does not answer'), 50);
        }
    }

    /**
     * This host is not the master anymore
     *
     * @param reason why
     */
    #lose(reason: string): void {
        void this.#setReadOnly(true);
        this.#standby.kill();
        const { onLost } = this;
        this.onLost = null;
        onLost?.(reason);
    }

    /**
     * Refuse or allow the changes of all clients
     *
     * @param isReadOnly whether clients can only read
     */
    async #setReadOnly(isReadOnly: boolean): Promise<void> {
        const { logPrefix } = this.#options;
        // started together, so the databases in this process refuse everything at once
        await Promise.all(this.#allDatabases.map(database => database.setReadOnly(isReadOnly))).catch(e =>
            this.#forwardingLogger.error(`${logPrefix} Cannot lock or unlock the databases: ${e.message}`),
        );
    }

    /**
     * The instances of the former master do not run anymore, but their `alive` may not have expired yet. An instance
     * that finds it at its start would end and only start again after 30 seconds
     */
    async #clearAlive(): Promise<void> {
        const { objects, states } = this.#databases;
        // instances of other hosts, which only use the databases of the pair, go on
        const own = objects.getInstances().filter(({ common }) => common?.host === tools.getHostName());
        await states.deleteStates(own.map(({ _id }) => `${_id}.alive`));
    }

    #storePositions(): void {
        this.#allDatabases.forEach(database => database.storePosition());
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

/**
 * Whether a position is a newer one than another
 *
 * @param position the position
 * @param other the other one
 */
function isNewer(position: ChangePosition, other: ChangePosition): boolean {
    return (position.epoch - other.epoch || position.seq - other.seq) > 0;
}
