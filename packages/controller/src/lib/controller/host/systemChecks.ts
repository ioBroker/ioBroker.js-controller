import fs from 'fs-extra';
import type cp from 'node:child_process';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { valid } from 'semver';
import { tools } from '@iobroker/js-controller-common';
import { SYSTEM_HOST_PREFIX } from '@iobroker/js-controller-common-db/constants';
import { execFileAsync, getWindowsServiceInstallation } from '@iobroker/js-controller-common-db/tools';
import { PacketManager, type UpgradePacket, type UpgradeResult } from '@iobroker/js-controller-cli';
import type { UpgradeArguments } from '@/lib/upgradeManager.js';
import type { NotificationHandler } from '@iobroker/js-controller-common';
import type { Client as ObjectsClient } from '@iobroker/db-objects-redis';
import type { Client as StatesClient } from '@iobroker/db-states-redis';
import type { BlocklistManager } from '@/lib/blocklistManager.js';
import type { AdapterAutoUpgradeManager } from '@/lib/adapterAutoUpgradeManager.js';
import type { ControllerLogger } from '@/lib/controller/types.js';
import { DISTRO_INFO_DIR, getOsSupport, parseDistroInfoCsv, parseOsRelease } from '@/lib/controller/host/osSupport.js';

// eslint-disable-next-line unicorn/prefer-module
const require = createRequire(import.meta.url || `file://${__filename}`);

/** Ubuntu, and Debian with update-notifier-common: the packages that need a reboot (kernel, libc, ...) create it */
const REBOOT_REQUIRED_PATH = '/var/run/reboot-required';
/** This file contains a list of packages which require the reboot, separated by newline */
const REBOOT_REQUIRED_PACKAGES_PATH = '/var/run/reboot-required.pkgs';
/** One directory of modules per installed kernel, named like the release of the kernel (`uname -r`) */
const KERNEL_MODULES_DIR = '/lib/modules';
/** Where a Raspberry Pi has its kernels, named `kernel*.img` without their release */
const RASPBERRY_PI_KERNEL_DIRS = ['/boot/firmware', '/boot'];
/** Lines of the output of the packet manager kept in the state `osUpgradeStatus` and in the answer */
const OS_UPGRADE_OUTPUT_LINES = 100;

/** Whether the system has to be restarted to finish updates, and what needs it */
export interface RebootRequirement {
    /** If the system has to be restarted */
    required: boolean;
    /** What needs the restart: packages, or `kernel <release>`; can be empty although a restart is required */
    packages: string[];
}

/** What {@link detectRebootRequired} reads from the system, replaceable for tests */
export interface RebootDetectionSources {
    /** Reads a text file, rejects if it does not exist */
    readFile: (file: string) => Promise<string>;
    /** Lists a directory, rejects if it does not exist */
    readDir: (dir: string) => Promise<string[]>;
    /**
     * When a file was written last in ms (its ctime: the mtime of a file installed by dpkg is the time the package
     * was built), null if it does not exist
     */
    changeTime: (file: string) => Promise<number | null>;
    /** The release of the running kernel, as `uname -r` gives it */
    runningKernel: string;
    /** When the system was started, in ms */
    bootTime: number;
    /** What `needs-restarting -r` of yum/dnf says: true if the system has to be restarted, null if it is not installed */
    needsRestarting: () => Promise<boolean | null>;
}

/** The upgrades of the operating system */
export interface OsUpgradeOptions {
    /** Upgrade the whole system (`apt-get full-upgrade`) instead of the packages listed in `osPackageUpdates` */
    full: boolean;
    /** Who asked for it, for the log */
    requestedBy?: string;
}

/** What an upgrade of the operating system did */
export interface OsUpgradeResult extends UpgradeResult {
    /** If the system has to be restarted now */
    rebootRequired: boolean;
    /** What needs the restart */
    rebootRequiredPackages: string[];
}

/** The value of the state `system.host.<host>.osUpgradeStatus` (JSON) */
export interface OsUpgradeStatus {
    /** `running` while the packet manager runs, then `done` or `error` */
    status: 'running' | 'done' | 'error';
    /** If it is a full upgrade of the system */
    full: boolean;
    /** Start in ms */
    start: number;
    /** End in ms, once it is done */
    end?: number;
    /** The packages that were to be upgraded, if the packet manager names them */
    packages?: string[];
    /** Why it failed */
    error?: string;
    /** The last lines of the output of the packet manager */
    output?: string;
}

/** What the checks and upgrades of the operating system need of the packet manager, replaceable for tests */
export type OsPacketManager = Pick<PacketManager, 'ready' | 'listUpgradeablePackages' | 'upgradeAll' | 'fullUpgrade'>;

