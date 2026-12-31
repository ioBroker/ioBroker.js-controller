import assert from 'node:assert/strict';
import { spawnSync, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { cleanErrors, databaseAnswers, settlesBefore } from '@/lib/controller/helpers.js';
import { silentLogger } from '@/lib/controller/testing.test-utils.js';
import type { ErrorOutput, Process } from '@/lib/controller/types.js';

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
    const HINT = '(Use `node --trace-warnings ...` to show where the warning was created)';

    /**
     * Create a process, only with what is needed to read its output
     *
     * @param args The arguments for Node.js it was started with
     */
    function createChild(...args: string[]): ChildProcess {
        const mainFile = path.resolve('main.js');
        return { spawnargs: [process.execPath, ...args, mainFile, '--instance', '0'] } as ChildProcess;
    }

    /**
     * Create the stored stderr output of a process
     *
     * @param child The process
     * @param chunks The output in the parts in which it was received
     */
    function outputOf(child: ChildProcess, ...chunks: string[]): ErrorOutput[] {
        return chunks.map(text => ({ ts: Date.now(), text, child }));
    }

    /**
     * Log the stored stderr output of a process and return the level and text of every logged line
     *
     * @param procObj The process with the output
     */
    function logErrorsOf(procObj: Process): [level: string, line: string][] {
        const logged: [string, string][] = [];
        const log = (level: string) => (message: string) => {
            logged.push([level, message.replace(/^host\.test Caught by controller\[\d+\]: /, '')]);
        };

        cleanErrors({
            procObj,
            now: null,
            doOutput: true,
            logger: silentLogger({ warn: log('warn'), error: log('error') }),
            logPrefix: 'host.test',
        });

        return logged;
    }

    /**
     * Log a stderr output and return the level and text of every logged line
     *
     * @param chunks The output in the parts in which it was received
     */
    function logOutput(...chunks: string[]): [level: string, line: string][] {
        return logErrorsOf({ errors: outputOf(createChild(), ...chunks) } as Process);
    }

    /**
     * Run a script with this Node.js version and return its stderr output
     *
     * @param script The code to run
     * @param args Arguments for Node.js
     */
    function stderrOf(script: string, ...args: string[]): string {
        const env = { ...process.env, NODE_OPTIONS: '', NODE_NO_WARNINGS: '' };
        const { stderr } = spawnSync(process.execPath, [...args, '-e', script], { encoding: 'utf8', env });
        // the lines can end with CRLF on Windows
        return stderr.replace(/\r\n/g, '\n');
    }

    it('logs a warning of Node.js and its hint as warning (#3806)', () => {
        const warning =
            "(node:19838) Warning: Setting the NODE_TLS_REJECT_UNAUTHORIZED environment variable to '0' makes TLS connections and HTTPS requests insecure by disabling certificate verification.";

        const expected = [
            ['warn', warning],
            ['warn', HINT],
        ];
        assert.deepEqual(logOutput(`${warning}\n${HINT}\n`), expected);
        assert.deepEqual(logOutput(`${warning}\n`, `${HINT}\n`), expected);
    });

    it('logs all lines of the warnings of the running Node.js version as warning', () => {
        const outputs = [
            stderrOf("process.emitWarning('old', { type: 'DeprecationWarning', code: 'DEP0', detail: 'more' })"),
            stderrOf("process.emitWarning('new', 'ExperimentalWarning')", '--trace-warnings'),
            stderrOf("process.emitWarning('first\\nsecond\\n\\nthird')", '--trace-warnings'),
        ];

        for (const output of outputs) {
            const logged = logOutput(output);
            assert.ok(logged.length > 2, output);
            assert.deepEqual(
                logged.filter(([level]) => level !== 'warn'),
                [],
            );
        }
    }).timeout(10_000);

    it('logs an error after a warning as error', () => {
        const logged = logOutput(
            stderrOf("process.emitWarning('careful'); setImmediate(() => { throw new Error('crash'); })"),
        );

        assert.deepEqual(
            logged.slice(0, 2).map(([level]) => level),
            ['warn', 'warn'],
        );
        assert.ok(logged.some(([, line]) => line === 'Error: crash'));
        assert.ok(logged.some(([, line]) => line.startsWith('    at ')));
        assert.ok(logged.slice(2).every(([level]) => level === 'error'));
    }).timeout(10_000);

    it('logs an error between two warnings as error', () => {
        const output = stderrOf(
            `process.emitWarning('old', 'DeprecationWarning');
            setImmediate(() => {
                console.error(new Error('genuine'));
                process.stderr.write('progress: ');
                process.emitWarning('careful');
            });`,
            '--trace-deprecation',
        );
        const logged = logOutput(output);
        const start = logged.findIndex(([, line]) => line === 'Error: genuine');
        const errors = logged.slice(start, -1);

        assert.ok(start > 1, output);
        assert.ok(logged.slice(0, start).every(([level]) => level === 'warn'));
        assert.ok(errors.length > 2, output);
        assert.match(errors.at(-1)![1], /^progress: \(node:\d+\) Warning: careful$/);
        assert.ok(errors.every(([level]) => level === 'error'));
        assert.deepEqual(logged.at(-1), ['warn', HINT]);
    }).timeout(10_000);

    it('ends a warning with several lines at its stack trace', () => {
        assert.deepEqual(
            logOutput(
                '(node:1) Warning: first\nsecond\n    at a.js:1:1\n    at b.js:1:1\nError: genuine\n    at c.js:1:1\n',
            ),
            [
                ['warn', '(node:1) Warning: first'],
                ['warn', 'second'],
                ['warn', '    at a.js:1:1'],
                ['warn', '    at b.js:1:1'],
                ['error', 'Error: genuine'],
                ['error', '    at c.js:1:1'],
            ],
        );
    });

    it('does not take an error for a part of the warning before it', () => {
        const warning = '(node:1) Warning: later';

        for (const error of ['Error: genuine', 'TypeError [ERR_X]: genuine', 'request failed Error: genuine']) {
            for (const end of ['', `${HINT}\n`]) {
                assert.deepEqual(logOutput(`${warning}\n${error}\n    at main.js:1:1\n${end}`), [
                    ['warn', warning],
                    ['error', error],
                    ['error', '    at main.js:1:1'],
                    ...(end ? [['warn', HINT]] : []),
                ]);
            }
        }
    });

    it('logs the lines after a warning as error if the process has printed the hint before', () => {
        const first = `(node:1) Warning: first\n${HINT}\n`;
        const later = '(node:1) Warning: later\nCustomFailure: genuine\n    at main.js:1:1\n';
        const expected = [
            ['warn', '(node:1) Warning: later'],
            ['error', 'CustomFailure: genuine'],
            ['error', '    at main.js:1:1'],
        ];

        assert.deepEqual(logOutput(first + later).slice(2), expected);
        assert.deepEqual(logOutput(first, later).slice(2), expected);

        // the hint is known even if its output is too old to be logged, or was already removed
        const old = Date.now() - 60_000;
        for (const removeFirst of [false, true]) {
            const child = createChild();
            const procObj = {
                errors: [
                    { ts: old, text: first, child },
                    { ts: old, text: 'old\n', child },
                    { ts: Date.now(), text: later, child },
                ],
            } as Process;
            if (removeFirst) {
                cleanErrors({ procObj, now: null, logger: silentLogger(), logPrefix: 'host.test' });
                assert.equal(procObj.errors!.length, 2);
            }
            assert.deepEqual(logErrorsOf(procObj), expected);
        }
    });

    it('knows the hint after its removal wherever it was split', () => {
        const first = `(node:1) Warning: first\n${HINT}\n`;
        const later = '(node:1) Warning: later\nCustomFailure: genuine\n    at main.js:1:1\n';
        const old = Date.now() - 31_000;

        for (let i = 1; i < first.length; i++) {
            const child = createChild();
            const other = createChild();
            const procObj = {
                errors: [
                    { ts: old, text: first.slice(0, i), child },
                    { ts: old, text: 'of another process\n', child: other },
                    { ts: old, text: first.slice(i), child },
                ],
            } as Process;

            // the last outdated part is only removed when there is a newer one
            cleanErrors({ procObj, now: null, logger: silentLogger(), logPrefix: 'host.test' });
            assert.equal(procObj.errors!.length, 1);
            procObj.errors!.push({ ts: old, text: 'old\n', child });
            cleanErrors({ procObj, now: Date.now() + 1_000, logger: silentLogger(), logPrefix: 'host.test' });
            assert.deepEqual(
                procObj.errors!.map(({ text }) => text),
                ['old\n'],
            );

            procObj.errors!.push(...outputOf(child, later));
            assert.deepEqual(
                logErrorsOf(procObj),
                [
                    ['warn', '(node:1) Warning: later'],
                    ['error', 'CustomFailure: genuine'],
                    ['error', '    at main.js:1:1'],
                ],
                `split at ${i}`,
            );
        }
    });

    it('finds the stack trace of a long warning which is received in two parts', () => {
        const message = `(node:1) Warning: ${'a long line of the message\n'.repeat(3_500)}`;
        const stack = '    at a.js:1:1\n    at b.js:1:1\n';
        const logged = logOutput(message, `${stack}Error: genuine\n    at c.js:1:1\n`);

        assert.equal(logged.length, 3_504);
        assert.deepEqual(
            logged.filter(([level]) => level === 'error').map(([, line]) => line),
            ['Error: genuine', '    at c.js:1:1'],
        );
    });

    it('logs the same text as warning wherever the output is split', () => {
        const output = `progress\n(node:1) Warning: first\nsecond\n    at a.js:1:1\nError: genuine\n    at b.js:1:1\n(node:1) [DEP1] DeprecationWarning: old\n${HINT}\nend\n`;
        const textOf = (logged: [string, string][], wanted: string): string =>
            logged.map(([level, line]) => (level === wanted ? line : '')).join('');
        const whole = logOutput(output);

        assert.equal(
            textOf(whole, 'warn'),
            `(node:1) Warning: firstsecond    at a.js:1:1(node:1) [DEP1] DeprecationWarning: old${HINT}`,
        );
        for (let i = 1; i < output.length; i++) {
            const logged = logOutput(output.slice(0, i), output.slice(i));
            for (const level of ['warn', 'error']) {
                assert.equal(textOf(logged, level), textOf(whole, level), `split at ${i}`);
            }
        }
    });

    it('does not use what the process before a restart has printed', () => {
        const before = `(node:1) Warning: before\n${HINT}\nnot finished`;
        const after = '(node:2) Warning: first\nsecond\n    at a.js:1:1\n';
        const old = Date.now() - 60_000;

        for (const ts of [Date.now(), old]) {
            const stopped = createChild();
            const procObj = {
                process: stopped,
                errors: [
                    { ts, text: before, child: stopped },
                    { ts, text: '', child: stopped },
                ],
            } as Process;

            // some exit codes, e.g. `START_IMMEDIATELY_AFTER_STOP`, do not log the output
            cleanErrors({ procObj, now: null, doOutput: false, logger: silentLogger(), logPrefix: 'host.test' });
            assert.equal(procObj.errors!.length, ts === old ? 1 : 2);

            procObj.process = createChild('--trace-warnings');
            procObj.errors!.push(...outputOf(procObj.process, after));
            assert.deepEqual(logErrorsOf(procObj).slice(ts === old ? 0 : 3), [
                ['warn', '(node:2) Warning: first'],
                ['warn', 'second'],
                ['warn', '    at a.js:1:1'],
            ]);
        }
    });

    it('logs a deprecation with several lines as warning if it is traced after a warning which is not', () => {
        const output = stderrOf(
            `process.emitWarning('careful');
            process.emitWarning('first\\nsecond', 'DeprecationWarning');
            setImmediate(() => console.error(new Error('genuine')));`,
            '--trace-deprecation',
        );
        const logged = logErrorsOf({ errors: outputOf(createChild('--trace-deprecation'), output) } as Process);
        const start = logged.findIndex(([, line]) => line === 'Error: genuine');

        assert.deepEqual(logged[1], ['warn', HINT]);
        assert.deepEqual(logged[3], ['warn', 'second']);
        assert.match(logged[4][1], /^ {4}at /);
        assert.ok(start > 4, output);
        assert.ok(logged.every(([level], i) => level === (i < start ? 'warn' : 'error')));
    }).timeout(10_000);

    it('only expects a stack trace after the hint for a deprecation of a process which traces them', () => {
        const further = 'second\n    at main.js:1:1\n';
        const levelsOf = (type: string, ...args: string[]): string[] => {
            const output = `(node:1) Warning: first\n${HINT}\n(node:1) ${type}: later\n${further}`;
            return logErrorsOf({ errors: outputOf(createChild(...args), output) } as Process)
                .slice(2)
                .map(([level]) => level);
        };
        const options = process.env.NODE_OPTIONS;

        try {
            delete process.env.NODE_OPTIONS;
            assert.deepEqual(levelsOf('DeprecationWarning'), ['warn', 'error', 'error']);
            assert.deepEqual(levelsOf('Warning', '--trace-deprecation'), ['warn', 'error', 'error']);
            assert.deepEqual(levelsOf('DeprecationWarning', '--trace-deprecation'), ['warn', 'warn', 'warn']);
            process.env.NODE_OPTIONS = '--trace-deprecation';
            assert.deepEqual(levelsOf('DeprecationWarning'), ['warn', 'warn', 'warn']);
        } finally {
            if (options === undefined) {
                delete process.env.NODE_OPTIONS;
            } else {
                process.env.NODE_OPTIONS = options;
            }
        }
    });

    it('reads `--trace-deprecation` like Node.js does', () => {
        const output = `(node:1) Warning: first\n${HINT}\n(node:1) DeprecationWarning: later\nsecond\n    at main.js:1:1\n`;
        const options = process.env.NODE_OPTIONS;
        const cases: [nodeOptions: string, args: string[], isTraced: boolean][] = [
            ['--trace-deprecation --no-trace-deprecation', [], false],
            ['--no-trace-deprecation --trace-deprecation', [], true],
            ['--trace-deprecation', ['--no-trace-deprecation'], false],
            ['--no-trace-deprecation', ['--trace-deprecation'], true],
            ['', ['--trace-deprecation', '--no-trace-deprecation'], false],
            ['', ['--no-trace-deprecation', '--trace-deprecation'], true],
            ['--trace_deprecation', [], true],
            ['--trace-deprecation', ['--no_trace_deprecation'], false],
            ['--no_trace_deprecation', ['--trace_deprecation'], true],
            ['"--trace-deprecation"', [], true],
            // Node.js accepts a value, but only the name counts
            ['--trace-deprecation --no-trace-deprecation=true', [], false],
            ['--trace-deprecation --no-trace-deprecation=false', [], false],
            ['--trace-deprecation=false', [], true],
            ['', ['--no-trace-deprecation', '--trace_deprecation=false'], true],
            // quotes keep a value together, and only a backslash within them escapes
            ['--title="--trace-deprecation"', [], false],
            ['--title="adapter --trace-deprecation"', [], false],
            ['--title="adapter \\" --trace-deprecation"', [], false],
            ['--title=adapter\\ --trace-deprecation', [], true],
            // the value of an option is not the main file
            ['', ['--title', 'adapter', '--trace-deprecation'], true],
            ['--trace-deprecation', ['--title', path.resolve('adapter'), '--no-trace-deprecation'], false],
        ];

        try {
            for (const [nodeOptions, args, isTraced] of cases) {
                process.env.NODE_OPTIONS = nodeOptions;
                const name = JSON.stringify([nodeOptions, ...args]);
                const { stdout } = spawnSync(process.execPath, [...args, '-p', '!!process.traceDeprecation'], {
                    encoding: 'utf8',
                });
                assert.equal(stdout.trim(), String(isTraced), `Node.js with ${name}`);

                const further = isTraced ? 'warn' : 'error';
                assert.deepEqual(
                    logErrorsOf({ errors: outputOf(createChild(...args), output) } as Process)
                        .slice(2)
                        .map(([level]) => level),
                    ['warn', further, further],
                    name,
                );
            }

            // an argument for the main file is not for Node.js
            process.env.NODE_OPTIONS = '';
            const child = createChild();
            child.spawnargs.push('--trace-deprecation');
            assert.deepEqual(logErrorsOf({ errors: outputOf(child, output) } as Process).slice(3), [
                ['error', 'second'],
                ['error', '    at main.js:1:1'],
            ]);
        } finally {
            if (options === undefined) {
                delete process.env.NODE_OPTIONS;
            } else {
                process.env.NODE_OPTIONS = options;
            }
        }
    }).timeout(30_000);

    it('logs everything else as error', () => {
        for (const line of [
            'Error: connect ECONNREFUSED 127.0.0.1:1883',
            'Warning: printed by the adapter',
            'Error: failed after (node:1) Warning: text',
            '(node:1) Error: emitted as warning',
        ]) {
            assert.deepEqual(logOutput(`${line}\n    at main.js:1:1\n`), [
                ['error', line],
                ['error', '    at main.js:1:1'],
            ]);
        }
    });

    it('logs an unhandled rejection as error, even if Node.js reports it as warning', () => {
        const logged = logOutput(stderrOf("Promise.reject(new Error('boom'))", '--unhandled-rejections=warn'));

        assert.match(logged[0][1], /UnhandledPromiseRejectionWarning: Error: boom$/);
        assert.ok(logged.every(([level, line]) => level === (line === HINT ? 'warn' : 'error')));
    }).timeout(10_000);
});
