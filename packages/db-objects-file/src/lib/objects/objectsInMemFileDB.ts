/**
 *      Object DB in memory - Server
 *
 *      Copyright 2013-2026 bluefox <dogafox@gmail.com>
 *
 *      MIT License
 *
 */
/// <reference types="@iobroker/types-dev" />

import fs from 'fs-extra';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
    ChangeLog,
    InMemoryFileDB,
    META_ID,
    type ChangeLogOptions,
    type ChangePosition,
    type EpochEnd,
    type ChangeRecord,
    type FileDbSettings,
    type MetaObject,
    type SnapshotEntry,
    type SubscriptionClient,
} from '@iobroker/db-base';
import { tools } from '@iobroker/db-base';
import { objectsUtils as utils } from '@iobroker/db-objects-redis';
import deepClone from 'deep-clone';

/** Options accepted by the file access methods (or, for writes, a mime type string) */
interface FileAccessOptions {
    /** Access control list / permission context (cleared internally before use) */
    acl?: {
        owner: ioBroker.ObjectIDs.User;
        ownerGroup: ioBroker.ObjectIDs.Group;
        file: {
            read?: boolean;
            write?: boolean;
            permissions?: number;
        }; // 0x644
    } | null;
    /** User that owns a newly created file, or the user whose access is being checked */
    user?: ioBroker.ObjectIDs.User;
    /** Group that owns a newly created file */
    group?: ioBroker.ObjectIDs.Group;
    /** Groups the requesting user belongs to (used for permission checks) */
    groups?: ioBroker.ObjectIDs.Group[];
    /** File permission bitmask for a newly created file */
    mode?: number;
    /** Explicit mime type to store with the file */
    mimeType?: string;
    /** Bypass the in-memory file cache and read from disk */
    noFileCache?: boolean;
    /** Whether directory listings should be filtered by the user's permissions */
    filter?: boolean;
}

/** Metadata stored alongside a file */
export interface FileOptions {
    /** Timestamp (ms) when the file was created */
    createdAt?: number;
    /** Access control list of the file */
    acl: ioBroker.FileACL;
    /** The mime type of the file */
    mimeType: string;
    /** Whether the file content is binary */
    binary?: boolean;
    /** Timestamp (ms) when the file was last modified */
    modifiedAt?: number;
    /** File system stats of the file */
    stats?: fs.Stats;
}

/** A change of the objects database, as it is sent to a copy on another host */
export type ObjectChange =
    | {
          /** An object was written */
          op: 'set';
          /** ID of the object */
          id: string;
          /** The object as it is stored */
          object: ioBroker.AnyObject | ioBroker.DesignObject | MetaObject;
      }
    | {
          /** An object was deleted */
          op: 'del';
          /** ID of the object */
          id: string;
      }
    | {
          /** A meta value was written */
          op: 'meta';
          /** ID of the meta value */
          id: string;
          /** The value */
          value: string;
      }
    | {
          /** Nothing has changed, but a new master has started its epoch */
          op: 'epoch';
      };

/**
 * A change of the files, as it is sent to a copy on another host.
 *
 * It does not hold the content of a file: a few large files would push everything else out of the log. The content is
 * read when the change is sent (`_getFileContent`) and can be newer than the change by then. That is fine, as the
 * change that made it newer follows. For the same reason renaming is a deletion and new files, the old name is gone
 */
export type FileChange =
    | {
          /** A file was written */
          op: 'write';
          /** ID of the object owning the file */
          id: string;
          /** Name of the file */
          name: string;
          /** Owner, permissions, mime type, ... of the file, missing if the file is only known on the disk */
          options?: FileOptions;
      }
    | {
          /** Only owner, permissions, ... of a file were changed */
          op: 'options';
          /** ID of the object owning the file */
          id: string;
          /** Name of the file */
          name: string;
          /** Owner, permissions, mime type, ... of the file */
          options: FileOptions;
      }
    | {
          /** A file or directory was deleted */
          op: 'unlink';
          /** ID of the object owning the file */
          id: string;
          /** Name of the file or directory */
          name: string;
      }
    | {
          /** Nothing has changed, but a new master has started its epoch */
          op: 'epoch';
      };

/** A file, as it is compared for a whole copy on another host */
export interface FileInfo {
    /** ID of the object owning the file */
    id: string;
    /** Name of the file */
    name: string;
    /** Owner, permissions, mime type, ... of the file, missing if the file is only known on the disk */
    options?: FileOptions;
    /** Hash of the content, missing if there is no such file on the disk but only its options */
    hash?: string;
}

/** Name of the file with the options of all files of an ID */
const OPTIONS_FILE = '_data.json';

/**
 * Get the paths of all files in a directory and its subdirectories
 *
 * @param dir the directory
 */
function getAllFiles(dir: string): string[] {
    let results: string[] = [];
    const list = fs.readdirSync(dir);
    list.forEach(file => {
        file = `${dir}/${file}`;
        try {
            if (fs.statSync(file).isDirectory()) {
                /* Recurse into a subdirectory */
                results = results.concat(getAllFiles(file));
            } else {
                /* Is a file */
                results.push(file);
            }
        } catch {
            // nobody can read it, e.g. a link to something that does not exist anymore. The others count
        }
    });
    return results;
}

/**
 * Whether a file is the given one or belongs to the given directory, not to a sibling with the same prefix
 * (e.g. "demo-next" to "demo")
 *
 * @param name name of the file
 * @param parent name of the file or directory, empty for the root directory
 */
function isSameOrBelow(name: string, parent: string): boolean {
    return !parent || name === parent || name.startsWith(`${parent}/`);
}

/**
 * This class inherits InMemoryFileDB class and adds all relevant logic for objects
 * including the available methods for use by js-controller directly
 */
export class ObjectsInMemoryFileDB<THandler extends SubscriptionClient> extends InMemoryFileDB<
    ioBroker.AnyObject | ioBroker.DesignObject,
    THandler
