import { adapterFiles, tools } from '@iobroker/js-controller-common';
import type { Client as ObjectsClient } from '@iobroker/db-objects-redis';
import type { ControllerLogger } from '@/lib/controller/types.js';
import type { MessageBus } from '@/lib/controller/messages/messageBus.js';
import type { HostCommand, HostCommandHandler } from '@/lib/controller/messages/hostMessageHandler.js';
import type { CollectorJob, StateUsagesCollector } from '@/lib/controller/host/stateUsagesCollector.js';

/** Everything the host command `getStateUsages` needs */
export interface StateUsagesCommandsDeps {
    /** Reads the object of the instance */
    objects: Pick<ObjectsClient, 'getObject'>;
    /** Sends the answers back to the requester */
    messages: Pick<MessageBus, 'sendTo'>;
    /** Runs the collector files */
    collector: Pick<StateUsagesCollector, 'collect'>;
    /**
     * The real path of the collector file and the package directory of the adapter, both on this host
     *
     * @param adapter name of the adapter, e.g. `vis`
     * @param filePath `common.stateUsagesCollector`, relative to the package directory
     */
    resolveCollector?: (adapter: string, filePath: string) => Promise<Omit<CollectorJob, 'request'>>;
    /** The logger of this controller */
    logger: ControllerLogger;
    /** Prefix of all log messages of this controller */
    hostLogPrefix: string;
    /** Name of this host */
    hostname: string;
}

/** ID of an instance, e.g. `vis.0` or `vis-2.1` */
const INSTANCE_ID = /^([a-z0-9][a-z0-9_-]*)\.(\d+)$/i;

/**
 * The collector of an adapter installed on this host, with the checks of `readAdapterFile`: nothing outside of its
 * package, no hidden file and nothing below `node_modules`
 *
 * @param adapter name of the adapter, e.g. `vis`
 * @param filePath `common.stateUsagesCollector`, relative to the package directory
 */
async function resolveInstalledCollector(adapter: string, filePath: string): Promise<Omit<CollectorJob, 'request'>> {
    const adapterDir = adapterFiles.getInstalledAdapterDir(adapter);
    return { file: await adapterFiles.resolveFile(adapterDir, filePath), adapterDir };
}

/**
 * Check the payload of `getStateUsages` and keep only the known parts
 *
 * @param message the received payload
 * @throws {Error} if it is invalid
 */
export function checkStateUsagesRequest(message: unknown): ioBroker.StateUsagesInstanceRequest {
    if (!message || typeof message !== 'object' || Array.isArray(message)) {
        throw new Error('invalid message, expected { instance, ids?, lang? }');
    }
    const { instance, ids, lang } = message as Record<string, unknown>;
    if (typeof instance !== 'string' || !INSTANCE_ID.test(instance)) {
        throw new Error(`invalid instance ${JSON.stringify(instance)}`);
    }
    const request: ioBroker.StateUsagesInstanceRequest = { instance };
    if (ids !== undefined && ids !== null) {
        if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string')) {
            throw new Error('ids must be a list of IDs');
        }
        request.ids = ids;
    }
    if (lang !== undefined && lang !== null) {
        if (typeof lang !== 'string') {
            throw new Error('lang must be a language like "en"');
        }
        request.lang = lang as ioBroker.Languages;
    }
    return request;
}

/**
 * Where an instance of this host uses states and objects, told by the `common.stateUsagesCollector` of its adapter
 *
 * The message is `{ instance, ids?, lang? }` ({@link ioBroker.StateUsagesInstanceRequest}), the answer
 * `{ version: 1, usages, error? }` ({@link ioBroker.StateUsagesAnswer}), the same as of the message `getStateUsages` to
 * a running instance - also on every error, then without usages. The collector runs whether the instance runs or not;
 * a running instance knows more (e.g. the IDs a script builds at runtime), so ask it first.
 *
 * @param deps What this command needs
 * @param msg The received message
 */
const getStateUsages: HostCommand<StateUsagesCommandsDeps> = async (deps, msg) => {
    const { objects, messages, collector, logger, hostLogPrefix, hostname } = deps;
    if (!msg.callback || !msg.from) {
        logger.warn(`${hostLogPrefix} Invalid request ${msg.command}. "callback" or "from" is null`);
        return;
    }

    let answer: ioBroker.StateUsagesAnswer;
    try {
        const request = checkStateUsagesRequest(msg.message);
        const obj = (await objects.getObject(`system.adapter.${request.instance}`)) as
            ioBroker.AnyObject | null | undefined;
        if (obj?.type !== 'instance') {
            throw new Error(`instance ${request.instance} does not exist`);
        }
        if (!tools.isInstanceAssignedToHost(obj, hostname)) {
            throw new Error(`instance ${request.instance} is not on this host, but on "${obj.common.host}"`);
        }
        const filePath = obj.common.stateUsagesCollector;
        const adapter = request.instance.replace(INSTANCE_ID, '$1');
        if (typeof filePath !== 'string' || !filePath) {
            throw new Error(`adapter ${adapter} has no stateUsagesCollector`);
        }
        const resolve = deps.resolveCollector ?? resolveInstalledCollector;
        answer = await collector.collect({ ...(await resolve(adapter, filePath)), request });
    } catch (e) {
        answer = { version: 1, usages: [], error: e.message };
        logger.debug(`${hostLogPrefix} ${msg.command} failed: ${e.message}`);
    }
    messages.sendTo(msg.from, msg.command, answer, msg.callback);
};

/**
 * Create the host command `getStateUsages`, which runs the `common.stateUsagesCollector` of an instance on this host
 *
 * @param deps Everything this command needs
 */
export function createStateUsagesCommands(deps: StateUsagesCommandsDeps): Record<string, HostCommandHandler> {
    return {
        getStateUsages: msg => getStateUsages(deps, msg),
    };
}
