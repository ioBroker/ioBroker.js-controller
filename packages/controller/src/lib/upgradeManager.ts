import http from 'node:http';
import https from 'node:https';
import { setTimeout as wait } from 'node:timers/promises';
import type { Server, Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import url from 'node:url';
import process from 'node:process';

import { valid } from 'semver';
import type { Logger } from 'winston';
import fs from 'fs-extra';

import { EXIT_CODES, tools, logger } from '@iobroker/js-controller-common';
import { dbConnectAsync } from '@iobroker/js-controller-cli';
import type { Client as ObjectsClient } from '@iobroker/db-objects-redis';
import { execAsync, execFileAsync } from '@iobroker/js-controller-common-db/tools';
import { getUsableCertificates, type Certificates } from '@/lib/certificates.js';

/** Wait ms before the process ends after a failed upgrade, because the logger writes its files asynchronously */
const LOG_FLUSH_TIMEOUT_MS = 500;

/**
 * Remove certificate contents and private keys from command output before it is logged or sent to Admin.
 *
 * @param output command output
 */
export function sanitizeUpgradeOutput(output: string | undefined): string {
    return String(output || '')
        .replace(
            /\{\s*"defaultPrivate"\s*:\s*"(?:\\.|[^"\\])*"\s*,\s*"defaultPublic"\s*:\s*"(?:\\.|[^"\\])*"\s*\}/g,
            'Certificate configuration updated (certificate contents omitted)',
        )
        .replace(
            /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g,
            '[REDACTED PRIVATE KEY]',
        )
        .replace(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g, '[REDACTED CERTIFICATE]')
        .replace(/"defaultPrivate"\s*:\s*"(?:\\.|[^"\\])*"/g, '"defaultPrivate": "[REDACTED PRIVATE KEY]"')
        .replace(/"defaultPublic"\s*:\s*"(?:\\.|[^"\\])*"/g, '"defaultPublic": "[REDACTED CERTIFICATE]"');
}

/** The upgrade arguments provided to the constructor of the UpgradeManager */
export interface UpgradeArguments {
    /** Version of controller to upgrade too */
    version: string;
    /** Admin instance that triggered the upgrade */
    adminInstance: number;
    /** User id the process should run as */
    uid: number;
    /** Group id the process should run as */
    gid: number;
}

interface InsecureWebServerParameters {
    /** if https should be used for the webserver */
    useHttps: false;
    /** port of the web server */
    port: number;
}

type SecureWebServerParameters = Omit<InsecureWebServerParameters, 'useHttps'> & { useHttps: true } & Certificates;
type WebServerParameters = InsecureWebServerParameters | SecureWebServerParameters;

/** Status returned to Admin while the controller upgrade is running. */
export interface ServerResponse {
    /** If the update is still running */
    running: boolean;
    /** Error output collected during the update */
    stderr: string[];
    /** Standard output collected during the update */
    stdout: string[];
    /** if the installation process succeeded */
    success?: boolean;
}

/** A supported endpoint of the temporary upgrade status server. */
export type UpgradeStatusEndpoint = 'dedicated' | 'legacy';

/**
 * Identify the endpoint targeted by an upgrade status request.
 *
 * @param requestUrl URL from the incoming HTTP request
 */
export function getUpgradeStatusEndpoint(requestUrl: string | undefined): UpgradeStatusEndpoint | undefined {
    if (!requestUrl) {
        return undefined;
    }

    try {
        const pathname = new url.URL(requestUrl, 'http://localhost').pathname;
        if (pathname === '/controller-upgrade-status') {
            return 'dedicated';
        }
        if (pathname === '/') {
            return 'legacy';
        }
    } catch {
        // Invalid requests are handled like unrelated resources
    }

    return undefined;
}

/**
 * Decide whether a request may consume the final response and trigger shutdown.
 *
 * @param endpoint endpoint used by the current request
 * @param dedicatedEndpointSeen whether the dedicated endpoint was used during this upgrade
 */
export function mayFinalizeUpgradeStatusRequest(
    endpoint: UpgradeStatusEndpoint,
    dedicatedEndpointSeen: boolean,
): boolean {
    return endpoint === 'dedicated' || !dedicatedEndpointSeen;
}

/**
 * Check whether an incoming request targets the upgrade status endpoint.
 *
 * The temporary server listens on the Admin port, so browser reconnect attempts for Socket.IO and
 * other Admin resources can reach it while the controller is stopped. These requests must not
 * consume the final response and trigger the shutdown of the upgrade server.
 *
 * @param requestUrl URL from the incoming HTTP request
 */
