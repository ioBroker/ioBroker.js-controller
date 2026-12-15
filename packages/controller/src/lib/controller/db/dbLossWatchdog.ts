/** Smallest `system.dbLossTimeout`: a probe is only answered after the first interval, so a timeout near it fires on a healthy DB */
export const MIN_DB_LOSS_TIMEOUT_MS = 5_000;

/** `system.dbLossTimeout` where the fence is on and both databases are Redis Sentinel, unless iobroker.json sets it */
export const DEFAULT_DB_LOSS_TIMEOUT_MS = 60_000;

/** The parts of iobroker.json the database loss check depends on */
export interface DbLossConfig {
    /** Objects database: its type, and its host, which is a list for Redis Sentinel */
    objects?: { type?: string; host?: string | string[] };
    /** States database: its type, and its host, which is a list for Redis Sentinel */
    states?: { type?: string; host?: string | string[] };
    /** `system.fence` and `system.dbLossTimeout` */
    system?: { fence?: boolean; dbLossTimeout?: number };
}

/**
 * The `system.dbLossTimeout` that applies. A value in iobroker.json wins, `0` turns the check off. Otherwise it is
 * on with {@link DEFAULT_DB_LOSS_TIMEOUT_MS} where the fence is on by its own rule (`system.fence`, else more than
 * one host) and both databases are Redis Sentinel (`host` is a list). With a single Redis server, JSONL or file a
 * host cannot tell whether it is cut off or whether the database or its host hangs; in the second case nobody can
 * take over, so stopping the instances on all other hosts would only make the outage bigger.
 *
 * @param config iobroker.json
 * @param hostCount number of hosts in the objects database
 * @returns the timeout in ms (0: off) and whether it is the default
 */
export function resolveDbLossTimeout(
    config: DbLossConfig,
    hostCount: number,
): { timeoutMs: number; isDefault: boolean } {
    const configured = config.system?.dbLossTimeout;
    if (typeof configured === 'number') {
        return { timeoutMs: configured, isDefault: false };
    }
    const fence = config.system?.fence ?? hostCount > 1;
    const sentinel = (db?: { type?: string; host?: string | string[] }): boolean =>
        db?.type === 'redis' && Array.isArray(db.host);
    if (!fence || !sentinel(config.objects) || !sentinel(config.states)) {
        return { timeoutMs: 0, isDefault: false };
    }
    return { timeoutMs: DEFAULT_DB_LOSS_TIMEOUT_MS, isDefault: true };
}

/** Everything the watchdog needs to do its work */
export interface DbLossWatchdogOptions {
    /** Time in ms a database may stay without answer before `onLoss` is called */
    timeoutMs: number;
    /** One cheap read per database, resolves if the database answered */
    probes: (() => Promise<unknown>)[];
    /** Called once if a database did not answer for `timeoutMs` */
    onLoss: (silentMs: number) => void;
    /** Interval in ms between two probes of a database */
    intervalMs?: number;
}

/**
 * Detects a database which stopped answering although its connection looks alive, e.g. a network partition in which
 * no packet arrives and the socket never closes
 */
export class DbLossWatchdog {
    readonly #timeoutMs: number;
    readonly #probes: (() => Promise<unknown>)[];
    readonly #onLoss: (silentMs: number) => void;
    readonly #intervalMs: number;

    #timer: NodeJS.Timeout | null = null;
    /** Per probe: time of the last answer */
    #lastAnswer: number[] = [];
    /** Per probe: if a probe is waiting for its answer */
    #inFlight: boolean[] = [];
    #lastTick = 0;

    /**
     * @param options Everything the watchdog needs to do its work
     */
    constructor(options: DbLossWatchdogOptions) {
        this.#timeoutMs = options.timeoutMs;
        this.#probes = options.probes;
        this.#onLoss = options.onLoss;
        this.#intervalMs = options.intervalMs ?? 1_000;
    }

    /**
     * Start probing, counting from now
     */
    start(): void {
        this.stop();
        this.#lastTick = performance.now();
        this.#lastAnswer = this.#probes.map(() => this.#lastTick);
        this.#inFlight = this.#probes.map(() => false);
        this.#timer = setInterval(() => this.#tick(), this.#intervalMs);
    }

    /**
     * Stop probing
     */
    stop(): void {
        if (this.#timer) {
            clearInterval(this.#timer);
            this.#timer = null;
        }
    }

    /**
     * Send the probes which are not waiting for an answer, and report a database without answer for too long
     */
    #tick(): void {
        const now = performance.now();
        if (now - this.#lastTick > this.#intervalMs * 2) {
            // this process was not running (e.g. a frozen VM), the databases cannot have answered meanwhile
            this.#lastAnswer = this.#lastAnswer.map(() => now);
        }
        this.#lastTick = now;

        const silentMs = now - Math.min(...this.#lastAnswer);
        if (silentMs >= this.#timeoutMs) {
            this.stop();
            this.#onLoss(silentMs);
            return;
        }

        this.#probes.forEach((probe, i) => {
            if (this.#inFlight[i]) {
                return;
            }
            this.#inFlight[i] = true;
            probe()
                .then(
                    () => (this.#lastAnswer[i] = performance.now()),
                    () => {
                        // an error is no answer from a usable database
                    },
                )
                .finally(() => (this.#inFlight[i] = false));
        });
    }
}
