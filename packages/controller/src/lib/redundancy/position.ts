import { countUnknownChanges, type ChangePosition, type EpochEnd } from '@iobroker/db-base';

/** What is copied to the partner, each over its own connection: a large file must not delay the states */
export const CHANNELS = ['objects', 'states', 'files'] as const;

/** Name of a channel */
export type Channel = (typeof CHANNELS)[number];

/** Where the databases of a host stand */
export type PairPosition = Record<Channel, ChangePosition>;

/**
 * Whether a channel has everything up to the given position
 *
 * @param position current position
 * @param target what it has to reach
 */
function hasReached(position: ChangePosition, target: ChangePosition): boolean {
    return position.epochId === target.epochId && position.seq >= target.seq;
}

/**
 * Whether a host has everything it needs to take over up to the given position.
 *
 * The files do not count: while someone uploads a large file the pair would have no protection, although the system
 * works without this file.
 *
 * @param position position of the host
 * @param target what it has to reach
 */
export function isUpToDate(position: PairPosition, target: PairPosition): boolean {
    return hasReached(position.objects, target.objects) && hasReached(position.states, target.states);
}

/**
 * Whether two hosts have exactly the same data, including the files
 *
 * @param a position of one host
 * @param b position of the other host
 */
export function isSamePosition(a: PairPosition, b: PairPosition): boolean {
    return CHANNELS.every(channel => hasReached(a[channel], b[channel]) && a[channel].seq === b[channel].seq);
}

/** Epoch of a host that has not got the data of its partner yet, and has none of its own that counts */
export const NO_DATA_EPOCH = -1;

/**
 * Epoch of the data. It is the older one, if a copy was interrupted between two channels
 *
 * @param position position of a host
 */
export function getEpoch(position: PairPosition): number {
    return Math.min(position.objects.epoch, position.states.epoch);
}

/**
 * The newest epoch of all databases, the next one has to be newer. The databases can be in different epochs: after a
 * power failure Redis can have the data of some minutes ago
 *
 * @param position position of a host
 */
export function getHighestEpoch(position: PairPosition): number {
    return Math.max(...CHANNELS.map(channel => position[channel].epoch));
}

/**
 * Compare how new the data of two hosts is
 *
 * @param a position of one host
 * @param b position of the other host
 * @returns more than 0 if the data of the first one is newer
 */
export function comparePositions(a: PairPosition, b: PairPosition): number {
    const count = (position: PairPosition): number => position.objects.seq + position.states.seq + position.files.seq;
    return getEpoch(a) - getEpoch(b) || count(a) - count(b);
}

/**
 * A master that fails has often made some changes of states the other host does not know. Only more of them are a reason
 * to tell the user
 */
const MAX_LOST_STATES = 1_000;

/**
 * Whether data that is going to be replaced by a copy has changes the user would miss, as both hosts have worked without
 * each other
 *
 * @param channel what is replaced
 * @param other position of the data that is replaced
 * @param position position of the master
 * @param history the former epochs of the master
 */
export function isConflict(
    channel: Channel,
    other: ChangePosition,
    position: ChangePosition,
    history: EpochEnd[],
): boolean {
    return countUnknownChanges(other, position, history) > (channel === 'states' ? MAX_LOST_STATES : 0);
}

/**
 * Get a text that changes with the position
 *
 * @param position position of a host
 */
export function positionToString(position: PairPosition): string {
    return CHANNELS.map(channel => `${position[channel].epochId}:${position[channel].seq}`).join('/');
}
