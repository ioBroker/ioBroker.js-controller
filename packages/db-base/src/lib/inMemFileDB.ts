/**
 *      States DB in memory - Server
 *
 *      Copyright 2013-2026 bluefox <dogafox@gmail.com>
 *
 *      MIT License
 *
 */
/// <reference types="@iobroker/types-dev" />

import fs from 'fs-extra';
import path from 'node:path';
import { tools } from '@iobroker/js-controller-common-db';
import type { InternalLogger } from '@iobroker/js-controller-common-db/tools';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { createGzip, gzip as gzipWithCallback } from 'node:zlib';
import type { ChangeLogOptions, ChangePosition, EpochEnd } from './changeLog.js';

const gzip = promisify(gzipWithCallback);

// settings = {
//    change:    function (id, state) {},
//    connected: function (nameOfServer) {},
//    logger: {
//           silly: function (msg) {},
//           debug: function (msg) {},
//           info:  function (msg) {},
//           warn:  function (msg) {},
//           error: function (msg) {}
//    },
//    connection: {
//           dataDir: 'relative path'
//    },
//    auth: null, //unused
//    secure: true/false,
//    certificates: as required by createServer
//    port: 9000,
//    host: localhost
// };
//
interface BackupOptions {
    /** deactivates backup if true */
    disabled: boolean;
    /** minimum number of files */
    files: number;
    hours: number;
    /** minutes */
    period: number;
    path: string;
}

export type MetaObject = Record<string, string>;
export type FileSize = number;

/** Options describing how to connect to the database server */
export interface ConnectionOptions {
    /** Password for authentication, if required */
    pass?: string;
    /** Name of the sentinel master to connect to */
    sentinelName?: string;
    /** array on sentinel */
    host: string | string[];
    /** array on sentinel */
    port: number | number[];
    /** Additional connection options passed to the database driver */
    options: ioBroker.ObjectsDatabaseOptions['options'];
    /** Options forwarded to the JSONL database backend */
    jsonlOptions?: ioBroker.ObjectsDatabaseOptions['jsonlOptions'];
    /** Redis key prefix used by the in-memory server */
    redisNamespace?: string;
    /** Enable more verbose connection logging */
    enhancedLogging?: boolean;
    /** Disable the in-memory file cache and always read files from disk */
    noFileCache?: boolean;
    /** Whether the connection should be secured via TLS */
    secure?: boolean;
    /** Backup configuration */
    backup?: BackupOptions;
    /** relative path to the data dir */
    dataDir?: string;
    /** Interval in milliseconds in which the in-memory states are persisted to disk */
    writeFileInterval?: number;
}

/** ID of the dictionary with the meta values in the dataset */
export const META_ID = '**META**';

/** Meta values with this prefix belong to this host, they are not copied to another one */
const LOCAL_META_PREFIX = 'redundancy.';

/** Position of a change log, as it is stored in the database */
interface StoredPosition extends ChangePosition {
    /** The former epochs that lead to the position */
    history?: EpochEnd[];
    /** Whether the database was closed at exactly this position */
    clean: boolean;
}

/** An entry of a whole copy of a database, with the seconds until it expires */
export type SnapshotEntry = [id: string, value: unknown, expire?: number];

type ChangeFunction<TObject> = (id: string, obj: TObject) => void;

/** Status information about the database */
export interface DbStatus {
    /** Type of the database backend (e.g. file, jsonl, redis) */
    type: 'file' | 'redis' | 'jsonl';
    /** Whether this process runs the database server */
    server: boolean;
}

/** Options describing where the database stores its files */
export interface DbOptions {
    /** Name of the directory used for backups */
    backupDirName: string;
    /** Name of the database file */
    fileName: string;
}

