import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'fs-extra';
import { tools } from '@iobroker/js-controller-common';
import { restoreOnStart, RESTORE_ON_START_TIMEOUT_MS } from '@/lib/controller/restoreOnStart.js';
import type { SetupOnStartLogger } from '@/lib/controller/setupOnStart.js';

/** Environment variable that moves iobroker.json */
const DATA_DIR_ENV = `${tools.appName.toUpperCase()}_DATA_DIR`;

/** Collects what the restore logs */
class TestLogger implements SetupOnStartLogger {
    readonly lines: { level: 'info' | 'warn' | 'error'; message: string }[] = [];
    closed = false;

    info(message: string): void {
        this.lines.push({ level: 'info', message });
    }

    warn(message: string): void {
        this.lines.push({ level: 'warn', message });
    }

    error(message: string): void {
        this.lines.push({ level: 'error', message });
    }

    close(): void {
        this.closed = true;
    }
}

describe('lib/controller/restoreOnStart', () => {
    let dataDir: string;
    let previousDataDir: string | undefined;
    let log: TestLogger;
    let runs: number;

    beforeEach(async () => {
        dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'restore-on-start-'));
        previousDataDir = process.env[DATA_DIR_ENV];
        process.env[DATA_DIR_ENV] = dataDir;
        log = new TestLogger();
        runs = 0;
    });

    afterEach(async () => {
        if (previousDataDir === undefined) {
            delete process.env[DATA_DIR_ENV];
        } else {
            process.env[DATA_DIR_ENV] = previousDataDir;
        }
        await fs.rm(dataDir, { recursive: true, force: true });
    });

    /**
     * Write an iobroker.json
     *
     * @param backup its backup settings
     */
    async function writeConfig(backup?: ioBroker.IoBrokerJson['backup']): Promise<void> {
        await fs.writeJSON(path.join(dataDir, `${tools.appNameLowerCase}.json`), backup ? { backup } : {});
    }

    /**
     * Start with a restore that returns the given output or fails
     *
     * @param run the restore
     */
    async function start(run: () => Promise<string>): Promise<void> {
        await restoreOnStart({
            hostLogPrefix: 'host.test',
            getLogger: () => Promise.resolve(log),
            runRestore: () => {
                runs++;
                return run();
            },
        });
    }

    it('does nothing without iobroker.json', async () => {
        await start(() => Promise.resolve(''));
        assert.equal(runs, 0);
        assert.deepEqual(log.lines, []);
    });

    it('does nothing on an installation that did not switch it on', async () => {
        await writeConfig({ encryption: { mode: 'password' } });
        await start(() => Promise.resolve(''));

        await writeConfig({ restoreOnStart: false });
        await start(() => Promise.resolve(''));

        assert.equal(runs, 0);
        assert.deepEqual(log.lines, []);
    });

    it('runs the restore and logs its output when the image switched it on', async () => {
        await writeConfig({ restoreOnStart: true });

        await start(() =>
            Promise.resolve(
                'Mounted /dev/sda1 read-only on /tmp/x\n\nhost.test Successfully connected to new DB\nRestored /tmp/x/iobroker-restore/b.tar.gz\n',
            ),
        );

        assert.equal(runs, 1);
        assert.deepEqual(
            log.lines.map(line => line.message),
            [
                'host.test Looking for a backup to restore, because backup.restoreOnStart is set in iobroker.json',
                'host.test Mounted /dev/sda1 read-only on /tmp/x',
                'host.test Successfully connected to new DB',
                'host.test Restored /tmp/x/iobroker-restore/b.tar.gz',
            ],
        );
        assert.equal(log.closed, true);
    });

    it('logs a failed restore with the end of its output, and starts anyway', async () => {
        await writeConfig({ restoreOnStart: true });

        await start(() =>
            Promise.reject(
                Object.assign(new Error('Command failed: node iobroker.js _restoreOnStart'), {
                    stdout: 'Restoring /media/STICK/iobroker-restore/b.tar.gz',
                    stderr: 'The current version of js-controller differs from the version in the backup.',
                }),
            ),
        );

        const error = log.lines.find(line => line.level === 'error');
        assert.ok(error);
        assert.match(error.message, /^host\.test The restore on the start failed, it is tried again on the next start/);
        assert.match(error.message, /differs from the version in the backup/);
        assert.equal(log.closed, true);
    });

    it('says when the restore was killed after its timeout', async () => {
        await writeConfig({ restoreOnStart: true });

        await start(() => Promise.reject(Object.assign(new Error('Command failed'), { killed: true })));

        const error = log.lines.find(line => line.level === 'error');
        assert.ok(error);
        assert.match(
            error.message,
            new RegExp(`did not finish within ${RESTORE_ON_START_TIMEOUT_MS / 60_000} minutes`),
        );
    });
});
