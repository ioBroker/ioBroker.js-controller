import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import { BlockList, isIPv4 } from 'node:net';
import os from 'node:os';
import path from 'node:path';

type Settings = NonNullable<ioBroker.IoBrokerJson['redundancy']>;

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
 * Get the systemd unit that starts the agent
 *
 * @param controllerDir directory of js-controller
 * @param nodePath path of Node.js
 */
export function getAgentService(controllerDir: string, nodePath: string): string {
    const agent = path.join(controllerDir, 'build', 'esm', 'lib', 'redundancy', 'agent', 'main.js');
    return `[Unit]
Description=ioBroker redundancy agent
Documentation=https://github.com/ioBroker/ioBroker.js-controller/blob/master/doc/redundancy.md
After=network-online.target
Wants=network-online.target
Before=iobroker.service

[Service]
ExecStart="${nodePath}" "${agent}"
Restart=always
RestartSec=1
Nice=-10

[Install]
WantedBy=multi-user.target
`;
}
