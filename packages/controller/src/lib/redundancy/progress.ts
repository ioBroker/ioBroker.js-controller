import type { RecordsProgress } from '@iobroker/js-controller-common-db/constants';
import type { Channel } from './position.js';

/** How much of something the slave has already */
export interface CopyProgress {
    /** What is here */
    done: number;
    /** Everything that is needed, null if it is not known yet */
    total: number | null;
    /** What is counted */
    unit: 'entries' | 'files' | 'bytes';
    /** What is copied right now */
    current?: string;
}

/** The directory of an instance on the slave */
export interface FolderProgress {
    /** Number of files of the master */
    files: number;
    /** Their size in bytes */
    size: number;
    /** Files that are different or missing on the slave */
    missingFiles: number;
    /** Their size in bytes */
    missingSize: number;
}

/** What the slave does with an adapter */
export interface AdapterProgress {
    /** Version the master has, null if it is not known */
    version: string | null;
    /** Version the slave uses, null if the adapter is not installed there */
    installed: string | null;
    /**
     * - `same`: both hosts have the same version and the same packages
     * - `copying`: the slave gets it from the master
     * - `ready`: everything is copied, the slave uses it as soon as the master does it
     * - `installing`: npm installs it on the slave
     * - `different`: the version is the same, but maybe not everything else
     * - `failed`: it does not work, see `reason`
     */
    state: 'same' | 'copying' | 'ready' | 'installing' | 'different' | 'failed';
    /** Why it does not work or is not the same */
    reason?: string;
    /** When the slave has got it from the master, by its own clock. Another code can have the same version */
    replacedAt?: number;
}

/** What the slave does with the adapters */
export interface PackagesProgress {
    /**
     * - `unknown`: the slave has not compared them yet
     * - `same`: it has the packages of the master
     * - `copying`: it gets the missing ones from the master
     * - `ready`: they are here, and are used as soon as the master uses them
     * - `npm`: the packages of the master do not work here, so npm installs the adapters
     * - `failed`: they cannot be copied, the slave tries it again
     */
    state: 'unknown' | 'same' | 'copying' | 'ready' | 'npm' | 'failed';
    /** Why npm has to install them, or why it does not work */
    reason?: string;
    /** Number of packages of the master */
    total: number;
    /** Number of packages that are different on the slave */
    different: number;
    /** The copy, only while it is running */
    copy?: CopyProgress;
    /** The adapters, per name */
    adapters: Record<string, AdapterProgress>;
}

/** What the slave does right now. The master shows it */
export interface SlaveProgress {
    /** The whole copies the slave is receiving */
    copies: Partial<Record<Channel, CopyProgress>>;
    /** The directories of the instances, per path. Null as long as they have not been compared */
    folders: Record<string, FolderProgress> | null;
    /** The file that is copied right now */
    currentFile?: string;
    /** The backups, null as long as they have not been compared or if they are not copied */
    backups?: FolderProgress | null;
    /** The backup that is copied right now */
    currentBackup?: string;
    /** The adapters */
    packages: PackagesProgress | null;
    /** IDs of the instances that already run on the slave */
    running: string[];
    /** The values its instances record into databases of its own, per ID of the instance */
    records?: Record<string, RecordsProgress>;
}

/** What is known about the restart of the system of a host */
export interface SystemRestartDetails {
    /** The system creates a new one at every start */
    bootId: string;
    /** Whether an update needs the restart */
    isRequired: boolean;
    /** What needs it */
    packages: string[];
}

/** A host of the pair */
export interface HostDetails {
    /** Version of js-controller */
    version: string;
    /** Version of Node.js */
    node: string;
    /** Operating system and processor, e.g. `linux arm64` */
    system: string;
    /** Seconds since the start of the operating system */
    uptime: number;
    /** Load of all processors during the last minute, 1 is all of them */
    load: number;
    /** Memory in bytes */
    memory: { free: number; total: number };
    /** The disk with the data directory in bytes, null if it is not known */
    disk: { free: number; total: number } | null;
    /** The restart of the system. Missing if ioBroker cannot restart it at all, e.g. in Docker */
    restart?: SystemRestartDetails;
    /** ID of the process of js-controller, a new one at every start. Missing in older versions */
    processId?: string;
}

