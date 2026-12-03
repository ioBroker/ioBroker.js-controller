import { tools } from '@iobroker/js-controller-common';
import { SYSTEM_CONFIG_ID, SYSTEM_REPOSITORIES_ID } from '@iobroker/js-controller-common-db/constants';
import {
    migrateRepositoryContents,
    readRepositoryContent,
    removeInactiveRepositoryContents,
    writeRepositoryContent,
} from '@iobroker/js-controller-common-db/repositories';
import type { Client as ObjectsClient } from '@iobroker/db-objects-redis';
import type { ControllerLogger, RepoRequester } from '@/lib/controller/types.js';
import type { DiagInfoCollector } from '@/lib/controller/host/diagInfoCollector.js';
import type { MessageBus } from '@/lib/controller/messages/messageBus.js';
import type { SystemChecks } from '@/lib/controller/host/systemChecks.js';
import type { HostCommand, HostCommandHandler } from '@/lib/controller/messages/hostMessageHandler.js';

/** Everything the host commands for the adapter repositories need */
export interface RepositoryCommandsDeps {
    /** The connected objects database client */
    objects: ObjectsClient;
    /** Sends the answers back to the requester */
    messages: MessageBus;
    /** Collects the diagnostics information */
    diag: DiagInfoCollector;
    /** Checks the system for available updates and problems */
    systemChecks: SystemChecks;
    /** The logger of this controller */
    logger: ControllerLogger;
    /** Prefix of all log messages of this controller */
    hostLogPrefix: string;
    /** All instances which have requested a repository update, answered together once it is done */
    requestedRepoUpdates: RepoRequester[];
}

/** Do not send the diagnostics more often than this, e.g. if multiple admin instances request the repository */
const DIAG_SEND_INTERVAL = 30_000;

/**
 * Reduces a repository to the version and the icon of every entry
 *
 * The whole repository is several megabytes, of which a GUI that only shows which adapter exists in
 * which version uses two fields. Sending all of it through the message box made the start of the
 * admin GUI wait seconds for an answer it hardly used.
 *
 * @param repo the merged repository
 */
function toCompactRepository(repo: Record<string, any>): Record<string, { version: string; icon?: string }> {
    const result: Record<string, { version: string; icon?: string }> = {};

    for (const name of Object.keys(repo)) {
        result[name] = { version: repo[name]?.version, icon: repo[name]?.extIcon };
    }

    return result;
}

/**
 * Update the configured repositories and answer with the merged repository content
 *
 * Because updating a repository can take a while, all requesters are collected and answered at once.
 * `getRepositoryCompact` is answered from the same update, with only the version and the icon per adapter.
 *
 * @param deps What this group of commands needs
 * @param msg The received message
 */