export function isUpgradeStatusRequest(requestUrl: string | undefined): boolean {
    return getUpgradeStatusEndpoint(requestUrl) !== undefined;
}

/**
 * Send the current upgrade status and invoke the callback only after a final response was flushed.
 *
 * @param res HTTP response
 * @param response current upgrade status
 * @param onFinalResponse callback after the final response was flushed
 */
export function sendUpgradeResponse(
    res: http.ServerResponse,
    response: ServerResponse,
    onFinalResponse: () => void,
): void {
    const finalResponse = !response.running;
    res.writeHead(200, {
        'Access-Control-Allow-Origin': '*',
        ...(finalResponse ? { Connection: 'close' } : {}),
        'Content-Type': 'application/json',
    });

    if (finalResponse) {
        res.once('finish', onFinalResponse);
    }

    res.end(JSON.stringify(response));
}

/**
 * Restart the controller and always clean up the temporary Windows upgrade helper afterwards.
 *
 * @param startController restarts the main controller service
 * @param cleanupWindowsUpgradeHelper removes the temporary helper service
 * @param log writes progress and errors to the upgrade response
 */
export async function restartControllerAndCleanup(
    startController: () => Promise<unknown>,
    cleanupWindowsUpgradeHelper: () => Promise<void>,
    log: (message: string, error?: boolean) => void,
): Promise<void> {
    try {
        await startController();
        log('Successfully started js-controller');
    } catch (e) {
        log(`Could not start js-controller: ${(e as Error).message}`, true);
    } finally {
        try {
            await cleanupWindowsUpgradeHelper();
        } catch (e) {
            log(`Could not clean up Windows upgrade helper: ${(e as Error).message}`, true);
        }
    }
}

/**
 * Manages the upgrade of the js-controller, including stopping it and serving the upgrade progress for Admin
 */
export class UpgradeManager {
    /** Wait ms until controller is stopped */
    private readonly STOP_TIMEOUT_MS = 5_000;
    /** Wait ms for delivery of final response */
    private readonly SHUTDOWN_TIMEOUT = 10_000;
    /** Instance of admin to get information from */
    private readonly adminInstance: number;
    /** Desired controller version */
    private readonly version: string;
    /** Group id the process should run as */
    private readonly gid: number;
    /** User id the process should run as */
    private readonly uid: number;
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
    /** Whether the updated Admin has polled the dedicated status endpoint */
    private dedicatedStatusEndpointSeen = false;
    /** Name of the host for logging purposes */
    private readonly hostname = tools.getHostName();

    /**
     * @param args Version to upgrade to, admin instance and the user to run as
     * @param customLogger Logger to use instead of the one configured in `iobroker.json`
     */
    constructor(args: UpgradeArguments, customLogger?: Logger) {
        this.adminInstance = args.adminInstance;
        this.version = args.version;
        this.logger = customLogger ?? this.setupLogger();
        this.gid = args.gid;
        this.uid = args.uid;
    }

    /**
     * To prevent commands (including npm) running as root, we apply the passed in gid and uid
     */
    applyUser(): void {
        if (process.platform === 'win32') {
            return;
        }

        if (!process.setuid || !process.setgid) {
            const errMessage = 'Cannot ensure user and group ids on this system, because no POSIX platform';
            this.log(errMessage, true);
            throw new Error(errMessage);
        }

        try {
            process.setgid(this.gid);
            process.setuid(this.uid);
        } catch (e) {
            const errMessage = `Could not ensure user and group ids on this system: ${e.message}`;
            this.log(errMessage, true);
            throw new Error(errMessage);
        }
    }

    /**
     * Set up the logger to stream to a file and other configured transports
     */
    private setupLogger(): Logger {
        const config = fs.readJSONSync(tools.getConfigFileName());
        return logger({ ...config.log, noStdout: false });
    }

