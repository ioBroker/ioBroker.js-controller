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
