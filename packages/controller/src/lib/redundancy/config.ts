import { isIPv4 } from 'node:net';

/** A connection between the two hosts */
export type RedundancyPath = NonNullable<ioBroker.IoBrokerJson['redundancy']>['main'];

/** Settings of a redundant pair with all defaults */
export interface RedundancyConfig {
    /** Secret key both hosts know */
    key: Buffer;
    /** Address the devices use, without its prefix */
    sharedAddress: string;
    /** Length of the network prefix of the shared address */
    prefixLength: number;
    /** Address of the router */
    router: string;
    /** Addresses of both hosts in the main network */
    main: RedundancyPath;
    /** Addresses of both hosts on the direct line */
    direct: RedundancyPath | null;
    /** TCP port for the copy of the databases and UDP port for the heartbeats */
    port: number;
    /** The host with the higher priority becomes the master if both have the same data */
    priority: number;
    /** Milliseconds to wait for the other host at the start */
    startWaitTime: number;
    /** This host cannot become the master before it has the data of the other one */
    isCopy: boolean;
}

/** Port if none is configured */
const DEFAULT_PORT = 9002;
/** Seconds to wait for the other host at the start if nothing is configured */
const DEFAULT_START_WAIT_TIME = 30;

/**
 * Check the settings of a redundant pair
 *
 * @param config the content of iobroker.json
 * @returns the settings with all defaults, or null if this host works alone
 * @throws {Error} if the settings are not valid. The host must not start then, as nobody knows who is the master
 */
export function getRedundancyConfig(
    config: Pick<ioBroker.IoBrokerJson, 'redundancy' | 'objects' | 'states'>,
): RedundancyConfig | null {
    const { redundancy, objects, states } = config;
    if (!redundancy?.enabled) {
        return null;
    }

    const problems: string[] = [];
    const checkAddress = (name: string, address: string | undefined): void => {
        if (!address || !isIPv4(address)) {
            problems.push(`${name} is not an IPv4 address: ${address}`);
        }
    };

    for (const [name, { type }] of Object.entries({ objects, states })) {
        if (type !== 'jsonl' && type !== 'file') {
            problems.push(`${name}.type is ${type}, only jsonl and file are supported yet`);
        }
    }
    if (!/^[0-9a-f]{64}$/i.test(redundancy.key ?? '')) {
        problems.push('key does not have 64 hexadecimal digits');
    }
    const [sharedAddress, prefix] = (redundancy.sharedAddress ?? '').split('/');
    checkAddress('sharedAddress', sharedAddress);
    const prefixLength = Number(prefix);
    if (!Number.isInteger(prefixLength) || prefixLength < 1 || prefixLength > 32) {
        problems.push('sharedAddress has no valid prefix, e.g. 192.168.1.10/24');
    }
    checkAddress('router', redundancy.router);
    const { main, direct } = redundancy;
    for (const [name, path] of Object.entries({ main: main ?? {}, ...(direct && { direct }) })) {
        checkAddress(`${name}.address`, path.address);
        checkAddress(`${name}.partner`, path.partner);
    }
    const addresses = [sharedAddress, main?.address, main?.partner, direct?.address, direct?.partner].filter(Boolean);
    if (new Set(addresses).size < addresses.length) {
        problems.push('an address is used twice');
    }

    if (problems.length) {
        throw new Error(`Invalid settings of the redundancy in iobroker.json: ${problems.join('; ')}`);
    }
    return {
        key: Buffer.from(redundancy.key, 'hex'),
        sharedAddress,
        prefixLength,
        router: redundancy.router,
        main,
        direct: direct ?? null,
        port: redundancy.port ?? DEFAULT_PORT,
        priority: redundancy.priority ?? 0,
        startWaitTime: (redundancy.startWaitTime ?? DEFAULT_START_WAIT_TIME) * 1_000,
        isCopy: !!redundancy.copy,
    };
}
