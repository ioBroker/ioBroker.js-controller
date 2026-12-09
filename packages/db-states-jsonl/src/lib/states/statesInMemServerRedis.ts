/**
 *      States DB in memory - Server with Redis protocol
 *
 *      Copyright 2013-2024 bluefox <dogafox@gmail.com>
 *
 *      MIT License
 *
 */

import net from 'node:net';
import crypto from 'node:crypto';
import { inspect, isDeepStrictEqual } from 'node:util';

import { RedisHandler, type ConnectionOptions, type FileDbSettings } from '@iobroker/db-base';
import { StatesInMemoryJsonlDB } from './statesInMemJsonlDB.js';
import { getLocalAddress } from '@iobroker/js-controller-common-db/tools';
import { EXIT_CODES } from '@iobroker/js-controller-common-db';
import { SET_STATE_SCRIPT_MARKER } from '@iobroker/db-states-redis';

/** Shape of the dynamic subscription registry attached to redis client handlers */
type SubscriptionRegistry = Record<string, { pattern: string; regex: RegExp }[]>;

type RedisHandlerInternal = RedisHandler & {
    _subscribe?: Record<
        string,
        {
            pattern: string;
            regex: RegExp;
        }[]
    >;
};

/**
 * This class inherits statesInMemoryFileDB class and adds socket.io communication layer
 * to access the methods via socket.io
 */
export class StatesInMemoryServer extends StatesInMemoryJsonlDB<RedisHandlerInternal> {
    private readonly serverConnections: Record<string, RedisHandler> = {};
    private readonly namespaceStates: string;
    private readonly namespaceMsg: string;
    private readonly namespaceLog: string;
    private readonly namespaceSession: string;
    private readonly namespaceMsgLen: number;
    private readonly namespaceLogLen: number;
    private readonly metaNamespace: string;
    private server: net.Server | undefined;
    /** SHA1 of the SETSTATE script once a client loaded it, see `@iobroker/db-states-redis` setStateScript.ts */
    private setStateScriptSha: string | null = null;

    /**
     * Constructor
     *
     * @param settings State and InMem-DB settings
     */
    constructor(settings: FileDbSettings<ioBroker.State | Record<string, string>>) {
        super(settings);

        this.namespaceStates = `${this.settings.redisNamespace || 'io'}.`;
        this.namespaceMsg = `${this.settings.namespaceMsg || 'messagebox'}.`;
        this.namespaceLog = `${this.settings.namespaceLog || 'log'}.`;
        this.namespaceSession = `${this.settings.namespaceSession || 'session'}.`;
        this.namespaceMsgLen = this.namespaceMsg.length;
        this.namespaceLogLen = this.namespaceLog.length;
        this.metaNamespace = `${this.settings.metaNamespace || 'meta'}.`;

        this.open()
            .then(() => this._initRedisServer(this.settings.connection))
            .then(() => {
                this.log.debug(
                    `${this.namespace} ${settings.secure ? 'Secure ' : ''} Redis inMem-states listening on port ${
                        (this.settings.connection.port as number) || 9000
                    }`,
                );

                if (typeof this.settings.connected === 'function') {
                    setImmediate(() => this.settings.connected());
                }
            })
            .catch(e => {
                this.log.error(
                    `${this.namespace} Cannot start inMem-states on port ${(this.settings.connection.port as number) || 9000}: ${e.message}`,
                );
                process.exit(EXIT_CODES.NO_CONNECTION_TO_STATES_DB);
            });
    }

    /**
     * Separate Namespace from ID and return both
     *
     * @param idWithNamespace ID or Array of IDs containing a redis namespace and the real ID
     * @returns Object with namespace and the Array of IDs without the namespace
     */
    _normalizeIds(idWithNamespace: string[]): { ids: string[]; namespace: string } {
        let ns = this.namespaceStates;
        const ids: string[] = [];
        if (Array.isArray(idWithNamespace)) {
            idWithNamespace.forEach(el => {
                const { id, namespace } = this._normalizeId(el);
                ids.push(id);
                ns = namespace; // we ignore the pot. case from arrays with different namespaces
            });
        }
        return { ids, namespace: ns };
    }

