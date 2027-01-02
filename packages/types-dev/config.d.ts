interface DatabaseBackupOptions {
    disabled: boolean;
    /** Minimal number of backup files, after the deletion will be executed according to backupTime settings */
    files: number;
    '// files': string;
    /** All backups older than configured hours will be deleted. But only if the number of files is greater than of backupNumber */
    hours: number;
    '// hours': string;
    /** By default, backup every 2 hours. Time is in minutes. To disable backup set the value to 0 */
    period: number;
    '// period': string;
    /** Absolute path to the back-up directory or empty to back-up in data directory */
    path: string;
    '// path': string;
}

interface JsonlOptions {
    '// autoCompress (1)': string;
    '// autoCompress (2)': string;
    '// autoCompress (3)': string;
    /**
     * The JSONL DB is append-only and will contain unnecessary entries after a while.
     * It will be compressed when the uncompressed size is >= size * sizeFactor AND >= sizeFactorMinimumSize
     * Note that too low values here will cause the DB to be rewritten often.
     */
    autoCompress: {
        sizeFactor: number;
        sizeFactorMinimumSize: number;
    };
    '// ignoreReadErrors': string;
    /** If single lines in the DB are corrupted, they can be ignored without losing the whole DB. */
    ignoreReadErrors: true;
    '// throttleFS (1)': string;
    '// throttleFS (2)': string;
    /**
     * By default, the database immediately writes to the database file. Write access can be reduced using the throttleFS option.
     * Be aware that buffered changes will be lost in case the process crashes
     */
    throttleFS: {
        '// intervalMs': string;
        /** Write to the database file no more than every intervalMs milliseconds. */
        intervalMs: number;
        '// maxBufferedCommands': string;
        /** Force writing of buffered commands after so many changes. This reduces memory consumption and data loss in case of a crash. */
        maxBufferedCommands: number;
    };
}

interface DatabaseConnectionOptions {
    /** Password used to authenticate against the database */
    auth_pass: string;
    /** Maximum delay in milliseconds between reconnection attempts */
    retry_max_delay?: number;
    /** Maximum number of reconnection attempts */
    retry_max_count: number;
    /** As soon as the tls property is defined, redis will try to connect via tls (currently only for redis) */
    tls?: {
        /** Needs to be false with self-signed certs */
        rejectUnauthorized?: boolean;
        /** The certificate content */
        ca?: string;
        /** The key file content */
        key?: string;
        /** The cert file content */
        cert?: string;
    };

    // Redis options
    port?: number | number[];
    host?: string | string[];
    /**
     * 4 (IPv4) or 6 (IPv6), Defaults to 4.
     */
    family?: number;
    /**
     * Local domain socket path. If set the port, host and family will be ignored.
     */
    path?: string;
    connectionName?: string;
    /**
     * If set, client will send AUTH command with the value of this option when connected.
     */
    password?: string;
    /**
     * Database index to use.
     */
    db?: number;
    /**
     * When a connection is established to the Redis server, the server might still be loading
     * the database from disk. While loading, the server not respond to any commands.
     * To work around this, when this option is true, ioredis will check the status of the Redis server,
     * and when the Redis server is able to process commands, a ready event will be emitted.
     */
    enableReadyCheck?: boolean;
    /**
     * When the return value isn't a number, ioredis will stop trying to reconnect.
     * Fixed in: https://github.com/DefinitelyTyped/DefinitelyTyped/pull/15858
     */
    retryStrategy?(times: number): number | Error;
    /**
     * After reconnected, if the previous connection was in the subscriber mode, client will auto re-subscribe these channels.
     * default: true.
     */
    autoResubscribe?: boolean;
    /**
     * default: null.
     */
    name?: string;
    sentinels?: Array<{ host: string; port: number }>;
    /** Sentinel only: follow a master switch announced by the Sentinels, also when the old master hangs. Default: true */
    failoverDetector?: boolean;
}

