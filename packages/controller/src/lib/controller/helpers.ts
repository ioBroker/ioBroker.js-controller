import type cp from 'node:child_process';
import path from 'node:path';
import fs from 'fs-extra';
import { EXIT_CODES } from '@iobroker/js-controller-common';
import type { ControllerLogger, ErrorOutput, Process, RebuildArgs } from '@/lib/controller/types.js';

/**
 * Get the error text from an exit code
 *
 * @param code exit code
 */
export function getErrorText(code: number): string {
    return EXIT_CODES[code];
}

/** Options for `logWriteErrors` */
export interface LogWriteErrorsOptions {
    /** The pending write operations, kept running concurrently */
    writes: Promise<unknown>[];
    /** Context prepended to the error log if a write rejects */
    errorText: string;
    /** The logger to write the errors to */
    logger: ControllerLogger;
    /** Prefix of all log messages */
    logPrefix: string;
}

/**
 * Run fire-and-forget database writes in parallel and log any that reject.
 *
 * @param options The pending writes and the logging context
 */
export function logWriteErrors(options: LogWriteErrorsOptions): void {
    const { writes, errorText, logger, logPrefix } = options;

    /**
     * Wait for all writes and log the ones which have failed
     */
    const awaitWrites = async (): Promise<void> => {
        const results = await Promise.allSettled(writes);

        for (const result of results) {
            if (result.status === 'rejected') {
                logger.error(`${logPrefix} ${errorText}: ${result.reason}`);
            }
        }
    };

    awaitWrites().catch(e => logger.error(`${logPrefix} ${errorText}: ${e.message}`));
}

/**
 * First line of a warning of Node.js on stderr, e.g. `(node:123) [DEP0040] DeprecationWarning: ...`.
 * An unhandled rejection is an error, even if `--unhandled-rejections=warn` lets Node.js report it as a warning.
 */
const NODE_WARNING_REGEX = /^\(node:\d+\) (?:\[[^\]]+\] )?(?!UnhandledPromiseRejectionWarning)\w*Warning: /;

/** The hint which Node.js adds as last line to the first warning of a process whose origin it does not trace */
const NODE_WARNING_HINT_REGEX =
    /^\(Use `.+ --trace-(?:warnings|deprecation) \.\.\.` to show where the warning was created\)/m;

/** First line of a warning which Node.js also traces with `--trace-deprecation` */
const NODE_DEPRECATION_REGEX = /^\(node:\d+\) (?:\[[^\]]+\] )?DeprecationWarning: /;

/** A line of a stack trace */
const STACK_FRAME_REGEX = /^ {4}at /;

/** A line which starts another output: a further warning or an error, also after other text in the same line */
const OTHER_OUTPUT_REGEX = /\(node:\d+\) |(?:Error|Exception)(?: \[\w+\])?(?::|\s*$)/;

/**
 * Find the last line of a warning of Node.js
 *
 * The message can have several lines. Only a stack trace or the hint marks its end. If there is none of them, only the
 * first line is known to belong to the warning, and the lines after it could be an error.
 *
 * @param lines The lines of the output
 * @param start The index of the first line of the warning
 * @param isUntraced Whether the warning has neither a hint nor a stack trace, so a stack trace further down is of an error
 */
function findEndOfWarning(lines: string[], start: number, isUntraced: boolean): number {
    for (let i = start + 1; i < lines.length; i++) {
        if (NODE_WARNING_HINT_REGEX.test(lines[i])) {
            return i;
        }

        if (STACK_FRAME_REGEX.test(lines[i])) {
            // directly after the first line it is of the warning in any case, e.g. with `process.traceDeprecation`
            if (isUntraced && i > start + 1) {
                return start;
            }
            const end = lines.findIndex((line, k) => k > i && !STACK_FRAME_REGEX.test(line));
            return end === -1 ? lines.length - 1 : end - 1;
        }

        if (OTHER_OUTPUT_REGEX.test(lines[i])) {
            return start;
        }
    }

    return start;
}

/**
 * Split `NODE_OPTIONS` into arguments like Node.js does
 *
 * Only double quotes keep spaces together, and a backslash only escapes within them
 *
 * @param options The value of `NODE_OPTIONS`
 */