    /**
     * Separate Namespace from ID and return both
     *
     * @param idWithNamespace ID or Array of IDs containing a redis namespace and the real ID
     * @returns Object with namespace and the ID without the namespace
     */
    _normalizeId(idWithNamespace: string): { id: string; namespace: string } {
        let ns = this.namespaceStates;
        let id = idWithNamespace;
        const pointIdx = idWithNamespace.indexOf('.');
        if (pointIdx !== -1) {
            ns = idWithNamespace.substr(0, pointIdx + 1);
            if (ns === this.namespaceStates || ns === this.metaNamespace) {
                id = idWithNamespace.substr(pointIdx + 1);
            }
        }
        return { id, namespace: ns };
    }

    /**
     * Publish a subscribed value to one of the redis connections in redis format
     *
     * @param client Instance of RedisHandler
     * @param type Type of subscribed key
     * @param id Subscribed ID
     * @param obj Object to publish
     * @param serialize returns `obj` as JSON, serialized once for all clients of this publish
     * @returns Publish counter 0 or 1 depending on if send out or not
     */
    publishToClients(
        client: RedisHandlerInternal,
        type: string,
        id: string,
        obj: ioBroker.State | Record<string, string>,
        serialize: () => string,
    ): number {
        // `client` is a RedisHandler with a `_subscribe` registry attached dynamically by the base class
        const subscriptions: SubscriptionRegistry | undefined = client._subscribe;
        if (!subscriptions || !subscriptions[type]) {
            return 0;
        }
        const s = subscriptions[type];

        const found = s.find(sub => sub.regex.test(id));

        if (found) {
            if (type === 'meta') {
                this.log.silly(`${this.namespace} Redis Publish Meta ${id}=${JSON.stringify(obj)}`);
                const sendPattern = this.metaNamespace + found.pattern;
                const sendId = this.metaNamespace + id;
                client.sendArray(null, ['pmessage', sendPattern, sendId, obj]);
            } else {
                let objString: string;
                try {
                    objString = serialize();
                } catch (e) {
                    // mainly catch circular structures - thus log object with inspect
                    this.log.error(`${this.namespace} Error on publishing state: ${id}=${inspect(obj)}: ${e.message}`);
                    return 0;
                }

                this.log.silly(`${this.namespace} Redis Publish State ${id}=${objString}`);
                const sendPattern = (type === 'state' ? '' : this.namespaceStates) + found.pattern;
                const sendId = (type === 'state' ? '' : this.namespaceStates) + id;
                client.sendArray(null, ['pmessage', sendPattern, sendId, objString]);
            }
            return 1;
        }
        return 0;
    }