/** Configuration of a database connection (objects or states) */
export interface DatabaseOptions {
    /** Possible values: 'file' - [port 9001], 'jsonl' - [port 9001], 'redis' - [port 6379 or 26379 for sentinel]. */
    type: 'jsonl' | 'file' | 'redis';
    /** Name of the sentinel master to connect to */
    sentinelName?: string;
    /** Host name(s) or IP address(es) of the database server */
    host: string | string[];
    /** Port(s) of the database server */
    port: number | number[];
    /** Maximum time in milliseconds to wait for a connection to be established */
    connectTimeout: number;
    /** Interval in milliseconds between flushing the in-memory database to file */
    writeFileInterval: number;
    /** Directory where the database files are stored, relative to the controller dir */
    dataDir?: string;
    /** Low-level connection options passed to the database driver */
    options: DatabaseConnectionOptions;
    /** Backup configuration for the database */
    backup: DatabaseBackupOptions;
    /** Options specific to the JSONL database backend */
    jsonlOptions: JsonlOptions;
}

/** Configuration of the objects database connection */
export interface ObjectsDatabaseOptions extends DatabaseOptions {
    /** Disable the in-memory file cache for objects */
    noFileCache: boolean;
}

/** Configuration of the states database connection */
export interface StatesDatabaseOptions extends DatabaseOptions {
    /** Limit maximum number of log entries in the list (only read by adapter.ts from the config file) */
    maxQueue: number;
}

/**
 * The ioBroker global config
 */
export interface IoBJson {
    /** System-wide controller settings */
    system: {
        /** Do not use more than memory limit mb by ioB process (0 to deactivate) */
        memoryLimitMB: number;
        /** If empty, determine use real hostname */
        hostname: string;
        /** Interval how often the counters for input/output in adapters and controller will be updated in ms */
        statisticsInterval: number;
        '// statisticsInterval': string;
        /** Interval how often the disk size will be checked in ms */
        checkDiskInterval: number;
        '// checkDiskInterval': string;
        /** Interval to wait between multiple instances starts */
        instanceStartInterval: number;
        /** Controller will try to start the instances as a part of the same process. No spawn will be done. Only by adapters that support it and have flag compact flag in io-package.json */
        compact: boolean;
        '// compact': string;
        /** Allow execution of "shell" sendToHost commands */
        allowShellCommands: boolean;
        '// allowShellCommands': string;
        /** If the available RAM is below this threshold on adapter start, a warning will be logged. */
        memLimitWarn: number;
        '// memLimitWarn': string;
        /** If the available RAM is below this threshold on adapter start, an error will be logged. */
        memLimitError: number;
        '// memLimitError': string;
        /** Whether adapters confirm their host after a DB reconnect before sending commands. Absent: only with more than one host */
        fence?: boolean;
        /** Stop all instances if the objects or states DB did not answer for this time in ms, until the DB answers again and the controller starts them. Absent: 60000 where the fence is on and both DBs are Redis Sentinel, else off. 0: off. Values below 5000 are ignored with a warning */
        dbLossTimeout?: number;
    };
    /** Configuration of the multihost service used to connect several ioBroker hosts */
    multihostService: {
        enabled: boolean;
        secure: boolean;
        password: string;
        persist: boolean;
        /**
         * Whether this host offers itself to be attached to a master: it announces itself via mDNS and
         * accepts the `join` command of a master over UDP 50005. Off when absent - ready-made images
         * switch it on, because only the image knows that a device is fresh. Switched off again by the
         * join, and without effect once the host uses a remote database.
         */
        pairing?: boolean;
    };
    /** Configuration of the objects database */
    objects: ObjectsDatabaseOptions;
    /** Configuration of the states database */
    states: StatesDatabaseOptions;
    /** Logging configuration */
    log: {
        level: ioBroker.LogLevel;
        maxDays: number;
        noStdout: boolean;
        transport: Record<string, any>;
    };
    /** Always relative to iobroker.js-controller/ */
    dataDir: string;
    /** Comment/hint shown next to the dataDir setting in the JSON config */
    '// dataDir': string;
    /** Controller plugins configuration keyed by plugin name */
    plugins: {
        [pluginName: string]: {
            enabled: boolean;
            [other: string]: unknown;
        };
    };
    /** Comment/hint shown next to the dnsResolution setting in the JSON config */
    '// dnsResolution': string;
    /** Use 'verbatim' for ipv6 first, else use 'ipv4first' */
    dnsResolution: 'verbatim' | 'ipv4first';
    /** Settings of the backups created with `iobroker backup` (not the backups of the databases, see `objects.backup`) */
    backup?: BackupSettings;
    /** Settings of the audit log of this host, see `doc/audit-log.md`. Absent: everything is logged, for 365 days */
    auditLog?: AuditLogSettings;
    /** Settings of a redundant pair, see `doc/redundancy.md`. Absent: this host works alone */
    redundancy?: RedundancySettings;
}

