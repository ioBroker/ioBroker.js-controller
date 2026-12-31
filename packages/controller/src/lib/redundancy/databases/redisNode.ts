import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import fs from 'fs-extra';
import { Redis, type RedisOptions } from 'ioredis';
import { endEpoch, type ChangePosition, type EpochEnd } from '@iobroker/db-base';
import { REDIS_POSITION_KEY } from '@iobroker/js-controller-common-db/constants';
import type { InternalLogger } from '@iobroker/js-controller-common-db/tools';
import { NO_DATA_EPOCH, isConflict } from '@/lib/redundancy/position.js';
import type { CopyProgress } from '@/lib/redundancy/progress.js';

const gzip = promisify<string, Buffer>(zlib.gzip);

/** Where the data of a server stands, stored in its first database. The slave gets it together with the data */
const POSITION_KEY = REDIS_POSITION_KEY;
/** Milliseconds between two new positions of the master. The slave has everything up to the position it has got */
const BEAT_INTERVAL = 200;
/**
 * A master that fails has often made some changes the other host does not know. Only more new positions than this are a
 * reason to tell the user, it is 10 seconds
 */
const MAX_LOST_BEATS = 50;
/** Milliseconds between two looks at the position on the slave */
const POLL_INTERVAL = 100;
/** Milliseconds between two checks whether the server was restarted and has lost its settings */
const CHECK_INTERVAL = 1_000;
/** A master without a working database gives its role away after this time, in ms */
const MAX_SILENCE = 3_000;
/** No server has so many replicas, so it refuses all changes, but goes on to send the former ones to the slave */
const IMPOSSIBLE_REPLICAS = 99;
/** Changes the server keeps for a slave that was not connected for some time, in bytes. Then no whole copy is needed */
const BACKLOG_SIZE = 32 * 1024 * 1024;
/** The last data of the former master is in the database within this time, in ms */
const LINK_END_TIMEOUT = 300;

/** Keys of the objects and states with their ID */
const DATA_KEY = /^([^.]+\.o|io)\.(.+)$/s;

/** Position of the data as it is stored */
interface RedisPosition extends ChangePosition {
    /** The former epochs that lead to the position */
    history?: EpochEnd[];
}

/** Position without any data */
const NO_POSITION: ChangePosition = { epoch: NO_DATA_EPOCH, epochId: '', seq: 0 };

/** Way of the replication to the Redis server of the master */
export interface MasterLink {
    /**
     * Wait for the Redis server of this host
     *
     * @returns the port on this host that leads to the Redis server of the master
     */
    open: () => Promise<number>;
    /** Use another path to the partner if this one does not work anymore */
    checkAddresses: () => void;
    /** End all connections */
    close: () => Promise<void>;
}

/** Options of the {@link RedisNode} */
export interface RedisNodeOptions {
    /** How to connect to the server of this host */
    connection: RedisOptions;
    /** Way to the server of the master */
    link: MasterLink;
    /**
     * Called on the master if the server has lost changes or does not work. `rest` is the position of what is left, null
     * if this is not known. Returns whether this host stops to be the master
     */
    onDataLost: (reason: string, rest: ChangePosition | null) => boolean;
    /** Called after every change of the position */
    onProgress: () => void;
    /** Logger */
    logger: InternalLogger;
    /** Prefix of all log messages */
    logPrefix: string;
}

/**
 * The Redis server of a host that belongs to a redundant pair. Every host has its own one, and the slave uses the
 * replication of Redis. Nobody besides js-controller changes the direction, so there is no Sentinel.
 */
export class RedisNode {
    readonly #options: RedisNodeOptions;
    readonly #client: Redis;
    #mode: 'locked' | 'slave' | 'master' = 'locked';
    #position: RedisPosition = NO_POSITION;
    /** The server of this master has lost changes, so nobody may copy it until this host gets a role again */
    #hasLostData = false;
    /** Rises with every change of the mode, so an answer of the server to an older question is ignored */
    #generation = 0;
    #linkPort = 0;
    #timers: NodeJS.Timeout[] = [];
    #isReading = false;
    /** The first position of a new epoch is not stored yet */
    #isStarting = false;
    #workedAt = performance.now();
    #error = '';
    #isClosed = false;
    #copyProgress: CopyProgress | null = null;

