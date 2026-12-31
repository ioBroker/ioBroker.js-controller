import http from 'node:http';
import https from 'node:https';
import { setTimeout as wait } from 'node:timers/promises';
import type { Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import type { Logger } from 'winston';
import fs from 'fs-extra';

import { tools } from '@iobroker/js-controller-common';
import type { Client as ObjectsClient } from '@iobroker/db-objects-redis';
import type { Client as StatesClient } from '@iobroker/db-states-redis';
import { Install, Upgrade, waitForInstancesToStop, type ProcessExitCallback } from '@iobroker/js-controller-cli';

interface Certificates {
    /** Public certificate */
    certPublic: string;
    /** Private certificate */
    certPrivate: string;
}

interface InsecureWebServerParameters {
    /** if https should be used for the webserver */
    useHttps: false;
    /** port of the web server */
    port: number;
}

type SecureWebServerParameters = Omit<InsecureWebServerParameters, 'useHttps'> & {
    useHttps: true;
    certPrivateName: string;
    certPublicName: string;
};
type WebServerParameters = InsecureWebServerParameters | SecureWebServerParameters;

export type AdapterUpgradeManagerOptions = {
    /** Version of adapter to upgrade too */
    version: string;
    /** Absolute path of a `.tgz` file on this host to install instead of `version` of the repository */
    url?: string;
    /** Name of the adapter to upgrade */
    adapterName: string;
    /** The objects DB client */
    objects: ObjectsClient;
    /** The states DB client */
    states: StatesClient;
    /** A logger instance */
    logger: Logger;
} & WebServerParameters;

interface GetCertificatesParams {
    /** Name of the public certificate */
    certPublicName: string;
    /** Name of the private certificate */
    certPrivateName: string;
}

interface ServerResponse {
    /** If the update is still running */
    running: boolean;
    stderr: string[];
    stdout: string[];
    /** if the installation process succeeded */
    success?: boolean;
}

/**
 * Manages the upgrade of a single adapter, including stopping it and serving a web UI for the upgrade progress
 */
export class AdapterUpgradeManager {
    /** Wait ms for delivery of final response */
    private readonly SHUTDOWN_TIMEOUT = 10_000;
    /** Name of the adapter to upgrade */
    private readonly adapterName: string;
    /** Desired adapter version */
    private readonly version: string;
    /** The `.tgz` file to install instead of the version of the repository */
    private readonly url?: string;
    /** Response send by webserver */
    private readonly response: ServerResponse = {
        running: true,
        stderr: [],
        stdout: [],
    };
    /** Used to stop the stop shutdown timeout */
    private shutdownAbortController?: AbortController;
    /** Logger to log to a file and other transports */
    private readonly logger: Logger;

    /** The server used for communicating upgrade status */
    private server?: https.Server | http.Server;
    /** All socket connections of the webserver */
    private sockets = new Set<Socket | Duplex>();
    /** Name of the host for logging purposes */
    private readonly hostname = tools.getHostName();
    /** The objects DB client */
    private readonly objects: ObjectsClient;
    /** The states DB client */
    private readonly states: StatesClient;
    /** List of instances that have been stopped */
    private stoppedInstances: string[] = [];
    /** If a webserver should be started with https */
    private readonly useHttps: boolean;
    /** Public certificate name if https is desired */
    private readonly certPublicName?: string;
    /** Private certificate name if https is desired */
    private readonly certPrivateName?: string;
    /** Port where the webserver should be running */
    private readonly port: number;

    /**
     * @param options Adapter name, target version, logger and webserver options
     */
    constructor(options: AdapterUpgradeManagerOptions) {
        this.adapterName = options.adapterName;
        this.version = options.version;
        this.url = options.url;
        this.logger = options.logger;
        this.objects = options.objects;
        this.states = options.states;
        this.useHttps = options.useHttps;
        this.port = options.port;

        if (options.useHttps) {
            this.certPublicName = options.certPublicName;
            this.certPrivateName = options.certPrivateName;
        }
    }

    /**
     * Stops the enabled instances of the adapter and waits until they have ended
     */
    async stopAdapter(): Promise<void> {
        const instances = await this.getAllEnabledInstances();
        this.stoppedInstances = instances.map(instance => instance._id);
        await this.enableInstances(this.stoppedInstances, false);

        for (const id of await waitForInstancesToStop(this.states, instances)) {
            this.logger.warn(`host.${this.hostname} "${id}" is still running, it did not stop in time`);
        }
    }

    /**
     * Start all instances that were enabled before the upgrade
     */
    async startAdapter(): Promise<void> {
        await this.enableInstances(this.stoppedInstances, true);
    }

    /**
     * Start or stop given instances
     *
     * @param instances id of instances which will be stopped
     * @param enabled if enable or disable instances
     */
    async enableInstances(instances: string[], enabled: boolean): Promise<void> {
        const ts = Date.now();
        for (const instance of instances) {
            const updatedObj = {
                common: {
                    enabled,
                },
                from: `system.host.${this.hostname}`,
                ts,
            } as Partial<ioBroker.InstanceObject>;

            await this.objects.extendObject(instance, updatedObj);
        }
    }

    /**
     * Install the given version of the adapter, or the given file
     */
    async performUpgrade(): Promise<void> {
        // the CLI ends with processExit on an error instead of throwing
        let failed = false;
        const processExitHandler: ProcessExitCallback = exitCode => {
            if (exitCode) {
                failed = true;
            }
            this.log(`Upgrade process exited with code: ${exitCode}`, true);
        };

        try {
            if (this.url) {
                const install = new Install({
                    objects: this.objects,
                    states: this.states,
                    processExit: processExitHandler,
                    params: {},
                });
                // the same as `iobroker url <file> <adapter>`: npm install of the file, upload, objects
                await install.installAdapterFromUrl(this.url, this.adapterName);
            } else {
                const upgrade = new Upgrade({
                    objects: this.objects,
                    processExit: processExitHandler,
                    states: this.states,
                    params: {},
                });
                await upgrade.upgradeAdapter(undefined, `${this.adapterName}@${this.version}`, true, true, false);
            }
            this.response.success = !failed;
            if (!failed) {
                this.log(
                    this.url
                        ? `Successfully installed ${this.adapterName} from ${this.url}`
                        : `Successfully upgraded ${this.adapterName} to version ${this.version}`,
                );
            }
        } catch (e) {
            this.log(e.message, true);
            this.response.success = false;
        }

        await this.setFinished();
    }

    /**
     * Starts the web server for admin communication either secure or insecure
     */
    async startWebServer(): Promise<void> {
        if (this.useHttps && this.certPublicName && this.certPrivateName) {
            await this.startSecureWebServer({
                certPublicName: this.certPublicName,
                certPrivateName: this.certPrivateName,
                port: this.port,
                useHttps: true,
            });
        } else {
            this.startInsecureWebServer({ port: this.port, useHttps: false });
        }
    }

    /**
     * Shuts down the server, restarts the adapter
     */
    shutdownServer(): void {
        if (this.shutdownAbortController) {
            this.shutdownAbortController.abort();
        }

        // closed already, e.g. by the final answer to one request and the timeout: start the adapter only once
        if (!this.server?.listening) {
            return;
        }

        this.destroySockets();

        this.server.close(async () => {
            await this.startAdapter();
            this.log('Successfully started adapter');
        });
    }

    /**
     * Destroy all sockets to prevent requests from keeping the server alive
     */
    destroySockets(): void {
        for (const socket of this.sockets) {
            socket.destroy();
            this.sockets.delete(socket);
        }
    }

    /**
     * This function is called when the webserver receives a message
     *
     * @param req received message
     * @param res server response
     */
    webServerCallback(req: http.IncomingMessage, res: http.ServerResponse): void {
        const final = !this.response.running;
        res.writeHead(200, { 'Content-Type': 'application/json', ...(final ? { Connection: 'close' } : {}) });
        if (final) {
            // shut down only after the final answer reached the client: destroying the sockets right after `res.end`
            // discarded it, and the client saw a failed request instead of the result of the upgrade
            res.once('finish', () => {
                this.log('Final information delivered');
                this.shutdownServer();
            });
        }
        res.end(JSON.stringify(this.response));
    }

    /**
     * Get all enabled instances of the adapter on this host
     */
    async getAllEnabledInstances(): Promise<ioBroker.InstanceObject[]> {
        const res = await this.objects.getObjectListAsync({
            startkey: `system.adapter.${this.adapterName}.`,
            endkey: `system.adapter.${this.adapterName}.\u9999`,
        });

        return res.rows
            .map(row => row.value as ioBroker.InstanceObject)
            .filter(instance => instance.common.enabled && this.hostname === instance.common.host);
    }

    /**
     * Log via logger and provide the logs for the server too
     *
     * @param message the message which will be logged
     * @param error if it is an error
     */
    log(message: string, error = false): void {
        if (error) {
            this.logger.error(`host.${this.hostname} ${message}`);
            this.response.stderr.push(message);
            return;
        }

        this.logger.info(`host.${this.hostname} [WEBSERVER_UPGRADE] (${this.adapterName}) ${message}`);
        this.response.stdout.push(message);
    }

    /**
     * Start an insecure web server for admin communication
     *
     * @param params Web server configuration
     */
    startInsecureWebServer(params: InsecureWebServerParameters): void {
        const { port } = params;

        this.server = http.createServer((req, res) => {
            this.webServerCallback(req, res);
        });

        this.monitorSockets(this.server);

        this.server.listen(port, () => {
            this.log(`Server is running on http://localhost:${port}`);
        });
    }

    /**
     * Start a secure web server for admin communication
     *
     * @param params Web server configuration
     */
    async startSecureWebServer(params: SecureWebServerParameters): Promise<void> {
        const { port, certPublicName, certPrivateName } = params;

        const { certPublic, certPrivate } = await this.getCertificates({ certPublicName, certPrivateName });

        this.server = https.createServer({ key: certPrivate, cert: certPublic }, (req, res) => {
            this.webServerCallback(req, res);
        });

        this.monitorSockets(this.server);

        this.server.listen(port, () => {
            this.log(`Server is running on http://localhost:${port}`);
        });
    }

    /**
     * Keep track of all existing sockets
     *
     * @param server the webserver
     */
    monitorSockets(server: http.Server | https.Server): void {
        server.on('connection', socket => {
            this.sockets.add(socket);

            server.once('close', () => {
                this.sockets.delete(socket);
            });
        });
    }

    /**
     * Get certificates from the DB
     *
     * @param params certificate information
     */
    async getCertificates(params: GetCertificatesParams): Promise<Certificates> {
        const { certPublicName, certPrivateName } = params;

        const obj = await this.objects.getObjectAsync('system.certificates');

        if (!obj) {
            throw new Error('No certificates found');
        }

        const certs = obj.native.certificates;

        return {
            certPrivate: await this.resolveCert(certs[certPrivateName]),
            certPublic: await this.resolveCert(certs[certPublicName]),
        };
    }

    /**
     * Returns the content of a certificate, which is stored inline or as the path of a file, like the adapters do it
     *
     * @param value inline certificate or a path to one
     */
    private async resolveCert(value: string): Promise<string> {
        if (typeof value === 'string' && value.length < 1024 && (await fs.pathExists(value))) {
            return fs.readFile(value, 'utf8');
        }
        return value;
    }

    /**
     * Tells the upgrade manager that the server can be shut down on the next response or on timeout
     */
    private async setFinished(): Promise<void> {
        this.response.running = false;

        await this.startShutdownTimeout();
    }

    /**
     * Start a timeout which starts the adapter and shuts down the server if expired
     */
    async startShutdownTimeout(): Promise<void> {
        this.shutdownAbortController = new AbortController();
        try {
            await wait(this.SHUTDOWN_TIMEOUT, null, { signal: this.shutdownAbortController.signal });

            this.log('Timeout expired, initializing shutdown');
            this.shutdownServer();
        } catch (e) {
            if (e.code !== 'ABORT_ERR') {
                this.log(e.message, true);
            }
        }
    }
}
