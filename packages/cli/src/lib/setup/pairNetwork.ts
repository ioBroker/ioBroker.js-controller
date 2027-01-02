import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/** Interfaces of containers, virtual machines and VPNs. The other host cannot be reached with them */
const FOREIGN_INTERFACE = /^(lo$|docker|br-[0-9a-f]{12}$|veth|virbr|vnet|tun|tap|wg|tailscale|zt|dummy)/;
/** The LAN port of a Raspberry Pi 3 and older is connected by USB, but it is not an adapter */
const BUILT_IN_DRIVERS = ['smsc95xx', 'lan78xx'];

/** An address of a network card */
export interface CardAddress {
    /** The IPv4 address */
    address: string;
    /** Length of its network prefix */
    prefixLength: number;
    /** Whether it is from the router, so it could change */
    isDynamic: boolean;
}

/** A network card of this host, as the user has to choose one */
export interface NetworkCard {
    /** Name of the interface, e.g. `eth0` */
    name: string;
    /** What it is. `virtual` is e.g. a bridge */
    kind: 'ethernet' | 'usb' | 'wifi' | 'thunderbolt' | 'virtual';
    /** Whether a cable is plugged in and the other end works, null if this is not known */
    isConnected: boolean | null;
    /** Speed in Mbit/s, null if it is not known */
    speed: number | null;
    /** Its IPv4 addresses */
    addresses: CardAddress[];
    /** Whether it leads to the router */
    isDefault: boolean;
}

/** What sets up the network, so the user can be told how to give a card an address. Null if it is not known */
export type NetworkManager = 'NetworkManager' | 'netplan' | 'systemd-networkd' | 'dhcpcd' | 'ifupdown' | null;

/** An interface in the answer of `ip -json address` */
interface IpInterface {
    ifname?: string;
    addr_info?: { family?: string; local?: string; prefixlen?: number; dynamic?: boolean; scope?: string }[];
}

/**
 * List the network cards that can be used for a pair, also the ones without an address
 *
 * @param options where to look, only for tests
 * @param options.root directory with the interfaces
 * @param options.addresses answer of `ip -json address`
 * @param options.routes content of `/proc/net/route`
 */
export async function getNetworkCards(
    options: { root?: string; addresses?: string; routes?: string } = {},
): Promise<NetworkCard[]> {
    const { root = '/sys/class/net' } = options;
    const answer = options.addresses ?? (await execFileAsync('ip', ['-json', 'address'], { timeout: 5_000 })).stdout;
    const routes = options.routes ?? (await fs.readFile('/proc/net/route', 'utf8').catch(() => ''));
    const defaults = routes
        .split('\n')
        .map(line => line.trim().split(/\s+/))
        .filter(([, destination]) => destination === '00000000')
        .map(([name]) => name);

    const cards: NetworkCard[] = [];
    for (const { ifname: name, addr_info: info = [] } of JSON.parse(answer) as IpInterface[]) {
        if (!name || FOREIGN_INTERFACE.test(name)) {
            continue;
        }
        const addresses = info
            .filter(({ family, local, scope }) => family === 'inet' && local && scope !== 'host')
            .map(({ local, prefixlen = 24, dynamic = false }) => ({
                address: local!,
                prefixLength: prefixlen,
                isDynamic: dynamic,
            }));
        const kind = await getKind(root, name);
        if (kind === 'virtual' && !addresses.length) {
            continue;
        }
        const read = (file: string): Promise<string | null> =>
            // an interface that is switched off refuses it
            fs.readFile(path.join(root, name, file), 'utf8').catch(() => null);
        const carrier = (await read('carrier'))?.trim();
        const speed = Number(await read('speed'));
        cards.push({
            name,
            kind,
            isConnected: carrier === undefined ? null : carrier === '1',
            speed: speed > 0 ? speed : null,
            addresses,
            isDefault: defaults.includes(name),
        });
    }
    return cards;
}

/**
 * Find out what an interface is
 *
 * @param root directory with the interfaces
 * @param name its name
 */
async function getKind(root: string, name: string): Promise<NetworkCard['kind']> {
    const dir = path.join(root, name);
    const exists = (file: string): Promise<boolean> =>
        fs.access(path.join(dir, file)).then(
            () => true,
            () => false,
        );
    if ((await exists('wireless')) || (await exists('phy80211'))) {
        return 'wifi';
    }
    const device = await fs.realpath(path.join(dir, 'device')).catch(() => null);
    if (!device) {
        return 'virtual';
    }
    if (name.startsWith('thunderbolt')) {
        return 'thunderbolt';
    }
    const driver = await fs.realpath(path.join(dir, 'device', 'driver')).catch(() => '');
    return /\/usb\d*\//.test(device) && !BUILT_IN_DRIVERS.includes(path.basename(driver)) ? 'usb' : 'ethernet';
}

/** Find out what sets up the network of this host */
export async function getNetworkManager(): Promise<NetworkManager> {
    const isActive = (service: string): Promise<boolean> =>
        execFileAsync('systemctl', ['is-active', '--quiet', service], { timeout: 5_000 }).then(
            () => true,
            () => false,
        );
    if (await isActive('NetworkManager')) {
        return 'NetworkManager';
    }
    const files = await fs.readdir('/etc/netplan').catch(() => []);
    if (files.some(file => file.endsWith('.yaml'))) {
        return 'netplan';
    }
    for (const [service, name] of [
        ['systemd-networkd', 'systemd-networkd'],
        ['dhcpcd', 'dhcpcd'],
        ['networking', 'ifupdown'],
    ] as const) {
        if (await isActive(service)) {
            return name;
        }
    }
    return null;
}

/**
 * Whether there is a device with an address. Many do not answer to a ping, but every one has to tell its hardware
 * address
 *
 * @param address the address
 */
export async function isAddressAnswering(address: string): Promise<boolean> {
    const isReached = await execFileAsync('ping', ['-n', '-c', '3', '-i', '0.3', '-W', '1', address], {
        timeout: 10_000,
    }).then(
        () => true,
        () => false,
    );
    if (isReached) {
        return true;
    }
    const { stdout } = await execFileAsync('ip', ['neigh', 'show', address], { timeout: 5_000 }).catch(() => ({
        stdout: '',
    }));
    return stdout.includes(' lladdr ') && !/ (FAILED|STALE)\b/.test(stdout);
}
