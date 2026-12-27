import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import net, { BlockList, isIPv4 } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { PAIR_STATE_FILE, type PairState } from '@iobroker/js-controller-common-db/constants';

type Settings = NonNullable<ioBroker.IoBrokerJson['redundancy']>;

/** Port of js-controller for the other host of the pair, if none is configured */
const DEFAULT_PORT = 9002;

/** What the user says about a new redundant pair. Everything missing is found out or gets a default */
export interface PairArguments {
    /** Address the devices use, with or without the length of its network prefix */
    shared?: string;
    /** Address of this host in the main network */
    address?: string;
    /** Address of the other host in the main network */
    partner?: string;
    /** Address of the router */
    router?: string;
    /** Address of this host on the direct line */
    direct?: string;
    /** Address of the other host on the direct line */
    directPartner?: string;
    /** Key of the pair, 64 hexadecimal digits */
    key?: string;
    /** This host gets the data of the other one */
    join?: boolean;
}

/** What this host knows about its network */
export interface LocalNetwork {
    /** All IPv4 addresses of this host with the length of their network prefix */
    addresses: { address: string; prefixLength: number }[];
    /** Address of the default gateway */
    router: string | null;
}

/** Get what this host knows about its network */
export function getLocalNetwork(): LocalNetwork {
    const addresses = Object.values(os.networkInterfaces())
        .flatMap(list => list ?? [])
        .filter(({ family, internal }) => family === 'IPv4' && !internal)
        .map(({ address, cidr }) => ({ address, prefixLength: Number(cidr?.split('/')[1] ?? 24) }));
    let router: string | null = null;
    try {
        router = parseDefaultRoute(fs.readFileSync('/proc/net/route', 'utf8'));
    } catch {
        // not on Linux
    }
    return { addresses, router };
}

/**
 * Find the default gateway
 *
 * @param routes content of /proc/net/route
 */
export function parseDefaultRoute(routes: string): string | null {
    for (const line of routes.split('\n').slice(1)) {
        const [, destination, gateway] = line.trim().split(/\s+/);
        if (destination === '00000000' && gateway && gateway !== '00000000') {
            // the bytes are in reverse order
            return [6, 4, 2, 0].map(start => parseInt(gateway.substring(start, start + 2), 16)).join('.');
        }
    }
    return null;
}

/**
 * Create the settings of a redundant pair
 *
 * @param args what the user says
 * @param network what this host knows about its network
 * @throws {Error} if something is missing or wrong
 */
export function createPairSettings(args: PairArguments, network: LocalNetwork): Settings {
    const [shared, prefix] = (args.shared ?? '').split('/');
    if (!isIPv4(shared)) {
        throw new Error('The shared address is missing, e.g. --shared 192.168.1.10');
    }
    const isInNetwork = ({ address, prefixLength }: LocalNetwork['addresses'][0]): boolean => {
        const list = new BlockList();
        list.addSubnet(address, prefixLength);
        return list.check(shared);
    };
    const own = args.address
        ? network.addresses.find(({ address }) => address === args.address)
        : network.addresses.find(entry => entry.address !== shared && isInNetwork(entry));
    if (!own) {
        throw new Error(
            args.address
                ? `This host does not have the address ${args.address}`
                : `This host has no address in the network of ${shared}, please use --address`,
        );
    }
    if (!isInNetwork(own)) {
        throw new Error(`${shared} is not in the network of ${own.address}/${own.prefixLength}`);
    }
    const router = args.router ?? network.router;
    const checks = {
        '--partner': args.partner,
        '--router': router,
        ...((args.direct || args.directPartner) && {
            '--direct': args.direct,
            '--direct-partner': args.directPartner,
        }),
    };
    for (const [name, address] of Object.entries(checks)) {
        if (!address || !isIPv4(address)) {
            throw new Error(`${name} is missing or not an IPv4 address`);
        }
    }
    const addresses = [shared, own.address, args.partner, args.direct, args.directPartner].filter(Boolean);
    if (new Set(addresses).size < addresses.length) {
        throw new Error('All addresses have to be different');
    }
    if (args.key !== undefined && !/^[0-9a-f]{64}$/i.test(args.key)) {
        throw new Error('--key must have 64 hexadecimal digits');
    }
    if (args.join && !args.key) {
        throw new Error('--key is missing, use the one of the other host');
    }
    return {
        enabled: true,
        key: args.key ?? randomBytes(32).toString('hex'),
        sharedAddress: `${shared}/${prefix ?? own.prefixLength}`,
        router: router!,
        main: { address: own.address, partner: args.partner! },
        ...(args.direct && { direct: { address: args.direct, partner: args.directPartner! } }),
        ...(args.join && { copy: true }),
    };
}

/**
 * Get the command that sets up the other host
 *
 * @param settings settings of this host
 * @param hostname name of this host, the other one gets the same
 */
export function getJoinCommand(settings: Settings, hostname: string): string {
    const { key, sharedAddress, router, main, direct } = settings;
    return [
        'iobroker redundancy setup --join',
        `--shared ${sharedAddress}`,
        `--address ${main.partner}`,
        `--partner ${main.address}`,
        `--router ${router}`,
        ...(direct ? [`--direct ${direct.partner}`, `--direct-partner ${direct.address}`] : []),
        `--hostname ${hostname}`,
        `--key ${key}`,
    ].join(' ');
}

