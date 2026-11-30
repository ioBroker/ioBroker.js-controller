/** What ioredis' Sentinel connector reports when it could not get the master from any Sentinel */
const LOOKUP_FAILED = 'All sentinels are unreachable';

/**
 * The address of the master a Redis client is connected to, for the log
 *
 * @param stream the socket of the ioredis client, which can be missing
 * @returns `host:port`, or "an unknown address"
 */
export function sentinelMasterAddress(stream?: { remoteAddress?: string; remotePort?: number } | null): string {
    return stream?.remoteAddress ? `${stream.remoteAddress}:${stream.remotePort}` : 'an unknown address';
}

/**
 * A warning for an error of the Sentinel lookup, which is otherwise retried silently, so a host whose Sentinels
 * refuse the connection just doesn't come up
 *
 * @param message the message of the ioredis error
 * @param db "Objects" or "States"
 * @returns the warning, or null if the error is no failed Sentinel lookup
 */
export function sentinelLookupWarning(message: string, db: 'Objects' | 'States'): string | null {
    if (!message.startsWith(LOOKUP_FAILED)) {
        return null;
    }
    const auth = /\b(NOAUTH|WRONGPASS)\b/.test(message);
    // the messages of Redis end with a full stop (no regex: the message comes from the library)
    const text = message.trimEnd();
    const sentence = text.endsWith('.') ? text.slice(0, -1) : text;
    return `Cannot get the master of the ${db} DB from the Redis Sentinels: ${sentence}${
        auth
            ? `. If the Sentinels require a password, set "sentinelPassword" (and "sentinelUsername") in "${db.toLowerCase()}.options" of iobroker.json`
            : ''
    }`;
}