/** Settings accepted by the in-memory database classes and their subclasses */
export interface FileDbSettings<TObject> {
    /** File DB storage options (filled in by the subclass constructor before `super()`) */
    fileDB?: DbOptions;
    /** JSONL DB storage options (only set by the JSONL backend; only the file name is used) */
    jsonlDB?: Pick<DbOptions, 'fileName'>;
    /** Backup options (derived from `connection.backup` by the base constructor) */
    backup?: BackupOptions;
    /** Callback invoked when a value in the database changes */
    change?: ChangeFunction<TObject>;
    /** Callback invoked once the database server is ready */
    connected: (nameOfServer?: string) => void;
    /** Logger instance (or logger configuration) used for all database logging */
    logger?: InternalLogger;
    /** Options describing how to connect to the database server */
    connection: ConnectionOptions;
    /** unused */
    auth?: null;
    /** Whether the server connection should be secured via TLS */
    secure?: boolean;
    /** Port the in-memory server listens on */
    port?: number;
    /** Host the in-memory server binds to */
    host?: string;
    /** logging namespace */
    namespace?: string;
    /** Host name used as a fallback for the logging namespace */
    hostname?: string;
    /** Default ACL applied to newly created objects */
    defaultNewAcl?: {
        object: number;
        state: number;
        file: number;
        owner: ioBroker.ObjectIDs.User;
        ownerGroup: ioBroker.ObjectIDs.Group;
    };
    /** Redis key prefix used by the in-memory server (defaults to "io") */
    redisNamespace?: string;
    /** Namespace used for the message box */
    namespaceMsg?: string;
    /** Namespace used for log messages */
    namespaceLog?: string;
    /** Namespace used for sessions */
    namespaceSession?: string;
    /** Namespace used for meta information */
    metaNamespace?: string;
    /** Redis key prefix used for object meta information (defaults to "meta") */
    namespaceMeta?: string;
}

/**
 * The subscriptions of one client for one type (e.g. objects or states).
 * Patterns without wildcard are looked up directly, so the cost of a publish does not depend on their number
 */
export class SubscriptionList {
    /** Patterns without `*`, they match only the identical ID */
    private readonly exactPatterns = new Set<string>();
    /** Patterns with `*` and their regex */
    private readonly wildcardPatterns = new Map<string, RegExp>();

    /**
     * Add a pattern, does nothing if it is already subscribed
     *
     * @param pattern The pattern to subscribe to
     * @throws if the pattern is not a valid ID pattern
     */
    add(pattern: string): void {
        if (this.exactPatterns.has(pattern) || this.wildcardPatterns.has(pattern)) {
            return;
        }

        // also validates the pattern, thus needed for exact patterns too
        const regex = tools.pattern2RegEx(pattern);

        if (pattern.includes('*')) {
            this.wildcardPatterns.set(pattern, new RegExp(regex));
        } else {
            this.exactPatterns.add(pattern);
        }
    }

    /**
     * Remove a pattern
     *
     * @param pattern The pattern to unsubscribe from
     */
    delete(pattern: string): void {
        this.exactPatterns.delete(pattern);
        this.wildcardPatterns.delete(pattern);
    }

    /**
     * Find a subscribed pattern that matches the given ID, an exact one is preferred
     *
     * @param id The ID to check
     * @returns the matching pattern (compare with `undefined`, a pattern can be an empty string) or undefined
     */
    findMatch(id: string): string | undefined {
        if (this.exactPatterns.has(id)) {
            return id;
        }

        for (const [pattern, regex] of this.wildcardPatterns) {
            if (regex.test(id)) {
                return pattern;
            }
        }

        return undefined;
    }
}

/** A client with its subscriptions per type */
export interface SubscriptionClient {
    /** Subscriptions by type (e.g. objects or states), attached by `handleSubscribe` */
    _subscribe?: Record<string, SubscriptionList>;
}

/**
 * The parent of the class structure, which provides basic JSON storage
 * and general subscription and publish functionality
 */
export class InMemoryFileDB<TObject, THandler extends SubscriptionClient = SubscriptionClient> {
    protected settings: FileDbSettings<TObject>;
    protected change: ChangeFunction<TObject> | undefined;
    protected dataset: Record<string, TObject | MetaObject> = {};
    protected namespace: string;
    private lastSave: null | number = null;
    protected stateTimer: NodeJS.Timeout | null = null;
    /** The save that is running, it never rejects */
    private runningSave: Promise<void> | null = null;
    private callbackSubscriptionClient: SubscriptionClient = {};
    /** Absolute path of the directory with the data */
    readonly dataDir: string;
    private readonly datasetName: string;
    protected log: InternalLogger;
    protected readonly backupDir: string;
    /** Positions of the change logs when the database was opened */
    private readonly storedPositions = new Map<string, StoredPosition>();
    /** Clients can only read, as this database is a copy or is just being given away */
    protected isReadOnly = false;
    /** Get a promise if the last change has to reach the copy on the other host before its writer gets an answer */
    waitForCopy: (() => Promise<void> | null) | null = null;

