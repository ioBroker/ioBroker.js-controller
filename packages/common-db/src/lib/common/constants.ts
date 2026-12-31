/** Prefix for system internal adapter and instance ids */
export const SYSTEM_ADAPTER_PREFIX = 'system.adapter.';
/** Prefix for host object ids */
export const SYSTEM_HOST_PREFIX = 'system.host.';
/** The system repositories id */
export const SYSTEM_REPOSITORIES_ID = 'system.repositories';
/** The meta object whose files hold the content of the repositories of {@link SYSTEM_REPOSITORIES_ID} */
export const SYSTEM_REPOSITORY_FILES_ID = 'system.repositories.files';
/** The system config id */
export const SYSTEM_CONFIG_ID = 'system.config';
/** Unicode symbol to be appended on endkey of getObjectView */
export const HIGHEST_UNICODE_SYMBOL = '\u9999';
/** Default limit for generating a warning if exceeding the number of objects per instance */
export const DEFAULT_OBJECTS_WARN_LIMIT = 5_000;
/** Environment variable of an instance on the slave of a redundant pair, its value is `slave` */
export const REDUNDANCY_ROLE_ENV = 'IOB_REDUNDANCY_ROLE';
/** Type of the IPC message that tells such an instance its new role: `{ type, role }` */
export const REDUNDANCY_ROLE_MESSAGE = 'redundancyRole';
/** Type of the IPC message that tells such an instance that the host has taken it over and answers its messages */
export const REDUNDANCY_HOST_READY_MESSAGE = 'redundancyHostReady';
/** Type of the IPC message of an instance that answers requests of the same instance on the other host of the pair */
export const REDUNDANCY_PARTNER_READY = 'redundancyPartnerReady';
/** Type of the IPC message with a request for the same instance on the other host, or from it: `{ type, id, data }` */
export const REDUNDANCY_PARTNER_REQUEST = 'redundancyPartnerRequest';
/** Type of the IPC message with the answer: `{ type, id, data }` or `{ type, id, error }` */
export const REDUNDANCY_PARTNER_ANSWER = 'redundancyPartnerAnswer';
/** Type of the IPC message of an instance about the values both hosts record: `{ type, progress }` */
export const REDUNDANCY_RECORDS_MESSAGE = 'redundancyRecords';

/** The values an instance records into a database of its own host, e.g. the ones of `sql`. The other host has its own ones */
export interface RecordsProgress {
    /**
     * - `same`: it has everything the other host has
     * - `copying`: it gets what it is missing from the other host
     * - `waiting`: it is missing something, but cannot get it right now, see `reason`
     */
    state: 'same' | 'copying' | 'waiting';
    /** Start of the oldest time without all values in ms, 0 if this host needs everything. Missing if it has everything */
    from?: number;
    /** End of the youngest time without all values */
    to?: number;
    /** Number of states that are done, and of all */
    done?: number;
    /** See `done` */
    total?: number;
    /** The state whose values are copied right now */
    current?: string;
    /** Number of values this instance has got from the other host since its start */
    values: number;
    /** Changes by hand the other host does not know yet */
    changes?: number;
    /** Why it has to wait */
    reason?: string;
}

/**
 * The redundancy agent and js-controller of a host talk over this socket, one JSON message per line. Only root and the
 * user of ioBroker may use it
 */
export const REDUNDANCY_AGENT_SOCKET = '/run/iobroker-redundancy/agent.sock';
/**
 * Until when this host is the master, as a 64-bit number with the nanoseconds of `process.hrtime`, which is the same in
 * all processes. The redundancy agent renews it all the time. If the host was hanging and another one is the master
 * now, it is too old, before anybody could have told the instances
 */
export const REDUNDANCY_LEASE_FILE = '/run/iobroker-redundancy/lease';

/**
 * File in the data directory with what a host of a redundant pair has to know about its data after a restart. The setup
 * and the restore of a backup change it too
 */
export const PAIR_STATE_FILE = 'redundancy.json';

/** Content of the {@link PAIR_STATE_FILE} */
export interface PairState {
    /** Whether the other host can have newer data */
    mayBeOutdated: boolean;
    /** Only on a host that has joined an existing system: whether it has got the data of the other host since then */
    hasCopy?: boolean;
    /** A backup was restored on this host, so its data replaces the one of the other host */
    isRestored?: boolean;
    /** The user has ended the pair, and the other host goes on alone. This one must not start by itself anymore */
    hasEnded?: boolean;
}

/** Key with the position of the data in Redis, if the host belongs to a redundant pair */
export const REDIS_POSITION_KEY = 'iobroker.redundancy';
