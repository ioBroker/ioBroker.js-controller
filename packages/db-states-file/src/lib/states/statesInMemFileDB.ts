/**
 *      States DB in memory - Server
 *
 *      Copyright 2013-2026 bluefox <dogafox@gmail.com>
 *
 *      MIT License
 *
 */
/// <reference types="@iobroker/types-dev" />

import {
    ChangeLog,
    InMemoryFileDB,
    META_ID,
    tools,
    type ChangeLogOptions,
    type ChangePosition,
    type EpochEnd,
    type ChangeRecord,
    type FileDbSettings,
    type MetaObject,
    type SnapshotEntry,
    type SubscriptionClient,
} from '@iobroker/db-base';
import { isDeepStrictEqual } from 'node:util';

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

/** A change of the states database, as it is sent to a copy on another host */
export type StateChange =
    | {
          /** A state was written */
          op: 'set';
          /** ID of the state */
          id: string;
          /** The state as it is stored */
          state: ioBroker.State;
          /** Seconds after which the state expires */
          expire?: number;
      }
    | {
          /** A state was deleted or has expired */
          op: 'del';
          /** ID of the state */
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
 * This class inherits InMemoryFileDB class and adds all relevant logic for states
 * including the available methods for use by js-controller directly
 */
export class StatesInMemoryFileDB<THandler extends SubscriptionClient> extends InMemoryFileDB<
    ioBroker.State | ioBroker.Session,
    THandler
> {
    private readonly META_ID: string = META_ID;
    private session: Record<string, ioBroker.Session> = {};
    protected stateExpires: Record<string, NodeJS.Timeout> = {};
    protected sessionExpires: Record<string, { sessionEnd: number; timeout: NodeJS.Timeout | null }> = {};
    private readonly ONE_DAY_IN_SECS: number = 24 * 60 * 60 * 1_000;
    private readonly writeFileInterval: number;
    /** Changes for the copy of this database on another host, only with redundancy */
    protected changeLog: ChangeLog<StateChange> | null = null;
    /** Seconds until the states expire, only with redundancy. The copy must know them too, see `_setReadOnly` */
    private readonly expires = new Map<string, number>();
    private expireTimer: NodeJS.Timeout | undefined;

    /**
     * @param settings Settings for the states database
     */
    constructor(settings: FileDbSettings<ioBroker.State | ioBroker.Session>) {
        settings.fileDB ??= {
            fileName: 'states.json',
            backupDirName: 'backup-objects',
        };
        super(settings);

        this.writeFileInterval =
            this.settings.connection && typeof this.settings.connection.writeFileInterval === 'number'
                ? this.settings.connection.writeFileInterval
                : 30_000;
        if (settings.jsonlDB) {
            this.log.silly(`${this.namespace} States DB uses file write interval of ${this.writeFileInterval} ms`);
        }
    }

    /** Remove the states that would have expired while the database was closed, e.g. as the host crashed */
    protected override _onOpen(): void {
        super._onOpen();
        if (!this.isReplicated) {
            this._expireAll();
            return;
        }
        // The copy on the other host must not miss their deletion, see `_setReadOnly`. Without a change log by then the
        // redundancy was switched off
        this.expireTimer = setTimeout(() => !this.changeLog && this._expireAll(), 10_000);
    }

    /**
     * Expire all states that have an expiration set and (re)start the save timer
     */
    _expireAll(): void {
        Object.keys(this.stateExpires).forEach(id => {
            clearTimeout(this.stateExpires[id]);
            this._expireState(id);
        });
        // Set as expire all states that could expire
        Object.entries(this.dataset).forEach(([id, obj]) => {
            if ((obj as ioBroker.State)?.expire) {
                this._expireState(id, true);
            }
        });

        this.stateTimer ||= setTimeout(() => this.saveState(), this.writeFileInterval);
    }

    /**
     * Remove an expired state and optionally publish the deletion
     *
     * @param id The ID of the state to expire
     * @param dontPublish If true, do not publish the deletion to subscribers
     */
    _expireState(id: string, dontPublish?: boolean): void {
        if (this.stateExpires[id] !== undefined) {
            delete this.stateExpires[id];
        }

        this.expires.delete(id);
        if (this.dataset[id] !== undefined) {
            delete this.dataset[id];
            this.changeLog?.append({ op: 'del', id });
            !dontPublish && setImmediate(() => this.publishAll('state', id, null));
        }

        if (!this.stateTimer) {
            this.stateTimer = setTimeout(() => this.saveState(), this.writeFileInterval);
        }
    }

    /**
     * Remove an expired session and clear its timeout
     *
     * @param id The ID of the session to expire
     */
    _expireSession(id: string): void {
        if (this.sessionExpires[id]) {
            if (this.sessionExpires[id].timeout) {
                clearTimeout(this.sessionExpires[id].timeout);
            }
            delete this.sessionExpires[id];
        }

        if (this.session[id] !== undefined) {
            delete this.session[id];
        }
    }

    /**
     * Destructor of the class. Called when shutting down to expire states and clear the save timer.
     */
    async destroy(): Promise<void> {
        clearTimeout(this.expireTimer);
        if (this.changeLog) {
            // the other host knows them too and goes on
            this._storePositions(true);
            Object.values(this.stateExpires).forEach(timer => clearTimeout(timer));
        } else {
            this._expireAll();
        }

        await super.destroy();

        if (this.stateTimer) {
            clearTimeout(this.stateTimer);
            this.stateTimer = null;
        }
    }

    /**
     * Get the values of the given state IDs (used by the server)
     *
     * @param keys The state IDs to read
     */
    _getStates(keys: string[]): (ioBroker.State | ioBroker.Session | null)[] {
        if (!keys || !Array.isArray(keys)) {
            throw new Error('no keys');
        }
        return keys.map(el => {
            const obj = this.dataset[el];
            return obj !== undefined ? obj : null;
        });
    }

    /**
     * Get the value of a single state (used by the server)
     *
     * @param id The state ID to read
     */
    _getState(id: string): ioBroker.State {
        return this.dataset[id] as ioBroker.State;
    }

    /**
     * Get the meta dictionary, creating it if it does not exist yet
     */
    _ensureMetaDict(): Record<string, string> {
        let meta: Record<string, string> = this.dataset[this.META_ID] as Record<string, string>;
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
     * Sets given value to ID in metaNamespace
     *
     * @param id The meta ID to write
     * @param value The value to store
     */
    setMeta(id: string, value: string): void {
        const meta = this._ensureMetaDict();
        meta[id] = value;
        // Make sure the object gets re-written, especially when using an external DB
        this.dataset[this.META_ID] = meta;
        this.changeLog?.append({ op: 'meta', id, value });

        setImmediate(() => {
            // publish event in states
            this.log.silly(`${this.namespace} memory publish meta ${id} ${value}`);
            this.publishAll('meta', id, value);
        });

        this.stateTimer ||= setTimeout(() => this.saveState(), this.writeFileInterval);
    }

    /**
     * Directly set a state value and optionally schedule its expiration (used by the server)
     *
     * @param id The state ID to set
     * @param obj The state object to store
     * @param expire Optional expiration time in seconds
     */
    _setStateDirect(id: string, obj: ioBroker.State, expire?: number): void {
        if (this.stateExpires[id]) {
            clearTimeout(this.stateExpires[id]);
            delete this.stateExpires[id];
        }
        this.dataset[id] = obj;

        if (expire) {
            this.stateExpires[id] = setTimeout(() => this._expireState(id), expire * 1000);
            this.dataset[id].expire = 1;
        }
        if (this.changeLog) {
            this._setExpire(id, expire);
            this.changeLog.append({ op: 'set', id, state: obj, expire });
        }

        // If val === undefined, the state was just created and not filled with value
        if (obj.val !== undefined) {
            setImmediate(() => {
                // publish event in states
                this.log.silly(`${this.namespace} memory publish ${id} ${JSON.stringify(obj)}`);
                this.publishAll('state', id, obj);
            });
        }

        if (!this.stateTimer) {
            this.stateTimer = setTimeout(() => this.saveState(), this.writeFileInterval);
        }
    }

    /**
     * Delete a state and publish the deletion (used by the server)
     *
     * @param id The state ID to delete
     */
    _delState(id: string): void {
        if (this.stateExpires[id]) {
            clearTimeout(this.stateExpires[id]);
            delete this.stateExpires[id];
        }

        this.expires.delete(id);
        const state = this.dataset[id];
        if (state) {
            delete this.dataset[id];
            this.changeLog?.append({ op: 'del', id });
            setImmediate(() => this.publishAll('state', id, null));
        }

        if (!this.stateTimer) {
            this.stateTimer = setTimeout(() => this.saveState(), this.writeFileInterval);
        }
    }

    /**
     * Start to number all changes from now on and keep them for the copy of this database on another host
     *
     * @param options position to start from, by default the stored one, and the limits of the log
     */
    _enableChangeLog(options?: ChangeLogOptions): ChangeLog<StateChange> {
        this.changeLog = new ChangeLog<StateChange>({ ...this._getStoredPosition('states'), ...options });
        return this.changeLog;
    }

    /**
     * Start a new epoch, because this host becomes the master
     *
     * @param epoch the new epoch
     * @param epochId unique ID of this start of the epoch
     */
    _startEpoch(epoch: number, epochId: string): void {
        const changeLog = this._getChangeLog();
        changeLog.startEpoch(epoch, epochId);
        // so the copy gets to know the epoch at once
        changeLog.append({ op: 'epoch' });
    }

    /**
     * Store the position of the change log
     *
     * @param clean whether nothing changes anymore before the database is closed
     */
    _storePositions(clean: boolean): void {
        if (this.changeLog) {
            this._storePosition('states', this.changeLog.position, clean, this.changeLog.history);
        }
    }

    /**
     * Apply a change of the master to this copy and publish it to the subscribers of this host
     *
     * @param record the received change
     * @throws {Error} if the change is not the next one, see `ChangeLog.follow`
     */
    _applyChange(record: ChangeRecord): void {
        this._getChangeLog().follow(record, change => {
            if (change.op === 'meta') {
                this.setMeta(change.id, change.value);
            } else if (change.op === 'del') {
                this._delState(change.id);
            } else if (change.op === 'set') {
                this._setStateDirect(change.id, change.state);
                this._setExpire(change.id, change.expire);
            }
        });
    }

    /**
     * Replace all states by a whole copy of the master. Only what is different is written and published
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
                .forEach(id => this._delState(id));

            this._replaceMeta();
            for (const [id, value, expire] of entries) {
                if (id === this.META_ID) {
                    this._replaceMeta(value as MetaObject);
                    continue;
                }
                if (!isDeepStrictEqual(this.dataset[id], value)) {
                    this._setStateDirect(id, value as ioBroker.State);
                }
                this._setExpire(id, expire);
            }
        };
        this._getChangeLog().replace(position, apply, history);
    }

    /**
     * Refuse or allow the changes of all clients. States only expire while changes are allowed: the master sends their
     * deletion to the copy, so both never disagree
     *
     * @param isReadOnly whether clients can only read
     */
    override _setReadOnly(isReadOnly: boolean): void {
        super._setReadOnly(isReadOnly);
        Object.values(this.stateExpires).forEach(timer => clearTimeout(timer));
        this.stateExpires = {};
        if (isReadOnly) {
            return;
        }
        for (const [id, state] of Object.entries(this.dataset)) {
            if (!(state as ioBroker.State | undefined)?.expire) {
                continue;
            }
            const expire = this.expires.get(id);
            if (expire) {
                // the whole time starts again, as nobody could renew it during the change of the master
                this.stateExpires[id] = setTimeout(() => this._expireState(id), expire * 1000);
            } else {
                // from before the start of this host
                this._expireState(id);
            }
        }
    }

    /**
     * Get the seconds until a state expires
     *
     * @param id ID of the state
     */
    protected override _getExpire(id: string): number | undefined {
        return this.expires.get(id);
    }

    /**
     * Remember when a state expires
     *
     * @param id ID of the state
     * @param expire seconds until it expires
     */
    private _setExpire(id: string, expire: number | undefined): void {
        if (expire) {
            this.expires.set(id, expire);
        } else {
            this.expires.delete(id);
        }
    }

    /**
     * Get the change log
     *
     * @throws {Error} if it is not enabled
     */
    private _getChangeLog(): ChangeLog<StateChange> {
        if (!this.changeLog) {
            throw new Error(`${this.namespace} The change log of the states is not enabled`);
        }
        return this.changeLog;
    }

    /**
     * Get all state IDs matching the given pattern (used by the server)
     *
     * @param pattern The pattern to match state IDs against
     */
    _getKeys(pattern: string): string[] {
        const r = new RegExp(tools.pattern2RegEx(pattern));
        return Object.keys(this.dataset).filter(id => r.test(id) && id !== this.META_ID);
    }

    /**
     * Subscribe a client to state changes (used by the server)
     *
     * @param client The client to subscribe
     * @param pattern The pattern of state IDs to subscribe to
     */
    _subscribeForClient(client: THandler, pattern: string): void {
        this.handleSubscribe(client, 'state', pattern);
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
     * Unsubscribe a client from state changes (used by the server)
     *
     * @param client The client to unsubscribe
     * @param pattern The pattern of state IDs to unsubscribe from
     */
    _unsubscribeForClient(client: THandler, pattern: string): void {
        (this.handleUnsubscribe(client, 'state', pattern) as Promise<void>).catch(e =>
            this.log.error(`${this.namespace} Cannot unsubscribe client from states: ${e.message}`),
        );
    }

    /**
     * Subscribe a client to its message box (used by the server)
     *
     * @param client The client to subscribe
     * @param id The ID of the message box owner
     */
    _subscribeMessageForClient(client: THandler, id: string): void {
        this.handleSubscribe(client, 'messagebox', `messagebox.${id}`);
    }

    /**
     * Unsubscribe a client from its message box (used by the server)
     *
     * @param client The client to unsubscribe
     * @param id The ID of the message box owner
     */
    _unsubscribeMessageForClient(client: THandler, id: string): void {
        (this.handleUnsubscribe(client, 'messagebox', `messagebox.${id}`) as Promise<void>).catch(e =>
            this.log.error(`${this.namespace} Cannot unsubscribe client from messagebox: ${e.message}`),
        );
    }

    /**
     * Subscribe a client to log messages (used by the server)
     *
     * @param client The client to subscribe
     * @param id The ID of the log owner
     */
    _subscribeLogForClient(client: THandler, id: string): void {
        this.handleSubscribe(client, 'log', `log.${id}`);
    }

    /**
     * Unsubscribe a client from log messages (used by the server)
     *
     * @param client The client to unsubscribe
     * @param id The ID of the log owner
     */
    _unsubscribeLogForClient(client: THandler, id: string): void {
        (this.handleUnsubscribe(client, 'log', `log.${id}`) as Promise<void>).catch(e =>
            this.log.error(`${this.namespace} Cannot unsubscribe client from log: ${e.message}`),
        );
    }

    /**
     * Get a session by its ID (used by the server)
     *
     * @param id The session ID to read
     */
    _getSession(id: string): ioBroker.Session {
        return this.session[id];
    }

    /**
     * Schedule the expiration of a session, splitting long delays into daily chunks
     *
     * @param id The session ID
     * @param expireDate Timestamp in milliseconds when the session should expire
     */
    _handleSessionExpire(id: string, expireDate: number): void {
        if (this.sessionExpires[id] && this.sessionExpires[id].timeout) {
            clearTimeout(this.sessionExpires[id].timeout);
            delete this.sessionExpires[id];
        }
        const expireDelay = expireDate - Date.now();
        if (expireDelay <= 0) {
            this._expireSession(id);
        } else if (expireDelay <= this.ONE_DAY_IN_SECS) {
            this.sessionExpires[id] = {
                sessionEnd: expireDate,
                timeout: setTimeout(() => {
                    this.sessionExpires[id].timeout = null;
                    this._expireSession(id);
                }, expireDelay),
            };
        } else {
            this.sessionExpires[id] = {
                sessionEnd: expireDate,
                timeout: setTimeout(() => {
                    this.sessionExpires[id].timeout = null;
                    this._handleSessionExpire(id, expireDate);
                }, this.ONE_DAY_IN_SECS),
            };
        }
    }

    /**
     * Create or update a session and schedule its expiration (used by the server)
     *
     * @param id The session ID
     * @param expire Expiration time in seconds from now
     * @param sessionData The session data to store
     */
    _setSession(id: string, expire: number, sessionData: ioBroker.Session): void {
        this.session[id] = sessionData || {};

        if (this.sessionExpires[id] && this.sessionExpires[id].timeout) {
            clearTimeout(this.sessionExpires[id].timeout);
            delete this.sessionExpires[id];
        }

        this._handleSessionExpire(id, Date.now() + expire * 1000);
        this.session[id]._expire = true;
    }

    /**
     * Destroy a session immediately (used by the server)
     *
     * @param id The session ID to destroy
     */
    _destroySession(id: string): void {
        this._expireSession(id);
    }
}
