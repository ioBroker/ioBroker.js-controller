import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import { tools } from '@iobroker/js-controller-common';
import { execFileAsync } from '@iobroker/js-controller-common-db/tools';

/** The kernel creates a new ID at every start of the system */
const BOOT_ID_PATH = '/proc/sys/kernel/random/boot_id';

/** Get the ID of this start of the system, null if the system does not have one (only Linux has it) */
export async function getBootId(): Promise<string | null> {
    return (await fs.readFile(BOOT_ID_PATH, 'utf8').catch(() => '')).trim() || null;
}

/**
 * Throws if ioBroker cannot restart the system here: only on Linux, not in Docker, and only if the user of
 * ioBroker may run `reboot` as root (root itself, or `sudo -n reboot` without a password)
 */
export async function checkMayRestartSystem(): Promise<void> {
    if (process.platform !== 'linux') {
        throw new Error('The system can only be restarted from ioBroker on Linux');
    }
    if (tools.isDocker()) {
        throw new Error('In Docker the container is restarted from outside, not from ioBroker');
    }
    if (process.getuid?.() === 0) {
        return;
    }
    try {
        // lists the command if it is allowed, else exits with 1; -n: never asks for a password
        await execFileAsync('sudo', ['-n', '-l', 'reboot']);
    } catch {
        throw new Error('The user of ioBroker may not restart the system ("sudo -n reboot" is not allowed)');
    }
}

/**
 * Restarts the system with `reboot`, after {@link checkMayRestartSystem}. The system stops the service of ioBroker as
 * on every shutdown, so the instances are stopped as usual.
 *
 * @param onError called with the reason if it does not work
 */
export function restartSystem(onError: (reason: string) => void): void {
    const [file, args] = process.getuid?.() === 0 ? ['reboot', []] : ['sudo', ['-n', 'reboot']];
    const child = spawn(file, args, { detached: true, stdio: 'ignore' });
    child.on('error', e => onError(e.message));
    child.on('exit', code => {
        if (code) {
            onError(`"reboot" exited with ${code}`);
        }
    });
    child.unref();
}
