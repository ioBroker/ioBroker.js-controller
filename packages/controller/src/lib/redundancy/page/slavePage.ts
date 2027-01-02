import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import type net from 'node:net';
import { networkInterfaces } from 'node:os';
import { isDeepStrictEqual } from 'node:util';
import { tools } from '@iobroker/js-controller-common';
import type { InternalLogger } from '@iobroker/js-controller-common-db/tools';
import { PAGE_HEADER, PAGE_URL_HEADER, createPage, describeState, type PageState } from './pageHtml.js';

/** Milliseconds between two checks whether the settings of admin have changed or a port is free now */
const UPDATE_INTERVAL = 2_000;
/** Nobody needs more connections for one small page */
const MAX_CONNECTIONS = 50;
/** As long as this host does not know any instance, e.g. before it has its first copy */
const DEFAULT_PORT = 8081;

/** Where admin would listen on this host */
export interface PageAddress {
    /** Port of the instance */
    port: number;
    /** Address it listens on, undefined for all */
    host?: string;
    /** Whether it uses HTTPS */
    secure: boolean;
    /** Names of its certificates */
    certificates: { cert?: string; key?: string };
}

/** Options of the {@link SlavePage} */
export interface SlavePageOptions {
    /** Settings of the pair */
    addresses: { own: string; shared: string };
    /** Where the instances come from */
    source: {
        /** Get all instances */
        getInstances: () => ioBroker.InstanceObject[];
        /** Changes with every change of an object */
        getRevision: () => unknown;
        /** Get an object */
        getObject: (id: string) => Promise<ioBroker.AnyObject | null>;
    };
    /** Name of this host, it is the same on both hosts */
    hostname: string;
    /** Get what this host does right now */
    getState: () => Promise<PageState>;
    /** Logger */
    logger: InternalLogger;
    /** Prefix of all log messages */
    logPrefix: string;
}

/**
 * Find out where the instances of admin would listen if this host was the master
 *
 * @param instances the instances of this host
 * @param addresses the addresses
 * @param addresses.own address of this host in the main network
 * @param addresses.shared the shared address
 * @param localAddresses all addresses of this host, only for tests
 */
export function getPageAddresses(
    instances: ioBroker.InstanceObject[],
    { own, shared }: SlavePageOptions['addresses'],
    localAddresses = Object.values(networkInterfaces()).flatMap(
        entries => entries?.map(({ address }) => address) ?? [],
    ),
): PageAddress[] {
    return instances
        .filter(({ common }) => common.name === 'admin' && common.enabled)
        .flatMap(({ common, native }) => {
            const settings = tools.applyHostSettings(native, common.redundancy?.hosts?.[own] ?? {});
            const port = Number(settings.port);
            const bind = settings.bind || '0.0.0.0';
            // nobody is at the shared address of the slave
            const address = bind === shared ? own : bind;
            const isAll = ['0.0.0.0', '::'].includes(address);
            if (!Number.isInteger(port) || port < 1 || port > 65_535 || !(isAll || localAddresses.includes(address))) {
                return [];
            }
            return [
                {
                    port,
                    ...(!isAll && { host: address }),
                    secure: !!settings.secure,
                    certificates: settings.secure ? { cert: settings.certPublic, key: settings.certPrivate } : {},
                },
            ];
        });
}

/**
 * Get a certificate and its key
 *
 * @param object the object `system.certificates`
 * @param names names of the certificate and its key. Without them any certificate is used: admin can also use the ones of
 * Let's Encrypt, and for this page it is only important that the browser can connect
 */
export function findCertificate(
    object: ioBroker.AnyObject | null,
    names: PageAddress['certificates'],
): { cert: string; key: string } | null {
    const { certificates = {}, collections = {} } = (object?.native ?? {}) as {
        certificates?: Record<string, string>;
        collections?: Record<string, { cert?: string; key?: string }>;
    };
    const read = (value: unknown): string | null => {
        if (typeof value !== 'string' || !value) {
            return null;
        }
        try {
            // either the certificate itself or the path of its file
            return value.includes('-----BEGIN') ? value : fs.readFileSync(value, 'utf8');
        } catch {
            return null;
        }
    };
    const candidates = [
        { cert: certificates[names.cert ?? ''], key: certificates[names.key ?? ''] },
        ...Object.values(collections),
        { cert: certificates.defaultPublic, key: certificates.defaultPrivate },
    ];
    for (const candidate of candidates) {
        const [cert, key] = [read(candidate?.cert), read(candidate?.key)];
        if (cert && key) {
            return { cert, key };
        }
    }
    return null;
}

/**
 * Shows a small page at the port of admin, while admin does not run on this host.
 *
 * Whoever opens the address of the slave sees where ioBroker is. If there is no master, this page is the only thing that
 * works in a browser, and it says what this host waits for. It has no login, so it shows only a few words and cannot
 * change anything.
 */
export class SlavePage {
    readonly #options: SlavePageOptions;
    #servers: { address: PageAddress; server: http.Server }[] = [];
    #timer: NodeJS.Timeout | null = null;
    #isStopped = false;
    /** The connections of every server */
    readonly #sockets = new WeakMap<http.Server, Set<net.Socket>>();
    #updating: Promise<void> = Promise.resolve();
    /** A port that is being opened */
    #opening: Promise<void> | null = null;
    #revision: unknown;
    #wanted: PageAddress[] = [];
    #language: ioBroker.Languages = 'en';
    /** What the log says already */
    readonly #logged = new Set<string>();

    /**
     * @param options the options
     */
    constructor(options: SlavePageOptions) {
        this.#options = options;
    }

    /** Show the page from now on */
    start(): void {
        this.#timer ??= setInterval(() => this.#update(), UPDATE_INTERVAL);
        this.#update();
    }

