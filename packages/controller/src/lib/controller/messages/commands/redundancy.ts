import type { MessageBus } from '@/lib/controller/messages/messageBus.js';
import type { HostCommand, HostCommandHandler } from '@/lib/controller/messages/hostMessageHandler.js';
import type { PairStatusReporter } from '@/lib/redundancy/pairStatusReporter.js';

/** Everything the host commands for a redundant pair need */
export interface RedundancyCommandsDeps {
    /** The pair this host belongs to, missing if it works alone */
    pairStatus?: Pick<PairStatusReporter, 'move'>;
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
 * Create the host commands for a redundant pair
 *
 * @param deps Everything these commands need
 */
export function createRedundancyCommands(deps: RedundancyCommandsDeps): Record<string, HostCommandHandler> {
    return {
        redundancyMove: msg => redundancyMove(deps, msg),
    };
}
