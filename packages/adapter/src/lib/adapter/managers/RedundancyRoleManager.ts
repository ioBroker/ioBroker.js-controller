import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { tools } from '@iobroker/js-controller-common';
import {
    REDUNDANCY_HOST_READY_MESSAGE,
    REDUNDANCY_LEASE_FILE,
    REDUNDANCY_RECORDS_MESSAGE,
    REDUNDANCY_ROLE_ENV,
    REDUNDANCY_ROLE_MESSAGE,
    type RecordsProgress,
} from '@iobroker/js-controller-common-db/constants';
import type { AdapterRedundancyInfo, RecordStore, RedundancyRole, RememberedChanges } from '@/lib/_Types.js';
import { ChangeMemory } from './ChangeMemory.js';
import { NOT_CONNECTED, type ControllerChannel } from './PartnerInstance.js';
import { RecordSync } from './RecordSync.js';

/** How long the content of the lease file is used before it is read again, in ms */
const LEASE_CACHE_TIME = 100;
/** How long to wait after the change of the role until the host has taken this instance over, in ms */
const HOST_READY_TIMEOUT = 30_000;

/** Directory below `iobroker-data` for what the instances remember about their values. It is not copied to the slave */
const RECORDS_DIR = 'redundancy-records';

/** States of an instance that tell whether it is connected with its devices */
const CONNECTION_ID = /^[^.]+\.\d+\.info\.connection$/;

/** Methods of the database clients that change something. On the slave they do nothing */
const WRITE_METHODS = {
    states: ['setState', 'setRawState', 'delState', 'setSession', 'destroySession', 'pushMessage'],
    objects: [
        'setObject',
        'extendObject',
        'delObject',
        'chownObject',
        'chmodObject',
        'setDefaultAcl',
        'writeFile',
        'unlink',
        'rename',
        'touch',
        'rm',
        'mkdir',
        'chownFile',
        'chmodFile',
    ],
} as const;

/** Options of the {@link RedundancyRoleManager} */
export interface RedundancyRoleManagerOptions {
    /** The content of iobroker.json */
    config: Pick<ioBroker.IoBrokerJson, 'redundancy'>;
    /** Whether the instance runs in the process of the controller. Then it is only started on the master */
    isCompact: boolean;
    /** Called if the adapter tries to change something on the slave */
    onIgnored: (method: string, id: unknown) => void;
    /** Called after the role has changed */
    onChange: (role: RedundancyRole) => void;
    /** Name and number of the instance */
    getNamespace: () => string;
    /** Subscribe to everything the memory needs. The changes have to be given to it, see `memory` */
    onRemember: (memory: ChangeMemory) => Promise<void>;
    /** Called if the controller has ended while this host is the slave */
    onOrphaned: () => void;
    /** Log a message */
    log: (level: 'debug' | 'info' | 'warn', message: string) => void;
    /** Path of the lease file, only for tests */
    leaseFile?: string;
    /** The data directory, only for tests */
    dataDir?: string;
    /** The connection to the controller, only for tests */
    channel?: ControllerChannel;
}

/** Knows the role of the host in a redundant pair, and keeps an instance on the slave from changing anything */
export class RedundancyRoleManager implements AdapterRedundancyInfo {
    readonly #options: RedundancyRoleManagerOptions;
    #role: RedundancyRole = 'single';
    #lease = { isValid: false, checkedAt: -Infinity };
    /** The connections to devices this instance has reported on the slave, by the ID of the state */
    readonly #connections = new Map<string, unknown>();
    /** They wait until this host is the master */
    #waiting: (() => void)[] = [];
    #beforeActive: (() => Promise<void>) | null = null;
    /** Resolved as soon as the instance may go on after the change of the role */
    #active = Promise.resolve();
    #hostReady: Promise<void> | null = null;
    #setHostReady = (): void => {};
    #receivesCommands = false;
    #memory: ChangeMemory | null = null;
    /** The object of this instance */
    #instance: Pick<ioBroker.InstanceObject, 'common' | 'native'> | null = null;
    #records: RecordSync | null = null;

