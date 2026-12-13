/**
 * Runs the `common.stateUsagesCollector` of an adapter: where it uses states and objects, also without a running instance
 *
 * Admin asks a running instance with the message `getStateUsages`. An adapter without a process (`onlyWWW`,
 * `mode: none`), one that runs only now and then (`once`, `schedule`) or a stopped one cannot answer, so its host
 * starts the collector file of its package instead, as its own Node.js process:
 *
 * - The process gets no database connection and no credentials. It reads through the IPC channel, with the read-only
 *   methods of {@link ioBroker.StateUsagesCollectorMethods}, which this host answers from its own objects DB client.
 * - It ends with `{ type: 'result', result }` and is stopped then, or after {@link STATE_USAGES_COLLECTOR_TIMEOUT_MS}.
 * - Code of an adapter must neither crash nor block the js-controller, therefore its own process and not `import()`:
 *   a worker thread would not protect against `process.exit()`, native modules or running out of memory.
 * - Only {@link STATE_USAGES_COLLECTOR_MAX_RUNNING} run at the same time, the others wait. Equal requests that come
 *   while one runs get its result, e.g. from two browsers that open the object browser of admin.
 */
import cp, { type ChildProcess } from 'node:child_process';
import { tools } from '@iobroker/js-controller-common';
import type { Client as ObjectsClient } from '@iobroker/db-objects-redis';
import type { ControllerLogger } from '@/lib/controller/types.js';

/** How long a collector may take until it is stopped */
export const STATE_USAGES_COLLECTOR_TIMEOUT_MS = 10_000;

/** How many collectors run at the same time at most */
export const STATE_USAGES_COLLECTOR_MAX_RUNNING = 2;

/** Memory limit of a collector process (`--max-old-space-size`) in MB */
export const STATE_USAGES_COLLECTOR_MAX_MEMORY_MB = 256;

/** How much of the output of a collector is kept, to explain an end without result */
const OUTPUT_TAIL_LENGTH = 4_000;

/** The methods of the objects DB a collector can reach - only reading ones */
export type CollectorObjects = Pick<
    ObjectsClient,
    'getObject' | 'getObjectView' | 'readDirAsync' | 'readFile' | 'fileExists'
>;

/** Everything the runner of the collectors needs */
export interface StateUsagesCollectorOptions {
    /** The objects DB, only read */
    objects: CollectorObjects;
    /** The logger of this controller */
    logger: ControllerLogger;
    /** Prefix of all log messages of this controller */
    hostLogPrefix: string;
    /** How long a collector may take, {@link STATE_USAGES_COLLECTOR_TIMEOUT_MS} if not given */
    timeoutMs?: number;
    /** How many collectors run at the same time at most, {@link STATE_USAGES_COLLECTOR_MAX_RUNNING} if not given */
    maxRunning?: number;
}

/** What one collector is started for */
export interface CollectorJob {
    /** The real path of the collector file */
    file: string;
    /** The package directory of the adapter, the working directory of the process */
    adapterDir: string;
    /** What is wanted */
    request: ioBroker.StateUsagesInstanceRequest;
}

/**
 * An answer without usages
 *
 * @param error why there are none
 */
function failed(error: string): ioBroker.StateUsagesAnswer {
    return { version: 1, usages: [], error };
}

/**
 * The text of an argument that has to be a string
 *
 * @param value the argument
 * @param name its name for the error
 */
function asString(value: unknown, name: string): string {
    if (typeof value !== 'string') {
        throw new Error(`${name} must be a string`);
    }
    return value;
}

/**
 * The line of the output of a collector that explains best why it ended: the last error, not its stack
 *
 * @param output the end of what the process wrote
 */
export function explainOutput(output: string): string {
    const lines = output
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(line => line && !line.startsWith('at ') && !/^Node\.js v\d/.test(line));
    return lines.findLast(line => /^(\w*Error|Uncaught)\b/.test(line)) ?? lines.at(-1) ?? '';
}

/**
 * Check the result of a collector: only the form, admin checks every usage itself
 *
 * @param result what the collector sent
 */