    /**
     * @param options the options
     */
    constructor(options: RedisNodeOptions) {
        this.#options = options;
        this.#client = new Redis({
            ...options.connection,
            db: 0,
            lazyConnect: true,
            // a command must not be executed later, e.g. after the role has changed
            enableOfflineQueue: false,
            autoResendUnfulfilledCommands: false,
            maxRetriesPerRequest: 0,
            connectTimeout: 1_000,
            commandTimeout: 5_000,
            retryStrategy: () => 200,
            connectionName: 'iobroker-redundancy',
        });
        this.#client.on('error', e => this.#setError(e.message));
        // it may have been restarted
        this.#client.on('ready', () => void this.#check());
    }

    /** Where the data stands */
    get position(): ChangePosition {
        const { epoch, epochId, seq } = this.#position;
        return { epoch, epochId, seq };
    }

    /** How far the whole copy is that this server gets from the one of the master, null if there is none */
    get copyProgress(): CopyProgress | null {
        return this.#mode === 'slave' ? this.#copyProgress : null;
    }

    /**
     * Whether the slave has changes this server does not know
     *
     * @param position position of the slave
     */
    isConflict(position: ChangePosition): boolean {
        const { seq, history = [] } = this.#position;
        // it counts the positions, not the changes
        const other = { ...position, seq: position.seq - MAX_LOST_BEATS };
        return seq > 0 && isConflict('objects', other, this.#position, history);
    }

    /** Whether the server still has all changes. If it was restarted, it can have lost the last ones or everything */
    async isIntact(): Promise<boolean> {
        if (this.#hasLostData) {
            return false;
        }
        const { epochId, seq } = this.#position;
        const text = await this.#client.get(POSITION_KEY);
        const stored: ChangePosition | null = text ? JSON.parse(text) : null;
        // it can have been noticed meanwhile, and the next one can just have been stored
        return (
            !this.#hasLostData &&
            !!stored &&
            stored.epochId === epochId &&
            stored.seq >= seq &&
            stored.seq <= this.#position.seq + 1
        );
    }

    /** Connect to the server. Nobody can change its data until this host is the master */
    async open(): Promise<void> {
        const { logger, logPrefix } = this.#options;
        this.#client.connect().catch(e => this.#setError(e.message));
        for (let isLogged = false; ; await wait(200)) {
            try {
                await this.#lock();
                await this.#read();
                break;
            } catch (e) {
                if (!isLogged) {
                    isLogged = true;
                    logger.warn(`${logPrefix} Cannot connect to Redis, trying again: ${e.message}`);
                }
            }
        }
        this.#timers.push(
            setInterval(() => void this.#poll(), POLL_INTERVAL),
            setInterval(() => void this.#beat(), BEAT_INTERVAL),
            setInterval(() => void this.#check(), CHECK_INTERVAL),
        );
    }

    /**
     * Refuse or allow the changes of all clients
     *
     * @param isReadOnly whether clients can only read
     */
    async setReadOnly(isReadOnly: boolean): Promise<void> {
        if (!isReadOnly) {
            await this.#client.config('SET', 'min-replicas-to-write', 0);
            return;
        }
        if (this.#mode === 'locked') {
            // the server may just have been restarted, then everybody could change it
            await this.#client.config('SET', 'min-replicas-to-write', IMPOSSIBLE_REPLICAS).catch(() => {});
        }
        if (this.#mode !== 'master') {
            return;
        }
        // at once, so no change can be made after the last position
        const next = { ...this.#position, seq: this.#position.seq + 1 };
        this.#setMode('locked');
        const results = await this.#client
            .multi()
            .set(POSITION_KEY, JSON.stringify(next))
            .config('SET', 'min-replicas-to-write', IMPOSSIBLE_REPLICAS)
            .exec();
        const error = results?.find(([e]) => e)?.[0];
        if (error) {
            throw error;
        }
        this.#setPosition(next);
    }

    /**
     * This host is the master now
     *
     * @param epoch number of the new epoch
     * @param epochId its ID
     */
    async startEpoch(epoch: number, epochId: string): Promise<void> {
        if (this.#position.epochId === epochId) {
            // objects and states are on the same server
            return;
        }
        const { seq, history = [] } = this.#position;
        const next = { epoch, epochId, seq: seq + 1, history: endEpoch(history, this.#position) };
        this.#hasLostData = false;
        this.#setMode('master');
        this.#position = next;
        // the former position is still in the database, and would look like the last changes were lost
        this.#isStarting = true;
        try {
            await this.#client.call('REPLICAOF', 'NO', 'ONE');
            await this.#client.config('SET', 'min-replicas-to-write', 0);
            await this.#client.set(POSITION_KEY, JSON.stringify(next));
        } finally {
            this.#isStarting = false;
        }
        this.#workedAt = performance.now();
        this.#options.onProgress();
    }

    /** Write a new position after the last change */
    async flush(): Promise<void> {
        for (let i = 0; this.#mode === 'master' && this.#isReading && i < 100; i++) {
            await wait(10);
        }
        await this.#beat();
    }

    /** This host is the slave now, get everything from the master */
    async follow(): Promise<void> {
        if (this.#mode === 'slave') {
            return;
        }
        this.#hasLostData = false;
        this.#setMode('slave');
        this.#linkPort = await this.#options.link.open();
        await this.#startReplication();
    }

    /** End the replication. Everything that has arrived is in the database afterwards */
    async stopFollowing(): Promise<void> {
        if (this.#mode !== 'slave') {
            return;
        }
        this.#setMode('locked');
        await this.#options.link.close();
        try {
            for (const end = performance.now() + LINK_END_TIMEOUT; performance.now() < end; await wait(5)) {
                const { master_link_status: status } = await this.#getReplication();
                if (status !== 'up') {
                    break;
                }
            }
            await this.#read();
        } catch (e) {
            this.#setError(e.message);
        }
    }

    /**
     * Store all objects and states in compressed files, in the format of the backups
     *
     * @param dir the directory
     */
    async saveCopy(dir: string): Promise<void> {
        const { connection } = this.#options;
        const client = new Redis({ ...connection, maxRetriesPerRequest: 0, connectionName: 'iobroker-redundancy' });
        client.on('error', () => {});
        try {
            const content: Record<'objects' | 'states', Record<string, unknown>> = { objects: {}, states: {} };
            for await (const keys of client.scanStream({ count: 1_000 }) as AsyncIterable<string[]>) {
                const known = keys.filter(key => DATA_KEY.test(key));
                const values = known.length ? await client.mget(known) : [];
                known.forEach((key, i) => {
                    const [, name, id] = DATA_KEY.exec(key)!;
                    const value = parseJson(values[i]);
                    if (value !== undefined) {
                        content[name.endsWith('.o') ? 'objects' : 'states'][id] = value;
                    }
                });
            }
            for (const [name, values] of Object.entries(content)) {
                if (Object.keys(values).length) {
                    await fs.outputFile(path.join(dir, `${name}.json.gz`), await gzip(JSON.stringify(values)));
                }
            }
        } finally {
            client.disconnect();
        }
    }

    /** Use another path to the partner if this one does not work anymore */
    checkAddresses(): void {
        this.#options.link.checkAddresses();
    }

    /** js-controller ends. Without it the CLI can change the data again */
    async close(): Promise<void> {
        if (this.#isClosed) {
            return;
        }
        this.#isClosed = true;
        this.#timers.forEach(timer => clearInterval(timer));
        await this.stopFollowing();
        await this.#client.call('REPLICAOF', 'NO', 'ONE').catch(() => {});
        await this.#client.config('SET', 'min-replicas-to-write', 0).catch(() => {});
        this.#client.disconnect();
    }

    #setMode(mode: 'locked' | 'slave' | 'master'): void {
        this.#mode = mode;
        this.#generation++;
    }

    #setPosition(position: RedisPosition): void {
        const { epochId, seq, epoch } = this.#position;
        const isNew = position.epochId !== epochId || position.seq !== seq || position.epoch !== epoch;
        this.#position = position;
        if (isNew) {
            this.#options.onProgress();
        }
    }

    /**
     * Log a problem, but not again and again
     *
     * @param message what is wrong, empty if everything works
     */
    #setError(message: string): void {
        if (message && message !== this.#error && !this.#isClosed) {
            this.#options.logger.warn(`${this.#options.logPrefix} Redis of this host: ${message}`);
        }
        this.#error = message;
    }

    /** Refuse the changes of all clients. As a replica the server does it anyway */
    async #lock(): Promise<void> {
        await this.#client.config('SET', 'min-replicas-to-write', IMPOSSIBLE_REPLICAS);
        // it waits some seconds for more replicas otherwise, but there is only one
        await this.#client.config('SET', 'repl-diskless-sync-delay', 0);
        await this.#client.config('SET', 'repl-backlog-size', BACKLOG_SIZE);
    }

    async #startReplication(): Promise<void> {
        const { password } = this.#options.connection;
        await this.#lock();
        await this.#client.config('SET', 'replica-read-only', 'yes');
        await this.#client.config('SET', 'masterauth', password ?? '');
        await this.#client.call('REPLICAOF', '127.0.0.1', this.#linkPort);
    }

    /** Get the section `replication` of the server */
    async #getReplication(): Promise<Record<string, string>> {
        const info = await this.#client.info('replication');
        return Object.fromEntries(info.split('\r\n').map(line => line.split(':') as [string, string]));
    }

    /** Read the position from the server */
    async #read(): Promise<void> {
        const generation = this.#generation;
        const text = await this.#client.get(POSITION_KEY);
        if (generation === this.#generation) {
            // nobody can know the ID of data that has never belonged to a pair
            const isKnown = !text && this.#position.epoch === 0;
            this.#setPosition(text ? JSON.parse(text) : isKnown ? this.#position : createPosition());
        }
    }

    /** Look at the position regularly as long as this host is not the master */
    async #poll(): Promise<void> {
        if (this.#mode === 'master' || this.#isReading) {
            return;
        }
        this.#isReading = true;
        const generation = this.#generation;
        try {
            await this.#read();
            this.#setError('');
        } catch (e) {
            // e.g. it is loading a whole copy of the master, or it does not run
            if (generation === this.#generation) {
                this.#setPosition(NO_POSITION);
            }
            this.#setError(e.message);
        } finally {
            this.#isReading = false;
        }
    }

    /** Write a new position regularly on the master, and check whether the server still has the last one */
    async #beat(): Promise<void> {
        if (this.#mode !== 'master' || this.#isReading || this.#isStarting) {
            return;
        }
        this.#isReading = true;
        let generation = this.#generation;
        let current = this.#position;
        try {
            const text = await this.#client.get(POSITION_KEY);
            if (generation !== this.#generation) {
                return;
            }
            const stored: RedisPosition | null = text ? JSON.parse(text) : null;
            const isSame = stored?.epochId === current.epochId && stored.seq === current.seq;
            if (!isSame) {
                // At once: otherwise the last position would be stored again, as if nothing was missing, and the slave
                // would replace its good data
                this.#hasLostData = true;
                this.#setMode('locked');
                this.#position = stored ?? createPosition();
                const reason = 'Redis was restarted and has lost the last changes';
                if (this.#options.onDataLost(reason, this.#position)) {
                    return;
                }
                // Nobody has more right now, so it goes on with what is left. The slave may be off and have what is lost
                // here, so its data must not look like an older part of this one
                const { seq } = this.#position;
                const history = endEpoch(stored?.history ?? [], this.#position);
                current = { epoch: current.epoch, epochId: randomUUID(), seq, history };
                this.#hasLostData = false;
                this.#setMode('master');
                generation = this.#generation;
            }
            const next = { ...current, seq: current.seq + 1 };
            await this.#client.set(POSITION_KEY, JSON.stringify(next));
            if (generation === this.#generation) {
                this.#setPosition(next);
            }
            this.#workedAt = performance.now();
            this.#setError('');
        } catch (e) {
            this.#setError(e.message);
            const isDead = generation === this.#generation && performance.now() - this.#workedAt >= MAX_SILENCE;
            if (isDead && this.#options.onDataLost(`Redis does not work: ${e.message}`, null)) {
                // it can come back with older data
                this.#hasLostData = true;
                this.#setMode('locked');
                this.#position = NO_POSITION;
            }
        } finally {
            this.#isReading = false;
        }
    }

    /** A server that was restarted has lost its settings, and everybody could change its data */
    async #check(): Promise<void> {
        const mode = this.#mode;
        const generation = this.#generation;
        if (mode === 'master') {
            return;
        }
        try {
            const replication = await this.#getReplication();
            const { role, master_port: port } = replication;
            this.#copyProgress = getCopyProgress(replication);
            const isRight = mode === 'locked' || (role === 'slave' && Number(port) === this.#linkPort);
            const [, replicas] = (await this.#client.config('GET', 'min-replicas-to-write')) as string[];
            if (generation !== this.#generation) {
                return;
            }
            if (!isRight && this.#linkPort) {
                await this.#startReplication();
            } else if (Number(replicas) !== IMPOSSIBLE_REPLICAS) {
                await this.#lock();
            }
        } catch (e) {
            this.#setError(e.message);
        }
    }
}

/**
 * Get how far the whole copy of a server is
 *
 * @param replication what the server says about its replication
 */
function getCopyProgress(replication: Record<string, string>): CopyProgress | null {
    if (replication.master_sync_in_progress !== '1') {
        return null;
    }
    // the size is only known if the master has written its data into a file first
    const total = Number(replication.master_sync_total_bytes ?? 0);
    return { done: Number(replication.master_sync_read_bytes ?? 0), total: total > 0 ? total : null, unit: 'bytes' };
}

/**
 * Parse a value
 *
 * @param text the value, null if it was deleted meanwhile
 */
function parseJson(text: string | null): unknown {
    try {
        return text ? JSON.parse(text) : undefined;
    } catch {
        return undefined;
    }
}

/** Get the position of data that has never belonged to a pair */
function createPosition(): ChangePosition {
    return { epoch: 0, epochId: randomUUID(), seq: 0 };
}