/**
 * Splits the release of a kernel into its version numbers and its flavour, e.g. `6.1.0-28-amd64` into `[6, 1, 0, 28]`
 * and `-amd64`, or `6.6.51+rpt-rpi-v8` into `[6, 6, 51]` and `+rpt-rpi-v8`
 *
 * @param release the release, as `uname -r` gives it
 */
export function parseKernelRelease(release: string): { version: number[]; flavour: string } | null {
    const match = /^(\d+(?:\.\d+)*)(?:-(\d+))?(.*)$/.exec(release);
    if (!match) {
        return null;
    }
    const version = match[1].split('.').map(Number);
    if (match[2] !== undefined) {
        version.push(Number(match[2]));
    }
    return { version, flavour: match[3] };
}

function compareVersions(a: number[], b: number[]): number {
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
        const diff = (a[i] ?? 0) - (b[i] ?? 0);
        if (diff) {
            return diff;
        }
    }
    return 0;
}

/**
 * The newest installed kernel of the same flavour as the running one (e.g. `-amd64`, `+rpt-rpi-v8`), if it is newer
 * than the running one: then the system boots it only after a restart
 *
 * @param running the release of the running kernel
 * @param installed the releases of the installed kernels, the directories in `/lib/modules`
 */
export function newerInstalledKernel(running: string, installed: string[]): string | null {
    const current = parseKernelRelease(running);
    if (!current) {
        return null;
    }
    let newest: { release: string; version: number[] } | null = null;
    for (const release of installed) {
        const candidate = parseKernelRelease(release);
        if (
            candidate?.flavour === current.flavour &&
            compareVersions(candidate.version, (newest ?? current).version) > 0
        ) {
            newest = { release, version: candidate.version };
        }
    }
    return newest?.release ?? null;
}

/**
 * Checks whether the system has to be restarted to finish updates. Three sources:
 *
 * - `/var/run/reboot-required`, which the packages themselves create on Ubuntu and on Debian with
 *   update-notifier-common, with the packages in `/var/run/reboot-required.pkgs`
 * - the kernel, as Debian and Raspberry Pi OS do not create that file: a newer kernel of the same flavour in
 *   `/lib/modules`, or the image of the running kernel written after the start of the system (an update that keeps
 *   the release, and the `kernel*.img` of a Raspberry Pi)
 * - `needs-restarting -r` of yum/dnf, where it is installed
 *
 * @param sources what is read from the system
 */
export async function detectRebootRequired(sources: RebootDetectionSources): Promise<RebootRequirement> {
    const packages = new Set<string>();
    let required = false;

    try {
        await sources.readFile(REBOOT_REQUIRED_PATH);
        required = true;
        try {
            for (const line of (await sources.readFile(REBOOT_REQUIRED_PACKAGES_PATH)).split('\n')) {
                if (line.trim()) {
                    packages.add(line.trim());
                }
            }
        } catch {
            // the file without the list of packages
        }
    } catch {
        // no packages asked for a restart
    }

    const newerKernel = newerInstalledKernel(
        sources.runningKernel,
        await sources.readDir(KERNEL_MODULES_DIR).catch(() => []),
    );
    if (newerKernel) {
        required = true;
        packages.add(`kernel ${newerKernel}`);
    } else {
        const images = [`/boot/vmlinuz-${sources.runningKernel}`];
        for (const dir of RASPBERRY_PI_KERNEL_DIRS) {
            const files = await sources.readDir(dir).catch(() => []);
            images.push(...files.filter(file => /^kernel.*\.img$/.test(file)).map(file => `${dir}/${file}`));
        }
        for (const image of images) {
            const changed = await sources.changeTime(image);
            if (changed !== null && changed > sources.bootTime) {
                required = true;
                packages.add(`kernel ${sources.runningKernel}`);
                break;
            }
        }
    }

    if (!required && (await sources.needsRestarting()) === true) {
        required = true;
    }

    return { required, packages: [...packages] };
}

/**
 * What {@link detectRebootRequired} reads on this system
 */
function systemRebootSources(): RebootDetectionSources {
    return {
        readFile: file => fs.readFile(file, { encoding: 'utf-8' }),
        readDir: dir => fs.readdir(dir),
        changeTime: async file => {
            try {
                return (await fs.stat(file)).ctimeMs;
            } catch {
                return null;
            }
        },
        runningKernel: os.release(),
        bootTime: Date.now() - os.uptime() * 1_000,
        needsRestarting: async () => {
            try {
                await execFileAsync('needs-restarting', ['-r'], { timeout: 60_000 });
                return false;
            } catch (e) {
                // exit code 1: a restart is required; ENOENT: not installed
                return e.code === 1 ? true : null;
            }
        },
    };
}