    /**
     * @param settings Settings for the database, the connection and backups
     */
    constructor(settings: FileDbSettings<TObject>) {
        this.settings = settings;

        this.change = this.settings.change;

        this.namespace = this.settings.namespace || '';

        // A copy, because the options are normalized (e.g. the period is converted to milliseconds), and
        // `connection` belongs to the caller: it is a part of the configuration from iobroker.json
        this.settings.backup = {
            ...(this.settings.connection.backup || {
                disabled: false, // deactivates
                files: 24, // minimum number of files
                hours: 48, // hours
                period: 120, // minutes
                path: '', // use default path
            }),
        };
        const backup: BackupOptions = this.settings.backup;

        this.dataDir = this.settings.connection.dataDir || tools.getDefaultDataDir();
        if (!path.isAbsolute(this.dataDir)) {
            this.dataDir = path.normalize(path.join(tools.getControllerDir(), this.dataDir));
        }
        this.dataDir = this.dataDir.replace(/\\/g, '/');

        const fileDbOptions = this.settings.fileDB;
        if (!fileDbOptions) {
            throw new Error(`${this.namespace} No fileDB storage options were provided`);
        }
        const fileName = this.settings.jsonlDB ? this.settings.jsonlDB.fileName : fileDbOptions.fileName;
        this.datasetName = path.join(this.dataDir, fileName);
        const parts = path.dirname(this.datasetName);
        fs.ensureDirSync(parts);

        this.backupDir = backup.path || path.join(this.dataDir, fileDbOptions.backupDirName);

        this.log = tools.getLogger(this.settings.logger);

        if (!backup.disabled) {
            try {
                this.initBackupDir();
            } catch (e) {
                this.log.error(
                    `Database backups are disabled, because backup directory could not be initialized: ${e.message}`,
                );
                this.log.error(
                    'This leads to an increased risk of data loss, please check that the configured backup directory is available and restart the controller',
                );
                backup.disabled = true;
            }
        }

        this.log.debug(`${this.namespace} Data File: ${this.datasetName}`);
    }

    /**
     * Open the database by loading the dataset from disk
     */
    async open(): Promise<void> {
        // load values from file
        this.dataset = await this.loadDataset(this.datasetName);
        this._onOpen();
    }

    /** The content was loaded, clients cannot connect yet */
    protected _onOpen(): void {
        this._loadPositions();
    }

    /** Whether the changes of this database were logged for a copy on another host */
    protected get isReplicated(): boolean {
        return this.storedPositions.size > 0;
    }

    /**
     * Read the positions of the change logs. From now on they are not valid anymore: whoever opened this database can
     * change it without a log (e.g. the CLI while the controller does not run), or it can end without closing it
     */
    private _loadPositions(): void {
        const meta = this._getMetaDict();
        for (const key of Object.keys(meta)) {
            if (key.startsWith(LOCAL_META_PREFIX)) {
                const position: StoredPosition = JSON.parse(meta[key]);
                this.storedPositions.set(key.substring(LOCAL_META_PREFIX.length), position);
                if (position.clean) {
                    this._storePosition(key.substring(LOCAL_META_PREFIX.length), position, false, position.history);
                }
            }
        }
    }

    /**
     * Get the position to start a change log from, with its history
     *
     * @param channel name of the log
     */
    protected _getStoredPosition(channel: string): Pick<ChangeLogOptions, 'position' | 'history'> {
        const stored = this.storedPositions.get(channel);
        const { epoch = 0, epochId = '', seq = 0, formerEpochId, clean = false, history } = stored ?? {};
        // Without a clean end the content can have more changes than the position says. Its number still tells how new
        // it is, but nobody shares it
        const position = clean
            ? { epoch, epochId, seq, formerEpochId }
            : { epoch, epochId: randomUUID(), seq, formerEpochId: formerEpochId ?? (epochId || undefined) };
        return { position, history };
    }

