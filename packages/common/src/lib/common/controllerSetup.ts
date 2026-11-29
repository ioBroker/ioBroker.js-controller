import fs from 'fs-extra';
import path from 'node:path';
import { tools } from '@iobroker/js-controller-common-db';

/**
 * Name of the file next to `iobroker.json` that records for which version of the controller `setup first` ran last.
 *
 * npm >= 12 does not run the install scripts of dependencies, so `setup first` can no longer run when the controller
 * is installed. The controller runs it on its first start after an installation or an upgrade instead, and this file
 * tells it whether that is still to do.
 */
export const CONTROLLER_SETUP_FILE = 'controller-setup.json';

/** Content of the file {@link CONTROLLER_SETUP_FILE} */
interface ControllerSetupInfo {
    /** Version of the controller (from its package.json) for which `setup first` ran */
    version: string;
    /** When it ran (ms since epoch) */
    ts: number;
}

/**
 * Path of the file that records for which version of the controller `setup first` ran last
 */
export function getControllerSetupFile(): string {
    return path.join(path.dirname(tools.getConfigFileName()), CONTROLLER_SETUP_FILE);
}

/**
 * The installed version of the controller, from its package.json: unlike its io-package.json, it has the pre-release,
 * so that every nightly and beta counts as a version of its own
 */
export async function getInstalledControllerVersion(): Promise<string> {
    const packageJson = await fs.readJSON(path.join(tools.getControllerDir(), 'package.json'));
    return packageJson.version;
}

/**
 * The version of the controller for which `setup first` ran last, or null if it never ran (or the file cannot be read)
 */
export async function readControllerSetupVersion(): Promise<string | null> {
    try {
        const info: Partial<ControllerSetupInfo> = await fs.readJSON(getControllerSetupFile());
        return typeof info.version === 'string' ? info.version : null;
    } catch {
        return null;
    }
}

/**
 * Record that `setup first` ran for this version of the controller
 *
 * @param version the version of the controller, see {@link getInstalledControllerVersion}
 */
export async function writeControllerSetupVersion(version: string): Promise<void> {
    const info: ControllerSetupInfo = { version, ts: Date.now() };
    await fs.writeJSON(getControllerSetupFile(), info, { spaces: 2 });
}
