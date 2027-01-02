import { isIPv4 } from 'node:net';
import { tools } from '@iobroker/js-controller-common';

/** A connection between the two hosts */
export type RedundancyPath = NonNullable<ioBroker.IoBrokerJson['redundancy']>['main'];

/** A serial line between the two hosts */
export type RedundancySerial = Required<NonNullable<NonNullable<ioBroker.IoBrokerJson['redundancy']>['serial']>>;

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
    /** The direct line if it is a serial one, which only transports heartbeats */
    serial: RedundancySerial | null;
    /** TCP port for the copy of the databases and UDP port for the heartbeats */
    port: number;
    /** The host with the higher priority becomes the master if both have the same data */
    priority: number;
    /** Milliseconds to wait for the other host at the start */
    startWaitTime: number;
    /** The same if the other host can have newer data, `Infinity` if only the user may decide it */
    outdatedWaitTime: number;
    /** This host cannot become the master before it has the data of the other one */
    isCopy: boolean;
    /** Whether the backups are copied too */
    hasBackups: boolean;
}

/** Port if none is configured */
const DEFAULT_PORT = 9002;
/** Speed of a serial line if none is configured. Every port and every adapter knows it */
const DEFAULT_BAUD_RATE = 115_200;
/** A heartbeat has about 600 bytes and there are five per second, so a slower line would need too much time for it */
const MIN_BAUD_RATE = 57_600;
/** Seconds to wait for the other host at the start if nothing is configured */
const DEFAULT_START_WAIT_TIME = 30;
/** The same if the other host can have newer data */
const DEFAULT_OUTDATED_WAIT_TIME = 600;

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

    const problems = tools.findPairDatabaseProblems({ objects, states });
    const checkAddress = (name: string, address: string | undefined): void => {
        if (!address || !isIPv4(address)) {
            problems.push(`${name} is not an IPv4 address: ${address}`);
        }
    };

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
    const { main, direct, serial } = redundancy;
    const { port: serialPort, baudRate = DEFAULT_BAUD_RATE } = serial ?? {};
    if (serial) {
        if (direct) {
            problems.push('there can only be one direct line, direct or serial');
        }
        if (typeof serialPort !== 'string' || !serialPort.startsWith('/dev/')) {
            problems.push(`serial.port is not a serial port, e.g. /dev/serial0: ${serialPort}`);
        }
        if (!Number.isInteger(baudRate) || baudRate < MIN_BAUD_RATE) {
            problems.push(`serial.baudRate has to be ${MIN_BAUD_RATE} or more: ${baudRate}`);
        }
    }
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
        serial: serial ? { port: serial.port, baudRate } : null,
        port: redundancy.port ?? DEFAULT_PORT,
        priority: redundancy.priority ?? 0,
        startWaitTime: (redundancy.startWaitTime ?? DEFAULT_START_WAIT_TIME) * 1_000,
        outdatedWaitTime: (redundancy.outdatedWaitTime ?? DEFAULT_OUTDATED_WAIT_TIME) * 1_000 || Infinity,
        isCopy: !!redundancy.copy,
        hasBackups: redundancy.copyBackups !== false,
    };
}

/**
 * Get the settings of a pair the user has ended, if this host goes on alone
 *
 * @param config the content of iobroker.json
 * @returns the settings with all defaults, or null if there was no pair, or this host has nothing to do for it anymore
 */
export function getEndedPairConfig(config: Pick<ioBroker.IoBrokerJson, 'redundancy'>): RedundancyConfig | null {
    const { redundancy } = config;
    if (!redundancy?.ended || redundancy.enabled) {
        return null;
    }
    // the databases do not matter anymore
    const own = { type: 'jsonl', host: '127.0.0.1' } as ioBroker.IoBrokerJson['objects'] &
        ioBroker.IoBrokerJson['states'];
    return getRedundancyConfig({ redundancy: { ...redundancy, enabled: true }, objects: own, states: own });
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
