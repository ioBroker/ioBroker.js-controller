import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { Redis, type RedisOptions } from 'ioredis';
import type { ChangePosition } from '@iobroker/db-base';
import type { InternalLogger } from '@iobroker/js-controller-common-db/tools';
import { NO_DATA_EPOCH } from '@/lib/redundancy/position.js';

/** Where the data of a server stands, stored in its first database. The slave gets it together with the data */
const POSITION_KEY = 'iobroker.redundancy';
/** Milliseconds between two new positions of the master. The slave has everything up to the position it has got */
const BEAT_INTERVAL = 200;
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
    /** Called on the master if the server has lost changes or does not work. Returns whether the other host takes over */
    onDataLost: (reason: string) => boolean;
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
    #position: ChangePosition = NO_POSITION;
    /** Rises with every change of the mode, so an answer of the server to an older question is ignored */
    #generation = 0;
    #linkPort = 0;
    #timers: NodeJS.Timeout[] = [];
    #isReading = false;
    #workedAt = performance.now();
    #error = '';
    #isClosed = false;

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
        return this.#position;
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
        const next = { epoch, epochId, seq: this.#position.seq + 1 };
        this.#setMode('master');
        this.#position = next;
        await this.#client.call('REPLICAOF', 'NO', 'ONE');
        await this.#client.config('SET', 'min-replicas-to-write', 0);
        await this.#client.set(POSITION_KEY, JSON.stringify(next));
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
            for (const end = Date.now() + LINK_END_TIMEOUT; Date.now() < end; await wait(5)) {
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

    #setPosition(position: ChangePosition): void {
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
        if (this.#mode !== 'master' || this.#isReading) {
            return;
        }
        this.#isReading = true;
        const generation = this.#generation;
        const expected = this.#position;
        try {
            const text = await this.#client.get(POSITION_KEY);
            if (generation !== this.#generation) {
                return;
            }
            const stored: ChangePosition | null = text ? JSON.parse(text) : null;
            const isSame = stored?.epochId === expected.epochId && stored.seq === expected.seq;
            if (!isSame && this.#options.onDataLost('Redis was restarted and has lost the last changes')) {
                this.#setMode('locked');
                this.#position = stored ?? createPosition();
                return;
            }
            const next = { ...expected, seq: expected.seq + 1 };
            await this.#client.set(POSITION_KEY, JSON.stringify(next));
            if (generation === this.#generation) {
                this.#setPosition(next);
            }
            this.#workedAt = performance.now();
            this.#setError('');
        } catch (e) {
            this.#setError(e.message);
            const isDead = generation === this.#generation && performance.now() - this.#workedAt >= MAX_SILENCE;
            if (isDead && this.#options.onDataLost(`Redis does not work: ${e.message}`)) {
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
            const { role, master_port: port } = await this.#getReplication();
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

/** Get the position of data that has never belonged to a pair */
function createPosition(): ChangePosition {
    return { epoch: 0, epochId: randomUUID(), seq: 0 };
}
