import { stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { tools } from '@iobroker/js-controller-common';
import semver from 'semver';
import type SentryPlugin from '@iobroker/plugin-sentry';
import { AdapterUpgradeManager, type AdapterUpgradeManagerOptions } from '@/lib/adapterUpgradeManager.js';
import type { Client as ObjectsClient } from '@iobroker/db-objects-redis';
import type { Client as StatesClient } from '@iobroker/db-states-redis';
import type { ControllerLogger, UploadTask, InstallQueueEntry } from '@/lib/controller/types.js';
import type { InstanceManager } from '@/lib/controller/instances/instanceManager.js';
import type { MessageBus } from '@/lib/controller/messages/messageBus.js';
import type { PluginHandler } from '@iobroker/plugin-base';
import type { SystemChecks } from '@/lib/controller/host/systemChecks.js';
import type { DockerAgentClient } from '@/lib/controller/host/dockerAgent.js';
import type { HostCommand, HostCommandHandler } from '@/lib/controller/messages/hostMessageHandler.js';

/** Everything the host commands for upgrades, rebuilds and restarts need */
export interface UpgradeCommandsDeps {
    /** The connected objects database client */
    objects: ObjectsClient;
    /** The connected states database client */
    states: StatesClient;
    /** Sends the answers back to the requester */
    messages: MessageBus;
    /** Takes care of all instances of this host */
    instances: InstanceManager;
    /** Checks the system for available updates and problems */
    systemChecks: SystemChecks;
    /** The client of iob-docker-agent; only in Docker */
    dockerAgent?: Pick<DockerAgentClient, 'requestUpdate' | 'requestCheck'>;
    /** Handles the plugins of this host */
    pluginHandler: InstanceType<typeof PluginHandler>;
    /** The logger of this controller */
    logger: ControllerLogger;
    /** Prefix of all log messages of this controller */
    hostLogPrefix: string;
    /** Uploads an adapter on request */
    uploadAdapter: (task: UploadTask) => Promise<void>;
    /** Restarts the whole js-controller process */
    restartSelf: () => Promise<void>;
    /** Creates the manager of an upgrade with a web server, replaceable for tests */
    createUpgradeManager?: (
        options: AdapterUpgradeManagerOptions,
    ) => Pick<AdapterUpgradeManager, 'stopAdapter' | 'startWebServer' | 'performUpgrade'>;
}

/**
 * Checks the name and the version of an adapter to upgrade
 *
 * @param adapterName the name from the message
 * @param version the version from the message
 * @returns an error text, or null if both are valid
 */
export function checkUpgradeTarget(adapterName: unknown, version: unknown): string | null {
    if (typeof adapterName !== 'string' || !/^[a-z0-9][a-z0-9_-]*$/.test(adapterName)) {
        return `${JSON.stringify(adapterName)} is not the name of an adapter`;
    }
    if (typeof version !== 'string' || !semver.valid(version)) {
        return `${JSON.stringify(version)} is not a version`;
    }
    return null;
}

/**
 * Checks the file an adapter is upgraded from: an absolute path to an existing `.tgz` file on this host.
 * Nothing else, no URL, no GitHub repository and no npm package: whoever may send this host command
 * must not be able to make the host fetch and run code from elsewhere.
 *
 * @param url the path from the message
 * @returns an error text, or null if the file can be installed
 */
export async function checkUpgradeFile(url: unknown): Promise<string | null> {
    if (typeof url !== 'string' || !url) {
        return 'url must be the path of a .tgz file';
    }
    if (!isAbsolute(url) || !url.toLowerCase().endsWith('.tgz')) {
        return `"${url}" is not an absolute path of a .tgz file`;
    }
    try {
        const stats = await stat(url);
        if (!stats.isFile()) {
            return `"${url}" is not a file`;
        }
    } catch {
        return `"${url}" does not exist`;
    }
    return null;
}

/**
 * Upgrade the js-controller itself via the detached upgrade manager
 *
 * @param deps What this group of commands needs
 * @param msg The received message
 */
const upgradeController: HostCommand<UpgradeCommandsDeps> = async (deps, msg) => {
    const { logger, hostLogPrefix, systemChecks, messages } = deps;

    if (!tools.isControllerUiUpgradeSupported()) {
        if (msg.callback) {
            messages.sendTo(msg.from, msg.command, { result: false }, msg.callback);
        }
        return;
    }

    const { version, adminInstance } = msg.message;

    logger.info(`${hostLogPrefix} Controller will upgrade itself to version ${version}`);
    await systemChecks.startUpgradeManager({
        version,
        adminInstance,
        uid: process.getuid ? process.getuid() : 0,
        gid: process.getgid ? process.getgid() : 0,
    });

    if (msg.callback) {
        messages.sendTo(msg.from, msg.command, { result: true }, msg.callback);
    }
};

/**
 * Upgrade an adapter and provide a web server which informs about the progress.
 * With `url`, the adapter is installed from that `.tgz` file on this host instead of `version` of the repository.
 *
 * @param deps What this group of commands needs
 * @param msg The received message
 */
const upgradeAdapterWithWebserver: HostCommand<UpgradeCommandsDeps> = async (deps, msg) => {
    const { objects, states, logger, messages } = deps;
    const { version, adapterName, useHttps, port, certPrivateName, certPublicName, url } = msg.message;

    const error = checkUpgradeTarget(adapterName, version) || (url === undefined ? null : await checkUpgradeFile(url));
    if (error) {
        logger.warn(`${deps.hostLogPrefix} Cannot upgrade the adapter: ${error}`);
        if (msg.callback) {
            messages.sendTo(msg.from, msg.command, { result: false, error }, msg.callback);
        }
        return;
    }

    const options = {
        logger,
        adapterName,
        version,
        url,
        useHttps,
        objects: objects,
        states: states,
        port,
        certPrivateName,
        certPublicName,
    } as AdapterUpgradeManagerOptions;
    const upgradeManager = deps.createUpgradeManager
        ? deps.createUpgradeManager(options)
        : new AdapterUpgradeManager(options);

    if (msg.callback) {
        messages.sendTo(msg.from, msg.command, { result: true }, msg.callback);
    }

    await upgradeManager.stopAdapter();
    await upgradeManager.startWebServer();
    await upgradeManager.performUpgrade();
};

/**
 * Upload the files of an adapter into the files' database
 *
 * @param deps What this group of commands needs
 * @param msg The received message
 */
const upload: HostCommand<UpgradeCommandsDeps> = async (deps, msg) => {
    const { logger, hostLogPrefix } = deps;

    if (!msg.message) {
        logger.error(`${hostLogPrefix} No adapter name is specified for upload command from  ${msg.from}`);
        return;
    }

    await deps.uploadAdapter({ adapter: msg.message, msg });
};

/**
 * Queue an adapter for a rebuild of its native modules
 *
 * @param deps What this group of commands needs
 * @param msg The received message
 */
const rebuildAdapter: HostCommand<UpgradeCommandsDeps> = (deps, msg) => {
    const { logger, hostLogPrefix, instances, messages } = deps;
    const { installQueue } = instances;

    if (!msg.message.id) {
        if (msg.callback && msg.from) {
            messages.sendTo(msg.from, msg.command, { error: 'Adapter to rebuild not provided.' }, msg.callback);
        }
        return;
    }

    if (installQueue.has(msg.message.id)) {
        logger.info(`${hostLogPrefix} ${msg.message.id} still in installQueue, rebuild will be done with install`);
        if (msg.callback && msg.from) {
            messages.sendTo(msg.from, msg.command, { result: 'pending' }, msg.callback);
        }
        return;
    }

    logger.info(
        `${hostLogPrefix} ${msg.message.id} will be rebuilt${
            msg.message.rebuildArgs ? ` (Args: ${JSON.stringify(msg.message.rebuildArgs)})` : ''
        }`,
    );
    const installObj: InstallQueueEntry = { id: msg.message.id, rebuild: true };
    if (msg.message.rebuildArgs) {
        installObj.rebuildArgs = msg.message.rebuildArgs;
    }

    installQueue.push(installObj);

    if (msg.callback && msg.from) {
        messages.sendTo(msg.from, msg.command, { result: 'ok' }, msg.callback);
    }
};

/**
 * Read the licenses from iobroker.net
 *
 * @param deps What this group of commands needs
 * @param msg The received message
 */
const updateLicenses: HostCommand<UpgradeCommandsDeps> = async (deps, msg) => {
    const { objects, logger, hostLogPrefix, messages } = deps;

    try {
        const licenses = await tools.updateLicenses(
            objects,
            msg.message && msg.message.login,
            msg.message && msg.message.password,
        );
        logger.info(
            `${hostLogPrefix} Received ${licenses.length} licenses: "${licenses.map(l => l.product).join(', ')}"`,
        );
        if (msg.callback && msg.from) {
            messages.sendTo(msg.from, msg.command, { result: licenses }, msg.callback);
        }
    } catch (e) {
        logger.error(`${hostLogPrefix} Cannot read licenses: ${e.message}`);

        msg.callback &&
            msg.from &&
            messages.sendTo(msg.from, msg.command, { result: [], error: e.message }, msg.callback);
    }
};

/**
 * Upgrade the given operating system packages
 *
 * @param deps What this group of commands needs
 * @param msg The received message
 */
const upgradeOsPackages: HostCommand<UpgradeCommandsDeps> = async (deps, msg) => {
    const { logger, hostLogPrefix, systemChecks, messages } = deps;
    const { packages, restart: restartRequired } = msg.message;

    try {
        await systemChecks.upgradeOsPackages(packages);
        msg.callback && messages.sendTo(msg.from, msg.command, { success: true }, msg.callback);
    } catch (e) {
        msg.callback && messages.sendTo(msg.from, msg.command, { error: e.message, success: false }, msg.callback);
        return;
    }

    try {
        await systemChecks.listUpdatableOsPackages();
    } catch (e) {
        logger.warn(`${hostLogPrefix} Could not check for new OS updates after upgrade: ${e.message}`);
    }

    try {
        await systemChecks.checkRebootRequired();
    } catch (e) {
        logger.warn(`${hostLogPrefix} Could not check whether the system has to be restarted: ${e.message}`);
    }

    if (restartRequired) {
        logger.info(`${hostLogPrefix} Restart js-controller because desired after package upgrade`);
        await wait(200);
        await deps.restartSelf();
    }
};

/**
 * Upgrade the operating system: all packages with updates, or with `full: true` the whole system. Answers when the
 * packet manager is done, with `success`, the upgraded `packages`, the last lines of its `output` and whether the
 * system has to be restarted now (`rebootRequired`, `rebootRequiredPackages`); or with `success: false` and `error`.
 *
 * @param deps What this group of commands needs
 * @param msg The received message
 */
const upgradeOs: HostCommand<UpgradeCommandsDeps> = async (deps, msg) => {
    const { systemChecks, messages } = deps;
    const full = msg.message?.full === true;

    let answer: Record<string, unknown>;
    try {
        answer = { success: true, ...(await systemChecks.upgradeOs({ full, requestedBy: msg.from })) };
    } catch (e) {
        answer = { success: false, error: e.message };
    }
    if (msg.callback) {
        messages.sendTo(msg.from, msg.command, answer, msg.callback);
    }
};

/**
 * Restart the system (Linux, not Docker). Answers first with `success: true`, or with `success: false` and `error`
 * if the user of ioBroker may not do that here, then restarts it.
 *
 * @param deps What this group of commands needs
 * @param msg The received message
 */
const rebootSystem: HostCommand<UpgradeCommandsDeps> = async (deps, msg) => {
    const { logger, hostLogPrefix, systemChecks, messages } = deps;

    try {
        await systemChecks.checkMayReboot();
    } catch (e) {
        if (msg.callback) {
            messages.sendTo(msg.from, msg.command, { success: false, error: e.message }, msg.callback);
        }
        return;
    }

    if (msg.callback) {
        messages.sendTo(msg.from, msg.command, { success: true }, msg.callback);
    }
    logger.warn(`${hostLogPrefix} Restarting the system on request of ${msg.from}`);
    // let the answer be sent
    await wait(1_000);
    systemChecks.rebootSystem();
};

/**
 * Update this Docker container to the newest image of its tag, through iob-docker-agent on the Docker host. With
 * `backup: true` a backup is made first. Answers at once with `success` and the `requestId`, or with `success: false`
 * and `error`; how far it is shows `system.host.<host>.dockerUpdateStatus`. The container restarts during the update.
 *
 * @param deps What this group of commands needs
 * @param msg The received message
 */
const updateDockerImage: HostCommand<UpgradeCommandsDeps> = async (deps, msg) => {
    const { dockerAgent, messages } = deps;
    let answer: Record<string, unknown>;
    try {
        if (!dockerAgent) {
            throw new Error('This host does not run in Docker');
        }
        const requestId = await dockerAgent.requestUpdate({
            backup: msg.message?.backup === true,
            requestedBy: msg.from,
        });
        answer = { success: true, requestId };
    } catch (e) {
        answer = { success: false, error: e.message };
    }
    if (msg.callback) {
        messages.sendTo(msg.from, msg.command, answer, msg.callback);
    }
};

/**
 * Ask iob-docker-agent to look for a newer image of this container now. Answers with `success` and the `requestId`;
 * the result comes in `system.host.<host>.dockerAgent`
 *
 * @param deps What this group of commands needs
 * @param msg The received message
 */
const checkDockerImage: HostCommand<UpgradeCommandsDeps> = async (deps, msg) => {
    const { dockerAgent, messages } = deps;
    let answer: Record<string, unknown>;
    try {
        if (!dockerAgent) {
            throw new Error('This host does not run in Docker');
        }
        answer = { success: true, requestId: await dockerAgent.requestCheck(msg.from) };
    } catch (e) {
        answer = { success: false, error: e.message };
    }
    if (msg.callback) {
        messages.sendTo(msg.from, msg.command, answer, msg.callback);
    }
};

/**
 * Restart the js-controller
 *
 * @param deps What this group of commands needs
 * @param msg The received message
 */
const restartController: HostCommand<UpgradeCommandsDeps> = async (deps, msg) => {
    const { messages } = deps;

    if (msg.callback) {
        messages.sendTo(msg.from, msg.command, '', msg.callback);
    }
    // let the answer be sent
    await wait(200);
    await deps.restartSelf();
};

/**
 * Forward a message to Sentry if the Sentry plugin is active
 *
 * @param deps What this group of commands needs
 * @param msg The received message
 */
const sendToSentry: HostCommand<UpgradeCommandsDeps> = (deps, msg) => {
    const { logger, hostLogPrefix, pluginHandler } = deps;

    const message: string = msg.message.message;
    const level: string = msg.message.level;
    const extraInfo: Record<string, unknown> = msg.message.extraInfo;

    const sentryObj = (
        pluginHandler.getPluginInstance('sentry') as InstanceType<typeof SentryPlugin.default> | null
    )?.getSentryObject();

    if (!sentryObj) {
        logger.debug(`${hostLogPrefix} Do not send message "${message}" to Sentry, because it is disabled`);
        return;
    }

    sentryObj.withScope((scope: any) => {
        scope.setLevel(level);
        for (const [attr, val] of Object.entries(extraInfo)) {
            scope.setExtra(attr, val);
        }

        sentryObj.captureMessage(message, 'info');
    });
};

/**
 * Create the host commands for upgrades, rebuilds and restarts
 *
 * @param deps Everything these commands need
 */
export function createUpgradeCommands(deps: UpgradeCommandsDeps): Record<string, HostCommandHandler> {
    return {
        upgradeController: msg => upgradeController(deps, msg),
        upgradeAdapterWithWebserver: msg => upgradeAdapterWithWebserver(deps, msg),
        upload: msg => upload(deps, msg),
        rebuildAdapter: msg => rebuildAdapter(deps, msg),
        updateLicenses: msg => updateLicenses(deps, msg),
        upgradeOsPackages: msg => upgradeOsPackages(deps, msg),
        upgradeOs: msg => upgradeOs(deps, msg),
        rebootSystem: msg => rebootSystem(deps, msg),
        updateDockerImage: msg => updateDockerImage(deps, msg),
        checkDockerImage: msg => checkDockerImage(deps, msg),
        restartController: msg => restartController(deps, msg),
        sendToSentry: msg => sendToSentry(deps, msg),
    };
}