    /**
     * Parse the commands from the cli
     */
    static parseCliCommands(): UpgradeArguments {
        const additionalArgs = process.argv.slice(2);

        const version = additionalArgs[0];
        const adminInstance = parseInt(additionalArgs[1]);
        const uid = parseInt(additionalArgs[2]);
        const gid = parseInt(additionalArgs[3]);

        const isValid = !!valid(version);

        if (!isValid) {
            UpgradeManager.printUsage();
            throw new Error('The provided version is not valid');
        }

        if (isNaN(adminInstance)) {
            UpgradeManager.printUsage();
            throw new Error('Please provide a valid admin instance');
        }

        if (isNaN(uid)) {
            UpgradeManager.printUsage();
            throw new Error('Please provide a valid uid');
        }

        if (isNaN(gid)) {
            UpgradeManager.printUsage();
            throw new Error('Please provide a valid gid');
        }

        return { version, adminInstance, uid, gid };
    }

    /**
     * Log via console and provide the logs for the server too
     *
     * @param message the message which will be logged
     * @param error if it is an error
     */
    log(message: string, error = false): void {
        message = sanitizeUpgradeOutput(message);

        if (error) {
            this.logger.error(`host.${this.hostname} [CONTROLLER_AUTO_UPGRADE] ${message}`);
            this.response.stderr.push(message);
            return;
        }

        this.logger.info(`host.${this.hostname} [CONTROLLER_AUTO_UPGRADE] ${message}`);
        this.response.stdout.push(message);
    }

    /**
     * Stops the js-controller via cli call
     */
    async stopController(): Promise<void> {
        if (tools.isDocker()) {
            await execAsync('/opt/scripts/maintenance.sh on -kbn');
        } else if (process.platform === 'win32') {
            await this.runWindowsServiceCommand('stop');
        } else {
            await execAsync(`${tools.appNameLowerCase} stop`);
        }

        await wait(this.STOP_TIMEOUT_MS);
    }

    /**
     * Starts the js-controller via cli
     */
    startController(): Promise<{
        stderr?: string;
        stdout?: string;
    }> {
        if (tools.isDocker()) {
            return execAsync('/opt/scripts/maintenance.sh off -y');
        }
        if (process.platform === 'win32') {
            return this.runWindowsServiceCommand('start');
        }
        return execAsync(`${tools.appNameLowerCase} start`);
    }

    /**
     * Control the main Windows service through the elevated WinSW helper process.
     *
     * @param command WinSW command
     */
    private runWindowsServiceCommand(command: 'start' | 'stop'): Promise<{ stderr?: string; stdout?: string }> {
        const winswExecutable = process.env.WINSW_EXECUTABLE;
        const mainServiceConfig = process.env.IOBROKER_WINDOWS_MAIN_SERVICE_CONFIG;
        if (!winswExecutable || !mainServiceConfig) {
            throw new Error('Cannot control Windows service: WinSW environment is incomplete');
        }

        return execFileAsync(winswExecutable, [command, mainServiceConfig, '--no-elevate'], {
            cwd: process.env.IOBROKER_ROOT_DIR,
        });
    }

    /**
     * Remove the temporary Windows helper service and its configuration.
     */
    private async cleanupWindowsUpgradeHelper(): Promise<void> {
        if (process.platform !== 'win32') {
            return;
        }

        const helperService = process.env.IOBROKER_WINDOWS_UPGRADE_HELPER_SERVICE;
        const helperConfig = process.env.IOBROKER_WINDOWS_UPGRADE_HELPER_CONFIG;
        if (helperService) {
            await execFileAsync('sc.exe', ['delete', helperService]);
        }
        if (helperConfig) {
            await fs.remove(helperConfig);
        }
    }

    /**
     * Clean up if the upgrade is aborted before the controller was stopped
     */
    async cleanupAfterAbort(): Promise<void> {
        try {
            await this.cleanupWindowsUpgradeHelper();
        } catch (e) {
            this.log(`Could not clean up Windows upgrade helper: ${e.message}`, true);
        }
    }

    /**
     * Start the controller again if the upgrade failed after it was stopped
     */
    async restoreController(): Promise<void> {
        const server = this.server;

        // admin needs the port
        if (server?.listening) {
            this.destroySockets();
            await new Promise<void>(resolve => {
                server.close(() => resolve());
            });
        }

        await restartControllerAndCleanup(
            async () => this.startController(),
            async () => this.cleanupWindowsUpgradeHelper(),
            (message, error) => this.log(message, error),
        );
    }

    /**
     * Print how the module should be used
     */
    static printUsage(): void {
        console.info('Example usage: "node upgradeManager.js <version> <adminInstance> <uid> <gid>"');
    }