const getRepository: HostCommand<RepositoryCommandsDeps> = async (deps, msg) => {
    const { objects, logger, hostLogPrefix, diag, systemChecks, messages } = deps;

    if (!msg.callback || !msg.from) {
        logger.error(
            `${hostLogPrefix} Invalid request ${msg.command}. "callback"(${!!msg.callback}) or "from"(${!!msg.from}) is null`,
        );
        return;
    }

    deps.requestedRepoUpdates.push({ from: msg.from, callback: msg.callback, command: msg.command });
    if (deps.requestedRepoUpdates.length > 1) {
        // someone has requested repo previous to us
        logger.debug(`${hostLogPrefix} Repository update already running, registered instance "${msg.from}"`);
        return;
    }

    let systemConfig: ioBroker.SystemConfigObject | null | undefined;
    try {
        systemConfig = await objects.getObject(SYSTEM_CONFIG_ID);
    } catch {
        // ignore
    }

    const globalRepo = {};

    const systemRepos = await objects.getObjectAsync(SYSTEM_REPOSITORIES_ID);
    let changed = false;
    // only a new content is a reason for the auto upgrade, not the same one downloaded again
    let contentChanged = false;

    // Check if repositories exist
    if (systemRepos?.native?.repositories) {
        let forcedUpdate = false;
        if (tools.isObject(msg.message)) {
            forcedUpdate = msg.message.update;
            msg.message = msg.message.repo;
        }

        let active = msg.message ?? systemConfig?.common?.activeRepo ?? [];
        if (!Array.isArray(active)) {
            active = [active];
        }

        // nothing reads the catalogue of a repository that is not active (#3427)
        const released = await removeInactiveRepositoryContents(
            objects,
            systemRepos,
            systemConfig?.common?.activeRepo,
            active,
        );

        // An object of js-controller 7, e.g. from a restored backup, has the content in the object itself
        const migrated = await migrateRepositoryContents(objects, systemRepos);

        for (const repoName of active) {
            const repo = systemRepos.native.repositories[repoName];
            if (!repo) {
                logger.warn(`${hostLogPrefix} Requested repository "${repoName}" does not exist in config.`);
                continue;
            }

            if (typeof repo === 'string') {
                systemRepos.native.repositories[repoName] = {
                    link: repo,
                    json: null,
                };
                changed = true;
            }

            const currentRepo = systemRepos.native.repositories[repoName];
            let content: ioBroker.RepositoryJson | null = null;
            try {
                content = await readRepositoryContent(objects, currentRepo);
            } catch (e) {
                // e.g. a damaged file: it is downloaded again
                logger.warn(`${hostLogPrefix} Cannot read the content of repository "${repoName}": ${e.message}`);
            }

            // If repo is not yet loaded
            if (!content || forcedUpdate) {
                logger.info(`${hostLogPrefix} Updating repository "${repoName}" under "${currentRepo.link}"`);
                try {
                    if (
                        !content ||
                        !currentRepo.time ||
                        !currentRepo.hash ||
                        Date.now() - new Date(currentRepo.time).getTime() >= 30_000
                    ) {
                        // Downloaded only if its hash changed, also when the update was forced
                        const result = await tools.getRepositoryFileAsync(currentRepo.link, currentRepo.hash, !content);

                        if (result.json) {
                            changed = true;
                            contentChanged ||= result.changed;
                            content = result.json;
                            await writeRepositoryContent(objects, repoName, currentRepo, content);
                            currentRepo.hash = result.hash || '';
                            currentRepo.time = new Date().toISOString();
                        }
                        if (currentRepo.repoInfo) {
                            // the repository was checked now, also if it did not change
                            currentRepo.repoInfo.repoReadTime = new Date().toISOString();
                        }
                    }

                    // Make sure, that time is stored too to prevent the frequent access to repo server
                    if (!currentRepo.time) {
                        currentRepo.time = new Date().toISOString();
                        changed = true;
                    }
                } catch (e) {
                    logger.error(
                        `${hostLogPrefix} Error by updating repository "${repoName}" under "${currentRepo.link}": ${e.message}`,
                    );
                }
            }

            if (content) {
                Object.assign(globalRepo, content);
            }
        }

        // A forced update writes the object also without a change: it carries `repoReadTime`, and admin waits for it
        if (changed || released || migrated || forcedUpdate) {
            try {
                // update timestamp so adapters like admin know when it was written the last time
                systemRepos.ts = Date.now();
                await objects.setObject(SYSTEM_REPOSITORIES_ID, systemRepos);
            } catch (e) {
                logger.warn(`${hostLogPrefix} Repository object could not be updated: ${e.message}`);
            }
        }
    }

    for (const requester of deps.requestedRepoUpdates) {
        messages.sendTo(
            requester.from,
            requester.command,
            requester.command === 'getRepositoryCompact' ? toCompactRepository(globalRepo) : globalRepo,
            requester.callback,
        );
    }

    deps.requestedRepoUpdates.length = 0;

    // Everything below only has the repository as its trigger, so it runs once the
    // requesters have their answer. Collecting the diagnostics alone took seconds on a
    // big installation, and the GUI of admin was waiting for all of it

    // Collect statistics (only if license has been confirmed - user agreed)
    if (
        systemConfig?.common?.diag &&
        systemConfig.common.licenseConfirmed &&
        // prevent sending of diagnostics by multiple admin instances
        diag.tryStartDiagSend(DIAG_SEND_INTERVAL)
    ) {
        try {
            const obj = await diag.collectDiagInfo(systemConfig.common.diag);
            // if the user selected 'none', we will have null here and do not want to send it
            if (obj) {
                // Ignore the response here and do not wait for a result to decrease the repo fetching as it used in admin GUI
                tools
                    .sendDiagInfo(obj)
                    .catch(e => logger.error(`${hostLogPrefix} Cannot send diag info: ${e.message}`));
            }
        } catch (e) {
            logger.error(`${hostLogPrefix} cannot collect diagnostics: ${e.message}`);
        }
    }

    try {
        await systemChecks.checkAvailableDockerUpdate();
    } catch (e) {
        logger.warn(`${hostLogPrefix} Could not check for new Docker image: ${e.message}`);
    }

    try {
        await systemChecks.listUpdatableOsPackages();
    } catch (e) {
        logger.warn(`${hostLogPrefix} Could not check for new OS updates: ${e.message}`);
    }

    await systemChecks.checkRebootRequired();
    await systemChecks.disableBlocklistedInstances();

    if (contentChanged) {
        await systemChecks.autoUpgradeAdapters();
    }
};

/**
 * Create the host commands for the adapter repositories
 *
 * @param deps Everything these commands need
 */
export function createRepositoryCommands(deps: RepositoryCommandsDeps): Record<string, HostCommandHandler> {
    return {
        getRepository: msg => getRepository(deps, msg),
        getRepositoryCompact: msg => getRepository(deps, msg),
    };
}
