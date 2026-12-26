import { createHash } from 'node:crypto';
import path from 'node:path';
import fs from 'fs-extra';
import type { ChangeLog, ChangePosition, ChangeRecord, SnapshotEntry } from '@iobroker/db-base';
import type { FileInfo, ObjectsInMemoryFileDB } from '@iobroker/db-objects-file';
import type { StatesInMemoryFileDB } from '@iobroker/db-states-file';
import type { Channel } from '@/lib/redundancy/position.js';

/** The database of the objects and files in this process */
export type ObjectsDb = Pick<
    ObjectsInMemoryFileDB<any>,
    | '_applyFileChange'
    | '_applyFileList'
    | '_applyObjectChange'
    | '_applySnapshot'
    | '_createFileList'
    | '_createSnapshot'
    | '_enableChangeLogs'
    | '_getFileContent'
    | '_getFileHash'
    | '_readFileContent'
    | '_saveCopy'
    | '_setReadOnly'
    | '_startEpoch'
    | '_storePositions'
    | 'destroy'
    | 'waitForCopy'
>;

/** The database of the states in this process */
export type StatesDb = Pick<
    StatesInMemoryFileDB<any>,
    | '_applyChange'
    | '_applySnapshot'
    | '_createSnapshot'
    | '_enableChangeLog'
    | '_saveCopy'
    | '_setReadOnly'
    | '_startEpoch'
    | '_storePositions'
    | 'destroy'
>;

/** What the slave needs from the master to complete a block of a whole copy */
export type ContentRequest = Pick<FileInfo, 'id' | 'name'>;

/** Receives a whole copy on the slave */
export interface SnapshotReceiver {
    /**
     * Add a block of the copy
     *
     * @param items items of the block
     * @returns the contents that are needed too
     */
    add: (items: unknown[]) => Promise<ContentRequest[]>;
    /**
     * Add a requested content
     *
     * @param request what was requested
     * @param content the content, null if it does not exist anymore
     */
    addContent: (request: ContentRequest, content: Buffer | null) => Promise<void>;
    /**
     * Everything is here: replace the content of the database
     *
     * @param position position of the copy
     */
    finish: (position: ChangePosition) => Promise<void>;
    /** Remove everything received so far, also after `finish` */
    close: () => Promise<void>;
}

/** A part of the databases that is copied over its own connection */
export interface ReplicationChannel {
    /** Name of the channel */
    readonly name: Channel;
    /** The changes */
    readonly log: ChangeLog<any>;
    /** Whether every change is sent with its content */
    readonly hasContent: boolean;
    /** Get the content that belongs to a change */
    getContent: (record: ChangeRecord) => Buffer | null;
    /** Get the content of a whole copy that belongs to a request */
    readContent: (request: ContentRequest) => Promise<Buffer | null>;
    /** Apply a change of the master */
    apply: (record: ChangeRecord, content: Buffer | null) => void;
    /** Get everything in blocks, see `_createSnapshot` */
    createSnapshot: () => Iterable<unknown[]> | AsyncIterable<unknown[]>;
    /** Receive a whole copy */
    receiveSnapshot: () => SnapshotReceiver;
}

/** Number of backups to keep */
const MAX_BACKUPS = 3;

/**
 * Create the channels of the databases in this process. This starts their change logs
 *
 * @param objects database of the objects and files
 * @param states database of the states
 * @param dataDir directory for the backups of what a whole copy replaces
 */
export function createChannels(
    objects: ObjectsDb,
    states: StatesDb,
    dataDir: string,
): Record<Channel, ReplicationChannel> {
    const logs = objects._enableChangeLogs();
    const backupDir = path.join(dataDir, 'backup-redundancy');

    /**
     * Get a new directory for a backup, and remove the oldest ones
     *
     * @param channel name of the channel
     */
    async function createBackupDir(channel: Channel): Promise<string> {
        const dir = path.join(backupDir, channel);
        await fs.ensureDir(dir);
        const existing = (await fs.readdir(dir)).sort();
        for (const old of existing.slice(0, Math.max(0, existing.length - MAX_BACKUPS + 1))) {
            await fs.remove(path.join(dir, old));
        }
        return path.join(dir, new Date().toISOString().replaceAll(':', '-'));
    }

    /**
     * Receive all entries of a database, they are kept in memory until everything is here
     *
     * @param channel name of the channel
     * @param db the database
     */
    function receiveEntries(channel: Channel, db: ObjectsDb | StatesDb): SnapshotReceiver {
        const entries: SnapshotEntry[] = [];
        return {
            add: items => {
                entries.push(...(items as SnapshotEntry[]));
                return Promise.resolve([]);
            },
            addContent: () => Promise.resolve(),
            finish: async position => {
                await db._saveCopy(await createBackupDir(channel));
                db._applySnapshot(entries, position);
            },
            close: () => Promise.resolve(),
        };
    }

    return {
        objects: {
            name: 'objects',
            log: logs.objects,
            hasContent: false,
            getContent: () => null,
            readContent: () => Promise.resolve(null),
            apply: record => objects._applyObjectChange(record),
            createSnapshot: () => objects._createSnapshot(),
            receiveSnapshot: () => receiveEntries('objects', objects),
        },
        states: {
            name: 'states',
            log: states._enableChangeLog(),
            hasContent: false,
            getContent: () => null,
            readContent: () => Promise.resolve(null),
            apply: record => states._applyChange(record),
            createSnapshot: () => states._createSnapshot(),
            receiveSnapshot: () => receiveEntries('states', states),
        },
        files: {
            name: 'files',
            log: logs.files,
            hasContent: true,
            getContent: record => objects._getFileContent(record),
            readContent: ({ id, name }) => objects._readFileContent(id, name),
            apply: (record, content) => objects._applyFileChange(record, content),
            createSnapshot: () => objects._createFileList(),
            receiveSnapshot: () => receiveFiles(objects, dataDir, () => createBackupDir('files')),
        },
    };
}

/**
 * Receive all files. Only the contents that differ from the ones of this host are requested, they are stored next to
 * the files until everything is here
 *
 * @param objects database with the files
 * @param dataDir directory of the databases
 * @param createBackupDir get a directory for everything that is replaced
 */
function receiveFiles(objects: ObjectsDb, dataDir: string, createBackupDir: () => Promise<string>): SnapshotReceiver {
    // on the same file system as the files, so they only have to be renamed
    const tempDir = path.join(dataDir, 'redundancy-files.tmp');
    const files: FileInfo[] = [];
    const contents = new Map<string, string>();
    const missing = new Set<string>();
    const isReady = fs.emptyDir(tempDir);

    return {
        add: async items => {
            await isReady;
            const requests: ContentRequest[] = [];
            for (const file of items as FileInfo[]) {
                files.push(file);
                if (file.hash && (await objects._getFileHash(file.id, file.name)) !== file.hash) {
                    requests.push({ id: file.id, name: file.name });
                }
            }
            return requests;
        },
        addContent: async ({ id, name }, content) => {
            const key = `${id}/${name}`;
            if (content) {
                const location = path.join(tempDir, createHash('sha1').update(key).digest('hex'));
                await fs.writeFile(location, content);
                contents.set(key, location);
            } else {
                // deleted meanwhile, that change follows
                missing.add(key);
            }
        },
        finish: async position =>
            objects._applyFileList(
                files.filter(({ id, name }) => !missing.has(`${id}/${name}`)),
                contents,
                await createBackupDir(),
                position,
            ),
        close: async () => {
            await isReady;
            await fs.remove(tempDir);
        },
    };
}
