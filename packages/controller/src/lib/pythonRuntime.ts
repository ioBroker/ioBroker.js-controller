/**
 * Support for adapters written in Python.
 *
 * Everything Python-specific lives here so that `main.ts` keeps a single, small
 * branch and the Node start path stays bit-for-bit what it was. An adapter is
 * treated as Python only when its `common.platform` says so; with the default
 * `Javascript/Node.js` nothing in this module is ever reached.
 *
 * The division of labour is deliberate: this controller starts, supervises and
 * stops Python adapters exactly the way it does Node adapters -- the stop path
 * through the `sigKill` state, the `alive`/`uptime` telemetry and the restart
 * logic are already language-neutral. What it does *not* do is manage Python
 * environments. Creating a venv, resolving dependencies and installing packages
 * belong to the `py-controller` adapter, which owns the network access, the disk
 * usage and the UI that comes with them.
 *
 * The contract runs in exactly one direction: this controller starts a Python
 * instance only when its environment already exists. If it does not, the
 * instance is not started and the reason is logged; `py-controller` watches for
 * that, builds the environment and triggers the restart. That keeps the core
 * free of any knowledge about `pip` or `uv` -- it only ever checks whether a
 * directory is there.
 */

import { type ChildProcess, spawn } from 'node:child_process';
import fs from 'fs-extra';
import path from 'node:path';
import { tools } from '@iobroker/js-controller-common-db';

// Both live in common-db rather than here. `getInstanceIndicatorObjects` needs the same test --
// to leave out the two states that only mean something on V8 -- and a second spelling of "is this
// adapter Python" in a second package is exactly the kind of thing that drifts apart.
export { PYTHON_PLATFORM, isPythonAdapter } from '@iobroker/js-controller-common-db/tools';

/**
 * Name of the file `py-controller` writes next to a virtual environment once it has built it.
 * It records which adapter version the environment was built for, which is what makes an
 * environment that has fallen behind its adapter detectable without parsing any Python metadata.
 */
const STAMP_FILE = 'environment.json';

/** What `py-controller` records about an environment it has built */
export interface PythonEnvironmentStamp {
    /** `common.version` of the adapter the environment was built for */
    adapterVersion: string;
    /** Hash over the adapter's `pyproject.toml`, so edits without a version bump are noticed too */
    dependencyHash?: string;
    /** When the environment was built, ISO 8601 */
    builtAt?: string;
    /** Version of the interpreter in the environment */
    pythonVersion?: string;
    /**
     * Set while py-controller is replacing this environment, cleared when it succeeds.
     *
     * A rebuild empties the venv and fills it again. In between, the interpreter is already back
     * -- `uv venv --clear` recreates it in the first moment -- while `site-packages` is still
     * empty, and the stamp from the previous build still names the right version. Without this
     * flag both checks below pass and the adapter is started against an environment that has
     * nothing in it, which it reports as `ModuleNotFoundError` naming a package that was there a
     * second ago.
     *
     * It stays set if the rebuild is interrupted, which is the honest outcome: an environment
     * nobody finished building is one nothing should be started from until it is rebuilt.
     */
    building?: boolean;
}

/** Result of checking an adapter's Python environment */
export interface PythonEnvironment {
    /** Whether the environment is usable and the adapter may be started */
    ready: boolean;
    /** Absolute path to the interpreter inside the venv */
    interpreter: string;
    /** Root of this adapter's environment */
    envDir: string;
    /** Why the environment is unusable; only set when `ready` is false */
    reason?: string;
    /** The environment exists but was built for a different adapter version */
    stale?: boolean;
}

/** Module and working directory a Python adapter is started with */
export interface PythonEntryPoint {
    /** Module to run with `-m`, e.g. `pyexample` */
    module: string;
    /** Working directory the module is started from */
    cwd: string;
}

/**
 * Determine the interpreter path inside an adapter's environment
 *
 * @param adapterName name of the adapter without the `iobroker.` prefix
 */
