import fs from 'node:fs/promises';
import path from 'node:path';
import { isAllowedOnThisHost } from './instanceMode.js';

/** What the names of serial ports and sticks begin with */
const PORT_NAME = /^tty(USB|ACM|AMA)\d+$/;

/**
 * List the serial ports and the sticks of this host, so the user can choose one for this host while he works with the
 * other one
 *
 * @param root the directory of the devices, only for tests
 * @returns the paths, the ones that stay the same after a restart if possible
 */
export async function listDevices(root = '/dev'): Promise<string[]> {
    const byId = path.join(root, 'serial', 'by-id');
    const fixed = (await fs.readdir(byId).catch(() => [])).map(name => path.join(byId, name));
    const known = await Promise.all(fixed.map(file => fs.realpath(file).catch(() => null)));
    const ports = (await fs.readdir(root).catch(() => []))
        .filter(name => PORT_NAME.test(name))
        .map(name => path.join(root, name))
        .filter(file => !known.includes(file));
    return [...fixed, ...ports].sort();
}

/** A serial port that could connect both hosts of a pair */
export interface SerialPort {
    /** Its path, one that stays the same after a restart if possible */
    port: string;
    /** Name of the device if the path is a link to it, e.g. `ttyAMA0` */
    device: string;
    /** Whether Linux writes its messages to it. Then there is a login on it too, and nothing else works */
    isConsole: boolean;
    /** Whether it is the one on the pins 8 and 10 of a Raspberry Pi */
    isOnPins: boolean;
    /** The instances that use it already, e.g. `zigbee.0` */
    usedBy: string[];
}

/** Where `listSerialPorts` looks, only for tests */
interface SerialPortSources {
    /** The directory of the devices */
    root?: string;
    /** File with the names of the consoles */
    consoles?: string;
    /** File with the name of the hardware */
    model?: string;
}

/**
 * List the serial ports of this host, the one on the pins of a Raspberry Pi first
 *
 * @param instances the instances of this host
 * @param sources where to look, only for tests
 */
export async function listSerialPorts(
    instances: ioBroker.InstanceObject[] = [],
    sources: SerialPortSources = {},
): Promise<SerialPort[]> {
    const { root = '/dev', consoles = '/sys/class/tty/console/active', model = '/proc/device-tree/model' } = sources;
    const read = (file: string): Promise<string> => fs.readFile(file, 'utf8').catch(() => '');
    const resolve = (file: string): Promise<string> => fs.realpath(file).catch(() => file);

    const active = (await read(consoles)).trim().split(/\s+/);
    const hardware = await read(model);
    // on model 5 `serial0` is the small connector between the HDMI ports
    const isModel5 = /Raspberry Pi (Compute Module )?5/.test(hardware);
    const primary = path.join(root, isModel5 ? 'ttyAMA0' : 'serial0');
    const hasPrimary = await fs.access(primary).then(
        () => true,
        () => false,
    );
    const others = (await listDevices(root)).filter(port => port !== primary);

    const used = new Map<string, string[]>();
    for (const { _id, native } of instances) {
        const devices = Object.values(native ?? {}).filter(
            (value): value is string => typeof value === 'string' && value.startsWith(`${root}/`),
        );
        for (const device of new Set(await Promise.all(devices.map(resolve)))) {
            used.set(device, [...(used.get(device) ?? []), _id.replace('system.adapter.', '')]);
        }
    }
    return Promise.all(
        [...(hasPrimary ? [primary] : []), ...others].map(async port => {
            const file = await resolve(port);
            const device = path.basename(file);
            return {
                port,
                device,
                isConsole: active.includes(device),
                isOnPins: port === primary && hardware.includes('Raspberry Pi'),
                usedBy: used.get(file) ?? [],
            };
        }),
    );
}

/**
 * Find the devices the instances use, but which are not connected to this host, e.g. a USB stick. The user should know
 * it before the other host fails
 *
 * @param instances the instances of this host
 * @param redundancy settings of the pair
 * @param exists whether a device exists, only for tests
 * @returns what is missing, per ID of the instance
 */
export async function findMissingDevices(
    instances: ioBroker.InstanceObject[],
    redundancy: NonNullable<ioBroker.IoBrokerJson['redundancy']>,
    exists = (device: string): Promise<boolean> =>
        fs.access(device).then(
            () => true,
            () => false,
        ),
): Promise<Record<string, string>> {
    const { address } = redundancy.main;
    const missing: Record<string, string> = {};
    for (const { _id, common, native } of instances) {
        if (!common?.enabled || !isAllowedOnThisHost(common, { redundancy })) {
            continue;
        }
        const settings = { ...native, ...common.redundancy?.hosts?.[address] };
        for (const value of Object.values(settings)) {
            if (typeof value === 'string' && /^\/dev\/\S+$/.test(value) && !(await exists(value))) {
                missing[_id] = `the device ${value} is not connected`;
                break;
            }
        }
    }
    return missing;
}
