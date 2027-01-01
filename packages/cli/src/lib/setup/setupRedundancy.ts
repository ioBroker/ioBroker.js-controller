import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import net, { BlockList, isIPv4 } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { tools } from '@iobroker/js-controller-common';
import { PAIR_STATE_FILE, type PairState } from '@iobroker/js-controller-common-db/constants';

import {
    getNetworkCards,
    getNetworkManager,
    isAddressAnswering,
    type NetworkCard,
    type NetworkManager,
} from './pairNetwork.js';

type Settings = NonNullable<ioBroker.IoBrokerJson['redundancy']>;

/** Port of js-controller for the other host of the pair, if none is configured */
const DEFAULT_PORT = 9002;
/** The service of the agent */
export const SERVICE_FILE = '/etc/systemd/system/iobroker-redundancy.service';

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
    /** The direct line is a serial one: its port on this host */
    serial?: string;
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
 * Whether an address is in the network of another one
 *
 * @param address the address
 * @param network the other address with the length of its network prefix
 */
function isInSubnet(address: string, network: LocalNetwork['addresses'][0]): boolean {
    const list = new BlockList();
    list.addSubnet(network.address, network.prefixLength);
    return list.check(address);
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
    const isInNetwork = (network: LocalNetwork['addresses'][0]): boolean => isInSubnet(shared, network);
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
    const { direct, serial } = args;
    if (serial && (direct || args.directPartner)) {
        throw new Error('There can only be one direct line, --direct or --serial');
    }
    if (serial && !/^\/dev\/[\w./:+-]+$/.test(serial)) {
        throw new Error('--serial is not a serial port, e.g. /dev/serial0');
    }
    if (direct && isIPv4(direct) && isInSubnet(direct, own)) {
        throw new Error(
            `The direct line needs a network of its own. ${direct} is in the main network, so Linux would send everything through one of both`,
        );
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
        ...(direct && { direct: { address: direct, partner: args.directPartner! } }),
        ...(serial && { serial: { port: serial } }),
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
    const { key, sharedAddress, router, main, direct, serial } = settings;
    return [
        'iobroker redundancy setup --join',
        `--shared ${sharedAddress}`,
        `--address ${main.partner}`,
        `--partner ${main.address}`,
        `--router ${router}`,
        ...(direct ? [`--direct ${direct.partner}`, `--direct-partner ${direct.address}`] : []),
        ...(serial ? [`--serial ${serial.port}`] : []),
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
 * Get what a host knows about its data
 *
 * @param dataDir the data directory
 * @returns null if it has never belonged to a pair
 */
export function readPairState(dataDir: string): PairState | null {
    try {
        return JSON.parse(fs.readFileSync(path.join(dataDir, PAIR_STATE_FILE), 'utf8'));
    } catch {
        return null;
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
    if (current.redundancy?.ended) {
        // this host keeps the shared address, and the other one must not start
        return { ...restored, redundancy: current.redundancy };
    }
    if (!restored.redundancy) {
        return restored;
    }
    const { ended: _ended, ...redundancy } = restored.redundancy;
    return { ...restored, redundancy: { ...redundancy, enabled: false } };
}

/** Read the settings of this host */
export function readConfig(): ioBroker.IoBrokerJson {
    return JSON.parse(fs.readFileSync(tools.getConfigFileName(), 'utf8'));
}

/**
 * Check whether this host can belong to a pair, and create its settings
 *
 * @param args what the user says
 * @returns the settings
 * @throws {Error} if it is not possible, with the reason
 */
export async function checkPairSetup(args: PairArguments): Promise<Settings> {
    if (process.platform !== 'linux') {
        throw new Error('a redundant pair only works on Linux yet');
    }
    const config = readConfig();
    const former = config.redundancy;
    // The other host may have the key already. After the end of a pair it must not have it: the data of its former
    // partner would look like the newer one
    const isInPair = former?.enabled && !readPairState(path.dirname(tools.getConfigFileName()))?.hasEnded;
    const key = args.key ?? (!args.join && isInPair ? former.key : undefined);
    const missing = tools.findMissingPrograms();
    if (missing.length) {
        throw new Error(`please install the missing programs first: sudo apt install ${missing.join(' ')}`);
    }
    const problems = tools.findPairDatabaseProblems(config);
    if (problems.length) {
        throw new Error(problems.join('; '));
    }
    const settings = createPairSettings({ ...args, key }, getLocalNetwork());
    if (!key && (await isPartnerRunning(settings))) {
        // it does not know the new key, so both would work alone. And later its data would be replaced
        throw new Error(
            `${settings.main.partner} is running and still belongs to a pair. To use its data here, run "iobroker redundancy setup" there, it shows the command for this host. To use the data of this host, run "iobroker redundancy disable" there and restart ioBroker.`,
        );
    }
    return settings;
}

/**
 * Write the settings of the pair. They are used after the next start
 *
 * @param settings the settings
 * @param name the common name of both hosts
 */
export function savePairSettings(settings: Settings, name: string): void {
    const file = tools.getConfigFileName();
    const config = readConfig();
    const former = config.redundancy;
    config.system.hostname = name;
    // what the user has added by hand stays
    const { port, priority, startWaitTime, outdatedWaitTime, instanceStartInterval } = former ?? {};
    const isSamePort = !!settings.serial && settings.serial.port === former?.serial?.port;
    config.redundancy = JSON.parse(
        JSON.stringify({
            port,
            priority,
            startWaitTime,
            outdatedWaitTime,
            instanceStartInterval,
            ...settings,
            ...(isSamePort && { serial: former.serial }),
        }),
    );
    if (settings.copy) {
        // the data of a former pair must not count
        writePairState(path.dirname(file), { mayBeOutdated: false, hasCopy: false });
    } else if (!former?.enabled || readPairState(path.dirname(file))?.hasEnded) {
        // Its data counts more than everything the other host has, even if that is from a former pair with this one
        writePairState(path.dirname(file), { mayBeOutdated: false, hasCopy: true, isRestored: true });
    }
    fs.writeFileSync(file, JSON.stringify(config, null, 2));
}

/** Get the commands that install the agent and start ioBroker with the new settings. They need the rights of root */
export function getServiceCommands(): string[] {
    return [
        `iobroker redundancy service | sudo tee ${SERVICE_FILE}`,
        'sudo systemctl daemon-reload',
        'sudo systemctl enable iobroker-redundancy',
        // it can be running already with other settings
        'sudo systemctl restart iobroker-redundancy',
        'iobroker restart',
    ];
}

/** Whether the service of the agent is installed, `outdated` if it was made by another version or for another installation */
export function getServiceState(): 'missing' | 'outdated' | 'installed' {
    try {
        return fs.readFileSync(SERVICE_FILE, 'utf8') === getOwnAgentService() ? 'installed' : 'outdated';
    } catch {
        // not there
        return 'missing';
    }
}

/** Get the systemd unit of the agent for this host. It runs as the user the settings belong to */
export function getOwnAgentService(): string {
    const { uid } = fs.statSync(tools.getConfigFileName());
    const { uid: ownUid, username } = os.userInfo();
    return getAgentService({
        controllerDir: tools.getControllerDir(),
        nodePath: process.execPath,
        loader: getLoader(process.execPath),
        user: uid === ownUid ? username : `${uid}`,
    });
}

/** Why a host cannot belong to a pair yet */
export interface PairSetupProblem {
    /**
     * - `platform`: it does not run on Linux
     * - `systemd`: there is no systemd, e.g. in a container
     * - `programs`: the packages in `text` have to be installed
     * - `database`: `text` says which setting of the databases is wrong
     */
    type: 'platform' | 'systemd' | 'programs' | 'database';
    /** Details */
    text: string;
}

/** Everything the user has to know to set up a pair */
export interface PairSetupInfo {
    /** Name of this host */
    hostname: string;
    /** Why it cannot belong to a pair yet */
    problems: PairSetupProblem[];
    /** Its network cards */
    cards: NetworkCard[];
    /** Address of the router, null if it is not known */
    router: string | null;
    /** What sets up the network */
    networkManager: NetworkManager;
    /** Whether the service of the agent is installed */
    service: ReturnType<typeof getServiceState>;
    /** Settings of the pair this host belongs to, without the key */
    pair: Omit<Settings, 'key'> | null;
    /** The same if the user has ended the pair, and this host goes on alone with the shared address */
    endedPair: Omit<Settings, 'key'> | null;
}

/** Get everything the user has to know to set up a pair */
export async function getPairSetupInfo(): Promise<PairSetupInfo> {
    const config = readConfig();
    const problems: PairSetupProblem[] = [];
    if (process.platform !== 'linux') {
        problems.push({ type: 'platform', text: process.platform });
    } else {
        if (!fs.existsSync('/run/systemd/system')) {
            problems.push({ type: 'systemd', text: tools.isDocker() ? 'docker' : '' });
        }
        const missing = tools.findMissingPrograms();
        if (missing.length) {
            problems.push({ type: 'programs', text: missing.join(' ') });
        }
    }
    problems.push(...tools.findPairDatabaseProblems(config).map(text => ({ type: 'database', text }) as const));

    const { key: _key, ended, ...pair } = config.redundancy ?? ({} as Partial<Settings>);
    return {
        hostname: tools.getHostName(),
        problems,
        // without `ip` the user sees above what is missing
        cards: await getNetworkCards().catch(() => []),
        router: getLocalNetwork().router,
        networkManager: process.platform === 'linux' ? await getNetworkManager() : null,
        service: getServiceState(),
        pair: pair.enabled ? (pair as PairSetupInfo['pair']) : null,
        endedPair: ended && !pair.enabled ? (pair as PairSetupInfo['pair']) : null,
    };
}

/** What was found out about addresses */
export interface PairAddressCheck {
    /** Whether each one answers */
    answers: Record<string, boolean>;
    /**
     * Hardware addresses of the devices that share an address: the other ones for an address of this host, otherwise all.
     * Empty if there is no conflict, and missing if this host could not find it out
     */
    conflicts: Record<string, string[]>;
}

/**
 * Find out which addresses exist, and whether two devices have the same
 *
 * @param addresses the addresses
 */
export async function checkPairAddresses(addresses: string[]): Promise<PairAddressCheck> {
    const known = [...new Set(addresses)].filter(address => isIPv4(address));
    const [answers, conflicts] = await Promise.all([
        Promise.all(known.map(async address => [address, await isAddressAnswering(address)] as const)),
        Promise.all(known.map(async address => [address, await findAddressConflict(address)] as const)),
    ]);
    return {
        answers: Object.fromEntries(answers),
        conflicts: Object.fromEntries(conflicts.filter((entry): entry is [string, string[]] => !!entry[1])),
    };
}

/**
 * Find out whether two devices have the same address
 *
 * @param address the address
 * @returns see {@link PairAddressCheck.conflicts}, null if it is not known
 */
async function findAddressConflict(address: string): Promise<string[] | null> {
    const cards = Object.entries(os.networkInterfaces()).flatMap(([name, entries = []]) =>
        entries
            .filter(({ family }) => family === 'IPv4')
            .map(({ address, cidr }) => ({ name, address, prefixLength: Number(cidr?.split('/')[1] ?? 32) })),
    );
    const own = cards.find(card => card.address === address);
    const card = own ?? cards.find(entry => isInSubnet(address, entry));
    if (!card) {
        return null;
    }
    try {
        const owners = await tools.findAddressOwners(address, card.name, own ? undefined : card.address);
        return own || owners.length > 1 ? owners : [];
    } catch {
        // without `arping` or without the right to ask
        return null;
    }
}

/**
 * Let this host work alone after its next start
 *
 * @param isMaster whether it goes on with the shared address, and tells the other host that the pair has ended. Without it
 * this host just forgets the pair
 * @returns writes the former settings again, if the pair cannot be ended
 */
export function endPair(isMaster: boolean): () => void {
    const file = tools.getConfigFileName();
    const { redundancy, ...config } = readConfig();
    const write = (settings: Partial<Settings>): void => {
        const temporary = `${file}.tmp`;
        const content = JSON.stringify({ ...config, redundancy: settings }, null, 2);
        fs.writeFileSync(temporary, content, { mode: fs.statSync(file).mode });
        fs.renameSync(temporary, file);
    };
    if (!redundancy) {
        return () => {};
    }
    const { ended: _ended, ...settings } = redundancy;
    write({ ...settings, enabled: false, ...(isMaster && { ended: true }) });
    return () => write(redundancy);
}

/** What the user has to do after the settings were written */
export interface PairSetupResult {
    /** The commands for this host. They need the rights of root */
    commands: string[];
    /** The command for the other host with the key of the pair, null on the host that joins */
    joinCommand: string | null;
}

/**
 * Make this host a part of a pair after its next start
 *
 * @param args what the user says
 * @param hostname name of the other host if this one joins
 * @throws {Error} if it is not possible, with the reason
 */
export async function setupPair(args: PairArguments, hostname?: string): Promise<PairSetupResult> {
    if (args.join && !/^[^\s'"`$\\;|&<>]+$/.test(hostname ?? '')) {
        throw new Error('--hostname is missing, use the one of the other host');
    }
    const settings = await checkPairSetup(args);
    const name = args.join ? hostname! : tools.getHostName();
    savePairSettings(settings, name);
    return { commands: getServiceCommands(), joinCommand: settings.copy ? null : getJoinCommand(settings, name) };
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
# if the host has no memory left, this service must be the last one that waits. It locks Node.js in the memory, also for
# js-controller and the instances, and nothing of the service itself may go to the disk
LimitMEMLOCK=infinity
MemorySwapMax=0
OOMScoreAdjust=-900
Nice=-10
# not every kernel allows it. Everything the service starts gets it too
ExecStartPost=+-/usr/bin/chrt --all-tasks --rr --pid 1 $MAINPID
Restart=always
RestartSec=1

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