export function getPythonInterpreter(adapterName: string): string {
    const venvDir = path.join(tools.getPythonEnvDir(adapterName), 'venv');

    return process.platform === 'win32'
        ? path.join(venvDir, 'Scripts', 'python.exe')
        : path.join(venvDir, 'bin', 'python');
}

/**
 * Check whether an adapter's Python environment can be used to start it
 *
 * Deliberately only a file system check plus the stamp `py-controller` leaves behind. Validating
 * the installed packages would mean knowing about `pip`, which is exactly the knowledge this side
 * of the contract does not want -- so instead the component that installed them says what it
 * installed them for, and this side only compares two version strings.
 *
 * An environment that is merely out of date is reported as not ready as well. Starting an adapter
 * against dependencies resolved for an older version of it produces failures far away from their
 * cause, which is worse than refusing with a clear reason.
 *
 * @param adapterName name of the adapter without the `iobroker.` prefix
 * @param expectedVersion `common.version` of the installed adapter; omit to skip the staleness check
 */
export async function checkPythonEnvironment(
    adapterName: string,
    expectedVersion?: string,
): Promise<PythonEnvironment> {
    const envDir = tools.getPythonEnvDir(adapterName);
    const interpreter = getPythonInterpreter(adapterName);

    try {
        // Executable, not merely there: an environment restored from a backup or copied without its
        // permissions has an interpreter that exists and fails the spawn with EACCES. Refusing here says
        // what is wrong; failing at spawn time says it far away from the cause.
        await fs.access(interpreter, fs.constants.X_OK);
    } catch (e) {
        return {
            ready: false,
            interpreter,
            envDir,
            reason:
                e.code === 'ENOENT'
                    ? `Python environment is missing (expected "${interpreter}"). ` +
                      'Install the "py-controller" adapter, which creates and maintains it.'
                    : `Python interpreter "${interpreter}" cannot be executed (${e.code}). ` +
                      'Check the permissions of the environment, or let the "py-controller" adapter rebuild it.',
        };
    }

    if (!expectedVersion) {
        return { ready: true, interpreter, envDir };
    }

    const stamp = await readEnvironmentStamp(adapterName);

    if (stamp === 'unreadable') {
        // A stamp that is there but cannot be read is the opposite of a legacy environment: something
        // wrote it and did not finish. Accepting it would walk straight into the half-built environment
        // the `building` flag below exists to keep instances out of.
        return {
            ready: false,
            interpreter,
            envDir,
            stale: true,
            reason:
                `Python environment has an unreadable "${STAMP_FILE}". ` +
                'The "py-controller" adapter rebuilds the environment and writes it again.',
        };
    }

    if (!stamp) {
        // Environments built before the stamp existed, or built by hand. Refusing to start those
        // would break working installations for no gain, so they are accepted and left to
        // py-controller to bring up to date.
        return { ready: true, interpreter, envDir };
    }

    if (stamp.building) {
        return {
            ready: false,
            interpreter,
            envDir,
            stale: true,
            reason:
                'Python environment is being rebuilt by the "py-controller" adapter. ' +
                'The instance starts by itself once that has finished.',
        };
    }

    if (stamp.adapterVersion !== expectedVersion) {
        return {
            ready: false,
            interpreter,
            envDir,
            stale: true,
            reason:
                `Python environment was built for version ${stamp.adapterVersion}, but ` +
                `${expectedVersion} is installed. The "py-controller" adapter rebuilds it.`,
        };
    }

    return { ready: true, interpreter, envDir };
}

/**
 * Read what `py-controller` recorded about an adapter's environment
 *
 * "There is none" and "there is one, but it makes no sense" are two different answers. Only the first is the
 * backward-compatible case of an environment built before the stamp existed; the second means somebody wrote
 * the file and did not finish - a torn write, or a `{ building: true }` written before the build knew what it
 * would produce - and starting against that environment is what the stamp is there to prevent.
 *
 * @param adapterName name of the adapter without the `iobroker.` prefix
 * @returns the stamp, `null` when there is none, `'unreadable'` when there is one that cannot be used
 */