/**
 * Whether the system has to be restarted, on Linux outside of Docker, else null
 */
async function detectSystemRebootRequired(): Promise<RebootRequirement | null> {
    if (process.platform !== 'linux' || tools.isDocker()) {
        return null;
    }
    return detectRebootRequired(systemRebootSources());
}

/**
 * The last lines of a text
 *
 * @param text the text
 * @param count how many lines
 */
export function lastLines(text: string, count = OS_UPGRADE_OUTPUT_LINES): string {
    const lines = text.trimEnd().split('\n');
    return lines.slice(-count).join('\n');
}

const WINDOWS_SERVICE_DOES_NOT_EXIST = 1060;
const WINDOWS_SERVICE_IS_NOT_STARTED = 1062;
const WINDOWS_HELPER_REMOVAL_RETRIES = 20;
const WINDOWS_HELPER_REMOVAL_RETRY_DELAY_MS = 250;

type RunServiceControl = (file: string, args: readonly string[]) => Promise<unknown>;
type RemoveFile = (file: string) => Promise<unknown>;
type WaitForRetry = (delay: number) => Promise<unknown>;

/**
 * Escape a value before inserting it into a WinSW XML configuration.
 *
 * @param value value to escape
 */
export function escapeWindowsServiceXml(value: string | number): string {
    return String(value)
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&apos;');
}

/**
 * Validate values received through the controller upgrade host message before starting any process.
 *
 * @param version requested controller version
 * @param adminInstance Admin instance that requested the upgrade
 */
export function validateControllerUpgradeArguments(version: unknown, adminInstance: unknown): void {
    if (typeof version !== 'string' || !valid(version)) {
        throw new Error(`Invalid version "${String(version)}"`);
    }
    if (!Number.isInteger(adminInstance) || (adminInstance as number) < 0) {
        throw new Error(`Invalid admin instance "${String(adminInstance)}"`);
    }
}

function isServiceControlError(error: unknown, expectedCode: number): boolean {
    const candidate = error as { code?: number | string; message?: string };
    return (
        Number(candidate?.code) === expectedCode || new RegExp(`\\b${expectedCode}\\b`).test(candidate?.message || '')
    );
}

/**
 * Remove a helper service left behind by an interrupted earlier controller upgrade.
 *
 * @param serviceId Windows service id of the temporary helper
 * @param configFile path to its WinSW configuration
 * @param runServiceControl service control command runner, replaceable for tests
 * @param removeFile file removal function, replaceable for tests
 * @param waitForRetry delay function, replaceable for tests
 */
export async function removeStaleWindowsUpgradeHelper(
    serviceId: string,
    configFile: string,
    runServiceControl: RunServiceControl = execFileAsync,
    removeFile: RemoveFile = fs.remove,
    waitForRetry: WaitForRetry = wait,
): Promise<void> {
    try {
        await runServiceControl('sc.exe', ['query', serviceId]);
    } catch (error) {
        if (!isServiceControlError(error, WINDOWS_SERVICE_DOES_NOT_EXIST)) {
            throw error;
        }
        await removeFile(configFile);
        return;
    }

    try {
        await runServiceControl('sc.exe', ['stop', serviceId]);
    } catch (error) {
        if (
            !isServiceControlError(error, WINDOWS_SERVICE_IS_NOT_STARTED) &&
            !isServiceControlError(error, WINDOWS_SERVICE_DOES_NOT_EXIST)
        ) {
            throw error;
        }
    }

    try {
        await runServiceControl('sc.exe', ['delete', serviceId]);
    } catch (error) {
        if (!isServiceControlError(error, WINDOWS_SERVICE_DOES_NOT_EXIST)) {
            throw error;
        }
    }

    for (let attempt = 0; attempt < WINDOWS_HELPER_REMOVAL_RETRIES; attempt++) {
        try {
            await runServiceControl('sc.exe', ['query', serviceId]);
        } catch (error) {
            if (isServiceControlError(error, WINDOWS_SERVICE_DOES_NOT_EXIST)) {
                await removeFile(configFile);
                return;
            }
            throw error;
        }
        await waitForRetry(WINDOWS_HELPER_REMOVAL_RETRY_DELAY_MS);
    }

    throw new Error(`Could not remove stale Windows upgrade helper service "${serviceId}"`);
}