export function checkCollectorResult(result: unknown): ioBroker.StateUsagesAnswer {
    if (!result || typeof result !== 'object' || !Array.isArray((result as { usages?: unknown }).usages)) {
        return failed('invalid result of the collector, expected { version: 1, usages: [] }');
    }
    const { usages, error } = result as { usages: ioBroker.StateUsage[]; error?: unknown };
    const answer: ioBroker.StateUsagesAnswer = { version: 1, usages };
    if (error) {
        answer.error = typeof error === 'string' ? error : JSON.stringify(error);
    }
    return answer;
}

/**
 * Starts the collectors of the adapters on this host and answers their calls
 */
export class StateUsagesCollector {
    readonly #objects: CollectorObjects;
    readonly #logger: ControllerLogger;
    readonly #hostLogPrefix: string;
    readonly #timeoutMs: number;
    readonly #maxRunning: number;

    /** How many collectors run now */
    #running = 0;
    /** The jobs waiting for a free place; a finished job hands its place to the first */
    readonly #waiting: (() => void)[] = [];
    /** The jobs started or waiting, by their request, so that an equal request gets the same result */
    readonly #pending = new Map<string, Promise<ioBroker.StateUsagesAnswer>>();
    /** The running processes */
    readonly #processes = new Set<ChildProcess>();
    /** Set by {@link stopAll}: nothing is started anymore */
    #stopped = false;

    /**
     * @param options Everything the runner needs
     */
    constructor(options: StateUsagesCollectorOptions) {
        this.#objects = options.objects;
        this.#logger = options.logger;
        this.#hostLogPrefix = options.hostLogPrefix;
        this.#timeoutMs = options.timeoutMs ?? STATE_USAGES_COLLECTOR_TIMEOUT_MS;
        this.#maxRunning = Math.max(1, options.maxRunning ?? STATE_USAGES_COLLECTOR_MAX_RUNNING);
    }

    /**
     * Run a collector and wait for its result; never rejects, a failure is an answer with `error`
     *
     * @param job the collector and what is wanted
     */
    collect(job: CollectorJob): Promise<ioBroker.StateUsagesAnswer> {
        const { request } = job;
        const key = JSON.stringify([job.file, request.instance, request.ids ?? null, request.lang ?? null]);
        let pending = this.#pending.get(key);
        if (!pending) {
            pending = this.#whenFree(() => this.#run(job)).finally(() => this.#pending.delete(key));
            this.#pending.set(key, pending);
        }
        return pending;
    }

    /**
     * Stop all running collectors and start no new ones, when the controller stops
     */
    stopAll(): void {
        this.#stopped = true;
        for (const child of this.#processes) {
            child.kill('SIGKILL');
        }
        // the waiting ones start, see that the runner is stopped and end at once; each gets a place, which it gives back
        const waiting = this.#waiting.splice(0);
        this.#running += waiting.length;
        for (const start of waiting) {
            start();
        }
    }

    /**
     * Run a task as soon as fewer than the allowed number of collectors run
     *
     * @param task starts the collector
     */
    async #whenFree<T>(task: () => Promise<T>): Promise<T> {
        if (this.#running < this.#maxRunning) {
            this.#running++;
        } else {
            // the place is handed over by the job that finishes, so no other one can take it in between
            await new Promise<void>(resolve => this.#waiting.push(resolve));
        }
        try {
            return await task();
        } finally {
            const next = this.#waiting.shift();
            if (next) {
                next();
            } else {
                this.#running--;
            }
        }
    }

    /**
     * Start the process of a collector and wait for its result
     *
     * @param job the collector and what is wanted
     */
    #run(job: CollectorJob): Promise<ioBroker.StateUsagesAnswer> {
        const { file, adapterDir, request } = job;
        const prefix = `${this.#hostLogPrefix} stateUsagesCollector ${request.instance}:`;

        if (this.#stopped) {
            return Promise.resolve(failed('the js-controller is stopping'));
        }