export async function readEnvironmentStamp(adapterName: string): Promise<PythonEnvironmentStamp | 'unreadable' | null> {
    const stampFile = path.join(tools.getPythonEnvDir(adapterName), STAMP_FILE);

    try {
        const stamp: PythonEnvironmentStamp = await fs.readJSON(stampFile);

        return typeof stamp?.adapterVersion === 'string' || stamp?.building === true ? stamp : 'unreadable';
    } catch (e) {
        // Only a missing file is the legacy case
        return e.code === 'ENOENT' ? null : 'unreadable';
    }
}

/**
 * Read the start file of a Python adapter: `main` in its `package.json`, as for a Node.js adapter
 *
 * Read from disk on every start rather than taken from the instance object, so an adapter updated
 * on the fly starts with its new entry point.
 *
 * @param adapterDir directory the adapter is installed in
 * @returns the value of `main`, or `undefined` if it is not a string
 */
export async function readPythonMain(adapterDir: string): Promise<string | undefined> {
    const pack = await fs.readJSON(path.join(adapterDir, 'package.json'));
    return typeof pack?.main === 'string' ? pack.main : undefined;
}

/**
 * Derive the Python module to start from `main` in the adapter's `package.json`
 *
 * The convention is `python/<module>/__main__.py`, mirroring how the package is
 * laid out in the repository. The module is started with `-m` rather than by
 * file path, because a file started directly is not part of a package and its
 * relative imports fail.
 *
 * `common.main` of `io-package.json` is not consulted: it is deprecated for every adapter, and no
 * Python adapter was published before the start file moved to `package.json`.
 *
 * @param adapterDir directory the adapter is installed in
 * @param main value of `main` in `package.json`, relative to the adapter directory
 */
export function resolvePythonEntry(adapterDir: string, main?: string): PythonEntryPoint {
    if (!main) {
        throw new Error('"main" is not set in package.json, cannot determine the Python module');
    }

    // Matched strictly against the documented layout instead of merely looking for a trailing
    // "__main__.py". A looser check accepts "python/foo/bar/__main__.py" and derives the module
    // "bar" from it, which is wrong for a nested package -- `python -m bar` would fail while the
    // configuration looked plausible. Rejecting it names the problem instead.
    // `.` and `..` are excluded explicitly: they pass every "one segment" test and then become
    // `python -m .` or `python -m ..`, which fails at start time instead of here.
    const match = /^python\/(?!\.\.?\/)([^/]+)\/__main__\.py$/.exec(main.replace(/\\/g, '/'));

    if (!match) {
        throw new Error(`"main" in package.json must follow the layout "python/<module>/__main__.py", got "${main}".`);
    }

    return { module: match[1], cwd: path.join(adapterDir, 'python') };
}

/** Everything needed to start a Python adapter process */
export interface SpawnPythonOptions {
    /** Name of the adapter without the `iobroker.` prefix */
    adapterName: string;
    /** Directory the adapter is installed in */
    adapterDir: string;
    /** Value of `main` in `package.json`, from {@link readPythonMain} */
    main?: string;
    /** Interpreter to use, from {@link checkPythonEnvironment} */
    interpreter: string;
    /** The same arguments a Node adapter receives, e.g. `--instance 0` */
    args: string[];
    /** Connection settings handed to the adapter through the environment */
    env: NodeJS.ProcessEnv;
}

/**
 * Translate the log level of an instance into one that the Python SDK understands
 *
 * `off` silences the logger of a Node.js adapter, it is no level of its own. The SDK hands the level on to
 * Python's `logging`, which has no "off" (`setLevel('OFF')` raises a `ValueError`), and an SDK that does not know
 * the value could fail to start at all. `error` is the most restrictive level every SDK understands, so a Python
 * instance set to `off` still logs its errors - better than not running - until the SDK knows `off` itself.
 *
 * @param logLevel log level of the instance (`common.loglevel`)
 */