    /**
     * Store the position of a change log
     *
     * @param channel name of the log
     * @param position current position
     * @param clean whether nothing changes anymore before the database is closed
     * @param history the former epochs that lead to the position
     */
    protected _storePosition(channel: string, position: ChangePosition, clean: boolean, history?: EpochEnd[]): void {
        const { epoch, epochId, seq, formerEpochId } = position;
        const meta = this.dataset[META_ID] ?? {};
        const key = LOCAL_META_PREFIX + channel;
        const text = JSON.stringify({ epoch, epochId, seq, formerEpochId, clean, history } satisfies StoredPosition);
        if (meta[key] !== text) {
            meta[key] = text;
            // Make sure the object gets re-written, especially when using an external DB
            this.dataset[META_ID] = meta;
        }
    }

    /**
     * Get everything in blocks for a whole copy on another host
     *
     * The database can change between two blocks, a change may be in the copy or not. So the changes since the start
     * have to be applied to the copy afterwards. The values of a block must be serialized before the next change
     *
     * @param blockSize number of entries of a block
     */
    *_createSnapshot(blockSize = 500): Generator<SnapshotEntry[]> {
        const ids = Object.keys(this.dataset);
        for (let i = 0; i < ids.length; i += blockSize) {
            const block: SnapshotEntry[] = [];
            for (const id of ids.slice(i, i + blockSize)) {
                const value = this.dataset[id];
                if (id === META_ID) {
                    block.push([id, this._getSharedMeta(value as MetaObject)]);
                } else if (value !== undefined) {
                    const expire = this._getExpire(id);
                    block.push(expire ? [id, value, expire] : [id, value]);
                }
            }
            yield block;
        }
    }

    /** Get the dictionary with the meta values */
    private _getMetaDict(): MetaObject {
        return (this.dataset as Record<string, MetaObject>)[META_ID] ?? {};
    }

    /**
     * Get the meta values that do not belong to this host only
     *
     * @param meta all meta values
     */
    private _getSharedMeta(meta: MetaObject = {}): MetaObject {
        return Object.fromEntries(Object.entries(meta).filter(([key]) => !key.startsWith(LOCAL_META_PREFIX)));
    }

    /**
     * Replace the meta values by the ones of another host
     *
     * @param meta the new values
     */
    protected _replaceMeta(meta: MetaObject = {}): void {
        const own = this._getMetaDict();
        const result: MetaObject = { ...meta };
        for (const key of Object.keys(own)) {
            if (key.startsWith(LOCAL_META_PREFIX)) {
                result[key] = own[key];
            }
        }
        this.dataset[META_ID] = result;
        for (const key of Object.keys(meta)) {
            if (meta[key] !== own[key]) {
                setImmediate(() => this.publishAll('meta', key, meta[key]));
            }
        }
    }

    /**
     * Get the seconds until a value expires
     *
     * @param _id ID of the value
     */
    protected _getExpire(_id: string): number | undefined {
        return undefined;
    }

    /**
     * Refuse or allow the changes of all clients
     *
     * @param isReadOnly whether clients can only read
     */
    _setReadOnly(isReadOnly: boolean): void {
        this.isReadOnly = isReadOnly;
    }

    /**
     * Store the whole content in a compressed file, in the format of the backups
     *
     * @param dir the directory
     */
    async _saveCopy(dir: string): Promise<void> {
        const content = gzip(JSON.stringify(this.dataset));
        await fs.outputFile(path.join(dir, `${this.settings.fileDB!.fileName}.gz`), await content);
    }

    /**
     * Loads a dataset file
     *
     * @param datasetName Filename of the file to load
     * @returns obj read data, normally as object
     */
    async loadDatasetFile(datasetName: string): Promise<Record<string, TObject>> {
        if (!(await fs.pathExists(datasetName))) {
            throw new Error(`Database file ${datasetName} does not exists.`);
        }
        return fs.readJSON(datasetName);
    }

