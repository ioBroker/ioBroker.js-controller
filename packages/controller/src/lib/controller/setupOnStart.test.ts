import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'fs-extra';
import { controllerSetup, tools } from '@iobroker/js-controller-common';
import {
    getSetupFirstReason,
    setupOnStart,
    SETUP_ON_START_TIMEOUT_MS,
    type SetupOnStartLogger,
} from '@/lib/controller/setupOnStart.js';

/** Environment variable that moves iobroker.json (and the file of the setup next to it) */
const DATA_DIR_ENV = `${tools.appName.toUpperCase()}_DATA_DIR`;

/** Collects what the setup logs */
class TestLogger implements SetupOnStartLogger {
    readonly lines: { level: 'info' | 'warn' | 'error'; message: string }[] = [];

    info(message: string): void {
        this.lines.push({ level: 'info', message });
    }

    warn(message: string): void {
        this.lines.push({ level: 'warn', message });
    }

    error(message: string): void {
        this.lines.push({ level: 'error', message });
    }
}

describe('lib/controller/setupOnStart', () => {
    let dataDir: string;
    let previousDataDir: string | undefined;
    let installedVersion: string;
    let log: TestLogger;
    let loggerCreated: number;
    let setupRuns: number;

    beforeEach(async () => {
        dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'setup-on-start-'));
        previousDataDir = process.env[DATA_DIR_ENV];
        process.env[DATA_DIR_ENV] = dataDir;
        installedVersion = await controllerSetup.getInstalledControllerVersion();
        log = new TestLogger();
        loggerCreated = 0;
        setupRuns = 0;
    });

    afterEach(async () => {
        if (previousDataDir === undefined) {
            delete process.env[DATA_DIR_ENV];
        } else {
            process.env[DATA_DIR_ENV] = previousDataDir;
        }
        await fs.rm(dataDir, { recursive: true, force: true });
    });

    /** Write an iobroker.json, as `setup first` creates it */
    async function writeConfig(): Promise<void> {
        await fs.writeJSON(path.join(dataDir, `${tools.appNameLowerCase}.json`), {});
    }

    /**
     * Start with a setup that does what `setup first` does to the files: create iobroker.json and record the version
     *
     * @param runSetupFirst replaces this setup
     */
    async function start(runSetupFirst?: () => Promise<void>): Promise<void> {
        await setupOnStart({
            hostLogPrefix: 'host.test',
            getLogger: () => {
                loggerCreated++;
                return Promise.resolve(log);
            },
            runSetupFirst:
                runSetupFirst ??
                (async () => {
                    setupRuns++;
                    await writeConfig();
                    await controllerSetup.writeControllerSetupVersion(installedVersion);
                }),
        });
    }

    it('keeps the file of the setup next to iobroker.json', () => {
        assert.equal(
            controllerSetup.getControllerSetupFile(),
            path.join(dataDir, controllerSetup.CONTROLLER_SETUP_FILE),
        );
    });

    it('takes the version of the package.json, with the pre-release', async () => {
        const packageJson = await fs.readJSON(path.join(tools.getControllerDir(), 'package.json'));
        assert.equal(installedVersion, packageJson.version);
    });

    it('runs setup first on a fresh installation, without iobroker.json', async () => {
        assert.equal(await getSetupFirstReason(installedVersion), `there is no ${tools.appNameLowerCase}.json yet`);

        await start();

        assert.equal(setupRuns, 1);
        assert.match(
            log.lines[0].message,
            /^host\.test Running "iobroker setup first" before the start, because there is no iobroker\.json yet$/,
        );
        assert.equal(log.lines[1].level, 'info');
        assert.match(log.lines[1].message, /"iobroker setup first" done in \d+ s$/);
        assert.equal(await getSetupFirstReason(installedVersion), null);
    });

    it('runs it for an installation whose setup was never recorded, e.g. installed by npm < 12', async () => {
        await writeConfig();
        assert.equal(await getSetupFirstReason(installedVersion), `it has not run for ${installedVersion} yet`);

        await start();

        assert.equal(setupRuns, 1);
    });

    it('runs it on the first start after an upgrade', async () => {
        await writeConfig();
        await controllerSetup.writeControllerSetupVersion('7.2.5');
        assert.equal(
            await getSetupFirstReason(installedVersion),
            `it ran for 7.2.5 last, but ${installedVersion} is installed`,
        );

        await start();

        assert.equal(setupRuns, 1);
        assert.equal(await controllerSetup.readControllerSetupVersion(), installedVersion);
    });

    it('does nothing on a later start, and creates no logger', async () => {
        await writeConfig();
        await controllerSetup.writeControllerSetupVersion(installedVersion);

        await start();

        assert.equal(setupRuns, 0);
        assert.equal(loggerCreated, 0);
    });

    it('lets the controller start when setup first fails, with the end of its output, and runs it again next time', async () => {
        await writeConfig();
        await controllerSetup.writeControllerSetupVersion('7.2.5');

        await start(() => {
            setupRuns++;
            return Promise.reject(
                Object.assign(new Error('Command failed: node iobroker.js setup first\nsome details'), {
                    stdout: 'object "system.config" created',
                    stderr: 'Cannot connect to the objects database',
                }),
            );
        });

        assert.equal(setupRuns, 1);
        const error = log.lines.find(line => line.level === 'error');
        assert.ok(error);
        assert.match(
            error.message,
            /failed, it runs again on the next start: Command failed: node iobroker\.js setup first\n/,
        );
        assert.ok(error.message.includes('Cannot connect to the objects database'));
        assert.ok(!error.message.includes('some details'));
        // still the old version, so the next start runs it again
        assert.equal(await controllerSetup.readControllerSetupVersion(), '7.2.5');
    });

    it('says so when setup first does not finish in time', async () => {
        await writeConfig();

        await start(() =>
            Promise.reject(Object.assign(new Error('Command failed: node iobroker.js setup first'), { killed: true })),
        );

        assert.ok(
            log.lines[1].message.endsWith(`it did not finish within ${SETUP_ON_START_TIMEOUT_MS / 60_000} minutes`),
        );
    });

    it('warns when setup first did not record that it ran, as it runs on every start then', async () => {
        await writeConfig();

        await start(() => {
            setupRuns++;
            return Promise.resolve();
        });

        assert.equal(setupRuns, 1);
        assert.equal(log.lines[1].level, 'warn');
        assert.match(log.lines[1].message, /did not record that it ran .*, so it runs again on every start$/);
    });

    it('reads no version from a file that is broken', async () => {
        await fs.writeFile(controllerSetup.getControllerSetupFile(), '{ not json');
        assert.equal(await controllerSetup.readControllerSetupVersion(), null);

        await fs.writeJSON(controllerSetup.getControllerSetupFile(), { version: 8 });
        assert.equal(await controllerSetup.readControllerSetupVersion(), null);
    });
});
