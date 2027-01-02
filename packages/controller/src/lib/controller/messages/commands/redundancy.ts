import { setTimeout as wait } from 'node:timers/promises';
import {
    checkPairAddresses,
    endPair,
    getPairSetupInfo,
    setupPair,
    type PairArguments,
    type PairSetupInfo,
} from '@iobroker/js-controller-cli';
import { SYSTEM_ADAPTER_PREFIX } from '@iobroker/js-controller-common-db/constants';
import type { Client as ObjectsClient } from '@iobroker/db-objects-redis';
import { listSerialPorts, type SerialPort } from '@/lib/redundancy/deviceCheck.js';
import type { MessageBus } from '@/lib/controller/messages/messageBus.js';
import type { HostCommand, HostCommandHandler } from '@/lib/controller/messages/hostMessageHandler.js';
import type { RestartTarget } from '@/lib/redundancy/pairRestart.js';
import type { PairStatusReporter } from '@/lib/redundancy/pairStatusReporter.js';
import type { RedundancyManager } from '@/lib/redundancy/redundancyManager.js';

/** A pair does not have more than these addresses */
const MAX_ADDRESSES = 10;

/** Everything the host commands for a redundant pair need */
export interface RedundancyCommandsDeps {
    /** The pair this host belongs to, missing if it works alone */
    pairStatus?: Pick<PairStatusReporter, 'move' | 'getDetails' | 'restart'>;
    /** The connection with the other host, missing if this one works alone */
    pair?: Pick<RedundancyManager, 'syncPackages' | 'end' | 'isMaster'>;
    /** Restart this controller */
    restartSelf: () => Promise<void> | void;
    /** Sends the answers back to the requester */
    messages: Pick<MessageBus, 'sendTo'>;
    /** The connected Objects DB */
    objects: Pick<ObjectsClient, 'getObjectViewAsync'>;
    /** Name of this host */
    hostname: string;
}

/**
 * Give the role of the master to the other host of the redundant pair
 *
 * @param deps Everything this command needs
 * @param deps.pairStatus
 * @param deps.messages
 * @param msg The received message
 */
const redundancyMove: HostCommand<RedundancyCommandsDeps> = async ({ pairStatus, messages }, msg) => {
    const answer = (message: { result: 'ok' } | { error: string }): void => {
        if (msg.callback && msg.from) {
            messages.sendTo(msg.from, msg.command, message, msg.callback);
        }
    };
    if (!pairStatus) {
        answer({ error: 'This host does not belong to a redundant pair' });
        return;
    }
    try {
        // it only returns after the role was given away, and then nobody would get the answer
        await pairStatus.move(() => answer({ result: 'ok' }));
    } catch (e) {
        answer({ error: e.message });
    }
};

/**
 * Answer a command
 *
 * @param deps Everything the command needs
 * @param msg The received message
 * @param getAnswer gets the answer
 */
async function answerWith(
    deps: RedundancyCommandsDeps,
    msg: ioBroker.SendableMessage,
    getAnswer: () => Promise<object> | undefined,
): Promise<void> {
    const answer = await Promise.resolve()
        .then(getAnswer)
        .catch((e: Error) => ({ error: e.message }));
    if (msg.callback && msg.from) {
        const none = { error: 'This host does not belong to a redundant pair' };
        deps.messages.sendTo(msg.from, msg.command, answer ?? none, msg.callback);
    }
}

/** Answer of `redundancyEnd` */
export interface RedundancyEndAnswer {
    /** Whether the other host knows it. Otherwise it is told as soon as it is on again */
    isPartnerInformed: boolean;
}

/** Answer of `redundancySetupInfo` */
export interface RedundancySetupInfo extends PairSetupInfo {
    /** The serial ports of this host. One of them can be used for a serial line */
    serialPorts: SerialPort[];
}

/** Content of the message `redundancySetup`: what the user says about the pair */
export interface RedundancySetupMessage extends PairArguments {
    /** Name of the other host if this one joins */
    hostname?: string;
}

/** The names of all settings in a {@link RedundancySetupMessage}. Everything else in the message is ignored */
const SETUP_ARGUMENTS = [
    'shared',
    'address',
    'partner',
    'router',
    'direct',
    'directPartner',
    'serial',
    'key',
    'hostname',
] as const;

/**
 * Get the instances of this host
 *
 * @param deps Everything the command needs
 * @param deps.objects
 * @param deps.hostname
 */