    /**
     * Loads the dataset including pot. Fallback handling
     *
     * @param datasetName Filename of the file to load
     * @returns obj dataset read as object
     */
    async loadDataset(datasetName: string): Promise<Record<string, TObject>> {
        let ret = {};
        try {
            ret = await this.loadDatasetFile(datasetName);

            // loading worked, make sure that "bak" File is not broken
            try {
                await fs.readJSON(`${datasetName}.bak`);
            } catch (e) {
                this.log.info(
                    `${this.namespace} Rewrite bak file, because error on verify ${datasetName}.bak: ${e.message}`,
                );
                try {
                    const jsonString = JSON.stringify(ret);
                    await fs.writeFile(`${datasetName}.bak`, jsonString);
                } catch (e) {
                    this.log.error(`${this.namespace} Cannot save ${datasetName}.bak: ${e.message}`);
                }
            }
        } catch (err) {
            this.log.error(`${this.namespace} Cannot load ${datasetName}: ${err.message}. We try last Backup!`);

            try {
                ret = await this.loadDatasetFile(`${datasetName}.bak`);

                // it worked, lets overwrite old file and store the broken one for pot. forensic check
                try {
                    if (await fs.pathExists(datasetName)) {
                        try {
                            await fs.move(datasetName, `${datasetName}.broken`, { overwrite: true });
                        } catch (e) {
                            this.log.error(
                                `${this.namespace} Cannot copy the broken file ${datasetName} to ${datasetName}.broken ${e.message}`,
                            );
                        }
                        try {
                            await fs.writeFile(datasetName, JSON.stringify(ret));
                        } catch (e) {
                            this.log.error(
                                `${this.namespace} Cannot restore backup file as new main ${datasetName}: ${e.message}`,
                            );
                        }
                    }
                } catch {
                    // ignore, file does not exist
                }
            } catch (err) {
                this.log.error(
                    `${this.namespace} Cannot load ${datasetName}.bak: ${err.message}. Continue with empty dataset!`,
                );
                this.log.error(
                    `${this.namespace} If this is no Migration or initial start please restore the last backup from ${this.backupDir}`,
                );
            }
        }
        return ret;
    }

    /**
     * Normalize the backup settings and create the backup directory
     */
    initBackupDir(): void {
        // Create backup directory
        fs.ensureDirSync(this.backupDir);

        const backup = this.settings.backup;
        if (!backup) {
            return;
        }
        // Interval in minutes => to milliseconds
        backup.period = backup.period === undefined ? 120 : parseInt(String(backup.period));
        if (isNaN(backup.period)) {
            backup.period = 120;
        }
        // Node.js timeouts overflow after roughly 24 days, defaulting to 1 millisecond, which causes chaos.
        // If a user configured the backup this way, we use our default of 120 minutes instead.
        const maxTimeoutMinutes = Math.floor((2 ** 31 - 1) / 60000);
        if (backup.period > maxTimeoutMinutes) {
            this.log.warn(
                `${this.namespace} Configured backup period ${backup.period} is larger than the supported maximum of ${maxTimeoutMinutes} minutes. Defaulting to 120 minutes.`,
            );
            backup.period = 120;
        }
        backup.period *= 60_000;

        backup.files = backup.files === undefined ? 24 : parseInt(String(backup.files));
        if (isNaN(backup.files)) {
            backup.files = 24;
        }

        backup.hours = backup.hours === undefined ? 48 : parseInt(String(backup.hours));
        if (isNaN(backup.hours)) {
            backup.hours = 48;
        }
    }

    /**
     * Subscribe a client to changes matching the given pattern
     *
     * @param client The client to register the subscription for
     * @param type The subscription type (e.g. objects or states)
     * @param pattern One or more patterns to subscribe to
     */
    handleSubscribe(client: SubscriptionClient, type: string, pattern: string | string[]): void {
        client._subscribe ||= {};
        client._subscribe[type] ||= new SubscriptionList();

        const s = client._subscribe[type];

        if (pattern instanceof Array) {
            pattern.forEach(p => s.add(p));
        } else {
            s.add(pattern);
        }
    }

    /**
     * Remove a client's subscription for the given pattern
     *
     * @param client The client whose subscription should be removed
     * @param type The subscription type (e.g. objects or states)
     * @param pattern One or more patterns to unsubscribe from
     * @param cb Called once the subscription has been removed
     */
    handleUnsubscribe(
        client: SubscriptionClient,
        type: string,
        pattern: string | string[],
        cb?: () => void,
    ): void | Promise<void> {
        const s = client?._subscribe?.[type];
        if (s) {
            if (pattern instanceof Array) {
                pattern.forEach(p => s.delete(p));
            } else {
                s.delete(pattern);
            }
        }

        return tools.maybeCallback(cb);
    }

