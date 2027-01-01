import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { cleanErrors, databaseAnswers, settlesBefore } from '@/lib/controller/helpers.js';
import { silentLogger } from '@/lib/controller/testing.test-utils.js';
import type { Process } from '@/lib/controller/types.js';

describe('settlesBefore', () => {
    it('is true for a promise that resolves before the deadline', async () => {
        assert.equal(await settlesBefore(wait(10), Date.now() + 1_000), true);
    });

    it('is true for a promise that rejects before the deadline', async () => {
        assert.equal(await settlesBefore(Promise.reject(new Error('no database')), Date.now() + 1_000), true);
    });

    it('is false for a promise still pending at the deadline, without waiting for it', async () => {
        const start = Date.now();
        assert.equal(await settlesBefore(new Promise(() => {}), start + 50), false);
        assert.ok(Date.now() - start < 1_000);
    });

    it('is true for a settled promise even if the deadline has passed', async () => {
        assert.equal(await settlesBefore(Promise.resolve(), Date.now() - 1_000), true);
    });

    it('does not leave a rejection after the deadline unhandled', async () => {
        const unhandled: unknown[] = [];
        const onUnhandled = (reason: unknown): void => {
            unhandled.push(reason);
        };
        process.on('unhandledRejection', onUnhandled);
        try {
            const late = wait(30).then(() => {
                throw new Error('answered too late');
            });
            assert.equal(await settlesBefore(late, Date.now() + 5), false);
            await wait(60);
            assert.deepEqual(unhandled, []);
        } finally {
            process.off('unhandledRejection', onUnhandled);
        }
    });
});

describe('databaseAnswers', () => {
    const remote = { getStatus: () => ({ server: false }) };
    const local = { getStatus: () => ({ server: true }) };

    it('does not wait for a remote database past the deadline', async () => {
        const start = Date.now();
        assert.equal(await databaseAnswers(remote, new Promise(() => {}), start + 50), false);
        assert.ok(Date.now() - start < 1_000);
    });

    it('treats a missing client like a remote database', async () => {
        assert.equal(await databaseAnswers(null, new Promise(() => {}), Date.now() + 20), false);
    });

    it('waits for a database server in this process past the deadline, as it writes its data', async () => {
        const start = Date.now();
        assert.equal(await databaseAnswers(local, wait(150), start + 20), true);
        assert.ok(Date.now() - start >= 140);
    });

    it('counts an error of a database server in this process as an answer', async () => {
        assert.equal(await databaseAnswers(local, Promise.reject(new Error('cannot write')), Date.now()), true);
    });
});

describe('cleanErrors', () => {
    const TLS_WARNING =
        "(node:5712) Warning: Setting the NODE_TLS_REJECT_UNAUTHORIZED environment variable to '0' makes TLS connections and HTTPS requests insecure by disabling certificate verification.";
    const HINT = '(Use `node --trace-warnings ...` to show where the warning was created)';

    /**
     * Log a stderr output and return the level and text of every logged line
     *
     * @param lines The lines of the output
     */
    function logOutput(...lines: string[]): [level: string, line: string][] {
        const logged: [string, string][] = [];
        const log = (level: string) => (message: string) => {
            logged.push([level, message.replace('host.test Caught by controller[0]: ', '')]);
        };

        cleanErrors({
            procObj: { errors: [{ ts: Date.now(), text: `${lines.join('\n')}\n` }] } as Process,
            now: null,
            doOutput: true,
            logger: silentLogger({ warn: log('warn'), error: log('error') }),
            logPrefix: 'host.test',
        });

        return logged;
    }

    it('logs a warning of Node.js and its hint as warning (#3806)', () => {
        assert.deepEqual(logOutput(TLS_WARNING, HINT), [
            ['warn', TLS_WARNING],
            ['warn', HINT],
        ]);
    });

    it('logs a warning with a code as warning', () => {
        const warning =
            '(node:5712) [DEP0040] DeprecationWarning: The `punycode` module is deprecated. Please use a userland alternative instead.';
        const hint = '(Use `node --trace-deprecation ...` to show where the warning was created)';

        assert.deepEqual(logOutput(warning, hint), [
            ['warn', warning],
            ['warn', hint],
        ]);
    });

    it('logs a further warning, which has no hint, as warning', () => {
        const warning =
            '(node:5712) ExperimentalWarning: SQLite is an experimental feature and might change at any time';

        assert.deepEqual(logOutput(warning), [['warn', warning]]);
    });

    it('logs an unhandled rejection as error', () => {
        const lines = ['(node:5712) UnhandledPromiseRejectionWarning: Error: crash', '    at main.js:1:16'];

        assert.deepEqual(
            logOutput(...lines),
            lines.map(line => ['error', line]),
        );
    });

    it('logs an error with its stack trace after a warning as error', () => {
        const error = [
            '/opt/iobroker/node_modules/iobroker.test/main.js:1',
            "throw new Error('crash');",
            '^',
            'Error: crash',
            '    at Object.<anonymous> (/opt/iobroker/node_modules/iobroker.test/main.js:1:7)',
            '    at node:internal/main/run_main_module:36:49',
            'Node.js v22.23.4',
        ];

        assert.deepEqual(logOutput(TLS_WARNING, HINT, ...error), [
            ['warn', TLS_WARNING],
            ['warn', HINT],
            ...error.map(line => ['error', line]),
        ]);
    });
});
