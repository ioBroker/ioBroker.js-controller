import path from 'node:path';
import fs from 'fs-extra';
import { tools } from '@iobroker/js-controller-common';
import { createSetupLogger, describeCommandError, type SetupOnStartLogger } from '@/lib/controller/setupOnStart.js';

/**
 * How long the restore on the start may take, before the controller starts without it. Generous: it may reinstall
 * admin and backitup in the versions of the backup with npm
 */
export const RESTORE_ON_START_TIMEOUT_MS = 30 * 60_000;

/** At most this many lines of the output of the restore are logged */
const MAX_LOGGED_LINES = 200;

/** Options of {@link restoreOnStart} */
export interface RestoreOnStartOptions {
    /** Prefix of the log lines, like `host.<hostname>` */
    hostLogPrefix: string;
    /** Creates the logger, called only if a restore is looked for, {@link createSetupLogger} by default */
    getLogger?: () => Promise<SetupOnStartLogger>;
    /** Runs `iobroker _restoreOnStart` and returns its output, {@link runRestoreOnStart} by default */
    runRestore?: () => Promise<string>;
}

/**
 * Whether `backup.restoreOnStart` is set in `iobroker.json`
 */
export async function isRestoreOnStartEnabled(): Promise<boolean> {
    try {
        const config: Partial<ioBroker.IoBrokerJson> = await fs.readJSON(tools.getConfigFileName());
        return config.backup?.restoreOnStart === true;
    } catch {
        // no iobroker.json yet, or one that cannot be read: nothing to restore, `setup first` creates it
        return false;
    }
}

/**
 * Run `iobroker _restoreOnStart` in a child process. The databases of this host are not started yet, so it starts
 * them itself for the time of the restore, as `iobroker restore` does
 *
 * @returns the output of the command
 */
export async function runRestoreOnStart(): Promise<string> {
    const controllerDir = tools.getControllerDir();
    const { stdout, stderr } = await tools.execFileAsync(
        process.execPath,
        [path.join(controllerDir, `${tools.appNameLowerCase}.js`), '_restoreOnStart'],
        {
            cwd: controllerDir,
            timeout: RESTORE_ON_START_TIMEOUT_MS,
            maxBuffer: 50 * 1024 * 1024,
        },
    );
    return [stdout, stderr].filter(Boolean).join('\n');
}

/**
 * Restores the newest backup of a USB stick or a drive before the controller starts, if `backup.restoreOnStart` is set
 * in `iobroker.json` and the system is still fresh. Ready-made images set it, so that a new device takes over the
 * system of the old one from the stick of its backup. The command `iobroker _restoreOnStart` decides and restores, see
 * `restoreOnStart.ts` of the CLI; it switches the flag off once the system was restored or is not fresh any more.
 *
 * It runs before `setup first` on the start, as a restore makes it run again.
 *
 * @param options the logger and the prefix of its lines
 */
export async function restoreOnStart(options: RestoreOnStartOptions): Promise<void> {
    if (!(await isRestoreOnStartEnabled())) {
        return;
    }

    const log = await (options.getLogger ?? createSetupLogger)();
    try {
        log.info(
            `${options.hostLogPrefix} Looking for a backup to restore, because backup.restoreOnStart is set in ${tools.appNameLowerCase}.json`,
        );

        let output: string;
        try {
            output = await (options.runRestore ?? runRestoreOnStart)();
        } catch (err) {
            log.error(
                `${options.hostLogPrefix} The restore on the start failed, it is tried again on the next start: ${describeCommandError(err, RESTORE_ON_START_TIMEOUT_MS)}`,
            );
            return;
        }

        const lines = output
            .split('\n')
            .map(line => line.trim())
            .filter(Boolean);
        for (const line of lines.slice(0, MAX_LOGGED_LINES)) {
            // the restore names the host in some of its lines itself
            log.info(line.startsWith('host.') ? line : `${options.hostLogPrefix} ${line}`);
        }
        if (lines.length > MAX_LOGGED_LINES) {
            log.info(`${options.hostLogPrefix} ... ${lines.length - MAX_LOGGED_LINES} more lines of the restore`);
        }
    } finally {
        log.close?.();
    }
}