export function pythonLogLevel(logLevel: string): string {
    return logLevel === 'off' ? 'error' : logLevel;
}

/**
 * Start a Python adapter
 *
 * Two differences to the Node path are intentional. Both output streams are piped rather than
 * discarded: a Node adapter logs exclusively through the states database, but Python does not --
 * `print()` and libraries logging to stdout go one way, while tracebacks and the `logging` module's
 * default handler go to stderr. And no IPC channel is set up, because nothing in this controller
 * ever sends a message across it.
 *
 * @param options where and how to start the adapter
 */
export function spawnPythonAdapter(options: SpawnPythonOptions): ChildProcess {
    const { adapterDir, main, interpreter, args, env } = options;
    const entry = resolvePythonEntry(adapterDir, main);
    // The same arguments as a Node adapter gets, except for a log level the SDK does not know
    const pythonArgs = args.map((arg, i) => (i > 0 && args[i - 1] === '--loglevel' ? pythonLogLevel(arg) : arg));

    // -u disables buffering. Python block-buffers stdout as soon as it is a pipe rather than a
    // terminal, which is exactly the case here: forwarded output would arrive in 8 KB chunks long
    // after the fact, and whatever sat in the buffer would be lost if the process is killed.
    return spawn(interpreter, ['-u', '-m', entry.module, ...pythonArgs], {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        cwd: entry.cwd,
        env,
    });
}

/**
 * Build the environment a Python adapter needs to reach the databases
 *
 * The SDK reads these instead of parsing `iobroker.json` itself, which keeps the credentials out
 * of the process list: `ps` and `/proc/<pid>/cmdline` are readable by any user on the machine,
 * while the environment of a running process is not. That is a narrower claim than "secret" --
 * root and the owning user can still read it -- but it removes the case where a password is
 * visible to everyone logged in.
 *
 * @param config the controller configuration
 * @param instance instance number the adapter is started for
 * @param logLevel log level for this instance
 */
export function buildPythonEnv(
    config: ioBroker.IoBrokerJson,
    instance: number | string,
    logLevel?: string,
): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...process.env };

    // Everything this function manages is cleared first. The controller's own environment is
    // inherited on purpose -- an adapter needs PATH and friends -- but if it was started from a
    // shell that already had IOB_STATES_HOST set, an inherited value would survive wherever the
    // configuration has none and quietly point the adapter at a different database. The adapter's
    // environment has to be decided by the configuration alone.
    for (const key of Object.keys(env)) {
        if (/^IOB_(STATES|OBJECTS)_/.test(key) || key === 'IOB_INSTANCE' || key === 'IOB_LOGLEVEL') {
            delete env[key];
        }
    }

    for (const section of ['states', 'objects'] as const) {
        const part = config[section];

        if (!part) {
            continue;
        }

        const prefix = `IOB_${section.toUpperCase()}_`;
        env[`${prefix}TYPE`] = part.type;

        if (Array.isArray(part.host)) {
            // A list of hosts is how ioBroker records a Redis Sentinel setup -- those entries are
            // sentinels, not databases, and there is no fixed address to pass at all: the master
            // is whatever they answer at the moment the adapter connects, and it changes on a
            // failover. So the list goes across as a list, and the SDK asks them itself.
            //
            // No HOST and no PORT alongside it. Either would be an address something eventually
            // connects to, and connecting to a sentinel as if it were the database fails looking
            // like a network problem -- which is what this used to be refused for.
            env[`${prefix}SENTINELS`] = part.host
                .map((host, index) => {
                    const port = Array.isArray(part.port) ? part.port[index] : part.port;

                    // Brackets around an IPv6 literal, because its own colons are otherwise
                    // indistinguishable from the separator before the port.
                    return `${host.includes(':') ? `[${host}]` : host}:${port}`;
                })
                .join(',');
            // ioredis defaults the master group to "mymaster" when none is configured, and the
            // SDK has to end up asking for the same one.
            env[`${prefix}SENTINEL_NAME`] = part.sentinelName || 'mymaster';
        } else {
            env[`${prefix}HOST`] = part.host;
            env[`${prefix}PORT`] = String(Array.isArray(part.port) ? part.port[0] : part.port);
        }

        const options = part.options as { db?: number; auth_pass?: string | null } | undefined;

        if (options?.db !== undefined) {
            env[`${prefix}DB`] = String(options.db);
        }
        if (options?.auth_pass) {
            env[`${prefix}PASS`] = options.auth_pass;
        }
    }

    env.IOB_INSTANCE = String(instance);

    if (logLevel) {
        env.IOB_LOGLEVEL = pythonLogLevel(logLevel);
    }

    return env;
}