        return new Promise(resolve => {
            const started = Date.now();
            let output = '';
            let done = false;
            let child: ChildProcess;
            // set once the process runs, so that `finish` can be defined first
            let timer: NodeJS.Timeout | null = null;

            const finish = (answer: ioBroker.StateUsagesAnswer): void => {
                if (done) {
                    return;
                }
                done = true;
                if (timer) {
                    clearTimeout(timer);
                }
                this.#processes.delete(child);
                if (child.exitCode === null && child.signalCode === null) {
                    child.kill('SIGKILL');
                }
                if (answer.error) {
                    this.#logger.debug(`${prefix} ${answer.error}`);
                } else {
                    this.#logger.debug(`${prefix} ${answer.usages.length} usages in ${Date.now() - started} ms`);
                }
                resolve(answer);
            };

            try {
                child = cp.fork(file, [], {
                    execArgv: [
                        ...tools.getDefaultNodeArgs(file),
                        `--max-old-space-size=${STATE_USAGES_COLLECTOR_MAX_MEMORY_MB}`,
                    ],
                    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
                    // a Buffer of readFile arrives as Uint8Array and not as JSON with an array of numbers
                    serialization: 'advanced',
                    windowsHide: true,
                    cwd: adapterDir,
                });
            } catch (e) {
                resolve(failed(`cannot start the collector: ${e.message}`));
                return;
            }

            this.#processes.add(child);
            timer = setTimeout(
                () => finish(failed(`no result within ${Math.round(this.#timeoutMs / 1000)} s`)),
                this.#timeoutMs,
            );

            const keepOutput = (data: Buffer): void => {
                const text = data.toString();
                output = (output + text).slice(-OUTPUT_TAIL_LENGTH);
                for (const line of text.split(/\r?\n/)) {
                    if (line.trim()) {
                        this.#logger.debug(`${prefix} ${line}`);
                    }
                }
            };
            child.stdout?.on('data', keepOutput);
            child.stderr?.on('data', keepOutput);

            child.on('error', e => finish(failed(`collector failed: ${e.message}`)));
            // `close` and not `exit`: only after it the output and the messages of the process have all arrived
            child.on('close', (code, signal) => {
                const how = signal ? `signal ${signal}` : `code ${code}`;
                const why = explainOutput(output);
                finish(failed(`collector ended without result (${how})${why ? `: ${why}` : ''}`));
            });

            child.on('message', (message: unknown) => {
                if (done || !message || typeof message !== 'object') {
                    return;
                }
                const msg = message as Partial<ioBroker.StateUsagesCollectorMessage> & Record<string, unknown>;
                if (msg.type === 'result') {
                    finish(checkCollectorResult(msg.result));
                } else if (msg.type === 'call' && typeof msg.id === 'number') {
                    const id = msg.id;
                    const reply = (answer: Omit<ioBroker.StateUsagesCollectorReply, 'type' | 'id'>): void => {
                        if (!done && child.connected) {
                            child.send({ type: 'reply', id, ...answer }, err => {
                                if (err) {
                                    this.#logger.debug(`${prefix} cannot send the reply: ${err.message}`);
                                }
                            });
                        }
                    };
                    this.#call(request, msg.method, msg.args).then(
                        result => reply({ result }),
                        (e: unknown) => reply({ error: e instanceof Error ? e.message : String(e) }),
                    );
                }
            });
        });
    }

    /**
     * Answer one call of a collector
     *
     * @param request what the collector was started for
     * @param method the called method
     * @param args its arguments
     */
    async #call(request: ioBroker.StateUsagesInstanceRequest, method: unknown, args: unknown): Promise<unknown> {
        const a = Array.isArray(args) ? args : [];
        switch (method) {
            case 'getRequest':
                return { ...request };
            case 'getObject':
                return (await this.#objects.getObject(asString(a[0], 'id'))) ?? null;
            case 'getObjectView': {
                const params = a[2] && typeof a[2] === 'object' ? (a[2] as ioBroker.GetObjectViewParams) : undefined;
                const result = await this.#objects.getObjectView(
                    asString(a[0], 'design'),
                    asString(a[1], 'search'),
                    params,
                );
                return { rows: result?.rows ?? [] };
            }
            case 'readDir':
                return this.#objects.readDirAsync(asString(a[0], 'id'), asString(a[1], 'name'));
            case 'readFile': {
                const { file, mimeType } = await this.#objects.readFile(asString(a[0], 'id'), asString(a[1], 'name'));
                return { file, mimeType };
            }
            case 'fileExists':
                return this.#objects.fileExists(asString(a[0], 'id'), asString(a[1], 'name'));
            default:
                throw new Error(`unknown method ${JSON.stringify(method)}`);
        }
    }
}
