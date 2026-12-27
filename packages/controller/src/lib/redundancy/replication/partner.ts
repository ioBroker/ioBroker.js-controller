import { once } from 'node:events';
import tls from 'node:tls';
import { getTlsOptions } from './security.js';

/** How long to try one address, in ms */
export const CONNECT_TIMEOUT = 2_000;

/** Address of the partner */
export interface PartnerAddress {
    /** Name or IP */
    host: string;
    /** Port of its replication server */
    port: number;
    /** Whether the partner can be reached there right now, as far as this is known */
    isReachable?: () => boolean;
}

/**
 * Connect to the replication server of the partner
 *
 * @param address its address
 * @param key key both hosts know
 * @param onSocket called at once, so the attempt can be ended
 * @throws {Error} if the partner cannot be reached or has another key
 */
export async function connectToPartner(
    address: PartnerAddress,
    key: Buffer,
    onSocket?: (socket: tls.TLSSocket) => void,
): Promise<tls.TLSSocket> {
    const socket = tls.connect({
        ...getTlsOptions(),
        host: address.host,
        port: address.port,
        // there are no certificates, only who knows the key can answer
        checkServerIdentity: () => undefined,
        pskCallback: () => ({ psk: key, identity: 'iobroker' }),
    });
    onSocket?.(socket);
    socket.on('error', () => {});
    socket.setNoDelay(true);
    try {
        await Promise.race([
            once(socket, 'secureConnect', { signal: AbortSignal.timeout(CONNECT_TIMEOUT) }),
            // whoever ends the attempt does not wait for the timeout, e.g. if this host has to take over
            once(socket, 'close').then(() => {
                throw new Error('The attempt was ended');
            }),
        ]);
    } catch (e) {
        socket.destroy();
        throw e;
    }
    return socket;
}