/** Everything the system checks need to do their work */
export interface SystemChecksOptions {
    /** The connected objects database client */
    objects: ObjectsClient;
    /** The connected states database client */
    states: StatesClient;
    /** The logger of this controller */
    logger: ControllerLogger;
    /** Prefix of all log messages of this controller */
    hostLogPrefix: string;
    /** The id of the host object of this controller */
    hostObjectPrefix: ioBroker.ObjectIDs.Host;
    /** Name of this host, used as the instance of the created notifications */
    hostname: string;
    /** Handles the notifications of this host */
    notificationHandler: NotificationHandler;
    /** Upgrades adapters automatically */
    autoUpgradeManager: AdapterAutoUpgradeManager;
    /** Checks adapters against the block list */
    blocklistManager: BlocklistManager;
    /** Whether the system has to be restarted, null where it is not checked; replaceable for tests */
    detectRebootRequired?: () => Promise<RebootRequirement | null>;
    /** Creates the packet manager to list and upgrade the packages of the system; replaceable for tests */
    createPacketManager?: () => OsPacketManager;
    /** The client of iob-docker-agent, in Docker: while an agent serves the container, it reports newer images */
    dockerAgent?: { isAgentAvailable(): boolean };
}

/**
 * Checks the system this host runs on for available updates and other problems and creates notifications for them
 */
export class SystemChecks {
    readonly #objects: ObjectsClient;
    readonly #states: StatesClient;
    readonly #logger: ControllerLogger;
    readonly #hostLogPrefix: string;
    readonly #hostObjectPrefix: ioBroker.ObjectIDs.Host;
    readonly #hostname: string;
    readonly #notificationHandler: NotificationHandler;
    readonly #autoUpgradeManager: AdapterAutoUpgradeManager;
    readonly #blocklistManager: BlocklistManager;
    readonly #detectRebootRequired: () => Promise<RebootRequirement | null>;
    readonly #createPacketManager: () => OsPacketManager;
    readonly #dockerAgent: { isAgentAvailable(): boolean } | undefined;

    /** If an upgrade of the operating system runs: only one at a time */
    #osUpgradeRunning = false;

    /**
     * @param options Everything the system checks need to do their work
     */
    constructor(options: SystemChecksOptions) {
        this.#objects = options.objects;
        this.#states = options.states;
        this.#logger = options.logger;
        this.#hostLogPrefix = options.hostLogPrefix;
        this.#hostObjectPrefix = options.hostObjectPrefix;
        this.#hostname = options.hostname;
        this.#notificationHandler = options.notificationHandler;
        this.#autoUpgradeManager = options.autoUpgradeManager;
        this.#blocklistManager = options.blocklistManager;
        this.#detectRebootRequired = options.detectRebootRequired ?? detectSystemRebootRequired;
        this.#createPacketManager = options.createPacketManager ?? (() => new PacketManager());
        this.#dockerAgent = options.dockerAgent;
    }

    /**
     * Check if the current redis Locale is supported, else register notification
     */
    async checkSystemLocaleSupported(): Promise<void> {
        const { notificationHandler, hostname } = {
            notificationHandler: this.#notificationHandler,
            hostname: this.#hostname,
        };

        const isSupported = await this.#objects.isSystemLocaleSupported();

        if (!isSupported) {
            await notificationHandler.addMessage({
                category: 'system',
                scope: 'databaseErrors',
                message:
                    'Your redis server is using an unsupported locale. This can lead to unexpected behavior of your ioBroker installation as well as data loss. ' +
                    'Please configure your Redis Server according to https://forum.iobroker.net/topic/52976/wichtiger-hinweis-f%C3%BCr-redis-installationen?_=1678099836122',
                instance: `${SYSTEM_HOST_PREFIX}${hostname}`,
            });
        }
    }

    /**
     * Check if a new Docker Image version is available
     */
    async checkAvailableDockerUpdate(): Promise<void> {
        const notificationHandler = this.#notificationHandler;
        const hostObjectPrefix = this.#hostObjectPrefix;
        const hostname = this.#hostname;
        const states = this.#states;

        const dockerInfo = tools.getDockerInformation();

        // an agent knows exactly whether the tag of the container has a newer image, see DockerAgentClient
        if (!dockerInfo.isOfficial || this.#dockerAgent?.isAgentAvailable()) {
            return;
        }

        const { isNew, lastUpdated, version } = await tools.getNewestDockerImageVersion();

        if (!isNew) {
            return;
        }

        const dockerVersionStateId = `${hostObjectPrefix}.availableDockerBuild`;
        const knownLastUpdated = (await states.getState(dockerVersionStateId))?.val;
        await states.setState(dockerVersionStateId, { val: lastUpdated, ack: true });

        if (knownLastUpdated === lastUpdated) {
            return;
        }

        await notificationHandler.addMessage({
            scope: 'system',
            category: 'dockerUpdate',
            message: `${version} (${lastUpdated})`,
            instance: `${SYSTEM_HOST_PREFIX}${hostname}`,
        });
    }