> {
    private readonly META_ID = META_ID;
    protected readonly fileOptions: { [id: string]: { [fileName: string]: FileOptions } } = {};
    private readonly files: { [id: string]: { [fileName: string]: string | Buffer } } = {};
    private writeTimer: NodeJS.Timeout | null = null;
    private writeIds: string[] = [];
    protected readonly defaultNewAcl: {
        object: number;
        state: number;
        file: number;
        owner: ioBroker.ObjectIDs.User;
        ownerGroup: ioBroker.ObjectIDs.Group;
    } | null;
    private readonly writeFileInterval: number;
    protected readonly objectsDir: string;
    // cached meta information for file operations
    private existingMetaObjects: Record<string, boolean> = {};
    /** Changes of the objects for the copy of this database on another host, only with redundancy */
    protected objectLog: ChangeLog<ObjectChange> | null = null;
    /** Changes of the files, separate from the objects so that large files do not delay them */
    protected fileLog: ChangeLog<FileChange> | null = null;

    /**
     * @param settings Settings for the objects database
     */
    constructor(settings: FileDbSettings<ioBroker.AnyObject | ioBroker.DesignObject>) {
        settings.fileDB ??= {
            fileName: 'objects.json',
            backupDirName: 'backup-objects',
        };
        super(settings);

        this.change ||= id => {
            this.log.silly(`${this.namespace} objects change: ${id} ${JSON.stringify(this.change)}`);
        };

        this.defaultNewAcl = this.settings.defaultNewAcl || null;
        this.namespace = this.settings.namespace || this.settings.hostname || '';
        this.writeFileInterval =
            this.settings.connection && typeof this.settings.connection.writeFileInterval === 'number'
                ? this.settings.connection.writeFileInterval
                : 5_000;
        if (!settings.jsonlDB) {
            this.log.silly(`${this.namespace} Objects DB uses file write interval of ${this.writeFileInterval} ms`);
        }

        this.objectsDir = path.join(this.dataDir, 'files');

        // init default new acl
        const configObj: ioBroker.SystemConfigObject = this.dataset['system.config'] as ioBroker.SystemConfigObject;
        if (configObj?.common?.defaultNewAcl) {
            this.defaultNewAcl = deepClone(configObj.common.defaultNewAcl);
        }
    }

    /**
     * Normalize a file name by collapsing slashes and backslashes into a single forward slash
     *
     * @param name The file name to normalize
     */
    _normalizeFilename(name: string): string {
        return name ? name.replace(/[/\\]+/g, '/') : name;
    }

    // -------------- FILE FUNCTIONS -------------------------------------------
    /**
     * Schedule writing the file settings (_data.json) to disk
     *
     * @param id The object ID whose file settings should be saved, or a boolean used as the force flag
     * @param force If true, write the settings immediately instead of debounced
     */
    _saveFileSettings(id?: string | boolean, force?: boolean): void {
        if (typeof id === 'boolean') {
            force = id;
            id = undefined;
        }

        if (id !== undefined && !this.writeIds.includes(id)) {
            this.writeIds.push(id);
        }

        if (this.writeTimer) {
            clearTimeout(this.writeTimer);
        }

        // if store immediately
        if (force) {
            this.writeTimer = null;
            // Store dirs description
            for (const writeId of this.writeIds) {
                const location = path.join(this.objectsDir, writeId, '_data.json');
                try {
                    if (fs.existsSync(path.join(this.objectsDir, writeId))) {
                        fs.writeFileSync(location, JSON.stringify(this.fileOptions[writeId]));
                    }
                } catch (e) {
                    this.log.error(`${this.namespace} Cannot write files: ${location}: ${e.message}`);
                }
            }
            this.writeIds = [];
        } else {
            this.writeTimer = setTimeout(() => {
                // Store dirs description
                for (const writeId of this.writeIds) {
                    const location = path.join(this.objectsDir, writeId, '_data.json');
                    try {
                        fs.writeFileSync(location, JSON.stringify(this.fileOptions[writeId]));
                    } catch (e) {
                        this.log.error(`${this.namespace} Cannot write files: ${location}: ${e.message}`);
                    }
                }
                this.writeIds = [];
            }, 1_000);
        }
    }

    /**
     * Load the file settings (_data.json) for the given object ID into memory
     *
     * @param id The object ID whose file settings should be loaded
     */
    _loadFileSettings(id: string): void {
        if (!this.fileOptions[id]) {
            const location = path.join(this.objectsDir, id, '_data.json');
            if (fs.existsSync(location)) {
                try {
                    this.fileOptions[id] = fs.readJSONSync(location);
                } catch (e) {
                    this.log.error(`${this.namespace} Cannot parse ${location}: ${e.message}`);
                    this.fileOptions[id] = {};
                }
                let corrected = false;
                Object.keys(this.fileOptions[id]).forEach(filename => {
                    const normalized = this._normalizeFilename(filename);
                    if (normalized !== filename) {
                        const options = this.fileOptions[id][filename];
                        delete this.fileOptions[id][filename];
                        this.fileOptions[id][normalized] = options;
                        corrected = true;
                    }
                    if (corrected) {
                        try {
                            fs.writeFileSync(location, JSON.stringify(this.fileOptions[id]));
                        } catch (e) {
                            this.log.error(`${this.namespace} Cannot write files: ${location}: ${e.message}`);
                        }
                    }
                });
            } else {
                this.fileOptions[id] = {};
            }
        }
    }

    /**
     * Synchronize the in-memory file metadata with the files actually present on disk (server only)
     *
     * @param limitId Optional object ID to limit the synchronization to
     */
    syncFileDirectory(limitId?: string): { numberSuccess: number; notifications: string[] } {
        const resNotifies: string[] = [];
        let resSynced = 0;

        const res = this._getObjectView('system', 'meta', null);

        // collect meta ids to generate warning if non-existing
        const metaIds = res.rows.map(obj => obj.id).filter(id => !limitId || limitId === id);

        if (!fs.existsSync(this.objectsDir)) {
            return {
                numberSuccess: resSynced,
                notifications: resNotifies,
            };
        }
        const baseDirs = fs.readdirSync(this.objectsDir);
        baseDirs.forEach(dir => {
            let dirSynced = 0;
            if (dir === '..' || dir === '.') {
                return;
            }
            const dirPath = path.join(this.objectsDir, dir);
            const stat = fs.statSync(dirPath);
            if (!stat.isDirectory()) {
                return;
            }
            if (limitId && dir !== limitId) {
                return;
            }
            if (!metaIds.includes(dir)) {
                resNotifies.push(
                    `Ignoring Directory "${dir}" because officially not created as meta object. Please remove directory!`,
                );
                return;
            }
            this._loadFileSettings(dir);
            const files = getAllFiles(dirPath);
            files.forEach(file => {
                const localFile = file.substr(dirPath.length + 1);
                if (localFile === '_data.json') {
                    return;
                }
                if (!this.fileOptions[dir][localFile]) {
                    const fileStat = fs.statSync(file);
                    const ext = path.extname(localFile);
                    const mime = utils.getMimeType(ext);
                    const _mimeType = mime.mimeType;
                    const isBinary = mime.isBinary;

                    this.fileOptions[dir][localFile] = {
                        createdAt: fileStat.ctimeMs,
                        acl: {
                            owner: this.defaultNewAcl?.owner || utils.CONSTS.SYSTEM_ADMIN_USER,
                            ownerGroup: this.defaultNewAcl?.ownerGroup || utils.CONSTS.SYSTEM_ADMIN_GROUP,
                            permissions:
                                this.defaultNewAcl?.file ||
                                utils.CONSTS.ACCESS_USER_RW |
                                    utils.CONSTS.ACCESS_GROUP_READ |
                                    utils.CONSTS.ACCESS_EVERY_READ, // 0x644
                        },
                        mimeType: _mimeType,
                        binary: isBinary,
                        modifiedAt: fileStat.mtimeMs,
                    };
                    this.fileLog?.append({
                        op: 'write',
                        id: dir,
                        name: localFile,
                        options: this.fileOptions[dir][localFile],
                    });
                    dirSynced++;
                }
            });
            this._saveFileSettings(dir);
            resSynced += dirSynced;
            if (dirSynced) {
                resNotifies.push(`Added ${dirSynced} Files in Directory "${dir}"`);
            }
        });
        return {
            numberSuccess: resSynced,
            notifications: resNotifies,
        };
    }

    /**
     * Write a file into an object's file storage (used by the server)
     *
     * @param id The object ID owning the file
     * @param name The file name
     * @param data The file content
     * @param options Optional write options, or the mime type as a string
     */
    _writeFile(id: string, name: string, data: Buffer | string, options?: FileAccessOptions | string): void {
        if (typeof options === 'string') {
            options = { mimeType: options };
        }
        if (options?.acl) {
            options.acl = null;
        }

        const _path = utils.sanitizePath(id, name);
        id = _path.id;
        name = _path.name;

        options ||= {};

        this._loadFileSettings(id);

        this.files[id] ||= {};

        try {
            if (!fs.existsSync(this.objectsDir)) {
                fs.mkdirSync(this.objectsDir);
            }
            if (!fs.existsSync(path.join(this.objectsDir, id))) {
                fs.mkdirSync(path.join(this.objectsDir, id));
            }
        } catch (e) {
            this.log.error(
                `${this.namespace} Cannot create directories: ${path.join(this.objectsDir, id)}: ${e.message}`,
            );
            this.log.error(
                `${this.namespace} Check the permissions! Or run installation fixer or "iobroker fix" command!`,
            );
            throw e;
        }

        const ext = path.extname(name);
        const mime = utils.getMimeType(ext);
        const _mimeType = mime.mimeType;
        const isBinary = mime.isBinary;

        // stored after the file was written, so a file that cannot be written does not leave its options behind
        const fileOptions = deepClone(this.fileOptions[id][name]) || ({ createdAt: Date.now() } as FileOptions);
        fileOptions.acl ||= {
            owner: options.user || this.defaultNewAcl?.owner || utils.CONSTS.SYSTEM_ADMIN_USER,
            ownerGroup: options.group || this.defaultNewAcl?.ownerGroup || utils.CONSTS.SYSTEM_ADMIN_GROUP,
            permissions:
                options.mode ||
                this.defaultNewAcl?.file ||
                utils.CONSTS.ACCESS_USER_RW | utils.CONSTS.ACCESS_GROUP_READ | utils.CONSTS.ACCESS_EVERY_READ, // 0x644
        };

        fileOptions.mimeType = options.mimeType || _mimeType;
        fileOptions.binary = isBinary;
        fileOptions.acl.ownerGroup ||= this.defaultNewAcl?.ownerGroup || utils.CONSTS.SYSTEM_ADMIN_GROUP;
        fileOptions.modifiedAt = Date.now();

        try {
            // Create directories if complex structure
            fs.ensureDirSync(path.join(this.objectsDir, id, path.dirname(name)));
            // Store file
            fs.writeFileSync(path.join(this.objectsDir, id, name), data, {
                flag: 'w',
                encoding: isBinary ? 'binary' : 'utf8',
            });
            this.fileOptions[id][name] = fileOptions;

            if (isBinary) {
                // Reload by read
                delete this.files[id][name];
            } else {
                this.files[id][name] = data;
            }

            // Store dir description
            this._saveFileSettings(id);
        } catch (e) {
            this.log.error(
                `${this.namespace} Cannot write files: ${path.join(this.objectsDir, id, name)}: ${e.message}`,
            );
            throw e;
        }
        this.fileLog?.append({ op: 'write', id, name, options: fileOptions });
        this._publishFile(id, name, Buffer.byteLength(data));
    }

    /**
     * Publish the change of a file
     *
     * @param id The object ID owning the file
     * @param name The file name
     * @param size The new size of the file, null if it was deleted
     */
    private _publishFile(id: string, name: string, size: number | null): void {
        setImmediate(() => {
            // publish event in states
            this.log.silly(`${this.namespace} memory publish ${id} ${JSON.stringify({ name, file: true, size })}`);
            this.publishAll('files', `${id}$%$${name}`, size);
        });
    }

    /**
     * Set owner, permissions, mime type, ... of a file (used by the server)
     *
     * @param id The object ID owning the file
     * @param name The file name
     * @param options The options to store
     */
    _setFileOptions(id: string, name: string, options: FileOptions): void {
        this._loadFileSettings(id);
        fs.ensureDirSync(path.join(this.objectsDir, id, path.dirname(name)));

        this.fileOptions[id][name] = options;
        fs.writeFileSync(path.join(this.objectsDir, id, '_data.json'), JSON.stringify(this.fileOptions[id]));
        this.fileLog?.append({ op: 'options', id, name, options });
    }

    /**
     * Read a file from an object's file storage (used by the server)
     *
     * @param id The object ID owning the file
     * @param name The file name
     * @param options Optional read options
     */
    _readFile(
        id: string,
        name: string,
        options?: FileAccessOptions,
    ): { fileContent: Buffer | string; fileMime: string } {
        if (options?.acl) {
            options.acl = null;
        }

        const _path = utils.sanitizePath(id, name);
        id = _path.id;
        name = _path.name;

        options ||= {};
        try {
            this._loadFileSettings(id);

            this.files[id] ||= {};

            if (!this.files[id][name] || this.settings.connection.noFileCache || options.noFileCache) {
                const location = path.join(this.objectsDir, id, name);
                if (fs.existsSync(location)) {
                    // Create description object if not exists
                    this.fileOptions[id][name] ||= {
                        acl: {
                            owner: this.defaultNewAcl?.owner || utils.CONSTS.SYSTEM_ADMIN_USER,
                            ownerGroup: this.defaultNewAcl?.ownerGroup || utils.CONSTS.SYSTEM_ADMIN_GROUP,
                            permissions:
                                this.defaultNewAcl?.file ||
                                utils.CONSTS.ACCESS_USER_ALL |
                                    utils.CONSTS.ACCESS_GROUP_ALL |
                                    utils.CONSTS.ACCESS_EVERY_ALL, // 777
                        },
                    } as FileOptions;
                    // convert from old format
                    if (typeof this.fileOptions[id][name] !== 'object') {
                        this.fileOptions[id][name] = {
                            mimeType: this.fileOptions[id][name] as unknown as string,
                            acl: {
                                owner: this.defaultNewAcl?.owner || utils.CONSTS.SYSTEM_ADMIN_USER,
                                ownerGroup: this.defaultNewAcl?.ownerGroup || utils.CONSTS.SYSTEM_ADMIN_GROUP,
                                permissions:
                                    this.defaultNewAcl?.file ||
                                    utils.CONSTS.ACCESS_USER_ALL |
                                        utils.CONSTS.ACCESS_GROUP_ALL |
                                        utils.CONSTS.ACCESS_EVERY_ALL, // 777
                            },
                        };
                    }

                    this.files[id][name] = fs.readFileSync(location);
                    if (this.fileOptions[id][name].binary === undefined) {
                        const ext = path.extname(name);
                        const mimeType = utils.getMimeType(ext);
                        this.fileOptions[id][name].binary = mimeType.isBinary;
                        this.fileOptions[id][name].mimeType = mimeType.mimeType;
                    }

                    if (!this.fileOptions[id][name].binary && this.files[id][name]) {
                        this.files[id][name] = this.files[id][name].toString();
                    }
                } else {
                    if (this.fileOptions[id][name] !== undefined) {
                        delete this.fileOptions[id][name];
                    }
                    if (this.files[id][name] !== undefined) {
                        delete this.files[id][name];
                    }
                }
            }

            if (this.fileOptions[id][name] && !this.fileOptions[id][name].acl) {
                // all files belong to admin by default, but everyone can edit it
                this.fileOptions[id][name].acl = {
                    owner: this.defaultNewAcl?.owner || utils.CONSTS.SYSTEM_ADMIN_USER,
                    ownerGroup: this.defaultNewAcl?.ownerGroup || utils.CONSTS.SYSTEM_ADMIN_GROUP,
                    permissions:
                        this.defaultNewAcl?.file ||
                        utils.CONSTS.ACCESS_USER_ALL | utils.CONSTS.ACCESS_GROUP_ALL | utils.CONSTS.ACCESS_EVERY_RW, // 776
                };
            }

            if (this.fileOptions[id][name] !== null && this.fileOptions[id][name] !== undefined) {
                if (!this.fileOptions[id][name].mimeType) {
                    const _ext = path.extname(name);
                    const _mimeType = utils.getMimeType(_ext);
                    this.fileOptions[id][name].mimeType = _mimeType.mimeType;
                }
                return {
                    fileContent: this.files[id][name],
                    fileMime: this.fileOptions[id][name].mimeType,
                };
            }
        } catch (e) {
            this.log.warn(`${this.namespace} Cannot read file ${id} / ${name}: ${e.message}`);
            throw e;
        }
        throw new Error(utils.ERRORS.ERROR_NOT_FOUND);
    }

    /**
     * Check if given object exists
     *
     * @param id id of the object
     * @returns if the object exists
     */
    // needed by server
    _objectExists(id: string): boolean {
        if (!id || typeof id !== 'string') {
            throw new Error(`invalid id ${JSON.stringify(id)}`);
        }

        try {
            // check if the id exists
            return Object.prototype.hasOwnProperty.call(this.dataset, id);
        } catch (e) {
            this.log.error(`${this.namespace} Cannot check object existence of "${id}": ${e.message}`);
            throw new Error(`Cannot check object existence of "${id}": ${e.message}`);
        }
    }

    /**
     * Check if given file exists
     *
     * @param id id of the namespace
     * @param [name] name of the file
     * @returns true if the file exists
     */
    // needed by server
    _fileExists(id: string, name?: string): boolean {
        if (typeof name !== 'string') {
            name = '';
        }

        const location = path.join(this.objectsDir, id, name);

        try {
            const stat = fs.statSync(location);
            return stat.isFile();
        } catch (e) {
            if (e.code !== 'ENOENT') {
                this.log.error(`${this.namespace} Cannot check file existence of "${location}": ${e.message}`);
                throw new Error(`Cannot check file existence of "${location}": ${e.message}`);
            }
            return false;
        }
    }

    /**
     * Check if given directory exists
     *
     * @param id id of the namespace
     * @param [name] name of the directory
     * @returns true if the directory exists
     */
    // special functionality only for Server (used together with SyncFileDirectory)
    dirExists(id: string, name?: string): boolean {
        if (typeof name !== 'string') {
            name = '';
        }

        const location = path.join(this.objectsDir, id, name);

        try {
            const stat = fs.statSync(location);
            return stat.isDirectory();
        } catch (e) {
            if (e.code !== 'ENOENT') {
                this.log.error(`${this.namespace} Cannot check directory existence of "${location}": ${e.message}`);
                throw new Error(`Cannot check directory existence of "${location}": ${e.message}`);
            }
            return false;
        }
    }

    /**
     * Delete a file or directory from an object's file storage (used by the server)
     *
     * @param id The object ID owning the file
     * @param name The file or directory name to delete
     */
    _unlink(id: string, name: string): void {
        const _path = utils.sanitizePath(id, name);
        id = _path.id;
        name = _path.name;

        this._loadFileSettings(id);

        const location = path.join(this.objectsDir, id, name);
        if (fs.existsSync(location)) {
            const stat = fs.statSync(location);

            if (stat.isDirectory()) {
                // read all entries and delete every one
                fs.readdirSync(location).forEach(dir => this._unlink(id, `${name}/${dir}`));

                this.log.debug(`Delete directory ${path.join(id, name)}`);
                try {
                    fs.removeSync(location);
                } catch (e) {
                    this.log.error(`${this.namespace} Cannot delete directory "${path.join(id, name)}": ${e.message}`);
                    throw e;
                }

                this._forgetFiles(id, name);
            } else {
                this.log.debug(`Delete file ${path.join(id, name)}`);
                try {
                    fs.removeSync(location);
                } catch (e) {
                    this.log.error(`${this.namespace} Cannot delete file "${path.join(id, name)}": ${e.message}`);
                    throw e;
                }

                this._forgetFiles(id, name);
            }
            // Store dir description
            this._saveFileSettings(id, true);
            this.fileLog?.append({ op: 'unlink', id, name });

            setImmediate(
                (id, name) => {
                    // publish event in states
                    this.log.silly(
                        `${this.namespace} memory publish ${id} ${JSON.stringify({ name, file: true, size: null })}`,
                    );
                    this.publishAll('files', `${id}$%$${name}`, null);
                },
                id,
                name,
            );
        }
    }

    /**
     * Remove the options and the cached content of a file, or of all files in a directory
     *
     * @param id The object ID owning the file
     * @param name The file or directory name
     * @returns whether there were options to remove
     */
    private _forgetFiles(id: string, name: string): boolean {
        const parent = name.replace(/\/+$/, '');
        const options = this.fileOptions[id] ?? {};
        const files = this.files[id] ?? {};

        const known = Object.keys(options).filter(file => isSameOrBelow(file, parent));
        known.forEach(file => delete options[file]);
        Object.keys(files)
            .filter(file => isSameOrBelow(file, parent))
            .forEach(file => delete files[file]);
        return !!known.length;
    }

    /**
     * List the contents of a directory in an object's file storage (used by the server)
     *
     * @param id The object ID owning the files
     * @param name The directory name to list
     * @param options Optional read options
     */
    _readDir(
        id: string,
        name: string,
        options?: FileAccessOptions,
    ): {
        file: string;
        stats: {
            size?: number;
        };
        isDir: boolean;
        acl: ioBroker.EvaluatedFileACL;
        notExists?: boolean;
        virtualFile?: boolean;
        modifiedAt: number | undefined;
        createdAt: undefined | number;
    }[] {
        if (options?.acl) {
            options.acl = null;
        }
        if ((id === '' || id === '/' || id === '*') && (name === '' || name === '*')) {
            // read root of xxx-data/files
        } else {
            const _path = utils.sanitizePath(id, name);
            id = _path.id;
            name = _path.name;
        }

        options ||= {};
        // Find all files and directories starts with name
        const _files: string[] = [];

        if (id && id === '*') {
            id = '';
        }
        if (name && name[name.length - 1] !== '/') {
            name += '/';
        }

        this._loadFileSettings(id);

        const len = name ? name.length : 0;
        for (const f of Object.keys(this.fileOptions[id])) {
            if (!name || f.substring(0, len) === name) {
                const rest = f.substring(len).split('/', 2);
                if (rest[0] && !_files.includes(rest[0])) {
                    _files.push(rest[0]);
                }
            }
        }

        const location = path.join(this.objectsDir, id, name);
        if (fs.existsSync(location) && fs.statSync(location).isDirectory()) {
            const dirFiles = fs.readdirSync(location);
            for (let i = 0; i < dirFiles.length; i++) {
                if (dirFiles[i] === '..' || dirFiles[i] === '.') {
                    continue;
                }
                if (dirFiles[i] !== '_data.json' && !_files.includes(dirFiles[i])) {
                    _files.push(dirFiles[i]);
                }
            }
        } else {
            throw new Error(utils.ERRORS.ERROR_NOT_FOUND);
        }

        _files.sort();
        const res: {
            file: string;
            stats: {
                size?: number;
            };
            isDir: boolean;
            acl: ioBroker.EvaluatedFileACL;
            modifiedAt: number | undefined;
            createdAt: undefined | number;
            notExists?: boolean;
            virtualFile?: boolean;
        }[] = [];
        for (const file of _files) {
            if (file === '..' || file === '.') {
                continue;
            }
            if (fs.existsSync(path.join(location, file))) {
                try {
                    const stats = fs.statSync(path.join(location, file));
                    const acl: ioBroker.EvaluatedFileACL = this.fileOptions[id][name + file]?.acl
                        ? deepClone<ioBroker.EvaluatedFileACL>(
                              this.fileOptions[id][name + file].acl as ioBroker.EvaluatedFileACL,
                          ) // copy settings
                        : {
                              read: true,
                              write: true,
                              owner: this.defaultNewAcl?.owner || utils.CONSTS.SYSTEM_ADMIN_USER,
                              ownerGroup: this.defaultNewAcl?.ownerGroup || utils.CONSTS.SYSTEM_ADMIN_GROUP,
                              permissions:
                                  this.defaultNewAcl?.file ||
                                  utils.CONSTS.ACCESS_USER_RW |
                                      utils.CONSTS.ACCESS_GROUP_READ |
                                      utils.CONSTS.ACCESS_EVERY_READ,
                          };

                    // if filter for user
                    if (options.filter && acl) {
                        // If user may not write
                        if (!options.acl?.file.write) {
                            // write
                            acl.permissions &= ~(
                                utils.CONSTS.ACCESS_USER_WRITE |
                                utils.CONSTS.ACCESS_GROUP_WRITE |
                                utils.CONSTS.ACCESS_EVERY_WRITE
                            );
                        }
                        // If user may not read
                        if (!options.acl?.file.read) {
                            // read
                            acl.permissions &= ~(
                                utils.CONSTS.ACCESS_USER_READ |
                                utils.CONSTS.ACCESS_GROUP_READ |
                                utils.CONSTS.ACCESS_EVERY_READ
                            );
                        }

                        if (
                            options.user !== utils.CONSTS.SYSTEM_ADMIN_USER &&
                            options.groups?.includes(utils.CONSTS.SYSTEM_ADMIN_GROUP)
                        ) {
                            if (acl.owner !== options.user) {
                                // Check if the user is in the group
                                if (options.groups?.includes(acl.ownerGroup)) {
                                    // Check group rights
                                    if (!(acl.permissions & utils.CONSTS.ACCESS_GROUP_RW)) {
                                        continue;
                                    }
                                    acl.read = !!(acl.permissions & utils.CONSTS.ACCESS_GROUP_READ);
                                    acl.write = !!(acl.permissions & utils.CONSTS.ACCESS_GROUP_WRITE);
                                } else {
                                    // everybody
                                    if (!(acl.permissions & utils.CONSTS.ACCESS_EVERY_RW)) {
                                        continue;
                                    }
                                    acl.read = !!(acl.permissions & utils.CONSTS.ACCESS_EVERY_READ);
                                    acl.write = !!(acl.permissions & utils.CONSTS.ACCESS_EVERY_WRITE);
                                }
                            } else {
                                // Check user rights
                                if (!(acl.permissions & utils.CONSTS.ACCESS_USER_RW)) {
                                    continue;
                                }
                                acl.read = !!(acl.permissions & utils.CONSTS.ACCESS_USER_READ);
                                acl.write = !!(acl.permissions & utils.CONSTS.ACCESS_USER_WRITE);
                            }
                        } else {
                            acl.read = true;
                            acl.write = true;
                        }
                    }

                    res.push({
                        file,
                        stats,
                        isDir: stats.isDirectory(),
                        acl,
                        modifiedAt: this.fileOptions[id][name + file]
                            ? this.fileOptions[id][name + file].modifiedAt
                            : undefined,
                        createdAt: this.fileOptions[id][name + file]
                            ? this.fileOptions[id][name + file].createdAt
                            : undefined,
                    });
                } catch (e) {
                    this.log.error(
                        `${this.namespace} Cannot read permissions of ${path.join(this.objectsDir, id, name, file)}: ${
                            e.message
                        }`,
                    );
                }
            }
        }

        return res;
    }

    /**
     * Rename a file or directory in an object's file storage (used by the server)
     *
     * @param id The object ID owning the file
     * @param oldName The current file or directory name
     * @param newName The new file or directory name
     */
    _rename(id: string, oldName: string, newName: string): void {
        const _path = utils.sanitizePath(id, oldName);
        id = _path.id;
        oldName = _path.name;
        if (newName[0] === '/') {
            newName = newName.substring(1);
        }
        if (oldName.endsWith('/')) {
            oldName = oldName.substring(0, oldName.length - 1);
        }
        if (newName.endsWith('/')) {
            newName = newName.substring(0, newName.length - 1);
        }

        this._loadFileSettings(id);

        if (fs.existsSync(path.join(this.objectsDir, id, oldName))) {
            fs.renameSync(path.join(this.objectsDir, id, oldName), path.join(this.objectsDir, id, newName));
        } else {
            throw new Error(utils.ERRORS.ERROR_NOT_FOUND);
        }

        Object.keys(this.fileOptions[id]).forEach(name => {
            const type = this.fileOptions[id][name];
            if (isSameOrBelow(name, oldName)) {
                delete this.fileOptions[id][name];
                this.fileOptions[id][newName + name.substring(oldName.length)] = type;
            }
        });
        // no file of this ID was read or written since the start, if there is no cache
        Object.keys(this.files[id] ?? {}).forEach(name => {
            const data = this.files[id][name];
            if (isSameOrBelow(name, oldName)) {
                delete this.files[id][name];
                this.files[id][newName + name.substring(oldName.length)] = data;
            }
        });
        this._saveFileSettings(id, true);

        if (this.fileLog) {
            // deleted first: on a file system that ignores the case, `Demo` and `demo` are the same file
            this.fileLog.append({ op: 'unlink', id, name: oldName });
            const location = path.join(this.objectsDir, id, newName);
            const files = (fs.statSync(location).isDirectory() ? getAllFiles(location) : [location]).map(
                file => newName + file.substring(location.length),
            );
            for (const name of files) {
                this.fileLog.append({ op: 'write', id, name, options: this.fileOptions[id][name] });
            }
            // virtual files have only options
            for (const [name, options] of Object.entries(this.fileOptions[id])) {
                if (isSameOrBelow(name, newName) && !files.includes(name)) {
                    this.fileLog.append({ op: 'options', id, name, options });
                }
            }
        }
    }

    /**
     * Create a deep clone of the given object
     *
     * @param obj The object to clone
     */
    _clone<T>(obj: T): T {
        if (obj === null || obj === undefined || !tools.isObject(obj)) {
            return obj;
        }

        const temp = obj.constructor(); // changed

        for (const key of Object.keys(obj)) {
            // @ts-expect-error known problem
            temp[key] = this._clone<any>(obj[key]);
        }
        return temp;
    }

    /**
     * Subscribe a client to meta changes
     *
     * @param client The client to subscribe
     * @param pattern The pattern of meta IDs to subscribe to
     */
    _subscribeMeta(client: THandler, pattern: string): void {
        this.handleSubscribe(client, 'meta', pattern);
    }

    /**
     * Subscribe a client to object changes (used by the server)
     *
     * @param client The client to subscribe
     * @param pattern The pattern of object IDs to subscribe to
     */
    _subscribeConfigForClient(client: THandler, pattern: string): void {
        this.handleSubscribe(client, 'objects', pattern);
    }

    /**
     * Unsubscribe a client from object changes (used by the server)
     *
     * @param client The client to unsubscribe
     * @param pattern The pattern of object IDs to unsubscribe from
     */
    _unsubscribeConfigForClient(client: THandler, pattern: string): void {
        // ignore options => unsubscribe may everyone
        (this.handleUnsubscribe(client, 'objects', pattern) as Promise<void>).catch(e =>
            this.log.error(`${this.namespace} Cannot unsubscribe client from objects: ${e.message}`),
        );
    }

    /**
     * Subscribe a client to file changes of an object (used by the server)
     *
     * @param client The client to subscribe
     * @param id The object ID owning the files
     * @param pattern One or more file name patterns to subscribe to
     */
    _subscribeFileForClient(client: THandler, id: string, pattern: string | string[]): void {
        if (Array.isArray(pattern)) {
            pattern.forEach(pattern => this.handleSubscribe(client, 'files', `${id}$%$${pattern}`));
        } else {
            this.handleSubscribe(client, 'files', `${id}$%$${pattern}`);
        }
    }

    /**
     * Unsubscribe a client from file changes of an object (used by the server)
     *
     * @param client The client to unsubscribe
     * @param id The object ID owning the files
     * @param pattern One or more file name patterns to unsubscribe from
     */
    _unsubscribeFileForClient(client: THandler, id: string, pattern: string | string[]): void {
        if (Array.isArray(pattern)) {
            pattern.forEach(pattern => this.handleUnsubscribe(client, 'files', `${id}$%$${pattern}`));
        } else {
            (this.handleUnsubscribe(client, 'files', `${id}$%$${pattern}`) as Promise<void>).catch(e =>
                this.log.error(`${this.namespace} Cannot unsubscribe client from files: ${e.message}`),
            );
        }
    }

    /**
     * Get a single object by its ID (used by the server)
     *
     * @param id The object ID to read
     */
    _getObject(id: string): ioBroker.AnyObject | ioBroker.DesignObject | MetaObject | undefined {
        return this.dataset[id];
    }

    /**
     * Get all object IDs matching the given pattern, sorted (used by the server)
     *
     * @param pattern The pattern to match object IDs against
     */
    _getKeys(pattern: string): string[] {
        const r = new RegExp(tools.pattern2RegEx(pattern));
        const result = Object.keys(this.dataset).filter(id => r.test(id) && id !== this.META_ID);
        result.sort();
        return result;
    }

    /**
     * Get the values of the given object IDs (used by the server)
     *
     * @param keys The object IDs to read
     */
    _getObjects(keys: (string | null)[]): (ioBroker.AnyObject | ioBroker.DesignObject | MetaObject | undefined)[] {
        if (!keys) {
            throw new Error('no keys');
        }

        return keys.map(id => (id ? this.dataset[id] : undefined));
    }

    /**
     * Get the meta dictionary, creating it if it does not exist yet
     */
    _ensureMetaDict(): MetaObject {
        let meta = this.dataset[this.META_ID] as MetaObject;
        if (!meta) {
            meta = {};
            this.dataset[this.META_ID] = meta;
        }
        return meta;
    }

    /**
     * Get value of given meta id
     *
     * @param id The meta ID to read
     * @returns the stored meta value
     */
    getMeta(id: string): string {
        const meta = this._ensureMetaDict();
        return meta[id];
    }

    /**
     * Sets given value to id in metaNamespace
     *
     * @param id The meta ID to write
     * @param value The value to store
     */
    setMeta(id: string, value: string): void {
        const meta = this._ensureMetaDict();
        meta[id] = value;
        // Make sure the object gets re-written, especially when using an external DB
        this.dataset[this.META_ID] = meta;
        this.objectLog?.append({ op: 'meta', id, value });

        setImmediate(() => {
            // publish event in states
            this.log.silly(`${this.namespace} memory publish meta ${id} ${value}`);
            this.publishAll('meta', id, value);
        });

        this.stateTimer ||= setTimeout(() => this.saveState(), this.writeFileInterval);
    }

    /**
     * Directly set an object value and publish the change (used by the server)
     *
     * @param id The object ID to set
     * @param obj The object to store
     */
    _setObjectDirect(id: string, obj: ioBroker.AnyObject | ioBroker.DesignObject | MetaObject): void {
        this.dataset[id] = obj;

        // object updated -> if type changed to meta -> cache
        if (obj.type === 'meta' && this.existingMetaObjects[id] === false) {
            this.existingMetaObjects[id] = true;
        }
        this.objectLog?.append({ op: 'set', id, object: obj });

        setImmediate(() => this.publishAll('objects', id, obj));

        this.stateTimer ||= setTimeout(() => this.saveState(), this.writeFileInterval);
    }

    /**
     * Delete the given object from the dataset
     *
     * @param id unique id of the object
     * @param force also delete an object that is marked as non deletable
     */
    _delObject(id: string, force?: boolean): void {
        const obj = this.dataset[id];
        if (!obj) {
            // Not existent, so goal reached :-)
            return;
        }

        if ((obj.common as ioBroker.ObjectCommon)?.dontDelete && !force) {
            throw new Error('Object is marked as non deletable');
        }

        delete this.dataset[id];

        // object has been deleted -> remove from cached meta if there
        if (this.existingMetaObjects[id]) {
            this.existingMetaObjects[id] = false;
        }
        this.objectLog?.append({ op: 'del', id });

        setImmediate(() => this.publishAll('objects', id, null));

        if (!this.stateTimer) {
            this.stateTimer = setTimeout(() => this.saveState(), this.writeFileInterval);
        }
    }

    /**
     * Start to number all changes from now on and keep them for the copy of this database on another host
     *
     * @param options positions to start from, by default the stored ones, and the limits of the logs
     * @param options.objects options for the log of the objects
     * @param options.files options for the log of the files
     */
    _enableChangeLogs(options: { objects?: ChangeLogOptions; files?: ChangeLogOptions } = {}): {
        /** Log of the objects */
        objects: ChangeLog<ObjectChange>;
        /** Log of the files */
        files: ChangeLog<FileChange>;
    } {
        this.objectLog = new ChangeLog<ObjectChange>({
            ...this._getStoredPosition('objects'),
            ...options.objects,
        });
        this.fileLog = new ChangeLog<FileChange>({ ...this._getStoredPosition('files'), ...options.files });
        return { objects: this.objectLog, files: this.fileLog };
    }

    /**
     * Start a new epoch, because this host becomes the master
     *
     * @param epoch the new epoch
     * @param epochId unique ID of this start of the epoch
     */
    _startEpoch(epoch: number, epochId: string): void {
        for (const log of [this._getEnabled(this.objectLog), this._getEnabled(this.fileLog)]) {
            log.startEpoch(epoch, epochId);
            // so the copy gets to know the epoch at once
            log.append({ op: 'epoch' });
        }
    }

    /**
     * Store the positions of the change logs
     *
     * @param clean whether nothing changes anymore before the database is closed
     */
    _storePositions(clean: boolean): void {
        if (this.objectLog && this.fileLog) {
            this._storePosition('objects', this.objectLog.position, clean, this.objectLog.history);
            this._storePosition('files', this.fileLog.position, clean, this.fileLog.history);
        }
    }

    /**
     * Get the change log of the objects or of the files
     *
     * @param log the log
     * @throws {Error} if it is not enabled
     */
    private _getEnabled<T>(log: ChangeLog<T> | null): ChangeLog<T> {
        if (!log) {
            throw new Error(`${this.namespace} The change logs of objects and files are not enabled`);
        }
        return log;
    }

    /**
     * Apply a change of the master to the objects of this copy and publish it to the subscribers of this host
     *
     * @param record the received change
     * @throws {Error} if the change is not the next one, see `ChangeLog.follow`
     */
    _applyObjectChange(record: ChangeRecord): void {
        this._getEnabled(this.objectLog).follow(record, change => {
            if (change.op === 'set') {
                this._setObjectDirect(change.id, change.object);
            } else if (change.op === 'del') {
                this._delObject(change.id);
            } else if (change.op === 'meta') {
                this.setMeta(change.id, change.value);
            }
        });
    }

    /**
     * Replace all objects by a whole copy of the master. Only what is different is written and published
     *
     * @param entries everything the master has
     * @param position position of the copy
     * @param history the former epochs of the master
     */
    _applySnapshot(entries: SnapshotEntry[], position: ChangePosition, history?: EpochEnd[]): void {
        const apply = (): void => {
            const ids = new Set(entries.map(([id]) => id));
            Object.keys(this.dataset)
                .filter(id => id !== this.META_ID && !ids.has(id))
                .forEach(id => this._delObject(id, true));

            this._replaceMeta();
            for (const [id, value] of entries) {
                if (id === this.META_ID) {
                    this._replaceMeta(value as MetaObject);
                } else if (!isDeepStrictEqual(this.dataset[id], value)) {
                    this._setObjectDirect(id, value as ioBroker.AnyObject);
                }
            }
        };
        this._getEnabled(this.objectLog).replace(position, apply, history);
    }

    /**
     * Get all files with the hash of their content, in blocks. As in `_createSnapshot`, changes made meanwhile may be
     * included or not
     *
     * @param blockSize number of files of a block
     */
    async *_createFileList(blockSize = 50): AsyncGenerator<FileInfo[]> {
        for (const id of this._getFileIds()) {
            this._loadFileSettings(id);
            const names = new Set(this._getFileNames(id));
            // virtual files have only options
            Object.keys(this.fileOptions[id]).forEach(name => names.add(name));

            let block: FileInfo[] = [];
            for (const name of names) {
                const hash = await this._getFileHash(id, name);
                // read after the content, so that they are not older: a newer change of them follows
                const options = this.fileOptions[id]?.[name];
                if (hash || options) {
                    block.push({ id, name, options, hash });
                }
                if (block.length >= blockSize) {
                    yield block;
                    block = [];
                }
            }
            if (block.length) {
                yield block;
            }
        }
    }

    /** Get the IDs of all objects with files on the disk. Their directory can be a link to another disk */
    private _getFileIds(): string[] {
        return fs.existsSync(this.objectsDir)
            ? fs
                  .readdirSync(this.objectsDir)
                  // nothing if the target of a link does not exist
                  .filter(id => fs.statSync(path.join(this.objectsDir, id), { throwIfNoEntry: false })?.isDirectory())
            : [];
    }

    /**
     * Get the names of all files of an ID on the disk
     *
     * @param id The object ID owning the files
     */
    private _getFileNames(id: string): string[] {
        const location = path.join(this.objectsDir, id);
        return fs.existsSync(location)
            ? getAllFiles(location)
                  .map(file => file.substring(location.length + 1))
                  .filter(name => name !== OPTIONS_FILE)
            : [];
    }

    /**
     * Get the hash of the content of a file
     *
     * @param id The object ID owning the file
     * @param name The file name
     * @returns the hash or undefined if the file does not exist
     */
    async _getFileHash(id: string, name: string): Promise<string | undefined> {
        const content = await this._readFileContent(id, name);
        return content ? createHash('sha1').update(content).digest('base64') : undefined;
    }

    /**
     * Read the content of a file from the disk
     *
     * @param id The object ID owning the file
     * @param name The file name
     * @returns the content or null if the file does not exist or cannot be read
     */
    async _readFileContent(id: string, name: string): Promise<Buffer | null> {
        try {
            return await fs.readFile(path.join(this.objectsDir, id, name));
        } catch (e) {
            if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR' && e.code !== 'EISDIR') {
                // one file must not stop the copy of all others
                this.log.warn(`${this.namespace} Cannot read the file ${id}/${name}, it is not copied: ${e.message}`);
            }
            return null;
        }
    }

    /**
     * Replace all files by a whole copy of the master. What is replaced or deleted is moved to a backup
     *
     * @param files everything the master has
     * @param contents path of a file with the new content, for each file that is different: `<id>/<name>`
     * @param backupDir directory for the backup
     * @param position position of the copy
     * @param history the former epochs of the master
     */
    _applyFileList(
        files: FileInfo[],
        contents: Map<string, string>,
        backupDir: string,
        position: ChangePosition,
        history?: EpochEnd[],
    ): void {
        const apply = (): void => {
            const getPath = (id: string, name: string): string => path.join(this.objectsDir, id, name);
            const existing = this._getFileIds();
            const kept = new Set(files.filter(({ hash }) => hash).map(({ id, name }) => `${id}/${name}`));

            // first all that has to go, so a directory can take the place of a file and the other way round
            for (const id of existing) {
                for (const name of this._getFileNames(id)) {
                    const isReplaced = contents.has(`${id}/${name}`);
                    if (isReplaced || !kept.has(`${id}/${name}`)) {
                        fs.moveSync(getPath(id, name), path.join(backupDir, id, name), { overwrite: true });
                        if (!isReplaced) {
                            this._publishFile(id, name, null);
                        }
                    }
                }
                this.fileOptions[id] = {};
                this.files[id] = {};
            }
            for (const link of this._findDeadLinks(files)) {
                const target = path.join(backupDir, link);
                fs.ensureDirSync(path.dirname(target));
                fs.renameSync(path.join(this.objectsDir, link), target);
            }

            for (const { id, name, options } of files) {
                const content = contents.get(`${id}/${name}`);
                if (content) {
                    // an empty directory can be left with this name
                    fs.moveSync(content, getPath(id, name), { overwrite: true });
                    this._publishFile(id, name, fs.statSync(getPath(id, name)).size);
                }
                this.fileOptions[id] ??= {};
                if (options) {
                    this.fileOptions[id][name] = options;
                }
            }

            for (const id of new Set([...existing, ...files.map(({ id }) => id)])) {
                fs.outputFileSync(getPath(id, OPTIONS_FILE), JSON.stringify(this.fileOptions[id]));
            }
        };
        this._getEnabled(this.fileLog).replace(position, apply, history);
    }

    /**
     * Find links to something that does not exist, where files need a directory
     *
     * @param files the files
     * @returns the paths of the links below the directory of the files
     */
    _findDeadLinks(files: { id: string; name: string }[]): string[] {
        const dirs = new Set<string>();
        for (const { id, name } of files) {
            for (let dir = path.dirname(path.join(id, name)); dir !== '.' && !dirs.has(dir); dir = path.dirname(dir)) {
                dirs.add(dir);
            }
        }
        return [...dirs].filter(dir => {
            const location = path.join(this.objectsDir, dir);
            return !fs.existsSync(location) && !!fs.lstatSync(location, { throwIfNoEntry: false });
        });
    }

    /**
     * Get the content that has to be sent with a change of a file
     *
     * @param record the change to send
     * @returns the current content, or null if the change needs none or the file does not exist anymore
     */
    _getFileContent(record: ChangeRecord): Buffer | null {
        const change: FileChange = JSON.parse(record.change);
        if (change.op !== 'write') {
            return null;
        }
        try {
            // synchronous like the writing, so the file cannot change while it is read
            return fs.readFileSync(path.join(this.objectsDir, change.id, change.name));
        } catch (e) {
            if (e.code === 'ENOENT' || e.code === 'ENOTDIR' || e.code === 'EISDIR') {
                return null;
            }
            throw e;
        }
    }

    /**
     * Apply a change of the master to the files of this copy and publish it to the subscribers of this host
     *
     * @param record the received change
     * @param content the content sent with the change, see `_getFileContent`
     * @throws {Error} if the change is not the next one, see `ChangeLog.follow`
     */
    _applyFileChange(record: ChangeRecord, content: Buffer | null): void {
        this._getEnabled(this.fileLog).follow(record, change => {
            if (change.op === 'unlink') {
                this._unlink(change.id, change.name);
                // a file that was gone on the master when its content was read has only its options here
                if (this._forgetFiles(change.id, change.name)) {
                    this._saveFileSettings(change.id, true);
                }
                return;
            }
            if (change.op === 'options') {
                this._setFileOptions(change.id, change.name, change.options);
                return;
            }
            if (change.op !== 'write' || !content) {
                // the file was deleted or renamed on the master meanwhile, that change follows
                return;
            }

            const { id, name } = utils.sanitizePath(change.id, change.name);
            this._loadFileSettings(id);
            this._findDeadLinks([{ id, name }]).forEach(link => fs.unlinkSync(path.join(this.objectsDir, link)));
            fs.outputFileSync(path.join(this.objectsDir, id, name), content);
            if (change.options) {
                this.fileOptions[id][name] = change.options;
            } else {
                delete this.fileOptions[id][name];
            }
            // reload by read
            delete this.files[id]?.[name];
            this._saveFileSettings(id);
            this._publishFile(id, name, content.byteLength);
        });
    }

    /**
     * Apply a view's map function over all objects and collect the matching rows
     *
     * @param func The view definition containing the map function
     * @param func.map The map function source code to apply
     * @param func.reduce Optional reduce function (only the built-in '_stats' is supported)
     * @param params Query parameters such as startkey and endkey
     */
    _applyView(
        func: {
            map: string;
            reduce?: '_stats';
        },
        params?: {
            startkey?: string;
            endkey?: string;
            include_docs?: boolean;
        } | null,
    ): {
        rows: {
            id: string;
            value:
                | ioBroker.AnyObject
                | ioBroker.DesignObject
                | MetaObject
                | { max: ioBroker.AnyObject | ioBroker.DesignObject | MetaObject | null };
        }[];
    } {
        const result: {
            rows: {
                id: string;
                value:
                    | ioBroker.AnyObject
                    | ioBroker.DesignObject
                    | MetaObject
                    | { max: ioBroker.AnyObject | ioBroker.DesignObject | MetaObject | null };
            }[];
        } = {
            rows: [],
        };

        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        function _emit_(id: string, value: ioBroker.AnyObject | ioBroker.DesignObject | MetaObject): void {
            result.rows.push({ id, value });
        }

        const f = eval(`(${func.map.replace(/emit/g, '_emit_')})`);

        for (const [id, obj] of Object.entries(this.dataset)) {
            if (params) {
                if (params.startkey && id < params.startkey) {
                    continue;
                }
                if (params.endkey && id > params.endkey) {
                    continue;
                }
            }

            if (obj) {
                try {
                    f(obj);
                } catch (e) {
                    this.log.warn(`${this.namespace} Cannot execute map: ${e.message}`);
                }
            }
        }
        // Calculate max
        if (func.reduce === '_stats') {
            let max: ioBroker.AnyObject | ioBroker.DesignObject | MetaObject | null = null;
            for (const row of result.rows) {
                if (max === null || row.value > max) {
                    max = row.value as ioBroker.AnyObject | ioBroker.DesignObject | MetaObject;
                }
            }
            if (max !== null) {
                result.rows = [{ id: '_stats', value: { max } }];
            } else {
                result.rows = [];
            }
        }

        return result;
    }

    /**
     * Run a predefined object view (design document) and return the matching rows (used by the server)
     *
     * @param design The design document name
     * @param search The view name within the design document
     * @param params Query parameters such as startkey and endkey
     */
    _getObjectView(
        design: string,
        search: string,
        params?: {
            startkey?: string;
            endkey?: string;
            include_docs?: boolean;
        } | null,
    ): {
        rows: {
            id: string;
            value:
                | ioBroker.AnyObject
                | ioBroker.DesignObject
                | MetaObject
                | { max: ioBroker.AnyObject | ioBroker.DesignObject | MetaObject | null };
        }[];
    } {
        const designObj: ioBroker.DesignObject = this.dataset[`_design/${design}`] as ioBroker.DesignObject;
        if (!designObj) {
            this.log.error(`${this.namespace} Cannot find view "${design}"`);
            throw new Error(`Cannot find view "${design}"`);
        }
        if (!designObj.views?.[search]) {
            this.log.warn(`${this.namespace} Cannot find search "${search}" in "${design}"`);
            throw new Error(`Cannot find search "${search}" in "${design}"`);
        }
        return this._applyView(designObj.views[search], params);
    }

    /**
     * Destructor of the class. Called by shutting down.
     */
    async destroy(): Promise<void> {
        this._storePositions(true);
        await super.destroy();

        this._saveFileSettings(true);
        if (this.stateTimer) {
            clearTimeout(this.stateTimer);
            this.stateTimer = null;
        }
        if (this.writeTimer) {
            clearTimeout(this.writeTimer);
            this.writeTimer = null;
        }
    }
}
