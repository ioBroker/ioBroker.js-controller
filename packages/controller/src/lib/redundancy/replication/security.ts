import type { TlsOptions } from 'node:tls';

/**
 * Get the options for connections between the two hosts. Both know the same secret key, so there is no need for
 * certificates. All passwords of the system go over these connections, and who does not know the key gets nothing
 */
export function getTlsOptions(): Pick<TlsOptions, 'ciphers' | 'minVersion' | 'maxVersion'> {
    // Node.js supports shared keys only up to TLS 1.2. The cipher uses a new key for every connection (forward secrecy)
    return { ciphers: 'ECDHE-PSK-CHACHA20-POLY1305', minVersion: 'TLSv1.2', maxVersion: 'TLSv1.2' };
}