/** Settings of a redundant pair: two hosts with the same system, one works and the other one takes over if it fails */
export interface RedundancySettings {
    /** This host belongs to a redundant pair */
    enabled: boolean;
    /**
     * The user has ended the pair, and this host goes on alone: the service of the pair keeps the shared address here, and
     * tells the other host that it must not start anymore. Only without `enabled`. Absent: false
     */
    ended?: boolean;
    /** Secret key both hosts know, 64 hexadecimal digits */
    key: string;
    /** Address the devices use with the length of its network prefix, e.g. `192.168.1.10/24`. The master has it */
    sharedAddress: string;
    /** Address of the router. A host that does not see it cannot take over */
    router: string;
    /** Addresses of both hosts in the main network */
    main: RedundancyPath;
    /** Addresses of both hosts on the direct line between them */
    direct?: RedundancyPath;
    /** The direct line is a serial one, e.g. three wires between two Raspberry Pi. It cannot be used with `direct` */
    serial?: RedundancySerial;
    /** TCP port for the copy of the databases and UDP port for the heartbeats. Absent: 9002 */
    port?: number;
    /** If both hosts start with the same data, the one with the higher priority becomes the master. Absent: 0 */
    priority?: number;
    /** Seconds to wait for the other host at the start before this one works alone. Absent: 30 */
    startWaitTime?: number;
    /**
     * The same if the other host can have newer data, as it was the master or could have become it. 0: this host never
     * starts alone then, only with `iobroker redundancy takeover`. Absent: 600
     */
    outdatedWaitTime?: number;
    /**
     * The databases of this host are worthless until it has got the ones of the other host, so it cannot become the
     * master before. For a host that joins an existing system. Has no effect afterwards. Absent: false
     */
    copy?: boolean;
    /**
     * Whether the slave copies the backups of the master from the directory `backups`. Has to be the same on both hosts.
     * Absent: true
     */
    copyBackups?: boolean;
    /**
     * Milliseconds between the starts of two instances after this host has become the master. A host that works alone
     * starts one every 4 seconds, which would take minutes. Absent: 500
     */
    instanceStartInterval?: number;
}

/** A connection between the two hosts of a redundant pair */
export interface RedundancyPath {
    /** Address of this host */
    address: string;
    /** Address of the other host */
    partner: string;
}

/** A serial line between the two hosts of a redundant pair. It only transports heartbeats, as it is too slow for data */
export interface RedundancySerial {
    /** The port on this host, e.g. `/dev/serial0` */
    port: string;
    /** Speed in bits per second, the same on both hosts. Absent: 115200 */
    baudRate?: number;
}

/** Settings of the audit log, which records the installations, updates and deletions of adapters and instances */
export interface AuditLogSettings {
    /** Log anything at all. Absent: true */
    enabled?: boolean;
    /** Also log the changed settings of instances (`native` and the settings of `common`), secrets masked. Absent: true */
    settings?: boolean;
    /** Delete the entries of days older than this. Absent: 365 */
    retentionDays?: number;
}

/** Settings of the backups created with `iobroker backup` */
export interface BackupSettings {
    /** Encrypt every backup, also without `--encrypt`. Absent: backups are only encrypted with `--encrypt` */
    encryption?: BackupEncryptionSettings;
    /**
     * Restore the newest backup from the folder `iobroker-restore` of a USB stick or of a drive below `/mnt` or `/media`
     * when the controller starts, as long as the system is fresh. Off when absent - ready-made images switch it on,
     * because only the image knows that a device is fresh. Switched off by the restore, and at the first start at
     * which the system is no longer fresh, so a stick plugged in later never overwrites a system that is set up.
     */
    restoreOnStart?: boolean;
}

/** How backups are encrypted */
export interface BackupEncryptionSettings {
    /**
     * `password`: with a password, asked for or taken from `--password-file` or `IOB_BACKUP_PASSWORD`.
     * `publicKey`: with the public key below, without a password - for unattended backups. Only the private key,
     * which should not be kept on this host, can restore them.
     */
    mode: 'password' | 'publicKey';
    /** The public key of `iobroker backup keygen`, needed for the mode `publicKey` */
    publicKey?: string;
}
