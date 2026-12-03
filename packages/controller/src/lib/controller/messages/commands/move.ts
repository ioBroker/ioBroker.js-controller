import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import fs from 'fs-extra';
import { checkAdapterCompatibility } from '@iobroker/js-controller-cli';
import { tools } from '@iobroker/js-controller-common';
import { SYSTEM_ADAPTER_PREFIX } from '@iobroker/js-controller-common-db/constants';
import { getUsedResourcesMode, isRegisteredResource, isValidUsedResourceType } from '@/lib/usedResources.js';
import { checkVersions } from '@/lib/controller/dependencyChecker.js';
import type { Client as ObjectsClient } from '@iobroker/db-objects-redis';
import type { Client as StatesClient } from '@iobroker/db-states-redis';
import type { ControllerLogger } from '@/lib/controller/types.js';
import type { AuditLogManager } from '@/lib/controller/host/auditLogManager.js';
import type { UsedResourcesManager } from '@/lib/controller/instances/usedResourcesManager.js';
import type { MessageBus } from '@/lib/controller/messages/messageBus.js';
import type { HostCommand, HostCommandHandler } from '@/lib/controller/messages/hostMessageHandler.js';

/** How long the host an instance leaves is asked whether it keeps local files of it */
const DATA_DIR_TIMEOUT_MS = 5_000;

/** Everything the host command that moves an instance to this host needs */
export interface MoveCommandsDeps {
    /** The connected objects database client */
    objects: ObjectsClient;
    /** The connected states database client */
    states: StatesClient;
    /** Sends the answers back to the requester, and asks the host the instance leaves */
    messages: Pick<MessageBus, 'sendTo' | 'sendToAndWait'>;
    /** Keeps the registry of the resources used by the instances of this host */
    usedResources: Pick<UsedResourcesManager, 'registry' | 'getConfiguredTcpPort'>;
    /** The audit log of this host */
    auditLog?: Pick<AuditLogManager, 'record'>;
    /** The version of the js-controller of this host */
    controllerVersion: string;
    /** The directory an adapter is installed in on this host, or null - injectable for tests */
    getAdapterDir?: (adapter: string) => string | null;
    /** The logger of this controller */
    logger: ControllerLogger;
    /** Prefix of all log messages of this controller */
    hostLogPrefix: string;
    /** Prefix of all objects and states of this host */
    hostObjectPrefix: string;
    /** Name of this host */
    hostname: string;
}

/** Refuses a move, with what the caller needs to show why */
class MoveRefused extends Error {
    /**
     * @param message why
     * @param details more for the answer, e.g. `conflicts`
     */
    constructor(
        message: string,
        readonly details: Record<string, unknown> = {},
    ) {
        super(message);
    }
}

/**
 * Who the move is written as: the instance which sent it (or a part of it, as for `cmdExec`), the CLI as it names
 * itself, otherwise this host
 *
 * @param msg the received message
 * @param hostObjectPrefix the prefix of this host
 */
function getAuthor(msg: ioBroker.SendableMessage, hostObjectPrefix: string): { from: string; user?: string } {
    const message = msg.message as { from?: unknown; user?: unknown };
    const user =
        typeof message.user === 'string' && /^system\.user\.\S+$/.test(message.user) ? message.user : undefined;

    const env = tools.getCliAuthorEnv(msg.from, message);
    if (env[tools.CLI_FROM_ENV]) {
        return { from: env[tools.CLI_FROM_ENV], user };
    }
    // the CLI answers to a message box of its own, `system.host.<host>_cli_<ts>`, and names what it writes as
    if (
        msg.from?.startsWith('system.host.') &&
        typeof message.from === 'string' &&
        /^system\.(host\.[^.\s]+\.cli|adapter\.[^.\s]+\.\d+(\.\S+)?)$/.test(message.from)
    ) {
        return { from: message.from, user };
    }
    return { from: hostObjectPrefix };
}

/**
 * Read a JSON file of an installed adapter, null if it is not there
 *
 * @param file the path of the file
 */
async function readJson<T>(file: string): Promise<T | null> {
    try {
        return await fs.readJSON(file);
    } catch {
        return null;
    }
}

/**
 * Refuse the move if the adapter cannot run on this host at all: operating system, Node.js and the dependencies,
 * checked like the installation and the start do. Not something `force` can override, the start would refuse.
 *
 * @param deps What this group of commands needs
 * @param obj the instance object
 * @param installed the io-package.json and package.json of the adapter installed here, null if it is not installed
 */
