import { isIPv4 } from 'node:net';
import os from 'node:os';
import { tools } from '@iobroker/js-controller-common';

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

/** Get the addresses of this host */
const findOwnIps = (): string[] =>
    Object.values(os.networkInterfaces()).flatMap(list => (list ?? []).map(({ address }) => address));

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

    for (const [name, { type, host, port, options }] of Object.entries({ objects, states })) {
        if (type !== 'redis') {
            continue;
        }
        // Sentinel would change the direction of the replication too
        if (Array.isArray(host)) {
            problems.push(`${name} uses Redis Sentinel, a pair does not need it`);
        } else if (port !== 0 && !tools.isLocalAddress(host) && host !== 'localhost' && !findOwnIps().includes(host)) {
            problems.push(`${name}.host is ${host}, but every host of a pair needs its own Redis`);
        }
        if (options?.tls) {
            problems.push(`${name}.options.tls is not supported, the connection of the pair is encrypted anyway`);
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

/** Lets other hosts find the new master quickly, for the options of ioredis */
const FAST_RECONNECT = {
    // Without it nobody notices that a master is switched off. The new one does not know the connection and ends it
    keepAlive: 1_000,
    // the first attempts can go to the former master, or to nobody
    connectTimeout: 2_000,
    retry_max_delay: 500,
    // a pair can be off for some time, e.g. during an update
    retry_max_count: 1_000,
};

/**
 * Get the settings of the databases for a host that joins this one. The databases of a redundant pair are always at its
 * shared address
 *
 * @param config the content of iobroker.json
 */
export function getDatabasesForOtherHosts(
    config: Pick<ioBroker.IoBrokerJson, 'redundancy' | 'objects' | 'states'>,
): Pick<ioBroker.IoBrokerJson, 'objects' | 'states'> {
    const { redundancy, objects, states } = config;
    if (!redundancy?.enabled) {
        return { objects, states };
    }
    const host = redundancy.sharedAddress.split('/')[0];
    return {
        objects: { ...objects, host, options: { ...objects.options, ...FAST_RECONNECT } },
        states: { ...states, host, options: { ...states.options, ...FAST_RECONNECT } },
    };
}