/**
 * Set what a host knows about its data. The agent reads it as soon as js-controller starts
 *
 * @param dataDir the data directory
 * @param state the new state, null for a host that has never belonged to a pair
 */
export function writePairState(dataDir: string, state: PairState | null): void {
    const file = path.join(dataDir, PAIR_STATE_FILE);
    if (state) {
        const temporary = `${file}.tmp`;
        fs.writeFileSync(temporary, JSON.stringify(state));
        fs.renameSync(temporary, file);
    } else {
        fs.rmSync(file, { force: true });
    }
}

/**
 * Whether js-controller runs on the other host of a pair
 *
 * @param settings settings of the pair
 */
export async function isPartnerRunning(settings: Pick<Settings, 'main' | 'direct' | 'port'>): Promise<boolean> {
    const { main, direct, port = DEFAULT_PORT } = settings;
    const answers = await Promise.all(
        [main, direct].map(
            connection =>
                new Promise<boolean>(resolve => {
                    if (!connection) {
                        return resolve(false);
                    }
                    const socket = net.connect({ host: connection.partner, port, timeout: 2_000 });
                    const finish = (isRunning: boolean): void => {
                        socket.destroy();
                        resolve(isRunning);
                    };
                    socket.on('connect', () => finish(true));
                    socket.on('timeout', () => finish(false));
                    socket.on('error', () => finish(false));
                }),
        ),
    );
    return answers.includes(true);
}

/**
 * Get the content of iobroker.json for a restored backup. Its settings of the redundancy can be missing, or be the ones of
 * another host
 *
 * @param restored content in the backup
 * @param current content on this host
 */
export function mergePairSettings(
    restored: ioBroker.IoBrokerJson,
    current: ioBroker.IoBrokerJson,
): ioBroker.IoBrokerJson {
    if (current.redundancy?.enabled) {
        // both hosts must have the same name and databases
        const { redundancy, objects, states } = current;
        const hostname = restored.system?.hostname || current.system?.hostname;
        return { ...restored, redundancy, objects, states, system: { ...restored.system, hostname } };
    }
    return restored.redundancy?.enabled
        ? { ...restored, redundancy: { ...restored.redundancy, enabled: false } }
        : restored;
}

/** What the service of the agent needs */
export interface AgentServiceOptions {
    /** Directory of js-controller */
    controllerDir: string;
    /** Path of Node.js */
    nodePath: string;
    /** The program that starts Node.js, see {@link getLoader} */
    loader: string | null;
    /** Name or ID of the user ioBroker runs as */
    user: string;
}

/**
 * Get the systemd unit that starts the agent. It runs as the same user as the controller, and only gets the rights to
 * change the network
 *
 * @param options the options
 */
export function getAgentService(options: AgentServiceOptions): string {
    const { controllerDir, nodePath, loader, user } = options;
    const agent = path.join(controllerDir, 'build', 'esm', 'lib', 'redundancy', 'agent', 'main.js');
    const command = [...(loader ? [loader] : []), nodePath, agent].map(argument => `"${argument}"`).join(' ');
    return `[Unit]
Description=ioBroker redundancy agent
Documentation=https://github.com/ioBroker/ioBroker.js-controller/blob/master/doc/redundancy.md
After=network-online.target
Wants=network-online.target
Before=iobroker.service

[Service]
User=${user}
# to set the shared address, and to find out with ARP whether another host has it
AmbientCapabilities=CAP_NET_ADMIN CAP_NET_RAW
RuntimeDirectory=iobroker-redundancy
RuntimeDirectoryPreserve=yes
# ioBroker gives the file of Node.js rights of its own, and then Linux takes them away from every program Node.js
# starts, e.g. from "ip". This does not happen if Node.js is started by the loader
ExecStart=${command}
Restart=always
RestartSec=1
Nice=-10

[Install]
WantedBy=multi-user.target
`;
}

/** Type of a segment in an ELF file that contains the path of the loader */
const PT_INTERP = 3;

/**
 * Get the loader of a program. Linux runs it first, and it loads the program with its libraries
 *
 * @param file path of the program
 * @returns the path of the loader, null if the program does not need one
 */
export function getLoader(file: string): string | null {
    const fd = fs.openSync(file, 'r');
    const read = (position: number, length: number): Buffer => {
        const buffer = Buffer.alloc(length);
        return buffer.subarray(0, fs.readSync(fd, buffer, 0, length, position));
    };
    try {
        const header = read(0, 64);
        const isElf = header.length === 64 && header.toString('latin1', 0, 4) === '\x7fELF';
        const isLittleEndian = header[5] === 1;
        if (!isElf || !isLittleEndian) {
            return null;
        }
        const is64Bit = header[4] === 2;
        const getNumber = (buffer: Buffer, offset: number): number =>
            is64Bit ? Number(buffer.readBigUInt64LE(offset)) : buffer.readUInt32LE(offset);
        const start = getNumber(header, is64Bit ? 32 : 28);
        const size = header.readUInt16LE(is64Bit ? 54 : 42);
        const count = header.readUInt16LE(is64Bit ? 56 : 44);
        for (let i = 0; i < count; i++) {
            const segment = read(start + i * size, size);
            if (segment.readUInt32LE(0) === PT_INTERP) {
                const position = getNumber(segment, is64Bit ? 8 : 4);
                const length = getNumber(segment, is64Bit ? 32 : 16);
                return read(position, length).toString('utf8').replace(/\0.*$/s, '');
            }
        }
        return null;
    } finally {
        fs.closeSync(fd);
    }
}