async function assertCanRunHere(
    deps: MoveCommandsDeps,
    obj: ioBroker.InstanceObject,
    installed: { ioPackage: ioBroker.AdapterObject; packageJson: { engines?: { node?: string } } | null } | null,
): Promise<void> {
    // without the installed files only `common.os` of the instance is known, the installation on the start checks
    // the Node.js version
    const problem = checkAdapterCompatibility(
        installed ?? { ioPackage: { common: { os: obj.common.os } }, packageJson: null },
    );
    if (problem) {
        throw new MoveRefused(problem.message);
    }

    if (obj.common.dependencies || obj.common.globalDependencies) {
        try {
            await checkVersions({
                objects: deps.objects,
                id: obj._id,
                deps: obj.common.dependencies,
                globalDeps: obj.common.globalDependencies,
                hostname: deps.hostname,
                controllerVersion: deps.controllerVersion,
                logger: deps.logger,
                logPrefix: deps.hostLogPrefix,
            });
        } catch (e) {
            throw new MoveRefused(e.message);
        }
    }
}

/**
 * The used resources the instance would bring along: derived from its configuration if the controller manages
 * them, otherwise what it registered on the host it leaves
 *
 * @param deps What this group of commands needs
 * @param obj the instance object
 * @param namespace the namespace of the instance, e.g. "mqtt.0"
 */
async function getResourcesOfInstance(
    deps: MoveCommandsDeps,
    obj: ioBroker.InstanceObject,
    namespace: string,
): Promise<{ type: ioBroker.UsedResourceType; data: ioBroker.UsedResourceData }[]> {
    const mode = getUsedResourcesMode(obj);
    if (mode === 'none') {
        return [];
    }
    if (mode === 'controller') {
        const data = deps.usedResources.getConfiguredTcpPort(obj);
        return data ? [{ type: 'tcpPort', data }] : [];
    }

    const prefix = `system.host.${obj.common.host}.usedResources.`;
    const keys = (await deps.states.getKeys(`${prefix}*`)) || [];
    const values = keys.length ? (await deps.states.getStates(keys)) || [] : [];
    const resources: { type: ioBroker.UsedResourceType; data: ioBroker.UsedResourceData }[] = [];
    for (let i = 0; i < keys.length; i++) {
        const type = keys[i].substring(prefix.length);
        const val = values[i]?.val;
        if (!isValidUsedResourceType(type) || typeof val !== 'string') {
            continue;
        }
        let list: unknown;
        try {
            list = JSON.parse(val);
        } catch {
            continue;
        }
        if (!Array.isArray(list)) {
            continue;
        }
        for (const entry of list) {
            if (isRegisteredResource(entry) && entry.type === type && entry.instance === namespace) {
                resources.push({ type, data: entry.data });
            }
        }
    }
    return resources;
}

/**
 * Whether the host the instance leaves keeps files of it in `iobroker-data/<namespace>`, which do not move along.
 * Only a running host can be asked, so for one that is down this is not known.
 *
 * @param deps What this group of commands needs
 * @param oldHost the host the instance leaves
 * @param namespace the namespace of the instance, e.g. "mqtt.0"
 * @returns a warning for the caller, or null
 */
async function checkDataDirOfOldHost(
    deps: MoveCommandsDeps,
    oldHost: string,
    namespace: string,
): Promise<string | null> {
    const dir = `iobroker-data/${namespace}`;
    const alive = await deps.states.getState(`system.host.${oldHost}.alive`);
    if (!alive?.val) {
        return `"${oldHost}" is not running, so it is unknown whether it keeps local files of "${namespace}" in ${dir}. They are not moved.`;
    }

    const answer = await Promise.race([
        deps.messages.sendToAndWait(`system.host.${oldHost}`, 'readDiskDir', {
            root: '%INSTANCE_DATA_DIR%',
            instance: namespace,
        }),
        wait(DATA_DIR_TIMEOUT_MS, null, { ref: false }),
    ]);
    if (!answer) {
        return `"${oldHost}" did not answer whether it keeps local files of "${namespace}" in ${dir}. They are not moved.`;
    }
    // a directory which does not exist is an error, which means there is nothing to lose
    if (Array.isArray(answer.entries) && answer.entries.length) {
        return `"${oldHost}" keeps local files of "${namespace}" in ${dir}. They are not moved, copy them if the instance needs them.`;
    }
    return null;
}

/**
 * Move an instance to this host, after checking that it can run here. Sent to the host the instance moves to.
 *
 * The message is `{ instance: 'mqtt.0', force?: boolean }`, the answer
 * `{ result: 'ok', fromHost, overridden?, warnings? }` or `{ error, conflicts?, installedVersion? }`. `force` moves
 * despite another installed version of the adapter or a used resource held by an instance of this host, and names
 * what it overrode in `overridden`.
 *
 * @param deps What this group of commands needs
 * @param msg The received message
 */