    /**
     * Check for updatable OS packages and register them as notification
     */
    async listUpdatableOsPackages(): Promise<void> {
        const notificationHandler = this.#notificationHandler;
        const hostObjectPrefix = this.#hostObjectPrefix;
        const hostname = this.#hostname;
        const states = this.#states;

        if (tools.isDocker()) {
            return;
        }

        const packManager = this.#createPacketManager();
        await packManager.ready();

        const packages = await packManager.listUpgradeablePackages();

        const packageStateId = `${hostObjectPrefix}.osPackageUpdates`;
        const packagesState = await states.getState(packageStateId);

        await states.setState(packageStateId, { val: JSON.stringify(packages), ack: true });

        if (!packages.length) {
            await notificationHandler.clearNotifications(
                'system',
                'packageUpdates',
                `${SYSTEM_HOST_PREFIX}${hostname}`,
            );
            return;
        }

        const knownPackages: string[] = typeof packagesState?.val === 'string' ? JSON.parse(packagesState.val) : [];
        const hasNewPackage = packages.some(pack => !knownPackages.includes(pack));

        if (!hasNewPackage) {
            return;
        }

        await notificationHandler.addMessage({
            scope: 'system',
            category: 'packageUpdates',
            message: packages.join('\n'),
            instance: `${SYSTEM_HOST_PREFIX}${hostname}`,
        });
    }

    /**
     * Upgrade given operating system packages
     *
     * @param packages package names and version information
     */
    async upgradeOsPackages(packages: UpgradePacket[]): Promise<void> {
        const packManager = new PacketManager();
        await packManager.ready();

        await packManager.upgrade(packages);
    }