    /**
     * @param options the options
     */
    constructor(options: RedundancyRoleManagerOptions) {
        this.#options = options;
        const { config, isCompact, onOrphaned } = options;
        if (!config.redundancy?.enabled) {
            return;
        }
        this.#role = 'master';
        if (!isCompact && process.env[REDUNDANCY_ROLE_ENV] === 'slave') {
            this.#role = 'slave';
            this.#hostReady = new Promise(resolve => {
                this.#setHostReady = () => {
                    this.#hostReady = null;
                    resolve();
                };
            });
            // this process stays the same after the change of the role, but its children must not think that they wait
            delete process.env[REDUNDANCY_ROLE_ENV];
            process.on('message', message => this.#receive(message));
            process.once('disconnect', () => this.#role === 'slave' && onOrphaned());
        }
    }

    /** Role of the host this instance runs on */
    get role(): RedundancyRole {
        return this.#role;
    }

    /** Whether this instance may control its devices */
    get active(): boolean {
        return this.#role === 'single' || (this.#role === 'master' && this.#hasLease());
    }

    /** Address the devices know */
    get sharedAddress(): string | null {
        const { redundancy } = this.#options.config;
        return redundancy?.enabled ? redundancy.sharedAddress.split('/')[0] : null;
    }

    /** Address of this host */
    get ownAddress(): string | null {
        const { redundancy } = this.#options.config;
        return redundancy?.enabled ? redundancy.main.address : null;
    }

    /** Wait until the host of this instance is the master */
    whenActive(): Promise<void> {
        return this.isSlave ? new Promise(resolve => this.#waiting.push(resolve)) : this.#active;
    }

    /** Get the changes with `ack: false` on the slave too */
    receiveCommands(): void {
        this.#receivesCommands = true;
    }

    /** Remember the changes of the states that have settings for this instance as long as this host is the slave */
    async rememberChanges(): Promise<void> {
        if (this.isSlave && !this.#memory) {
            this.#memory = new ChangeMemory(this.#options.getNamespace());
            await this.#options.onRemember(this.#memory);
        }
    }

    /** Get the changes that were remembered, and do not remember more */
    takeChanges(): Record<string, RememberedChanges> {
        const changes = this.#memory?.take() ?? {};
        this.#memory = null;
        return changes;
    }

    /**
     * Whether both hosts have another value for a setting
     *
     * @param setting name of the attribute of `native`
     */
    isHostSpecific(setting: string): boolean {
        const { redundancy } = this.#options.config;
        if (!redundancy?.enabled || !this.#instance) {
            return false;
        }
        const { address, partner } = redundancy.main;
        const [own, other] = [address, partner].map(host => {
            const native = this.#getNativeOf(host);
            return setting in native
                ? native[setting]
                : setting.split('.').reduce<any>((value, name) => value?.[name], native);
        });
        return !isDeepStrictEqual(own, other);
    }

    /** Start the containers of this instance on the slave too */
    async startContainers(): Promise<void> {
        const task = this.#beforeActive;
        this.#beforeActive = null;
        await task?.();
    }

    /**
     * Keep the values the same that this instance records on both hosts
     *
     * @param store access to the values of this host
     */
    syncRecords(store: RecordStore): void {
        const { config, getNamespace, log, dataDir = path.dirname(tools.getConfigFileName()), channel } = this.#options;
        if (!config.redundancy?.enabled || this.#records) {
            return;
        }
        this.#records = new RecordSync(store, {
            file: path.join(dataDir, RECORDS_DIR, `${getNamespace()}.json`),
            pair: crypto.createHash('sha256').update(config.redundancy.key).digest('hex').substring(0, 16),
            isSlave: () => this.isSlave,
            log,
            channel,
        });
    }

    /**
     * Tell the other host that a value was stored, changed or deleted with a message
     *
     * @param change the change
     */
    changeRecords(change: unknown): void {
        this.#records?.change(change);
    }

    /** The instance ends */
    close(): void {
        this.#records?.stop();
    }

    /** Remembers the changes of some states until the instance takes them, null if it does not */
    get memory(): ChangeMemory | null {
        return this.#memory;
    }

    /**
     * Whether a changed state is a command, and this instance must not execute it as it runs on the slave
     *
     * @param state the new state
     */
    isCommandForMaster(state: ioBroker.State | null | undefined): boolean {
        return this.isSlave && !this.#receivesCommands && !!state && !state.ack;
    }

    /**
     * Do something as soon as this host is the master, before the instance goes on. Must be called on the slave
     *
     * @param task what to do, it must not throw
     */
    runBeforeActive(task: () => Promise<void>): void {
        this.#beforeActive = task;
    }

    /**
     * Until when the host does not hear the messages of this instance: on the slave, and until the host has taken it
     * over after the change of the role. `null` if there is nothing to wait for
     */
    get hostReady(): Promise<void> | null {
        return this.#hostReady;
    }

    /** Whether this instance runs on the slave, so it cannot change anything */
    get isSlave(): boolean {
        return this.#role === 'slave';
    }

    /**
     * Get what this instance has reported about its connections to devices on the slave. Everything else is the same on
     * the master, but that instance resets them when it ends, and this one does not report them again
     */
    takeConnections(): [id: string, state: unknown][] {
        const connections = [...this.#connections];
        this.#connections.clear();
        return connections;
    }

    /**
     * Whether a state has to be written although it has the same value. On the slave the value is the one of the master
     *
     * @param id ID of the state
     */
    mustWrite(id: string): boolean {
        return this.isSlave && CONNECTION_ID.test(id);
    }

    /**
     * Let a database client do nothing instead of a change as long as this host is the slave. The master does the same
     * change, and this host gets it from there
     *
     * @param client the client
     * @param type its type
     */
    guard(client: object, type: keyof typeof WRITE_METHODS): void {
        if (!this.isSlave) {
            return;
        }
        const methods = client as Record<string, (...args: any[]) => unknown>;
        for (const name of WRITE_METHODS[type]) {
            const original = methods[name];
            methods[name] = (...args) => {
                if (!this.isSlave) {
                    return original.apply(client, args);
                }
                const [id, value] = args;
                if (name === 'setState' && CONNECTION_ID.test(id)) {
                    this.#connections.set(id, value);
                    this.#showConnection(value);
                } else {
                    this.#options.onIgnored(name, id);
                }
                const results: Record<string, unknown> = {
                    setState: id,
                    setRawState: id,
                    delState: id,
                    setObject: { id },
                    extendObject: { id, value },
                    rm: [],
                };
                const callback = args.findLast(arg => typeof arg === 'function');
                return tools.maybeCallbackWithError(callback, null, results[name]);
            };
        }
    }

    /**
     * Nobody would notice that an instance on the slave cannot record into its own database, as the state is the one of
     * the master. So the user sees it together with the recorded values
     *
     * @param value what the instance writes into `info.connection`
     */
    #showConnection(value: unknown): void {
        if (!this.#receivesCommands) {
            return;
        }
        const isConnected = !!(value && typeof value === 'object' ? (value as ioBroker.State).val : value);
        if (this.#records) {
            this.#records.setConnected(isConnected);
        } else if (!isConnected) {
            const { channel = process } = this.#options;
            const progress: RecordsProgress = { state: 'waiting', values: 0, reason: NOT_CONNECTED };
            channel.send?.({ type: REDUNDANCY_RECORDS_MESSAGE, progress });
        }
    }

    /**
     * Get the settings of an instance with the values for this host
     *
     * @param instance object of the instance
     */
    getNative(instance: Pick<ioBroker.InstanceObject, 'common' | 'native'>): Record<string, any> {
        const { redundancy } = this.#options.config;
        if (!redundancy?.enabled) {
            return instance.native;
        }
        // the adapter gets the settings themselves and may change them
        this.#instance = structuredClone({ common: instance.common, native: instance.native });
        const isSame = !instance.common?.redundancy?.hosts?.[redundancy.main.address];
        return isSame ? instance.native : this.#getNativeOf(redundancy.main.address);
    }

    /**
     * Get the settings of this instance on one of the hosts
     *
     * @param host address of the host
     */
    #getNativeOf(host: string): Record<string, any> {
        const { common, native } = this.#instance!;
        return tools.applyHostSettings(native ?? {}, common?.redundancy?.hosts?.[host] ?? {});
    }

    /**
     * Handle a message of the controller
     *
     * @param message the message
     */
    #receive(message: unknown): void {
        const { type, role } = (message ?? {}) as { type?: string; role?: RedundancyRole };
        if (type === REDUNDANCY_HOST_READY_MESSAGE) {
            this.#setHostReady();
        } else if (type === REDUNDANCY_ROLE_MESSAGE && role && role !== this.#role) {
            this.#role = role;
            this.#lease.checkedAt = -Infinity;
            this.#options.onChange(role);
            if (!this.isSlave) {
                this.#active = this.#beforeActive?.() ?? Promise.resolve();
                void this.#active.then(() => this.#waiting.splice(0).forEach(resolve => resolve()));
                setTimeout(this.#setHostReady, HOST_READY_TIMEOUT).unref();
            }
        }
    }

    /** Whether the agent still says that this host is the master */
    #hasLease(): boolean {
        const now = performance.now();
        if (now - this.#lease.checkedAt >= LEASE_CACHE_TIME) {
            this.#lease = { isValid: this.#readLease() > process.hrtime.bigint(), checkedAt: now };
        }
        return this.#lease.isValid;
    }

    #readLease(): bigint {
        try {
            return fs.readFileSync(this.#options.leaseFile ?? REDUNDANCY_LEASE_FILE).readBigInt64LE();
        } catch {
            // the agent does not run
            return 0n;
        }
    }
}