/** A part of the databases */
export interface ChannelDetails {
    /** Type of the database */
    type: string;
    /**
     * - `same`: the slave has everything
     * - `behind`: some changes are on the way
     * - `copying`: the slave gets a whole copy
     * - `disconnected`: the slave gets nothing
     */
    state: 'same' | 'behind' | 'copying' | 'disconnected';
    /** Number of entries, null if it is not known */
    count: number | null;
    /** Number of changes the slave does not have yet, null if it is not known */
    behind: number | null;
    /** How far the whole copy is */
    copy?: CopyProgress;
    /** When the last change was sent */
    sentAt: number | null;
}

/** Everything the user can see about a pair, see the message `redundancyDetails` */
export interface PairDetails {
    /** When this was read, by the clock of the master */
    time: number;
    /** Address of the master */
    master: string;
    /** Address of the slave */
    slave: string;
    /** Bytes the master has sent to the slave since it was started */
    bytesSent: number;
    /** The hosts, per address. The slave is missing as long as it is not connected */
    hosts: Record<string, HostDetails>;
    /** The databases. The files are missing if they are in Redis, together with the objects */
    databases: Partial<Record<Channel, ChannelDetails>>;
    /** The directories of the instances */
    folders: {
        /** When the slave had everything the last time, null if it had not yet */
        copiedAt: number | null;
        /** The directories, null as long as the slave has not compared them */
        progress: Record<string, FolderProgress> | null;
        /** The file that is copied right now */
        current?: string;
        /** Directories the slave does not get, with the reason */
        notCopied: string[];
    };
    /** The backups. Missing if they are not copied */
    backups?: {
        /** The directory */
        dir: string;
        /** Whether it is on a network drive, so there is nothing to copy */
        isOnNetworkDrive: boolean;
        /** What the slave has, null as long as it has not compared them */
        progress: FolderProgress | null;
        /** The backup that is copied right now */
        current?: string;
    };
    /** The adapters, null as long as the slave has not said anything about them */
    packages: PackagesProgress | null;
    /** IDs of the instances that already run on the slave */
    running: string[];
    /** The values that are recorded into databases of both hosts, per ID of the instance and address of the host */
    records: Record<string, Record<string, RecordsProgress>>;
}

/** What is done on both hosts one after another: restart the system, or update js-controller to a version */
export type PairAction = { type: 'system' } | { type: 'controller'; version: string; adminInstance: number };

/** A host whose turn it is, was or will be */
export interface PairRestartHost {
    /** Address of the host */
    address: string;
    /**
     * - `waiting`: its turn has not come yet
     * - `restarting`: it has been told to restart, and is not back yet
     * - `copying`: it is back, but does not have everything again
     * - `done`: it is ready
     */
    state: 'waiting' | 'restarting' | 'copying' | 'done';
    /** ID of the start of its system or of js-controller before the restart. As soon as it is another one, it is back */
    id?: string;
}

/** The restart or the update of both hosts one after another, see the state `redundancy.restart` */
export interface PairRestartStatus {
    /** When the user has started it, by the clock of the master */
    start: number;
    /** When it has ended */
    end?: number;
    /** What is done */
    action: PairAction;
    /** The hosts in their order */
    hosts: PairRestartHost[];
    /** Why it has ended before all hosts were done */
    error?: string;
}

/** Something that has happened to the pair, see the state `redundancy.events` */
export interface PairEvent {
    /** When, by the clock of the master */
    ts: number;
    /**
     * - `master`: `host` is the master now, `text` says why
     * - `partner`: whether the other host answers
     * - `synchronized`: whether the other host can take over
     * - `mainNetwork`, `directLine`: whether the other host answers there
     * - `router`: whether `host` sees the router
     * - `copied`: the slave has got a whole copy of `name` in `time` ms
     * - `adapter`: the slave has version `text` of the adapter `name` now
     * - `problem`: something does not work (`name` and `text`), or works again
     */
    type:
        | 'master'
        | 'partner'
        | 'synchronized'
        | 'mainNetwork'
        | 'directLine'
        | 'router'
        | 'copied'
        | 'adapter'
        | 'problem';
    /** Whether it works now */
    ok: boolean;
    /** Address of the host */
    host?: string;
    /** What it is about */
    name?: string;
    /** Version or reason */
    text?: string;
    /** Milliseconds it took */
    time?: number;
}