    /** Free the ports, admin needs them now */
    async stop(): Promise<void> {
        this.#isStopped = true;
        this.#timer && clearInterval(this.#timer);
        await this.#opening;
        this.#servers.forEach(({ server }) => this.#close(server));
        this.#servers = [];
    }

    #update(): void {
        const { logger, logPrefix } = this.#options;
        this.#updating = this.#updating
            .then(() => this.#openServers())
            .catch(e => logger.debug(`${logPrefix} Cannot show the page of the slave: ${e.message}`));
    }

    /** Listen where admin would listen */
    async #openServers(): Promise<void> {
        const { source, hostname, addresses, logger, logPrefix } = this.#options;
        const revision = source.getRevision();
        if (!this.#wanted.length || !isDeepStrictEqual(revision, this.#revision)) {
            this.#revision = structuredClone(revision);
            const instances = source.getInstances();
            const own = instances.filter(instance => tools.isInstanceAssignedToHost(instance, hostname));
            this.#wanted = instances.length
                ? getPageAddresses(own, addresses)
                : [{ port: DEFAULT_PORT, secure: false, certificates: {} }];
            const config = await source.getObject('system.config').catch(() => null);
            this.#language = (config?.common as ioBroker.SystemConfigCommon | undefined)?.language || 'en';
        }

        const isWanted = ({ address }: { address: PageAddress }): boolean =>
            this.#wanted.some(wanted => isDeepStrictEqual(wanted, address));
        this.#servers.filter(entry => !isWanted(entry)).forEach(({ server }) => this.#close(server));
        this.#servers = this.#servers.filter(isWanted);

        for (const address of this.#wanted) {
            if (this.#servers.some(entry => isDeepStrictEqual(entry.address, address))) {
                continue;
            }
            const server = await this.#createServer(address);
            if (this.#isStopped) {
                return;
            }
            if (!server) {
                this.#logOnce(
                    'warn',
                    `Cannot show the page of the slave on port ${address.port}, no certificate found`,
                );
                continue;
            }
            let error: Error | null = null;
            server.on('error', e => (error = e));
            server.listen(address.port, address.host);
            this.#opening = once(server, 'listening').then(
                () => void this.#servers.push({ address, server }),
                () => {
                    // e.g. the last process of admin has not ended yet
                },
            );
            await this.#opening;
            if (error) {
                logger.debug(
                    `${logPrefix} Cannot show the page of the slave on port ${address.port}: ${(error as Error).message}`,
                );
                continue;
            }
            const url = `${address.secure ? 'https' : 'http'}://${address.host ?? addresses.own}:${address.port}`;
            this.#logOnce('info', `As long as this host is not the master, ${url} says what it does`);
        }
    }

    async #createServer(address: PageAddress): Promise<http.Server | null> {
        const onRequest = (request: http.IncomingMessage, response: http.ServerResponse): void =>
            void this.#answer(address, request, response).catch(() => response.destroy());
        let server: http.Server;
        if (address.secure) {
            const object = await this.#options.source.getObject('system.certificates').catch(() => null);
            const certificate = findCertificate(object, address.certificates);
            if (!certificate) {
                return null;
            }
            server = https.createServer(certificate, onRequest);
        } else {
            server = http.createServer(onRequest);
        }
        server.maxConnections = MAX_CONNECTIONS;
        const sockets = new Set<net.Socket>();
        this.#sockets.set(server, sockets);
        server.on('connection', (socket: net.Socket) => {
            sockets.add(socket);
            socket.on('close', () => sockets.delete(socket));
        });
        return server;
    }

    /**
     * Answer a request. It does not matter what is asked for, there is only one page
     *
     * @param address where it was asked
     * @param address.port the port
     * @param address.secure whether HTTPS is used
     * @param request the request
     * @param response the answer
     */
    async #answer(
        { port, secure }: PageAddress,
        request: http.IncomingMessage,
        response: http.ServerResponse,
    ): Promise<void> {
        const { getState, addresses } = this.#options;
        request.resume();
        const state = await getState();
        const adminUrl = state.isRunningThere ? `${secure ? 'https' : 'http'}://${addresses.shared}:${port}/` : null;
        const isHtml = /text\/html/.test(request.headers.accept ?? '');
        const nonce = randomBytes(16).toString('base64');
        const { title, texts } = describeState(state, 'en');
        const body = isHtml
            ? createPage({ state, host: addresses.own, adminUrl, language: this.#language, nonce })
            : `${[title, ...texts, state.details, adminUrl].filter(text => text).join('\n')}\n`;
        // whoever asks for something else has to know that it is not here
        response.writeHead(503, {
            [PAGE_HEADER]: state.type,
            ...(adminUrl && { [PAGE_URL_HEADER]: adminUrl }),
            'content-type': `${isHtml ? 'text/html' : 'text/plain'}; charset=utf-8`,
            'content-length': Buffer.byteLength(body),
            'cache-control': 'no-store',
            'x-content-type-options': 'nosniff',
            'content-security-policy': `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'`,
        });
        response.end(request.method === 'HEAD' ? undefined : body);
    }

    /**
     * Close a server, its port is free at once. Nobody waits for the connections: one that has not finished its handshake
     * would keep admin from starting for two minutes
     *
     * @param server the server
     */
    #close(server: http.Server): void {
        server.close();
        this.#sockets.get(server)?.forEach(socket => socket.destroy());
    }

    #logOnce(level: 'info' | 'warn', message: string): void {
        if (!this.#logged.has(message)) {
            this.#logged.add(message);
            this.#options.logger[level](`${this.#options.logPrefix} ${message}`);
        }
    }
}
