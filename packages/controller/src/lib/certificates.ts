import tls from 'node:tls';

import fs from 'fs-extra';

import type { Client as ObjectsClient } from '@iobroker/db-objects-redis';

export interface Certificates {
    /** Public certificate */
    certPublic: string;
    /** Private certificate */
    certPrivate: string;
}

export interface GetCertificatesParams {
    /** The objects DB */
    objects: ObjectsClient;
    /** Name of the public certificate */
    certPublicName: string;
    /** Name of the private certificate */
    certPrivateName: string;
}

/**
 * Returns the content of a certificate, which is stored inline or as the path of a file, like the adapters do it
 *
 * @param value inline certificate or a path to one
 */
export async function resolveCert(value: string): Promise<string> {
    if (typeof value === 'string' && value.length < 1024 && (await fs.pathExists(value))) {
        return fs.readFile(value, 'utf8');
    }
    return value;
}

/**
 * Get certificates from the DB
 *
 * @param params certificate information
 */
export async function getCertificates(params: GetCertificatesParams): Promise<Certificates> {
    const { objects, certPublicName, certPrivateName } = params;

    const obj = await objects.getObjectAsync('system.certificates');

    if (!obj) {
        throw new Error('No certificates found');
    }

    const certs = obj.native.certificates;

    return {
        certPrivate: await resolveCert(certs[certPrivateName]),
        certPublic: await resolveCert(certs[certPublicName]),
    };
}

/**
 * Get certificates from the DB and ensure that a web server can be started with them
 *
 * @param params certificate information
 */
export async function getUsableCertificates(params: GetCertificatesParams): Promise<Certificates> {
    try {
        const { certPublic, certPrivate } = await getCertificates(params);

        if (!certPublic || !certPrivate) {
            throw new Error(`the ${certPublic ? 'private' : 'public'} certificate is missing`);
        }

        // throws if one of them is no valid PEM or if they do not belong together
        tls.createSecureContext({ key: certPrivate, cert: certPublic });

        return { certPublic, certPrivate };
    } catch (e) {
        // only the names, the contents must not appear in a log
        throw new Error(
            `Cannot use certificates "${params.certPublicName}" and "${params.certPrivateName}": ${e.message}`,
        );
    }
}
