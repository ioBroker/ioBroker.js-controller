import fs from 'node:fs/promises';
import path from 'node:path';
import type { ObjectsInMemoryFileDB } from '@iobroker/db-objects-file';
import type { StatesInMemoryFileDB } from '@iobroker/db-states-file';
import { tools } from '@iobroker/js-controller-common';
import { SYSTEM_ADAPTER_PREFIX } from '@iobroker/js-controller-common-db/constants';
import type { InternalLogger } from '@iobroker/js-controller-common-db/tools';
import { createObjectChannels, createStateChannels } from '@/lib/redundancy/replication/channels.js';
import type { PairObjects, PairStates } from './pairDatabase.js';

const INSTANCE_ID = /^system\.adapter\.[^.]+\.\d+$/;

/**
 * Count the files in a directory and its subdirectories, without the ones the database has for itself
 *
 * @param dir the directory
 */
async function countFiles(dir: string): Promise<number> {
    const entries = await fs.readdir(dir, { withFileTypes: true, recursive: true }).catch(() => []);
    return entries.filter(entry => entry.isFile() && entry.name !== '_data.json').length;
}

/**
 * Start the server of a database that lives in this process
 *
 * @param name which database
 * @param connection its settings in iobroker.json
 * @param logger logger
 * @param logPrefix prefix of all log messages
 */
async function openServer<T>(
    name: 'objects' | 'states',
    connection: ioBroker.ObjectsDatabaseOptions | ioBroker.StatesDatabaseOptions,
    logger: InternalLogger,
    logPrefix: string,
): Promise<T> {
    const { DbServer } = await import(`@iobroker/db-${name}-${connection.type}`);
    return new Promise(resolve => {
        const db = new DbServer({
            namespace: `${logPrefix}-Server`,
            connection,
            logger,
            hostname: tools.getHostName(),
            connected: () => resolve(db),
        });
        db._setReadOnly(true);
    });
}

/**
 * Open the objects database of the types `file` and `jsonl`
 *
 * @param connection settings in iobroker.json
 * @param logger logger
 * @param logPrefix prefix of all log messages
 */
export async function openFileObjects(
    connection: ioBroker.ObjectsDatabaseOptions | ioBroker.StatesDatabaseOptions,
    logger: InternalLogger,
    logPrefix: string,
): Promise<PairObjects> {
    const server = await openServer<ObjectsInMemoryFileDB<any>>('objects', connection, logger, logPrefix);
    const channels = createObjectChannels(server);
    const database: PairObjects = {
        server,
        channels,
        waitForCopy: null,
        get position() {
            return { objects: channels.objects.log.position, files: channels.files.log.position };
        },
        setReadOnly: isReadOnly => Promise.resolve(server._setReadOnly(isReadOnly)),
        startEpoch: (epoch, epochId) => {
            server._startEpoch(epoch, epochId);
            server._storePositions(false);
            return Promise.resolve();
        },
        follow: () => Promise.resolve(),
        stopFollowing: () => Promise.resolve(),
        storePosition: () => server._storePositions(false),
        checkAddresses: () => {},
        count: async () => ({
            objects: server._getKeys('*').length,
            files: await countFiles(path.join(server.dataDir, 'files')),
        }),
        // the controller closes the server
        close: () => Promise.resolve(),
        getInstances: () =>
            server
                ._getKeys(`${SYSTEM_ADAPTER_PREFIX}*`)
                .filter(id => INSTANCE_ID.test(id))
                .map(id => server._getObject(id) as ioBroker.InstanceObject)
                .filter(object => object?.type === 'instance'),
        getRevision: () => channels.objects.log.position,
        getObject: id => Promise.resolve((server._getObject(id) as ioBroker.AnyObject | undefined) ?? null),
    };
    server.waitForCopy = () => database.waitForCopy?.() ?? null;
    return database;
}

/**
 * Open the states database of the types `file` and `jsonl`
 *
 * @param connection settings in iobroker.json
 * @param logger logger
 * @param logPrefix prefix of all log messages
 */
export async function openFileStates(
    connection: ioBroker.ObjectsDatabaseOptions | ioBroker.StatesDatabaseOptions,
    logger: InternalLogger,
    logPrefix: string,
): Promise<PairStates> {
    const server = await openServer<StatesInMemoryFileDB<any>>('states', connection, logger, logPrefix);
    const channels = createStateChannels(server);
    return {
        server,
        channels,
        get position() {
            return { states: channels.states.log.position };
        },
        setReadOnly: isReadOnly => Promise.resolve(server._setReadOnly(isReadOnly)),
        startEpoch: (epoch, epochId) => {
            server._startEpoch(epoch, epochId);
            server._storePositions(false);
            return Promise.resolve();
        },
        follow: () => Promise.resolve(),
        stopFollowing: () => Promise.resolve(),
        storePosition: () => server._storePositions(false),
        checkAddresses: () => {},
        count: () => Promise.resolve({ states: server._getKeys('*').length }),
        close: () => Promise.resolve(),
        deleteStates: ids => {
            ids.filter(id => server._getState(id)).forEach(id => server._delState(id));
            return Promise.resolve();
        },
    };
}