    /**
     * Install a given version of js-controller
     */
    async npmInstall(): Promise<void> {
        const res = await tools.installNodeModule(`iobroker.js-controller@${this.version}`, {
            cwd: process.platform === 'win32' ? process.env.IOBROKER_ROOT_DIR : '/opt/iobroker',
            debug: true,
        });

        const stderr = sanitizeUpgradeOutput(res.stderr)
            .split('\n')
            .filter(line => line.trim());
        const stdout = sanitizeUpgradeOutput(res.stdout)
            .split('\n')
            .filter(line => line.trim());

        this.response.stdout.push(...stdout);
        if (res.success) {
            this.response.stdout.push(...stderr.map(line => `[warning] ${line}`));
        } else {
            this.response.stderr.push(...stderr);
        }

        this.response.success = res.success;

        if (!res.success) {
            throw new Error(`Could not install js-controller@${this.version}`);
        }
    }

    /**
     * Starts the web server for admin communication either secure or insecure
     *
     * @param params Web server configuration
     */
    async startWebServer(params: WebServerParameters): Promise<void> {
        const { useHttps } = params;
        if (useHttps) {
            await this.startSecureWebServer(params);
        } else {
            await this.startInsecureWebServer(params);
        }
    }

    /**
     * Shuts down the server, restarts the controller and exits the program
     *
     * @param responseSocket Socket used to deliver the final response
     */
    shutdownApp(responseSocket?: Socket | Duplex): void {
        if (this.shutdownAbortController) {
            this.shutdownAbortController.abort();
        }

        if (!this.server) {
            process.exit();
        }

        this.destroySockets(responseSocket);

        this.server.close(async () => {
            await restartControllerAndCleanup(
                async () => this.startController(),
                async () => this.cleanupWindowsUpgradeHelper(),
                (message, error) => this.log(message, error),
            );

            process.exit();
        });
    }

    /**
     * Destroy all sockets to prevent requests from keeping the server alive
     *
     * @param responseSocket Socket that must stay open until the final response was delivered
     */
    destroySockets(responseSocket?: Socket | Duplex): void {
        for (const socket of this.sockets) {
            if (socket === responseSocket) {
                continue;
            }
            socket.destroy();
            this.sockets.delete(socket);
        }
    }

    /**
     * This function is called when the webserver receives a message
     *
     * @param req server request
     * @param res server response
     */
    webServerCallback(req: http.IncomingMessage, res: http.ServerResponse): void {
        const statusEndpoint = getUpgradeStatusEndpoint(req.url);

        if (!statusEndpoint) {
            res.writeHead(404, {
                Connection: 'close',
                'Content-Type': 'text/plain',
            });
            res.end('Not found');
            return;
        }

        if (statusEndpoint === 'dedicated') {
            this.dedicatedStatusEndpointSeen = true;
        }
        const mayFinalize = mayFinalizeUpgradeStatusRequest(statusEndpoint, this.dedicatedStatusEndpointSeen);
        const responseSocket = res.socket;
        sendUpgradeResponse(res, this.response, () => {
            if (!this.response.running && mayFinalize) {
                this.log(
                    `Final information delivered via ${statusEndpoint === 'dedicated' ? '/controller-upgrade-status' : '/'}`,
                );
                this.shutdownApp(responseSocket ?? undefined);
            }
        });
    }

    /**
     * Start an insecure web server for admin communication
     *
     * @param params Web server configuration
     */
    async startInsecureWebServer(params: InsecureWebServerParameters): Promise<void> {
        const { port } = params;

        this.server = http.createServer((req, res) => {
            this.webServerCallback(req, res);
        });

        this.monitorSockets(this.server);

        await this.listen(this.server, port);

        this.log(`Server is running on http://localhost:${port}`);
    }

    /**
     * Start a secure web server for admin communication
     *
     * @param params Web server configuration
     */
    async startSecureWebServer(params: SecureWebServerParameters): Promise<void> {
        const { port, certPublic, certPrivate } = params;

        this.server = https.createServer({ key: certPrivate, cert: certPublic }, (req, res) => {
            this.webServerCallback(req, res);
        });

        this.monitorSockets(this.server);

        await this.listen(this.server, port);

        this.log(`Server is running on https://localhost:${port}`);
    }