    /**
     * Register all event listeners for Handler and implement the relevant logic
     *
     * @param handler RedisHandler instance
     */
    _socketEvents(handler: RedisHandler): void {
        let connectionName: string | null = null;
        let namespaceLog = this.namespace;

        // Handle Redis "INFO" request
        handler.on('info', (_data, responseId) => {
            let infoString = '# Server\r\n';
            infoString += 'redis_version:3.0.0-iobroker\r\n';
            infoString += '# Clients\r\n';
            infoString += '# Memory\r\n';
            infoString += '# Persistence\r\n';
            infoString += '# Stats\r\n';
            infoString += '# Replication\r\n';
            infoString += '# CPU\r\n';
            infoString += '# Cluster\r\n';
            infoString += '# Keyspace\r\n';
            infoString += `db0:keys=${Object.keys(this.dataset).length},expires=${
                Object.keys(this.stateExpires).length + Object.keys(this.sessionExpires).length
            },avg_ttl=98633637897`;
            handler.sendBulk(responseId, infoString);
        });

        // Handle Redis "QUIT" request
        handler.on('quit', (_data, responseId) => {
            this.log.silly(`${namespaceLog} Redis QUIT received, close connection`);
            handler.sendString(responseId, 'OK');
            handler.close();
        });

        // Handle Redis "PUBLISH" request
        handler.on('publish', (data, responseId) => {
            const { id, namespace } = this._normalizeId(data[0]);
            if (namespace === this.namespaceStates || namespace === this.metaNamespace) {
                // a "set" always comes afterwards, so do not publish
                return void handler.sendInteger(responseId, 0); // do not publish for now
            }
            let message;

            try {
                message = JSON.parse(data[1]);
            } catch (e) {
                // The payload comes from a client, so it can be anything. Answering with an error
                // keeps the connection: this used to throw out of the `setImmediate` that calls
                // this handler, which is an uncaught exception rather than a failed command, and
                // cost the client its socket over one bad message.
                return void handler.sendError(responseId, new Error(`ERROR publish id=${id}: ${(e as Error).message}`));
            }

            const publishCount = this.publishAll(namespace.substr(0, namespace.length - 1), id, message);
            handler.sendInteger(responseId, publishCount);
        });

        // Handle Redis "MGET" request for state namespace
        handler.on('mget', (data, responseId) => {
            if (!data?.[0]) {
                return void handler.sendArray(responseId, []);
            }
            const { ids, namespace } = this._normalizeIds(data);

            if (namespace === this.namespaceStates) {
                try {
                    const states = this._getStates(ids);
                    const result = states.map(el => (el ? JSON.stringify(el) : null));
                    handler.sendArray(responseId, result);
                } catch (err) {
                    handler.sendError(responseId, new Error(`ERROR _getStates: ${err.message}`));
                }
            } else {
                handler.sendError(
                    responseId,
                    new Error(`MGET-UNSUPPORTED for namespace ${namespace}: Data=${JSON.stringify(data)}`),
                );
            }
        });

        // Handle Redis "GET" request for state and session namespace
        handler.on('get', (data, responseId) => {
            const { id, namespace } = this._normalizeId(data[0]);
            if (namespace === this.namespaceStates) {
                const result = this._getState(id);
                if (!result) {
                    handler.sendNull(responseId);
                } else {
                    if (Buffer.isBuffer(result)) {
                        handler.sendBufBulk(responseId, result);
                    } else {
                        handler.sendBulk(responseId, JSON.stringify(result));
                    }
                }
            } else if (namespace === this.namespaceSession) {
                const result = this._getSession(id);
                if (result === undefined || result === null) {
                    handler.sendNull(responseId);
                } else {
                    handler.sendBulk(responseId, JSON.stringify(result));
                }
            } else if (namespace === this.metaNamespace) {
                const result = this.getMeta(id);
                if (result === undefined || result === null) {
                    handler.sendNull(responseId);
                } else {
                    handler.sendBulk(responseId, result);
                }
            } else {
                handler.sendError(
                    responseId,
                    new Error(`GET-UNSUPPORTED for namespace ${namespace}: Data=${JSON.stringify(data)}`),
                );
            }
        });

        // Handle Redis "SET" request for state namespace
        handler.on('set', (data, responseId) => {
            const { id, namespace } = this._normalizeId(data[0]);
            if (namespace === this.namespaceStates) {
                try {
                    const state = JSON.parse(data[1].toString('utf-8'));
                    this._setStateDirect(id, state);
                    handler.sendString(responseId, 'OK');
                } catch (err) {
                    handler.sendError(responseId, new Error(`ERROR setState id=${id}: ${(err as Error).message}`));
                }
            } else if (namespace === this.metaNamespace) {
                this.setMeta(id, data[1].toString('utf-8'));
                handler.sendString(responseId, 'OK');
            } else {
                handler.sendError(
                    responseId,
                    new Error(`SET-UNSUPPORTED for namespace ${namespace}: Data=${JSON.stringify(data)}`),
                );
            }
        });

        // Handle Redis "SETEX" request for state and session namespace
        handler.on('setex', (data, responseId) => {
            const { id, namespace } = this._normalizeId(data[0]);
            if (namespace === this.namespaceStates) {
                try {
                    const state = JSON.parse(data[2].toString('utf-8'));

                    const expire = parseInt(data[1].toString('utf-8'), 10);
                    if (isNaN(expire)) {
                        return void handler.sendError(
                            responseId,
                            new Error(`ERROR parsing expire value ${data[1].toString('utf-8')}`),
                        );
                    }
                    this._setStateDirect(id, state, expire);
                    handler.sendString(responseId, 'OK');
                } catch (err) {
                    handler.sendError(responseId, new Error(`ERROR setStateEx id=${id}: ${err.message}`));
                }
            } else if (namespace === this.namespaceSession) {
                try {
                    const state = JSON.parse(data[2].toString('utf-8'));
                    const expire = parseInt(data[1].toString('utf-8'), 10);
                    if (isNaN(expire)) {
                        return void handler.sendError(
                            responseId,
                            new Error(`ERROR parsing expire value ${data[1].toString('utf-8')}`),
                        );
                    }
                    this._setSession(id, expire, state);
                    handler.sendString(responseId, 'OK');
                } catch (err) {
                    handler.sendError(responseId, new Error(`ERROR _setSession ${id}: ${err.message}`));
                }
            } else {
                handler.sendError(
                    responseId,
                    new Error(`SETEX-UNSUPPORTED for namespace ${namespace}: Data=${JSON.stringify(data)}`),
                );
            }
        });

        // Handle Redis "SCRIPT" request. Only the SETSTATE script is known, it is emulated natively in "EVALSHA"
        handler.on('script', (data, responseId) => {
            const subCommand = String(data[0]).toLowerCase();
            if (subCommand === 'load') {
                const script = Buffer.from(data[1]);
                if (!script.toString('utf-8').startsWith(SET_STATE_SCRIPT_MARKER)) {
                    return void handler.sendError(responseId, new Error('Unknown LUA script'));
                }
                this.setStateScriptSha = crypto.createHash('sha1').update(script).digest('hex');
                handler.sendBulk(responseId, this.setStateScriptSha);
            } else if (subCommand === 'exists') {
                handler.sendArray(
                    responseId,
                    data.slice(1).map((sha: string) => (String(sha) === this.setStateScriptSha ? 1 : 0)),
                );
            } else {
                handler.sendError(responseId, new Error(`Unsupported Script command ${subCommand}`));
            }
        });

        // Handle Redis "EVALSHA" request: SETSTATE, writes the state with `lc` computed here and publishes it.
        // Must behave like the Lua version in `@iobroker/db-states-redis` setStateScript.ts
        handler.on('evalsha', (data, responseId) => {
            if (!this.setStateScriptSha || String(data[0]) !== this.setStateScriptSha) {
                return void handler.sendError(responseId, new Error(`NOSCRIPT No matching script ${data[0]}`));
            }
            const { id, namespace } = this._normalizeId(String(data[2]));
            if (namespace !== this.namespaceStates) {
                return void handler.sendError(
                    responseId,
                    new Error(`EVALSHA-UNSUPPORTED for namespace ${namespace}: Data=${JSON.stringify(data)}`),
                );
            }
            try {
                const stateWithoutLc = String(data[3]);
                const ts = String(data[5]);
                const expireStr = String(data[6] ?? '');
                let expire: number | undefined;
                if (expireStr) {
                    expire = parseInt(expireStr, 10);
                    if (isNaN(expire)) {
                        return void handler.sendError(responseId, new Error(`ERROR parsing expire value ${expireStr}`));
                    }
                }

                let lc = ts;
                const oldState = this._getState(id);
                if (
                    oldState &&
                    !Buffer.isBuffer(oldState) &&
                    typeof oldState.lc === 'number' &&
                    oldState.lc !== 0 &&
                    isDeepStrictEqual(oldState.val, JSON.parse(String(data[4])))
                ) {
                    lc = String(oldState.lc);
                }

                const state = JSON.parse(`${stateWithoutLc},"lc":${lc}}`);
                // Answer first: the answer and the publishing of the change both go out in a `setImmediate`,
                // so this order lets the client see `setState` resolved before the change event of the same
                // state, as with SET + PUBLISH in a MULTI before. Adapters rely on that (ioBroker.mqtt#732)
                handler.sendInteger(responseId, 1);
                this._setStateDirect(id, state, expire);
            } catch (err) {
                handler.sendError(responseId, new Error(`ERROR setState id=${id}: ${(err as Error).message}`));
            }
        });

        // Handle Redis "DEL" request for state and session namespace
        handler.on('del', (data, responseId) => {
            const { id, namespace } = this._normalizeId(data[0]);
            if (namespace === this.namespaceStates) {
                this._delState(id);
                handler.sendInteger(responseId, 1);
            } else if (namespace === this.namespaceSession) {
                this._destroySession(id);
                handler.sendInteger(responseId, 1);
            } else {
                handler.sendError(
                    responseId,
                    new Error(`DEL-UNSUPPORTED for namespace ${namespace}: Data=${JSON.stringify(data)}`),
                );
            }
        });

        // Handle Redis "KEYS" request for state namespace
        handler.on('keys', (data, responseId) => {
            if (!data || !data.length) {
                return void handler.sendArray(responseId, []);
            }
            const { id, namespace } = this._normalizeId(data[0]);
            if (namespace === this.namespaceStates) {
                // special case because of simulation of redis
                let pattern = id;
                if (pattern.substring(0, 3) === this.namespaceStates) {
                    pattern = pattern.substring(this.namespaceStates.length);
                }
                let result: string[];
                try {
                    const keys = this._getKeys(pattern);
                    result = keys.map((id: string) => this.namespaceStates + id);
                } catch (e) {
                    return void handler.sendError(
                        responseId,
                        new Error(`ERROR _getKeys pattern=${pattern}: ${e.message}`),
                    );
                }
                handler.sendArray(responseId, result);
            } else {
                handler.sendError(
                    responseId,
                    new Error(`KEYS-UNSUPPORTED for namespace ${namespace}: Data=${JSON.stringify(data)}`),
                );
            }
        });

        // Handle Redis "PSUBSCRIBE" request for state, log and session namespace
        handler.on('psubscribe', (data, responseId) => {
            const { id, namespace } = this._normalizeId(data[0]);
            if (namespace === this.namespaceMsg) {
                try {
                    this._subscribeMessageForClient(handler, id.substr(this.namespaceMsgLen));
                    handler.sendArray(responseId, ['psubscribe', data[0], 1]);
                } catch (e) {
                    handler.sendError(responseId, e);
                }
            } else if (namespace === this.namespaceLog) {
                try {
                    this._subscribeLogForClient(handler, id.substr(this.namespaceLogLen));
                    handler.sendArray(responseId, ['psubscribe', data[0], 1]);
                } catch (e) {
                    handler.sendError(responseId, e);
                }
            } else if (namespace === this.namespaceStates) {
                try {
                    this._subscribeForClient(handler, id);
                    handler.sendArray(responseId, ['psubscribe', data[0], 1]);
                } catch (e) {
                    handler.sendError(responseId, e);
                }
            } else if (namespace === this.metaNamespace) {
                try {
                    this._subscribeMeta(handler, id);
                    handler.sendArray(responseId, ['psubscribe', data[0], 1]);
                } catch (e) {
                    handler.sendError(responseId, e);
                }
            } else {
                handler.sendError(
                    responseId,
                    new Error(`PSUBSCRIBE-UNSUPPORTED for namespace ${namespace}: Data=${JSON.stringify(data)}`),
                );
            }
        });

        // Handle Redis "UNSUBSCRIBE" request for state, log and session namespace
        handler.on('punsubscribe', (data, responseId) => {
            const { id, namespace } = this._normalizeId(data[0]);
            if (namespace === this.namespaceMsg) {
                this._unsubscribeMessageForClient(handler, id.substr(this.namespaceMsgLen));
                handler.sendArray(responseId, ['punsubscribe', data[0], 1]);
            } else if (namespace === this.namespaceLog) {
                this._unsubscribeLogForClient(handler, id.substr(this.namespaceLogLen));
                handler.sendArray(responseId, ['punsubscribe', data[0], 1]);
            } else if (namespace === this.namespaceStates) {
                this._unsubscribeForClient(handler, id);
                handler.sendArray(responseId, ['punsubscribe', data[0], 1]);
            } else {
                handler.sendError(
                    responseId,
                    new Error(`PUNSUBSCRIBE-UNSUPPORTED for namespace ${namespace}: Data=${JSON.stringify(data)}`),
                );
            }
        });

        // Handle Redis "SUBSCRIBE" ... currently mainly ignored
        handler.on('subscribe', (data, responseId) => {
            if (data[0].startsWith('__keyevent@')) {
                // we ignore these type of events because we publish expires anyway directly
                handler.sendArray(responseId, ['subscribe', data[0], 1]);
            } else {
                handler.sendError(responseId, new Error(`SUBSCRIBE-UNSUPPORTED for ${data[0]}`));
            }
        });

        // Handle Redis "CONFIG" ... currently mainly ignored
        handler.on('config', (data, responseId) => {
            if (
                typeof data[0] === 'string' &&
                data[0].toLowerCase() === 'set' &&
                data[1] === 'notify-keyspace-events'
            ) {
                // we ignore these type of commands for now, should only be to subscribe to keyspace events
                handler.sendString(responseId, 'OK');
            } else {
                handler.sendError(responseId, new Error(`CONFIG-UNSUPPORTED for ${JSON.stringify(data)}`));
            }
        });

        // handle client SETNAME/GETNAME
        handler.on('client', (data, responseId) => {
            if (data[0] === 'setname' && typeof data[1] === 'string') {
                connectionName = data[1];
                namespaceLog = connectionName;
                handler.sendString(responseId, 'OK');
            } else if (data[0] === 'getname') {
                if (connectionName && typeof connectionName === 'string') {
                    handler.sendString(responseId, connectionName);
                } else {
                    // redis sends null if no name defined
                    handler.sendNull(responseId);
                }
            } else if (typeof data[0] === 'string' && data[0].toLowerCase() === 'setinfo') {
                // ioredis >= 5.8 announces its lib-name/lib-ver via CLIENT SETINFO on connect.
                // Real Redis (>= 7.2) replies OK, so acknowledge it to stay compatible.
                handler.sendString(responseId, 'OK');
            } else {
                handler.sendError(responseId, new Error(`CLIENT-UNSUPPORTED for ${JSON.stringify(data)}`));
            }
        });

        handler.on('error', err => this.log.warn(`${namespaceLog} Redis states: ${err}`));
    }

