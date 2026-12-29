import type { MessageBus } from '@/lib/controller/messages/messageBus.js';
import type { HostCommand, HostCommandHandler } from '@/lib/controller/messages/hostMessageHandler.js';
import type { PairStatusReporter } from '@/lib/redundancy/pairStatusReporter.js';
import type { RedundancyManager } from '@/lib/redundancy/redundancyManager.js';

/** Everything the host commands for a redundant pair need */
export interface RedundancyCommandsDeps {
    /** The pair this host belongs to, missing if it works alone */
    pairStatus?: Pick<PairStatusReporter, 'move' | 'getDetails'>;
    /** The connection with the other host, missing if this one works alone */
    pair?: Pick<RedundancyManager, 'syncPackages'>;
    /** Sends the answers back to the requester */
    messages: Pick<MessageBus, 'sendTo'>;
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

/**
 * Create the host commands for a redundant pair
 *
 * @param deps Everything these commands need
 */
export function createRedundancyCommands(deps: RedundancyCommandsDeps): Record<string, HostCommandHandler> {
    return {
        redundancyMove: msg => redundancyMove(deps, msg),
        redundancyDetails: msg => answerWith(deps, msg, () => deps.pairStatus?.getDetails()),
        // the CLI has installed an adapter and waits until the other host has it too, `error` says why this does not work
        redundancySyncAdapters: msg =>
            answerWith(deps, msg, () =>
                deps.pair?.syncPackages().then(error => (error === null ? { result: 'ok' } : { error })),
            ),
    };
}
