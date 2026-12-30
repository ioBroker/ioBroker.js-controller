import type { Socket } from 'node:net';
import type { Heartbeat, HeartbeatPath, RedundancyRole } from '@/lib/redundancy/election.js';
import type { AddressConflict } from './addressWatcher.js';
import type { PairPosition } from '@/lib/redundancy/position.js';

/** The controller reports at least this often, in ms */
export const REPORT_INTERVAL = 500;
/** The agent reports at least this often, in ms */
export const STATUS_INTERVAL = 250;

/** Message of the controller to the agent */
export type ControllerMessage =
    /** The controller works, its databases stand here */
    | { type: 'report'; pid: number; position: PairPosition }
    /** The databases of this host have lost their data, so the one of the other host is better */
    | { type: 'dataLost' }
    /** The user wants the other host to be the master */
    | { type: 'move' }
    /** The user wants this host to be the master although it does not have all data. Sent by the CLI */
    | { type: 'force' }
    /** The user has ended the pair, this host goes on alone. The settings say it already. Also sent by the CLI */
    | { type: 'end' }
    /** The CLI wants to know what this host does. The databases do not know it if there is no master */
    | { type: 'getState' };

/** The state of the pair, as this host sees it */
export interface PairStatus {
    /** Role of this host */
    role: RedundancyRole;
    /** Whether this host has everything it needs to take over */
    isSynchronized: boolean;
    /** Whether this host is the master and the other one could take over if it fails now */
    canPartnerTakeOver: boolean;
    /** Whether this host sees the router */
    isRouterVisible: boolean;
    /** Programs the agent needs that are not installed on this host. Missing if the agent is from an older version */
    missingPrograms?: string[];
    /** Other devices that use an address of this host. Missing if the agent is from an older version */
    addressConflicts?: AddressConflict[];
    /**
     * How many milliseconds the clock of the other host is ahead. Null if it is fine or not known, missing if the agent is
     * from an older version
     */
    clockDifference?: number | null;
    /** The other host, missing as long as it was not heard */
    partner?: {
        /** Role of the other host */
        role: Heartbeat['role'];
        /** Whether it sees the router. Without it, it cannot take over */
        isRouterVisible: boolean;
        /** Position of its databases */
        position: PairPosition;
    };
    /** Paths on which the other host is heard right now */
    paths: Record<HeartbeatPath, boolean>;
}

/** Message of the agent to the controller */
export type AgentMessage =
    | {
          type: 'role';
          role: RedundancyRole;
          reason: string;
          /** The epoch to start, if this host is the master */
          epoch: number;
          epochId: string;
          /** This host was the master and the other one takes over as soon as it has all changes */
          yields: boolean;
      }
    | { type: 'status'; status: PairStatus }
    /** Something the user asked for is not possible */
    | { type: 'error'; message: string }
    /** This host tries to become the master, as the user has asked for it */
    | { type: 'forced' }
    /** Answer to `end`: whether the other host knows it already */
    | { type: 'ended'; isPartnerInformed: boolean }
    /** The user has ended the pair on the other host, so this one does not start. The message explains it */
    | { type: 'refused'; message: string }
    /** Answer to `getState`. The role is null if js-controller does not run, `waiting` says what this host waits for */
    | { type: 'state'; role: RedundancyRole | null; waiting: string | null };

/**
 * Send a message
 *
 * @param socket the connection
 * @param message the message
 */
export function sendMessage(socket: Socket, message: ControllerMessage | AgentMessage): void {
    if (!socket.destroyed && socket.writable) {
        socket.write(`${JSON.stringify(message)}\n`);
    }
}

/**
 * Call a function with every message of a connection
 *
 * @param socket the connection
 * @param onMessage the function
 */
export function receiveMessages<T extends ControllerMessage | AgentMessage>(
    socket: Socket,
    onMessage: (message: T) => void,
): void {
    let rest = '';
    socket.setEncoding('utf8');
    socket.on('data', (data: string) => {
        const lines = (rest + data).split('\n');
        rest = lines.pop()!;
        for (const line of lines) {
            onMessage(JSON.parse(line));
        }
    });
}