    /**
     * Upgrade the operating system: all packages for which updates are available, or with `full` the whole system
     * (`apt-get full-upgrade`). Only one upgrade runs at a time. The state `osUpgradeStatus` of the host says that it
     * runs and then how it ended, so a page that was reloaded meanwhile can show it. Afterwards the available updates
     * and whether the system has to be restarted are checked again.
     *
     * @param options full upgrade or not, and who asked for it
     */
    async upgradeOs(options: OsUpgradeOptions): Promise<OsUpgradeResult> {
        if (tools.isDocker()) {
            throw new Error('In Docker the operating system comes with the image: update the image instead');
        }
        if (this.#osUpgradeRunning) {
            throw new Error('An upgrade of the operating system is already running');
        }
        this.#osUpgradeRunning = true;

        const { full } = options;
        const kind = full ? 'full upgrade' : 'upgrade of all packages with updates';
        const start = Date.now();

        try {
            this.#logger.info(
                `${this.#hostLogPrefix} Starting the ${kind} of the operating system${options.requestedBy ? ` on request of ${options.requestedBy}` : ''}`,
            );
            await this.#setOsUpgradeStatus({ status: 'running', full, start });

            let result: UpgradeResult;
            try {
                const packetManager = this.#createPacketManager();
                result = full ? await packetManager.fullUpgrade() : await packetManager.upgradeAll();
            } catch (e) {
                const output = [e.stdout, e.stderr].filter(Boolean).join('\n');
                this.#logger.error(`${this.#hostLogPrefix} The ${kind} of the operating system failed: ${e.message}`);
                await this.#setOsUpgradeStatus({
                    status: 'error',
                    full,
                    start,
                    end: Date.now(),
                    error: lastLines(String(e.message), 20),
                    output: lastLines(output),
                });
                throw e;
            }

            this.#logger.info(
                `${this.#hostLogPrefix} The ${kind} of the operating system is done${result.packages.length ? `: ${result.packages.join(', ')}` : ''}`,
            );

            try {
                await this.listUpdatableOsPackages();
            } catch (e) {
                this.#logger.warn(
                    `${this.#hostLogPrefix} Could not check for new OS updates after upgrade: ${e.message}`,
                );
            }

            let reboot: RebootRequirement | null = null;
            try {
                reboot = await this.checkRebootRequired();
            } catch (e) {
                this.#logger.warn(
                    `${this.#hostLogPrefix} Could not check whether the system has to be restarted: ${e.message}`,
                );
            }

            await this.#setOsUpgradeStatus({
                status: 'done',
                full,
                start,
                end: Date.now(),
                packages: result.packages,
                output: lastLines(result.output),
            });

            return {
                packages: result.packages,
                output: lastLines(result.output),
                rebootRequired: reboot?.required ?? false,
                rebootRequiredPackages: reboot?.packages ?? [],
            };
        } finally {
            this.#osUpgradeRunning = false;
        }
    }

    /**
     * Marks an upgrade of the operating system that still shows as running as failed: the controller was restarted
     * while it ran. Called on the start of the controller.
     */
    async checkInterruptedOsUpgrade(): Promise<void> {
        const stateId = `${this.#hostObjectPrefix}.osUpgradeStatus`;
        const state = await this.#states.getState(stateId);
        let status: OsUpgradeStatus | null = null;
        try {
            status = typeof state?.val === 'string' ? JSON.parse(state.val) : null;
        } catch {
            // nothing to repair
        }
        if (status?.status !== 'running' || this.#osUpgradeRunning) {
            return;
        }
        await this.#setOsUpgradeStatus({
            ...status,
            status: 'error',
            end: Date.now(),
            error: 'The js-controller was restarted while the upgrade ran, its result is unknown',
        });
    }

    /**
     * Writes the state `osUpgradeStatus` of the host; an error is only logged, it must not end the upgrade
     *
     * @param status the new status
     */
    async #setOsUpgradeStatus(status: OsUpgradeStatus): Promise<void> {
        try {
            await this.#states.setState(`${this.#hostObjectPrefix}.osUpgradeStatus`, {
                val: JSON.stringify(status),
                ack: true,
            });
        } catch (e) {
            this.#logger.warn(`${this.#hostLogPrefix} Cannot write the status of the OS upgrade: ${e.message}`);
        }
    }

    /**
     * Throws if ioBroker cannot restart the system here: only on Linux, not in Docker, and only if the user of
     * ioBroker may run `reboot` as root (root itself, or `sudo -n reboot` without a password)
     */
    async checkMayReboot(): Promise<void> {
        if (process.platform !== 'linux') {
            throw new Error('The system can only be restarted from ioBroker on Linux');
        }
        if (tools.isDocker()) {
            throw new Error('In Docker the container is restarted from outside, not from ioBroker');
        }
        if (process.getuid?.() === 0) {
            return;
        }
        try {
            // lists the command if it is allowed, else exits with 1; -n: never asks for a password
            await execFileAsync('sudo', ['-n', '-l', 'reboot']);
        } catch {
            throw new Error('The user of ioBroker may not restart the system ("sudo -n reboot" is not allowed)');
        }
    }

    /**
     * Restarts the system with `reboot`, after {@link checkMayReboot}. The system stops the service of ioBroker as on
     * every shutdown, so the instances are stopped as usual.
     */
    rebootSystem(): void {
        const [file, args] = process.getuid?.() === 0 ? ['reboot', []] : ['sudo', ['-n', 'reboot']];
        const child = spawn(file, args, { detached: true, stdio: 'ignore' });
        child.on('error', e => this.#logger.error(`${this.#hostLogPrefix} Cannot restart the system: ${e.message}`));
        child.on('exit', code => {
            if (code) {
                this.#logger.error(`${this.#hostLogPrefix} Cannot restart the system: "reboot" exited with ${code}`);
            }
        });
        child.unref();
    }

    /**
     * Start a detached process of the upgrade manager
     * Handles Docker installation accordingly
     *
     * @param options Arguments passed to the UpgradeManager process
     */
    async startUpgradeManager(options: UpgradeArguments): Promise<void> {
        const { version, adminInstance, uid, gid } = options;
        validateControllerUpgradeArguments(version, adminInstance);
        const upgradeProcessPath = require.resolve('../../upgradeManager');

        if (process.platform === 'win32') {
            const windowsService = getWindowsServiceInstallation();
            if (!windowsService) {
                throw new Error('Cannot start controller upgrade: no WinSW service installation found');
            }

            const daemonDir = path.dirname(windowsService.executable);
            const helperServiceId = `iob_controller_upgrade_${this.#hostname.replace(/[^a-zA-Z0-9_.-]/g, '_')}`;
            const helperConfig = path.join(daemonDir, `${helperServiceId}.xml`);
            const rootDir = tools.getRootDir();
            const helperXml = `<service>
    <id>${escapeWindowsServiceXml(helperServiceId)}</id>
    <name>${escapeWindowsServiceXml(`ioBroker controller upgrade (${this.#hostname})`)}</name>
    <description>Temporary service for an ioBroker js-controller upgrade</description>
    <executable>${escapeWindowsServiceXml(process.execPath)}</executable>
    <arguments>&quot;${escapeWindowsServiceXml(upgradeProcessPath)}&quot; ${escapeWindowsServiceXml(version)} ${escapeWindowsServiceXml(adminInstance)} ${escapeWindowsServiceXml(uid)} ${escapeWindowsServiceXml(gid)}</arguments>
    <workingdirectory>${escapeWindowsServiceXml(rootDir)}</workingdirectory>
    <env name="IOBROKER_WINDOWS_UPGRADE_HELPER_SERVICE" value="${escapeWindowsServiceXml(helperServiceId)}"/>
    <env name="IOBROKER_WINDOWS_UPGRADE_HELPER_CONFIG" value="${escapeWindowsServiceXml(helperConfig)}"/>
    <env name="IOBROKER_WINDOWS_MAIN_SERVICE_CONFIG" value="${escapeWindowsServiceXml(windowsService.config)}"/>
    <env name="IOBROKER_ROOT_DIR" value="${escapeWindowsServiceXml(rootDir)}"/>
    <log mode="none"/>
    <stoptimeout>30sec</stoptimeout>
</service>
`;

            await removeStaleWindowsUpgradeHelper(helperServiceId, helperConfig);
            await fs.writeFile(helperConfig, helperXml, 'utf8');
            let installed = false;

            try {
                await execFileAsync(windowsService.executable, ['install', helperConfig, '--no-elevate'], {
                    cwd: daemonDir,
                });
                installed = true;
                await execFileAsync(windowsService.executable, ['start', helperConfig, '--no-elevate'], {
                    cwd: daemonDir,
                });
            } catch (e) {
                if (installed) {
                    try {
                        await execFileAsync(windowsService.executable, ['uninstall', helperConfig, '--no-elevate'], {
                            cwd: daemonDir,
                        });
                    } catch {
                        // Keep the original error
                    }
                }
                await fs.remove(helperConfig);
                throw e;
            }
            return;
        }

        let upgradeProcess: cp.ChildProcess;

        const isSystemd = await tools.isIoBrokerInstalledAsSystemd();

        if (isSystemd) {
            upgradeProcess = spawn(
                'sudo',
                [
                    'systemd-run',
                    '--no-ask-password',
                    process.execPath,
                    upgradeProcessPath,
                    version,
                    adminInstance.toString(),
                    uid.toString(),
                    gid.toString(),
                ],
                {
                    detached: true,
                    stdio: 'ignore',
                },
            );
        } else {
            upgradeProcess = spawn(
                process.execPath,
                [upgradeProcessPath, version, adminInstance.toString(), uid.toString(), gid.toString()],
                {
                    detached: true,
                    stdio: 'ignore',
                },
            );
        }

        upgradeProcess.unref();
    }

    /**
     * Checks if the system has to be restarted to finish updates and writes it to the states `rebootRequired` and
     * `rebootRequiredPackages` of the host. A notification is created when it becomes required or other packages
     * need it, and removed when it is no longer required, e.g. after the restart.
     *
     * @returns what was found, or null where it is not checked (not Linux, Docker)
     */
    async checkRebootRequired(): Promise<RebootRequirement | null> {
        const requirement = await this.#detectRebootRequired();
        if (!requirement) {
            return null;
        }

        const instance = `${SYSTEM_HOST_PREFIX}${this.#hostname}`;
        const requiredId = `${this.#hostObjectPrefix}.rebootRequired`;
        const packagesId = `${this.#hostObjectPrefix}.rebootRequiredPackages`;
        const packages = JSON.stringify(requirement.packages);
        const wasRequired = (await this.#states.getState(requiredId))?.val === true;
        const knownPackages = (await this.#states.getState(packagesId))?.val;

        await this.#states.setState(requiredId, { val: requirement.required, ack: true });
        await this.#states.setState(packagesId, { val: packages, ack: true });

        if (!requirement.required) {
            await this.#notificationHandler.clearNotifications('system', 'systemRebootRequired', instance);
            return requirement;
        }
        if (wasRequired && knownPackages === packages) {
            // already notified, e.g. before a restart of the controller
            return requirement;
        }

        await this.#notificationHandler.addMessage({
            scope: 'system',
            category: 'systemRebootRequired',
            message: requirement.packages.length
                ? `The following package updates require a restart of the system: ${requirement.packages.join(', ')}`
                : 'At least one package update requires a system reboot',
            instance,
        });
        return requirement;
    }

    /**
     * Check whether the operating system still gets security updates and notify if not (ioBroker.admin#3535)
     *
     * Runs on every start of the controller, so a notification deleted by the user comes back on the next start as
     * long as the system is not upgraded. Docker is skipped, as the OS comes with the image there.
     */
    async checkOsSupport(): Promise<void> {
        if (process.platform !== 'linux' || tools.isDocker()) {
            return;
        }
        const instance = `${SYSTEM_HOST_PREFIX}${this.#hostname}`;

        const readOptional = async (file: string): Promise<string | null> => {
            try {
                return await fs.readFile(file, { encoding: 'utf-8' });
            } catch {
                return null;
            }
        };

        const osRelease = (await readOptional('/etc/os-release')) ?? (await readOptional('/usr/lib/os-release'));
        const debianCsv = await readOptional(`${DISTRO_INFO_DIR}/debian.csv`);
        const ubuntuCsv = await readOptional(`${DISTRO_INFO_DIR}/ubuntu.csv`);
        if (!osRelease || (!debianCsv && !ubuntuCsv)) {
            this.#logger.debug(
                `${this.#hostLogPrefix} Cannot check the support of the operating system: no os-release or distro-info-data`,
            );
            return;
        }

        const support = getOsSupport({
            osRelease: parseOsRelease(osRelease),
            debian: debianCsv ? parseDistroInfoCsv(debianCsv) : undefined,
            ubuntu: ubuntuCsv ? parseDistroInfoCsv(ubuntuCsv) : undefined,
            today: new Date().toISOString().slice(0, 10),
        });

        const category =
            support?.state === 'unsupported' ? 'osUnsupported' : support?.state === 'outdated' ? 'osOutdated' : null;

        // e.g. after an upgrade of the system, the notification of the old release is gone
        for (const other of ['osUnsupported', 'osOutdated']) {
            if (other !== category) {
                await this.#notificationHandler.clearNotifications('system', other, instance);
            }
        }

        if (!support || !category) {
            return;
        }

        if (category === 'osUnsupported') {
            this.#logger.warn(`${this.#hostLogPrefix} ${support.message}`);
        } else {
            this.#logger.info(`${this.#hostLogPrefix} ${support.message}`);
        }

        await this.#notificationHandler.addMessage({
            scope: 'system',
            category,
            message: support.message,
            instance,
        });
    }

    /**
     * Upgrade all upgradeable adapters with respect to their auto upgrade policy
     */
    async autoUpgradeAdapters(): Promise<void> {
        const logger = this.#logger;
        const hostLogPrefix = this.#hostLogPrefix;
        const notificationHandler = this.#notificationHandler;
        const autoUpgradeManager = this.#autoUpgradeManager;
        const hostname = this.#hostname;

        try {
            if (!(await autoUpgradeManager.isAutoUpgradeEnabled())) {
                logger.debug(`${hostLogPrefix} Automatic adapter upgrades are disabled for the current repository`);
                return;
            }

            const { upgradedAdapters, failedAdapters } = await autoUpgradeManager.upgradeAdapters();

            if (upgradedAdapters.length) {
                await notificationHandler.addMessage({
                    scope: 'system',
                    category: 'automaticAdapterUpgradeSuccessful',
                    message: upgradedAdapters
                        .map(entry => `${entry.name}: ${entry.oldVersion} -> ${entry.newVersion}`)
                        .join('\n'),
                    instance: `${SYSTEM_HOST_PREFIX}${hostname}`,
                });
            }

            if (failedAdapters.length) {
                await notificationHandler.addMessage({
                    scope: 'system',
                    category: 'automaticAdapterUpgradeFailed',
                    message: failedAdapters
                        .map(entry => `${entry.name}: ${entry.oldVersion} -> ${entry.newVersion}: ${entry.reason}`)
                        .join('\n'),
                    instance: `${SYSTEM_HOST_PREFIX}${hostname}`,
                });
            }
        } catch (e) {
            logger.error(
                `${hostLogPrefix} An error occurred while processing automatic adapter upgrades: ${e.message}`,
            );
        }
    }

    /**
     * Disables all blocklisted instances which are currently enabled and generates notifications
     */
    async disableBlocklistedInstances(): Promise<void> {
        const logger = this.#logger;
        const hostLogPrefix = this.#hostLogPrefix;
        const notificationHandler = this.#notificationHandler;
        const blocklistManager = this.#blocklistManager;
        const hostname = this.#hostname;

        let newlyDisabledInstances: ioBroker.InstanceObject[];

        try {
            newlyDisabledInstances = await blocklistManager.disableAllBlocklistedInstances();
        } catch (e) {
            logger.error(`${hostLogPrefix} Could not check if blocklisted adapters need to be disabled: ${e.message}`);
            return;
        }

        for (const disabledInstance of newlyDisabledInstances) {
            const message = `Instance "${disabledInstance._id}" has been stopped and disabled because the version "${disabledInstance.common.version}" has been blocked by the developer`;
            logger.error(`${hostLogPrefix} ${message}`);

            await notificationHandler.addMessage({
                scope: 'system',
                category: 'blockedVersions',
                message,
                instance: SYSTEM_HOST_PREFIX + hostname,
            });
        }
    }
}