    /**
     * Publish a change to a single client. Must be implemented by a subclass that handles client communication.
     *
     * @param _client The client to publish to
     * @param _type The change type (e.g. objects or states)
     * @param _id The ID of the changed object or state
     * @param _obj The new value of the object or state
     * @param _serialize returns `obj` as JSON, serialized once for all clients of this publish
     */
    publishToClients(
        _client: SubscriptionClient,
        _type: string,
        _id: string,
        _obj: TObject | string | null | FileSize | MetaObject,
        _serialize: () => string,
    ): number {
        throw new Error('no communication handling implemented');
    }

    /**
     * Delete outdated backup files according to the configured retention settings
     *
     * @param baseFilename Base file name of the backups that should be pruned
     */
    deleteOldBackupFiles(baseFilename: string): void {
        // delete files only if settings.backupNumber is not 0
        let files = fs.readdirSync(this.backupDir);
        files.sort();
        const limit = Date.now() - (this.settings.backup?.hours ?? 48) * 3600000;

        files = files.filter(f => f.endsWith(`${baseFilename}.gz`));

        while (files.length > (this.settings.backup?.files ?? 24)) {
            const file = files.shift();
            if (!file) {
                continue;
            }
            // extract time
            const ms = new Date(`${file.substring(0, 10)} ${file.substring(11, 16).replace('-', ':')}:00`).getTime();
            if (limit > ms) {
                try {
                    fs.unlinkSync(path.join(this.backupDir, file));
                } catch (e) {
                    this.log.error(
                        `${this.namespace} Cannot delete file "${path.join(this.backupDir, file)}: ${e.message}`,
                    );
                }
            }
        }
    }

    /**
     * Format a timestamp into a "YYYY-MM-DD_HH-MM-SS" string used for backup file names
     *
     * @param date Timestamp in milliseconds
     */
    getTimeStr(date: number): string {
        const dateObj = new Date(date);

        let text = `${dateObj.getFullYear().toString()}-`;
        let v = dateObj.getMonth() + 1;
        if (v < 10) {
            text += '0';
        }
        text += `${v.toString()}-`;

        v = dateObj.getDate();
        if (v < 10) {
            text += '0';
        }
        text += `${v.toString()}_`;

        v = dateObj.getHours();
        if (v < 10) {
            text += '0';
        }
        text += `${v.toString()}-`;

        v = dateObj.getMinutes();
        if (v < 10) {
            text += '0';
        }
        text += v.toString();

        return text;
    }

    /**
     * Handle saving the dataset incl. backups
     */
    async saveState(): Promise<void> {
        // e.g. the end of the process while the timer is saving: two at the same time would take the new file from each other
        while (this.runningSave) {
            await this.runningSave;
        }
        const save = this._saveState();
        this.runningSave = save.then(
            () => {},
            () => {},
        );
        try {
            await save;
        } finally {
            this.runningSave = null;
        }
    }

    /**
     * Save the dataset incl. backups, only called by saveState()
     */
    private async _saveState(): Promise<void> {
        try {
            const jsonString = await this.saveDataset();

            if (!this.settings.backup?.disabled && jsonString) {
                this.saveBackup(jsonString);
            }
        } finally {
            if (this.stateTimer) {
                clearTimeout(this.stateTimer);
                this.stateTimer = null;
            }
        }
    }