    /**
     * Wait until the server listens on the port, rejects if this is not possible, e.g. because the port is in use
     *
     * @param server the webserver
     * @param port port of the web server
     */
    private listen(server: Server, port: number): Promise<void> {
        return new Promise<void>((resolve, reject) => {
            server.once('error', reject);
            server.listen(port, () => {
                server.off('error', reject);
                resolve();
            });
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
     * Connect to the objects DB
     */
    async connectObjects(): Promise<ObjectsClient> {
        const { objects } = await dbConnectAsync(false);
        return objects;
    }

    /**
     * Collect parameters for a webserver from an admin instance
     */
    async collectWebServerParameters(): Promise<WebServerParameters> {
        const objects = await this.connectObjects();

        const obj = await objects.getObjectAsync(`system.adapter.admin.${this.adminInstance}`);

        if (!obj) {
            UpgradeManager.printUsage();
            throw new Error('Please provide a valid admin instance');
        }

        if (obj.native.secure) {
            const { certPublic: certPublicName, certPrivate: certPrivateName } = obj.native;
            const { certPublic, certPrivate } = await getUsableCertificates({
                objects,
                certPublicName,
                certPrivateName,
            });

            return {
                useHttps: obj.native.secure,
                port: obj.native.port,
                certPublic,
                certPrivate,
            };
        }

        return {
            useHttps: false,
            port: obj.native.port,
        };
    }

    /**
     * Tells the upgrade manager that the server can be shut down on the next response or on timeout
     */
    async setFinished(): Promise<void> {
        this.response.running = false;

        await this.startShutdownTimeout();
    }

    /**
     * Start a timeout which starts the controller and shuts down the app if expired
     */
    async startShutdownTimeout(): Promise<void> {
        this.shutdownAbortController = new AbortController();
        try {
            await wait(this.SHUTDOWN_TIMEOUT, null, { signal: this.shutdownAbortController.signal });

            this.log('Timeout expired, initializing shutdown');
            this.shutdownApp();
        } catch (e) {
            if (e.code !== 'ABORT_ERR') {
                this.log(e.message, true);
            }
        }
    }
}

/**
 * Perform the upgrade, the controller keeps running or is started again if the installation cannot be started
 *
 * @param upgradeManager the instance of Upgrade Manager
 * @returns false if the installation was not started, the caller has to end the process then
 */
export async function runUpgrade(upgradeManager: UpgradeManager): Promise<boolean> {
    let webServerParameters: WebServerParameters;

    try {
        webServerParameters = await upgradeManager.collectWebServerParameters();
    } catch (e) {
        upgradeManager.log(`Upgrade aborted, the controller was not stopped: ${e.message}`, true);
        await upgradeManager.cleanupAfterAbort();
        return false;
    }

    try {
        upgradeManager.log('Stopping controller');
        await upgradeManager.stopController();
        upgradeManager.log('Successfully stopped js-controller');

        await upgradeManager.startWebServer(webServerParameters);
        // do this after web server is started, else we cannot bind on privileged ports after using setgid
        upgradeManager.applyUser();
    } catch (e) {
        upgradeManager.log(`Upgrade failed, starting the controller again: ${e.message}`, true);
        await upgradeManager.restoreController();
        return false;
    }

    try {
        await upgradeManager.npmInstall();
    } catch (e) {
        upgradeManager.log(e.message, true);
    }

    await upgradeManager.setFinished();
    return true;
}

/**
 * Main logic
 */
async function main(): Promise<void> {
    const upgradeArguments = UpgradeManager.parseCliCommands();
    const upgradeManager = new UpgradeManager(upgradeArguments);
    registerErrorHandlers(upgradeManager);

    if (!(await runUpgrade(upgradeManager))) {
        await wait(LOG_FLUSH_TIMEOUT_MS);
        process.exit(EXIT_CODES.UNKNOWN_ERROR);
    }
}

/**
 * Stream unhandled errors to the log files
 *
 * @param upgradeManager the instance of Upgrade Manager
 */
function registerErrorHandlers(upgradeManager: UpgradeManager): void {
    process.on('uncaughtException', e => {
        upgradeManager.log(`Uncaught Exception: ${e.stack}`, true);
    });

    process.on('unhandledRejection', rej => {
        upgradeManager.log(`Unhandled rejection: ${rej instanceof Error ? rej.stack : JSON.stringify(rej)}`, true);
    });
}

/**
 * This file always needs to be executed in a process different from js-controller,
 * else it will be canceled when the file itself stops the controller
 */
// eslint-disable-next-line unicorn/prefer-module
const modulePath = url.fileURLToPath(import.meta.url || `file://${__filename}`);
if (process.argv[1] === modulePath) {
    main().catch(e => console.error(`Upgrade failed: ${e.message}`));
}