/**
 * Check whether the database configuration can be handed to a Python adapter at all
 *
 * Only one topology is left that {@link buildPythonEnv} cannot express: a unix socket, which
 * ioBroker configures as a port of 0 and a host that is the socket's path. Passed through as a
 * host and a port, the adapter would open a TCP connection to port 0 and fail with something
 * about a refused connection, saying nothing about the cause. Refusing with the actual reason is
 * the honest alternative until the socket can be passed through.
 *
 * Redis Sentinel used to be refused here as well; since js-controller 8.0 the sentinels are
 * passed to the adapter and the SDK discovers the master through them.
 *
 * @param config the controller configuration
 * @returns a human-readable reason when the configuration cannot be supported, else `null`
 */
export function unsupportedPythonDbConfig(config: ioBroker.IoBrokerJson): string | null {
    for (const section of ['states', 'objects'] as const) {
        const part = config[section];

        // Not for a sentinel setup: there `port` is the sentinels' ports, and a 0 among them
        // would mean something else entirely -- but ioBroker has no such configuration, because
        // sentinels are reached over TCP by definition.
        if (part && !Array.isArray(part.host) && Number(part.port) === 0) {
            return (
                `the ${section} database is configured on a unix socket (${String(part.host)}), ` +
                'which cannot be passed to a Python adapter yet'
            );
        }

        // The environment carries a host and a port and nothing else, so an adapter given a TLS server would
        // talk plaintext to it and fail in a way that names neither side. Refused for the same reason as the
        // unix socket above: the configuration is valid, it just cannot be handed over yet.
        if (part?.options?.tls) {
            return (
                `the ${section} database is configured with TLS, ` + 'which cannot be passed to a Python adapter yet'
            );
        }
    }

    return null;
}

/** Severity a recovered line is logged with */
export type PythonLogLevel = 'debug' | 'info' | 'warn' | 'error';

/**
 * Sink that receives whole, non-empty log lines recovered from a Python adapter's output
 *
 * `alreadyPushed` says that this exact record was sent to the log transporters by the adapter itself, so the
 * host copy belongs in the log file but must not be pushed a second time. It is decided here, where the line
 * is read, because this is the only place which knows for certain which instance produced it: deciding it at
 * the other end of the pipeline, from the text of every record the host logs, costs a regular expression per
 * log line and cannot tell this apart from a Node.js adapter that forwards the output of a Python subprocess
 * of its own.
 */
export type PythonLogSink = (level: PythonLogLevel, line: string, alreadyPushed: boolean) => void;

/** How the levels of Python's `logging` map onto the ones the host knows */
const PYTHON_LOG_LEVELS: Record<string, PythonLogLevel> = {
    DEBUG: 'debug',
    INFO: 'info',
    WARNING: 'warn',
    WARN: 'warn',
    ERROR: 'error',
    CRITICAL: 'error',
    FATAL: 'error',
};

