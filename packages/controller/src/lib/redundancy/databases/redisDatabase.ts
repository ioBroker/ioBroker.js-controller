import { isDeepStrictEqual } from 'node:util';
import { Redis, type RedisOptions } from 'ioredis';
import type { InternalLogger } from '@iobroker/js-controller-common-db/tools';
import type { PairDatabase, PairObjects, PairStates } from './pairDatabase.js';
import type { RedisNode } from './redisNode.js';

/** Milliseconds between two looks at all instances. Changes are known at once, this is only for a whole new copy */
const INSTANCES_INTERVAL = 5_000;
/** Milliseconds after which several changes of instances are handled together */
const CHANGE_DELAY = 50;
const INSTANCE_KEY = /^[^.]+\.o\.system\.adapter\.[^.]+\.\d+$/;

/**
 * Get the options to connect to the Redis server of a database
 *
 * @param connection settings in iobroker.json
 */
export function getRedisOptions(
    connection: ioBroker.ObjectsDatabaseOptions | ioBroker.StatesDatabaseOptions,
): RedisOptions {
    const { host, port, options } = connection;
    const { pass } = connection as { pass?: string };
    return {
        ...(port === 0 ? { path: host as string } : { host: host as string, port: port as number }),
        db: options?.db ?? 0,
        password: options?.auth_pass || pass || undefined,
    };
}

/**
 * What is the same for all databases in Redis
 *
 * @param node the server
 */
function createDatabase(node: RedisNode): Omit<PairDatabase, 'position' | 'count'> {
    return {
        channels: {},
        setReadOnly: isReadOnly => node.setReadOnly(isReadOnly),
        startEpoch: (epoch, epochId) => node.startEpoch(epoch, epochId),
        follow: () => node.follow(),
        stopFollowing: () => node.stopFollowing(),
        // it is stored all the time
        storePosition: () => {},
        checkAddresses: () => node.checkAddresses(),
        close: () => node.close(),
    };
}

/**
 * Count the keys of a database
 *
 * @param options how to connect to the database
 * @param pattern pattern of the keys
 */
async function countKeys(options: RedisOptions, pattern: string): Promise<number> {
    const client = new Redis({ ...options, maxRetriesPerRequest: 0 });
    client.on('error', () => {});
    try {
        let count = 0;
        for await (const keys of client.scanStream({ match: pattern, count: 5_000 }) as AsyncIterable<string[]>) {
            count += keys.length;
        }
        return count;
    } finally {
        client.disconnect();
    }
}

/**
 * Use the states database in Redis
 *
 * @param node the server
 * @param options how to connect to the database
 */
export function openRedisStates(node: RedisNode, options: RedisOptions): PairStates {
    return {
        ...createDatabase(node),
        get position() {
            return { states: node.position };
        },
        get copyProgress() {
            return node.copyProgress;
        },
        count: async () => ({ states: await countKeys(options, 'io.*') }),
        deleteStates: async ids => {
            if (ids.length) {
                const client = new Redis({ ...options, maxRetriesPerRequest: 0 });
                client.on('error', () => {});
                try {
                    await client.del(ids.map(id => `io.${id}`));
                } finally {
                    client.disconnect();
                }
            }
        },
    };
}

/** Knows all instances of a database in Redis */
class RedisInstances {
    readonly #client: Redis;
    readonly #subscriber: Redis;
    readonly #namespace: string;
    readonly #log: (message: string) => void;
    #instances: ioBroker.InstanceObject[] = [];
    #revision = 0;
    #timer: NodeJS.Timeout | null = null;
    #changeTimer: NodeJS.Timeout | null = null;

    /**
     * @param options how to connect to the database
     * @param namespace namespace of all objects
     * @param log logs a problem
     */
    constructor(options: RedisOptions, namespace: string, log: (message: string) => void) {
        const common: RedisOptions = { ...options, lazyConnect: true, retryStrategy: () => 1_000 };
        this.#client = new Redis({ ...common, maxRetriesPerRequest: 0, enableOfflineQueue: false });
        this.#subscriber = new Redis(common);
        this.#namespace = namespace;
        this.#log = log;
        // the node tells the user if the server does not work
        this.#client.on('error', () => {});
        this.#subscriber.on('error', () => {});
    }

    get instances(): ioBroker.InstanceObject[] {
        return this.#instances;
    }

    get revision(): number {
        return this.#revision;
    }

    async open(): Promise<void> {
        await this.#client.connect();
        await this.#subscriber.connect();
        // the changes on the master arrive here too
        this.#subscriber.on('pmessage', (_pattern, key: string) => {
            if (INSTANCE_KEY.test(key)) {
                this.#changeTimer ??= setTimeout(() => {
                    this.#changeTimer = null;
                    void this.#update();
                }, CHANGE_DELAY);
            }
        });
        await this.#subscriber.psubscribe(`${this.#namespace}.o.system.adapter.*`);
        await this.#update();
        this.#timer = setInterval(() => void this.#update(), INSTANCES_INTERVAL);
    }

    close(): void {
        this.#timer && clearInterval(this.#timer);
        this.#changeTimer && clearTimeout(this.#changeTimer);
        this.#client.disconnect();
        this.#subscriber.disconnect();
    }

    async getObject(id: string): Promise<ioBroker.AnyObject | null> {
        const text = await this.#client.get(`${this.#namespace}.o.${id}`);
        return text ? JSON.parse(text) : null;
    }

    async #update(): Promise<void> {
        try {
            const instances = await this.#read();
            if (!isDeepStrictEqual(instances, this.#instances)) {
                this.#instances = instances;
                this.#revision++;
            }
        } catch (e) {
            // the database may just be replaced by the one of the master
            this.#log(`Cannot read the instances: ${e.message}`);
        }
    }

    async #read(): Promise<ioBroker.InstanceObject[]> {
        let keys = await this.#client.smembers(`${this.#namespace}.s.object.type.instance`);
        if (!keys.length) {
            // the sets are not activated
            const pattern = `${this.#namespace}.o.system.adapter.*`;
            for await (const found of this.#client.scanStream({ match: pattern, count: 1_000 })) {
                keys.push(...(found as string[]));
            }
        }
        keys = [...new Set(keys.filter(key => INSTANCE_KEY.test(key)))].sort();
        const objects = keys.length ? await this.#client.mget(keys) : [];
        return objects
            .map(text => (text ? (JSON.parse(text) as ioBroker.InstanceObject) : null))
            .filter(object => object?.type === 'instance') as ioBroker.InstanceObject[];
    }
}

/**
 * Use the objects database in Redis
 *
 * @param node the server
 * @param options how to connect to the database
 * @param namespace namespace of all objects
 * @param logger logger
 * @param logPrefix prefix of all log messages
 */
export async function openRedisObjects(
    node: RedisNode,
    options: RedisOptions,
    namespace: string,
    logger: InternalLogger,
    logPrefix: string,
): Promise<PairObjects> {
    const instances = new RedisInstances(options, namespace, message => logger.debug(`${logPrefix} ${message}`));
    await instances.open();
    const database = createDatabase(node);
    return {
        ...database,
        // Redis does not wait for the slave before it confirms something to a client
        waitForCopy: null,
        get position() {
            return { objects: node.position, files: node.position };
        },
        get copyProgress() {
            return node.copyProgress;
        },
        count: async () => ({ objects: await countKeys(options, `${namespace}.o.*`) }),
        getInstances: () => instances.instances,
        getRevision: () => instances.revision,
        getObject: id => instances.getObject(id),
        close: async () => {
            instances.close();
            await database.close();
        },
    };
}