    /**
     * Return connected RedisHandlers/Connections
     *
     * @returns the currently connected RedisHandlers/Connections
     */
    getClients(): Record<string, RedisHandler> {
        return this.serverConnections;
    }

    /**
     * Destructor of the class. Called by shutting down.
     */
    async destroy(): Promise<void> {
        if (this.server) {
            for (const s of Object.keys(this.serverConnections)) {
                this.serverConnections[s].close();
                delete this.serverConnections[s];
            }

            await new Promise<void>(resolve => {
                if (!this.server) {
                    return void resolve();
                }
                try {
                    this.server.close(() => resolve());
                } catch (e) {
                    console.log((e as Error).message);
                    resolve();
                }
            });
        }
        await super.destroy();
    }

    /**
     * Initialize RedisHandler for a new network connection
     *
     * @param socket Network socket
     */
    _initSocket(socket: net.Socket): void {
        this.settings.connection.enhancedLogging &&
            this.log.silly(`${this.namespace} Handling new Redis States connection`);

        const options = {
            log: this.log,
            logScope: `${this.namespace} States`,
            handleAsBuffers: true,
            enhancedLogging: this.settings.connection.enhancedLogging,
        };
        const handler = new RedisHandler(socket, options);
        this._socketEvents(handler);

        this.serverConnections[`${socket.remoteAddress}:${socket.remotePort}`] = handler;

        socket.on('close', () => {
            if (this.serverConnections[`${socket.remoteAddress}:${socket.remotePort}`]) {
                delete this.serverConnections[`${socket.remoteAddress}:${socket.remotePort}`];
            }
        });
    }

    /**
     * Initialize Redis Server
     *
     * @param settings Settings object
     * @returns a promise that resolves once the Redis server is listening
     */
    _initRedisServer(settings: ConnectionOptions): Promise<void> {
        return new Promise<void>((resolve, reject) => {
            if (settings.secure) {
                reject(new Error('Secure Redis unsupported for File-DB'));
            }
            try {
                this.server = net.createServer();
                this.server.on('error', err =>
                    this.log.info(
                        `${this.namespace} ${settings.secure ? 'Secure ' : ''} Error inMem-states listening on port ${
                            (settings.port as number) || 9000
                        }: ${err}`,
                    ),
                );
                this.server.on('connection', socket => this._initSocket(socket));

                this.server.listen(
                    (settings.port as number) || 9000,
                    settings.host === 'localhost'
                        ? getLocalAddress()
                        : settings.host
                          ? (settings.host as string)
                          : undefined,
                    () => resolve(),
                );
            } catch (err) {
                reject(err as Error);
            }
        });
    }
}