/** A record as the SDK's formatter writes it: `2026-09-06 07:12:03,001 INFO python.0 Adapter started` */
const PYTHON_RECORD = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2},\d{3} ([A-Z]+)\s+(\S+) /;

/**
 * Read what a line says about itself, if it is a record the Python side formatted
 *
 * Two things come out of it. The level, because `logging` writes every level to stderr by default - taking the
 * severity from the stream would turn a healthy adapter's DEBUG output into a host log full of errors. And
 * whether the adapter pushed this record itself, which it only did when the record names this very instance:
 * a line that quotes some other instance is not this instance's second copy.
 *
 * @param line one recovered line, without the prefix the host adds
 * @param namespace the instance the output belongs to, e.g. "python.0"
 * @returns what the record says, or null when the line is none - a traceback frame, a bare `print()`
 */
export function parsePythonRecord(
    line: string,
    namespace: string,
): { level: PythonLogLevel; alreadyPushed: boolean } | null {
    const match = line.match(PYTHON_RECORD);
    if (!match) {
        return null;
    }

    const level = PYTHON_LOG_LEVELS[match[1]];

    return level ? { level, alreadyPushed: match[2] === namespace } : null;
}

/**
 * Build a consumer that turns a stream of chunks into whole log lines
 *
 * Chunks are not lines. A read can end in the middle of one, so the incomplete tail is held back
 * until the rest arrives -- otherwise a traceback arrives torn across two log entries at exactly
 * the moment someone is trying to read it. Empty lines are dropped and trailing whitespace
 * (including the `\r` of Windows line endings) is removed.
 *
 * @param emit called once per recovered line
 */
export function createLineSplitter(emit: (line: string) => void): {
    onData: (data: unknown) => void;
    flush: () => void;
} {
    let pending = '';

    const emitLine = (line: string): void => {
        if (line.trim()) {
            emit(line.trimEnd());
        }
    };

    return {
        onData(data: unknown): void {
            pending += String(data);
            const lines = pending.split('\n');
            // The last element is whatever came after the final newline: either empty, or the
            // start of a line still being written.
            pending = lines.pop() ?? '';

            for (const line of lines) {
                emitLine(line);
            }

            // An adapter writing without newlines would otherwise grow this without limit.
            if (pending.length > 8_192) {
                emitLine(pending);
                pending = '';
            }
        },
        flush(): void {
            emitLine(pending);
            pending = '';
        },
    };
}

/**
 * Forward both output streams of a Python adapter to a log sink
 *
 * A Node adapter logs exclusively through the states database and its output is discarded. Python
 * does not: `print()` and libraries logging to stdout go one way, tracebacks and the `logging`
 * module's default handler go to stderr. Both would be lost otherwise, and a traceback is the most
 * useful thing an adapter ever produces.
 *
 * The stream a line arrived on only decides the severity of lines that are no log record: Python's `logging`
 * sends every level to stderr by default, so a record says itself what it is (see {@link parsePythonRecord}).
 *
 * @param child the started process
 * @param namespace the instance the output belongs to, e.g. "python.0"
 * @param log receives every recovered line with its severity
 */
export function forwardPythonOutput(child: ChildProcess, namespace: string, log: PythonLogSink): void {
    // Before the listeners: the streams hand out chunks, and decoding each of them on its own turns a
    // multibyte character that was split across two reads into two replacement characters.
    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');

    const forward =
        (streamLevel: PythonLogLevel) =>
        (line: string): void => {
            const record = parsePythonRecord(line, namespace);

            log(record?.level ?? streamLevel, line, record?.alreadyPushed ?? false);
        };

    const out = createLineSplitter(forward('info'));
    const err = createLineSplitter(forward('error'));

    child.stdout?.on('data', out.onData);
    child.stderr?.on('data', err.onData);

    // Whatever was still buffered belongs in the log too -- a crash often ends without a trailing
    // newline, and that last line is the interesting one.
    child.on('close', () => {
        out.flush();
        err.flush();
    });
}
