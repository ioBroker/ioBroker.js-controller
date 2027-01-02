import path from 'node:path';
import fs from 'fs-extra';
import { controllerSetup, logger as toolsLogger, tools } from '@iobroker/js-controller-common';

/**
 * How long `setup first` may take on the start, before the controller starts without it. Generous, as it may migrate a
 * database, which should not be killed halfway
 */
export const SETUP_ON_START_TIMEOUT_MS = 15 * 60_000;

/** Number of the last output lines of a failed `setup first` that are logged */
const FAILED_OUTPUT_LINES = 20;

/** The log of the setup on start: the controller has no logger of its own yet */
export interface SetupOnStartLogger {
    /** Log an info */
    info(message: string): void;
    /** Log a warning */
    warn(message: string): void;
    /** Log an error */
    error(message: string): void;
    /** Close it, so that it does not write into the log of the controller next to the logger of the controller */
    close?(): unknown;
}

/** Options of {@link setupOnStart} */
export interface SetupOnStartOptions {
    /** Prefix of the log lines, like `host.<hostname>` */
    hostLogPrefix: string;
    /** Creates the logger, called only if the setup has to run, {@link createSetupLogger} by default */
    getLogger?: () => Promise<SetupOnStartLogger>;
    /** Runs `setup first`, {@link runSetupFirst} by default */
    runSetupFirst?: () => Promise<void>;
}

/**
 * Create the logger of the setup on start. The controller creates its own logger only once it has its config, so this
 * one logs as the controller will: into the log of `iobroker.json`, and with the same rules for the console. Without
 * `iobroker.json`, it logs as the controller does when the file is missing
 */
export async function createSetupLogger(): Promise<SetupOnStartLogger> {
    // started as daemon (`iobroker start`), the controller logs only into the file
    const isDaemon = process.argv.includes('start');

    let logConfig: ioBroker.IoBrokerJson['log'] | undefined;
    try {
        const config: Partial<ioBroker.IoBrokerJson> = await fs.readJSON(tools.getConfigFileName());
        logConfig = config.log;
    } catch {
        // no iobroker.json yet, or one that cannot be read: the controller will say so
    }

    try {
        if (!logConfig) {
            return isDaemon ? toolsLogger('info', [tools.appName], true) : toolsLogger('info', [tools.appName]);
        }

        const consoleForced = ['--console', '--logs', '--debug'].some(arg => process.argv.includes(arg));
        return toolsLogger({ ...logConfig, noStdout: isDaemon || (!!logConfig.noStdout && !consoleForced) });
    } catch {
        // e.g. the log directory is not accessible: the controller handles that when it creates its own logger
        return console;
    }
}

/**
 * Why `setup first` has to run before the controller starts, or null if it ran for the installed version already
 *
 * @param installedVersion the installed version of the controller
 */
export async function getSetupFirstReason(installedVersion: string): Promise<string | null> {
    if (!(await fs.pathExists(tools.getConfigFileName()))) {
        return `there is no ${tools.appNameLowerCase}.json yet`;
    }

    const setupVersion = await controllerSetup.readControllerSetupVersion();
    if (setupVersion === installedVersion) {
        return null;
    }

    return setupVersion
        ? `it ran for ${setupVersion} last, but ${installedVersion} is installed`
        : `it has not run for ${installedVersion} yet`;
}

/**
 * Run `iobroker setup first` in a child process, as npm ran it on the installation. The databases of this host are
 * not started yet, so it starts them itself for the time of the setup, as on the installation
 */
export async function runSetupFirst(): Promise<void> {
    const controllerDir = tools.getControllerDir();
    await tools.execFileAsync(
        process.execPath,
        [path.join(controllerDir, `${tools.appNameLowerCase}.js`), 'setup', 'first'],
        {
            cwd: controllerDir,
            timeout: SETUP_ON_START_TIMEOUT_MS,
            // it lists every object it creates
            maxBuffer: 50 * 1024 * 1024,
        },
    );
}

/** The error of a failed command of `execFileAsync` */
export interface CommandError {
    /** First line: `Command failed: ...` */
    message?: string;
    /** If it was killed after the timeout */
    killed?: boolean;
    /** Output of the command */
    stdout?: string;
    /** Error output of the command */
    stderr?: string;
}

/**
 * Describe why a command failed, with the end of its output
 *
 * @param err the error of the failed command
 * @param timeoutMs after how long it was killed
 */
export function describeCommandError(err: CommandError, timeoutMs: number): string {
    const reason = err.killed
        ? `it did not finish within ${timeoutMs / 60_000} minutes`
        : (err.message || 'unknown error').split('\n')[0];
    const output = [err.stdout, err.stderr]
        .filter(Boolean)
        .join('\n')
        .trim()
        .split('\n')
        .slice(-FAILED_OUTPUT_LINES)
        .join('\n');

    return output ? `${reason}\n${output}` : reason;
}

/**
 * Runs `setup first` before the controller starts, if it has not run for the installed version yet: on the first start
 * after an installation or an upgrade.
 *
 * It ran in the install script of the controller, but npm >= 12 does not run the install scripts of dependencies, so a
 * new version would start with the objects, views and settings of the old one. A failed setup does not keep the
 * controller from starting: it runs again on the next start. Without `iobroker.json`, the controller cannot start then
 * and says so.
 *
 * @param options the logger and the prefix of its lines
 */
export async function setupOnStart(options: SetupOnStartOptions): Promise<void> {
    const installedVersion = await controllerSetup.getInstalledControllerVersion();
    const reason = await getSetupFirstReason(installedVersion);
    if (!reason) {
        return;
    }

    const log = await (options.getLogger ?? createSetupLogger)();
    try {
        await runAndLog(log, options, installedVersion, reason);
    } finally {
        log.close?.();
    }
}

/**
 * Run `setup first` and log how it went
 *
 * @param log the logger
 * @param options the options of {@link setupOnStart}
 * @param installedVersion the installed version of the controller
 * @param reason why it has to run
 */
export async function runAndLog(
    log: SetupOnStartLogger,
    options: Pick<SetupOnStartOptions, 'hostLogPrefix' | 'runSetupFirst'>,
    installedVersion: string,
    reason: string,
): Promise<void> {
    const command = `${tools.appNameLowerCase} setup first`;
    log.info(`${options.hostLogPrefix} Running "${command}" before the start, because ${reason}`);

    const start = Date.now();
    try {
        await (options.runSetupFirst ?? runSetupFirst)();
    } catch (err) {
        log.error(
            `${options.hostLogPrefix} "${command}" failed, it runs again on the next start: ${describeCommandError(err, SETUP_ON_START_TIMEOUT_MS)}`,
        );
        return;
    }

    if ((await controllerSetup.readControllerSetupVersion()) !== installedVersion) {
        log.warn(
            `${options.hostLogPrefix} "${command}" did not record that it ran (${controllerSetup.getControllerSetupFile()}), so it runs again on every start`,
        );
        return;
    }

    log.info(`${options.hostLogPrefix} "${command}" done in ${Math.round((Date.now() - start) / 1_000)} s`);
}