async function getOwnInstances({ objects, hostname }: RedundancyCommandsDeps): Promise<ioBroker.InstanceObject[]> {
    const { rows } = await objects.getObjectViewAsync('system', 'instance', {
        startkey: SYSTEM_ADAPTER_PREFIX,
        endkey: `${SYSTEM_ADAPTER_PREFIX}\u9999`,
    });
    return rows.map(({ value }) => value).filter(instance => instance?.common?.host === hostname);
}

/**
 * Get what the user says about a pair. An empty field in a dialog means that it is not set
 *
 * @param message content of the message
 */
function readSetupMessage(message: unknown): RedundancySetupMessage {
    const source = (message ?? {}) as Record<string, unknown>;
    const texts = SETUP_ARGUMENTS.map(name => [name, source[name]]).filter(
        ([, value]) => typeof value === 'string' && value,
    );
    return { ...Object.fromEntries(texts), join: source.join === true };
}

/**
 * Create the host commands for a redundant pair
 *
 * @param deps Everything these commands need
 */
export function createRedundancyCommands(deps: RedundancyCommandsDeps): Record<string, HostCommandHandler> {
    return {
        redundancyMove: msg => redundancyMove(deps, msg),
        redundancyDetails: msg => answerWith(deps, msg, () => deps.pairStatus?.getDetails()),
        // the slave first, and the master as soon as the slave has everything again. `redundancy.restart` says how far it is
        redundancyRestart: msg =>
            answerWith(deps, msg, () => {
                const { hosts = 'both' } = (msg.message ?? {}) as unknown as { hosts?: RestartTarget };
                if (!['both', 'master', 'slave'].includes(hosts)) {
                    throw new Error(`Unknown hosts "${hosts}", use "both", "master" or "slave"`);
                }
                return deps.pairStatus?.restart({ type: 'system' }, hosts).then(() => ({ result: 'ok' }));
            }),
        // the same with an update of js-controller. A host that has this version already is left out
        redundancyUpgrade: msg =>
            answerWith(deps, msg, () => {
                const { version, adminInstance } = (msg.message ?? {}) as { version: string; adminInstance: number };
                return deps.pairStatus
                    ?.restart({ type: 'controller', version, adminInstance })
                    .then(() => ({ result: 'ok' }));
            }),
        // the CLI has installed an adapter and waits until the other host has it too, `error` says why this does not work
        redundancySyncAdapters: msg =>
            answerWith(deps, msg, () =>
                deps.pair?.syncPackages().then(error => (error === null ? { result: 'ok' } : { error })),
            ),
        // this host goes on alone, and the other one does not start anymore
        redundancyEnd: async msg => {
            let hasEnded = false;
            await answerWith(deps, msg, () => {
                const { pair } = deps;
                return (
                    pair &&
                    (async (): Promise<RedundancyEndAnswer> => {
                        if (!pair.isMaster) {
                            throw new Error('Only the master can end the pair');
                        }
                        // First the settings: if this host fails now, it must know it, as the other one does not start anymore
                        const undo = endPair(true);
                        try {
                            const isPartnerInformed = await pair.end();
                            hasEnded = true;
                            return { isPartnerInformed };
                        } catch (e) {
                            undo();
                            throw e;
                        }
                    })()
                );
            });
            if (hasEnded) {
                // let the answer be sent
                await wait(200);
                await deps.restartSelf();
            }
        },
        // everything a host has to offer for a pair, also if it does not belong to one yet
        redundancySetupInfo: msg =>
            answerWith(deps, msg, async (): Promise<RedundancySetupInfo> => ({
                ...(await getPairSetupInfo()),
                serialPorts: await listSerialPorts(await getOwnInstances(deps)),
            })),
        redundancyCheckAddresses: msg =>
            answerWith(deps, msg, async () => {
                const { addresses } = (msg.message ?? {}) as unknown as { addresses?: unknown };
                const list = Array.isArray(addresses) ? addresses.filter(address => typeof address === 'string') : [];
                return checkPairAddresses(list.slice(0, MAX_ADDRESSES));
            }),
        // writes the settings, they are used after the next start
        redundancySetup: msg =>
            answerWith(deps, msg, () => {
                const { hostname, ...args } = readSetupMessage(msg.message);
                return setupPair(args, hostname);
            }),
    };
}