function splitNodeOptions(options: string): string[] {
    const args = options.match(/(?:[^ "]|"(?:\\.|[^"\\])*")+/gs) ?? [];
    return args.map(arg =>
        arg.replace(/"((?:\\.|[^"\\])*)"/gs, (_match, quoted: string) => quoted.replace(/\\(.)/gs, '$1')),
    );
}

/**
 * Check if a process was started with `--trace-deprecation`
 *
 * It then prints deprecations with a stack trace, but other warnings without one
 *
 * @param child The process
 */
function tracesDeprecations(child: cp.ChildProcess): boolean {
    // the processes inherit the environment of the controller
    const envArgs = splitNodeOptions(process.env.NODE_OPTIONS ?? '');
    // Node.js is always started with the absolute path of the main file, and no argument for the main file is a path.
    // The first argument without dashes could also be the value of an option, e.g. of `-r tsx/cjs`
    const mainFile = child.spawnargs.findLastIndex(arg => path.isAbsolute(arg));

    // The last one counts. Node.js also accepts underscores, and a value like `=false`, but it ignores the value
    return (
        [...envArgs, ...child.spawnargs.slice(1, mainFile)]
            .map(arg => arg.split('=', 1)[0].replaceAll('_', '-'))
            .findLast(arg => arg === '--trace-deprecation' || arg === '--no-trace-deprecation') ===
        '--trace-deprecation'
    );
}

/**
 * Find the lines of the stderr output which belong to warnings of Node.js
 *
 * A long warning is received in several parts, so all parts of a process are read as one text
 *
 * @param errors The received parts of the output
 * @param hintChild The process which has printed the hint before this output
 * @returns For every part, whether each of its lines belongs to a warning
 */
function findNodeWarnings(errors: ErrorOutput[], hintChild?: cp.ChildProcess): Map<ErrorOutput, boolean[]> {
    const result = new Map<ErrorOutput, boolean[]>();

    for (const child of new Set(errors.map(error => error.child))) {
        const parts = errors.filter(error => error.child === child);
        const lines = parts
            .map(({ text }) => text)
            .join('')
            .split('\n');
        let hintSeen = child === hintChild;
        let end = -1;

        const isWarning = lines.map((line, i) => {
            if (i > end && NODE_WARNING_REGEX.test(line)) {
                const isTraced = NODE_DEPRECATION_REGEX.test(line) && tracesDeprecations(child);
                end = findEndOfWarning(lines, i, hintSeen && !isTraced);
            }
            const isHint = NODE_WARNING_HINT_REGEX.test(line);
            hintSeen ||= isHint;
            return isHint || i <= end;
        });

        let first = 0;
        for (const part of parts) {
            // the last line of a part can go on in the next one
            const last = first + part.text.split('\n').length - 1;
            result.set(part, isWarning.slice(first, last + 1));
            first = last;
        }
    }

    return result;
}

/**
 * Remove the oldest parts of the stderr output, but remember which process has already printed the hint
 *
 * @param procObj The process with the output
 * @param count How many parts should be removed
 */
function removeOldestErrors(procObj: Process, count: number): void {
    const errors = procObj.errors!;
    const removed = errors.slice(0, count);

    for (const child of new Set(removed.map(error => error.child))) {
        const textOf = (parts: ErrorOutput[]): string =>
            parts
                .filter(part => part.child === child)
                .map(({ text }) => text)
                .join('');
        // the hint can go on in the parts which are kept
        const hintStart = textOf(errors).search(NODE_WARNING_HINT_REGEX);

        if (hintStart !== -1 && hintStart < textOf(removed).length) {
            procObj.warningHintChild = child;
        }
    }

    errors.splice(0, count);
}

/** Options for `cleanErrors` */
export interface CleanErrorsOptions {
    /** The process whose errors should be cleaned */
    procObj: Process;
    /** The current timestamp in ms, or null to determine it */
    now: number | null;
    /** Whether the remaining errors should be written to the log */
    doOutput?: boolean;
    /** The logger to write the errors to */
    logger: ControllerLogger;
    /** Prefix of all log messages */
    logPrefix: string;
}

/**
 * Remove outdated error entries of a process and optionally log the remaining ones
 *
 * @param options The process to clean and the logging context
 */
export function cleanErrors(options: CleanErrorsOptions): void {
    const { procObj, doOutput, logger, logPrefix } = options;

    if (!procObj || !procObj.errors || !procObj.errors.length || procObj.startedAsCompactGroup) {
        return;
    }

    const now = options.now || Date.now();

    if (!doOutput && procObj.lastCleanErrors && now - procObj.lastCleanErrors < 1_000) {
        return;
    }

    procObj.lastCleanErrors = now;

    // output of errors into log
    if (doOutput) {
        const warnings = findNodeWarnings(procObj.errors, procObj.warningHintChild);
        for (let i = 0; i < procObj.errors.length; i++) {
            if (procObj.errors[i] && now - procObj.errors[i].ts < 30_000 && procObj.errors[i].text) {
                const lines = procObj.errors[i].text
                    .replace('\x1B[31merror\x1B[39m:', '')
                    .replace('\x1B[34mdebug\x1B[39m:', 'debug:')
                    .split('\n');
                const isWarning = warnings.get(procObj.errors[i])!;
                for (let k = 0; k < lines.length; k++) {
                    if (lines[k]) {
                        logger[isWarning[k] ? 'warn' : 'error'](`${logPrefix} Caught by controller[${i}]: ${lines[k]}`);
                    }
                }
            }
        }
        procObj.errors = [];
    } else {
        // delete to old errors
        for (let e = procObj.errors.length - 1; e >= 0; e--) {
            if (now - procObj.errors[e].ts > 30_000) {
                removeOldestErrors(procObj, e);
                break;
            }
        }
    }
}

/** Options for `determineRebuildArgsFromLog` */
export interface DetermineRebuildArgsOptions {
    /** The log text of the crashed adapter */
    text: string;
    /** The logger to write potential errors to */
    logger: ControllerLogger;
    /** Prefix of all log messages */
    logPrefix: string;
}

/**
 * Parses out the rebuild path, name and version from an error log
 *
 * @param options The log text and the logging context
 */
export function determineRebuildArgsFromLog(options: DetermineRebuildArgsOptions): RebuildArgs | undefined {
    const { text, logger, logPrefix } = options;
    let matches;

    // Try to get a path for this case after a →
    if (text.includes('Could not locate the bindings file.')) {
        matches = text.match(/→ (.+)$/gm);
        if (matches) {
            matches.shift(); // we need to remove the first element from match
        }
    }

    // else, extract a rebuild path the standard way - it is always
    // between the only two single quotes
    if (!matches) {
        matches = text.match(/'.+'/g);
    }

    if (matches) {
        // We only check the first path like entry
        // remove the quotes
        let rebuildPath = matches[0].replace(/'/g, '');
        if (path.isAbsolute(rebuildPath)) {
            // we have found a module which needs rebuild - we need to find the deepest pack.json
            rebuildPath = path.dirname(rebuildPath);
            const rootDir = path.parse(process.cwd()).root;

            while (rebuildPath !== rootDir) {
                const packPath = path.join(rebuildPath, 'package.json');
                if (fs.pathExistsSync(packPath)) {
                    try {
                        const packJson = fs.readJsonSync(packPath);
                        // step outside the module dir itself
                        rebuildPath = path.join(rebuildPath, '..');

                        return { path: rebuildPath, module: packJson.name, version: packJson.version };
                    } catch (e) {
                        logger.error(`${logPrefix} Could not determine rebuild arguments: ${e.message}`);
                        return;
                    }
                } else {
                    rebuildPath = path.join(rebuildPath, '..');
                }
            }
        }
    }
}

/**
 * Waits for a promise, but not past a deadline
 *
 * A rejection counts as settled: the caller only wants to know whether waiting any longer makes sense
 *
 * @param promise what to wait for
 * @param deadline time (as `Date.now()`) after which not to wait any longer
 * @returns false if the promise is still pending at the deadline
 */
export async function settlesBefore(promise: Promise<unknown>, deadline: number): Promise<boolean> {
    let timer: NodeJS.Timeout | undefined;
    const expired = new Promise<false>(resolve => {
        timer = setTimeout(() => resolve(false), Math.max(0, deadline - Date.now()));
    });

    try {
        return await Promise.race([
            promise.then(
                () => true,
                () => true,
            ),
            expired,
        ]);
    } finally {
        clearTimeout(timer);
    }
}

/** What `databaseAnswers` needs to know of a database client */
export interface StatusOfDatabase {
    /** Says whether the server of the database runs in this process */
    getStatus(): { server: boolean };
}

/**
 * Waits for a step of the shutdown that needs a database
 *
 * A remote database (Redis) may not answer at all, so it is waited for only up to the deadline. The server of a jsonl
 * or file database runs in this process and always answers, but it writes its data to disk when it is destroyed:
 * that may take longer on a slow disk and must not be cut short by exiting, so it is waited for as long as it takes.
 *
 * @param db the client of the database the step needs
 * @param promise the step
 * @param deadline time (as `Date.now()`) after which not to wait any longer for a remote database
 * @returns false if a remote database did not answer before the deadline; errors count as an answer, as the shutdown
 * goes on anyway
 */
export async function databaseAnswers(
    db: StatusOfDatabase | null | undefined,
    promise: Promise<unknown>,
    deadline: number,
): Promise<boolean> {
    if (!db?.getStatus().server) {
        return settlesBefore(promise, deadline);
    }
    try {
        await promise;
    } catch {
        // ignore, the shutdown goes on
    }
    return true;
}