const moveInstance: HostCommand<MoveCommandsDeps> = async (deps, msg) => {
    const { objects, messages, usedResources, logger, hostLogPrefix, hostname } = deps;

    const answer = (payload: Record<string, unknown>): void => {
        if (msg.callback && msg.from) {
            messages.sendTo(msg.from, msg.command, payload, msg.callback);
        }
    };

    try {
        const message = msg.message;
        const namespace: unknown = message?.instance;
        if (typeof namespace !== 'string' || !/^[a-z0-9_-]+\.\d+$/i.test(namespace)) {
            throw new MoveRefused(`invalid instance ${JSON.stringify(namespace)}, expected e.g. "mqtt.0"`);
        }
        const force = message.force === true;
        const id = `${SYSTEM_ADAPTER_PREFIX}${namespace}` as ioBroker.ObjectIDs.Instance;
        const adapter = namespace.substring(0, namespace.lastIndexOf('.'));

        const obj = await objects.getObject(id);
        if (obj?.type !== 'instance' || !obj.common) {
            throw new MoveRefused(`instance "${namespace}" does not exist`);
        }
        const oldHost = obj.common.host;
        if (oldHost === hostname) {
            throw new MoveRefused(`instance "${namespace}" is already on host "${hostname}"`);
        }

        const adapterDir = (deps.getAdapterDir ?? tools.getAdapterDir)(adapter);
        const ioPackage = adapterDir
            ? await readJson<ioBroker.AdapterObject>(path.join(adapterDir, 'io-package.json'))
            : null;
        const installed = ioPackage
            ? {
                  ioPackage,
                  packageJson: await readJson<{ engines?: { node?: string } }>(path.join(adapterDir!, 'package.json')),
              }
            : null;

        await assertCanRunHere(deps, obj, installed);

        const overridden: string[] = [];

        // the start uploads the installed version, which would change the instance on every host
        const installedVersion = installed?.ioPackage.common?.version;
        if (installedVersion && installedVersion !== obj.common.version) {
            const problem = `"${adapter}" is installed on "${hostname}" in version ${installedVersion}, the instance has ${obj.common.version}`;
            if (!force) {
                throw new MoveRefused(
                    `${problem}. Run "iobroker upgrade ${adapter}@${obj.common.version}" on "${hostname}" first, or move with --force`,
                    { installedVersion },
                );
            }
            overridden.push(problem);
        }

        const conflicts: ioBroker.RegisteredResource[] = [];
        for (const { type, data } of await getResourcesOfInstance(deps, obj, namespace)) {
            conflicts.push(...usedResources.registry.findConflicts(type, data, namespace));
        }
        if (conflicts.length) {
            const problem = `${conflicts
                .map(entry => `"${entry.instance}" holds ${entry.type} ${JSON.stringify(entry.data)}`)
                .join(', ')} on "${hostname}"`;
            if (!force) {
                throw new MoveRefused(`${problem}, which "${namespace}" uses. Move with --force to move anyway`, {
                    conflicts,
                });
            }
            overridden.push(problem);
        }

        const warnings: string[] = [];
        if (oldHost) {
            const warning = await checkDataDirOfOldHost(deps, oldHost, namespace);
            if (warning) {
                warnings.push(warning);
            }
        }

        obj.common.host = hostname;
        Object.assign(obj, getAuthor(msg, deps.hostObjectPrefix), { ts: Date.now() });
        await objects.setObject(id, obj);

        deps.auditLog?.record(
            {
                event: 'instanceMoved',
                adapter,
                instance: namespace,
                version: obj.common.version,
                fromHost: oldHost,
                toHost: hostname,
                ...(overridden.length ? { overridden } : {}),
            },
            obj,
        );

        logger.info(
            `${hostLogPrefix} Moved instance "${namespace}" from "${oldHost}" to this host${overridden.length ? `, overriding: ${overridden.join('; ')}` : ''}`,
        );
        for (const warning of warnings) {
            logger.warn(`${hostLogPrefix} ${warning}`);
        }

        answer({
            result: 'ok',
            fromHost: oldHost,
            ...(overridden.length ? { overridden } : {}),
            ...(warnings.length ? { warnings } : {}),
        });
    } catch (e) {
        logger.warn(`${hostLogPrefix} Cannot move instance: ${e.message}`);
        answer({ error: e.message, ...(e instanceof MoveRefused ? e.details : {}) });
    }
};

/**
 * Create the host command which moves an instance to this host
 *
 * @param deps Everything this command needs
 */
export function createMoveCommands(deps: MoveCommandsDeps): Record<string, HostCommandHandler> {
    return {
        moveInstance: msg => moveInstance(deps, msg),
    };
}