    /**
     * Saves the dataset into File incl. handling of a fallback backup file
     *
     * @returns dataset JSON string of the complete dataset to also be stored into a compressed backup file
     */
    async saveDataset(): Promise<string> {
        const jsonString = JSON.stringify(this.dataset);

        try {
            await fs.writeFile(`${this.datasetName}.new`, jsonString);
        } catch (e) {
            this.log.error(`${this.namespace} Cannot save Dataset to ${this.datasetName}.new: ${e.message}`);
            return jsonString;
        }

        let bakOk = true;
        try {
            if (await fs.pathExists(this.datasetName)) {
                try {
                    await fs.move(this.datasetName, `${this.datasetName}.bak`, { overwrite: true });
                } catch (e) {
                    bakOk = false;
                    this.log.error(`${this.namespace} Cannot backup file ${this.datasetName}.bak: ${e.message}`);
                }
            } else {
                bakOk = false;
            }
        } catch {
            bakOk = false;
            // ignore, file does not exist
        }

        try {
            await fs.move(`${this.datasetName}.new`, this.datasetName, { overwrite: true });
        } catch (e) {
            this.log.error(
                `${this.namespace} Cannot move ${this.datasetName}.new to ${this.datasetName}: ${e.message}. Try direct write as fallback`,
            );
            try {
                await fs.writeFile(this.datasetName, jsonString);
            } catch (e) {
                this.log.error(`${this.namespace} Cannot directly write Dataset to ${this.datasetName}: ${e.message}`);
                return jsonString;
            }
        }

        if (!bakOk) {
            // it seems the bak File is not successfully there, write current content again
            try {
                await fs.writeFile(`${this.datasetName}.bak`, jsonString);
            } catch (e) {
                this.log.error(`${this.namespace} Cannot save ${this.datasetName}.bak: ${e.message}`);
            }
        }

        return jsonString;
    }

    /**
     * Stores a compressed backup of the DB in definable intervals
     *
     * @param jsonString JSON string of the complete dataset to also be stored into a compressed backup file
     */
    saveBackup(jsonString: string): void {
        // save files for the last x hours
        const now = Date.now();

        // makes backups only if settings.backupInterval is not 0
        const fileName = this.settings.fileDB?.fileName;
        if (
            fileName &&
            this.settings.backup?.period &&
            (!this.lastSave || now - this.lastSave > this.settings.backup.period)
        ) {
            this.lastSave = now;
            const backFileName = path.join(this.backupDir, `${this.getTimeStr(now)}_${fileName}.gz`);

            try {
                if (!fs.existsSync(backFileName)) {
                    const output = fs.createWriteStream(backFileName);
                    output.on('error', err => {
                        this.log.error(`${this.namespace} Cannot save ${this.datasetName}: ${err.stack}`);
                    });

                    const compress = createGzip();
                    /* The following line will pipe everything written into compress to the file stream */
                    compress.pipe(output);
                    /* Since we're piped through the file stream, the following line will do:
                       'Hello World!'->gzip compression->file which is the desired effect */
                    compress.write(jsonString);
                    compress.end();

                    // analyse older files
                    this.deleteOldBackupFiles(fileName);
                }
            } catch (e) {
                this.log.error(`${this.namespace} Cannot save backup ${backFileName}: ${e.message}`);
            }
        }
    }

    /**
     * Get the current status of the database
     */
    getStatus(): DbStatus {
        return { type: 'file', server: true };
    }

    /**
     * Get the currently connected clients. Subclasses override this to return the real clients.
     */
    getClients(): Record<string, THandler> {
        return {};
    }

    /**
     * Publish a change to all connected clients and local subscribers
     *
     * @param type The change type (e.g. objects or states)
     * @param id The ID of the changed object or state
     * @param obj The new value of the object or state
     */
    publishAll(type: string, id: string, obj: TObject | string | null | FileSize | MetaObject): number {
        if (id === undefined) {
            this.log.error(`${this.namespace} Can not publish empty ID`);
            return 0;
        }

        const clients = this.getClients();
        let publishCount = 0;

        // Serialized once for all clients, and only if one of them subscribed to it: an object like
        // `system.repositories` is tens of MB as JSON, so each client serializing it again cost that much more
        let serialized: string | undefined;
        const serialize = (): string => (serialized ??= JSON.stringify(obj));

        if (clients && typeof clients === 'object') {
            for (const i of Object.keys(clients)) {
                publishCount += this.publishToClients(clients[i], type, id, obj, serialize);
            }
        }

        // local subscriptions
        if (this.change && this.callbackSubscriptionClient._subscribe?.[type]?.findMatch(id) !== undefined) {
            // @ts-expect-error we have checked 1 line above
            setImmediate(() => this.change(id, obj));
        }

        return publishCount;
    }

    /**
     * Destructor of the class. Called when shutting down to persist state and clear timers.
     */
    async destroy(): Promise<void> {
        if (this.stateTimer) {
            clearTimeout(this.stateTimer);
            await this.saveState();
        }
    }
}
