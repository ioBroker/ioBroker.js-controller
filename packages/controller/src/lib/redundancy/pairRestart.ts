import type { InternalLogger } from '@iobroker/js-controller-common-db/tools';
import type {
    PairAction,
    PairRestartHost,
    PairRestartStatus,
    SlaveProgress,
    SystemRestartDetails,
} from './progress.js';
import type { SlaveInfo } from './replication/frames.js';

/** A host must be back after this time. The system can check its disk at the start, and npm can be slow. In ms */
const RESTART_TIMEOUT = 20 * 60_000;
/** It must have everything again after this time, in ms */
const COPY_TIMEOUT = 60 * 60_000;
/** js-controller of a host must have ended after this time, in ms */
const STOP_TIMEOUT = 5 * 60_000;
/** The slave must be ready for this time before the next host is restarted, in ms */
const READY_TIME = 10_000;
/** Some instances may not run again on the slave. Nobody waits longer for them than this time, in ms */
const INSTANCES_TIME = 2 * 60_000;
/** The user should see that it is the turn of the master before the connection ends, in ms */
const OWN_RESTART_DELAY = 3_000;

/** The hosts the user can restart or update. With `both` the slave is the first one */
export type RestartTarget = 'both' | 'master' | 'slave';

/** What the restart needs to know about the pair. This host is the master */
export interface RestartedPair {
    /** Version of js-controller of this host */
    version: string;
    /** ID of the process of js-controller of this host */
    processId: string;
    /** What the slave says about itself, null if it is not connected */
    slaveInfo: Pick<SlaveInfo, 'host' | 'version'> | null;
    /** What the slave does right now, null if it is not known */
    progress: SlaveProgress | null;
    /** The restart of the system of this host, null if ioBroker cannot restart it */
    systemRestart: SystemRestartDetails | null;
    /** Let the slave do it, rejected if it does not do it */
    restartSlave: (action: PairAction) => Promise<void>;
    /** Rejected if this host may not do it */
    checkMayRestart: (action: PairAction) => Promise<void>;
    /** Restart or update this host. The role moves to the slave when js-controller ends */
    restartOwnHost: (action: PairAction) => Promise<void>;
}

/** Options of {@link PairRestart} */
export interface PairRestartOptions {
    /** The pair */
    pair: RestartedPair;
    /** Address of this host */
    address: string;
    /** Address of the slave */
    partner: string;
    /** Whether the slave becomes the master if this host ends */
    canMove: () => boolean;
    /** Whether the slave could take over even if this host failed */
    isRedundant: () => boolean;
    /** Store it, so the other host goes on with it as soon as it is the master */
    onChanged: (status: PairRestartStatus) => void;
    /** It has ended before all hosts were done */
    onFailed: (reason: string) => void;
    /** Logger */
    logger: Pick<InternalLogger, 'info' | 'warn' | 'error'>;
    /** Prefix of all log messages */
    logPrefix: string;
}

/**
 * Restarts the systems of both hosts one after another, or updates js-controller there, so one of them always runs the
 * instances: first the slave, and as soon as it has everything again, the master. The role moves only once then, and the
 * former slave, which is the master from then on, looks whether the other host comes back.
 */
export class PairRestart {
    readonly #options: PairRestartOptions;
    #status: PairRestartStatus | null = null;
    /** Since when the current host is in its state */
    #since = 0;
    /** Since when the slave is ready */
    #readySince: number | null = null;
    /** The instances that were running on the slave before its restart */
    #running: string[] = [];
    /** A command is on its way */
    #isBusy = false;

    /**
     * @param options the options
     */
    constructor(options: PairRestartOptions) {
        this.#options = options;
    }

    /** Whether a host is being restarted or updated, or is still waiting for it */
    get isRunning(): boolean {
        return !!this.#status && !this.#status.end;
    }

    /**
     * The user wants to restart or to update the hosts
     *
     * @param action what to do
     * @param target on which ones
     * @throws {Error} if this is not possible. Nothing has happened then
     */
    async start(action: PairAction, target: RestartTarget = 'both'): Promise<void> {
        const { pair, address, partner, canMove, logger, logPrefix } = this.#options;
        if (this.isRunning || this.#isBusy) {
            throw new Error('The hosts are being restarted or updated already');
        }
        const isUpToDate = (item: string): boolean =>
            action.type === 'controller' &&
            action.version === (item === address ? pair.version : pair.slaveInfo?.version);
        const addresses = { both: [partner, address], master: [address], slave: [partner] }[target].filter(
            item => !isUpToDate(item),
        );
        if (!addresses.length) {
            throw new Error('The hosts have this version already');
        }
        this.#isBusy = true;
        try {
            if (addresses.includes(address)) {
                await pair.checkMayRestart(action);
                if (!canMove()) {
                    throw new Error(`The other host ${partner} is not ready to be the master`);
                }
            }
            const text =
                action.type === 'system' ? 'restarts the system of' : `updates js-controller to ${action.version} on`;
            logger.info(`${logPrefix} The user ${text} ${addresses.join(' and then ')}`);
            this.#status = {
                start: Date.now(),
                action,
                hosts: addresses.map(item => ({ address: item, state: 'waiting' })),
            };
            await this.#restartNext();
        } catch (e) {
            this.#status = null;
            throw e;
        } finally {
            this.#isBusy = false;
        }
    }

    /**
     * This host has become the master: go on with what the former one has started
     *
     * @param status the last status, in whatever form it was stored
     */
    resume(status: unknown): void {
        const { partner } = this.#options;
        const former = status as PairRestartStatus | null | undefined;
        if (this.#status || !Array.isArray(former?.hosts) || !former.action || former.end) {
            return;
        }
        this.#status = former;
        this.#since = performance.now();
        const current = this.#current;
        const isExpected =
            !current ||
            (current.address === partner ? current.state !== 'waiting' : !!current.id && current.id !== this.#ownId);
        if (!isExpected) {
            this.#fail('The role of the master has moved meanwhile');
        }
    }

    /** Look how far it is. Called regularly */
    check(): void {
        if (!this.isRunning || this.#isBusy) {
            return;
        }
        const current = this.#current;
        if (!current) {
            this.#end();
        } else if (current.state === 'waiting') {
            this.#isBusy = true;
            this.#restartNext()
                .catch(e => this.#fail(e.message))
                .finally(() => (this.#isBusy = false));
        } else if (current.address === this.#options.partner) {
            this.#checkSlave(current);
        } else {
            this.#checkOwn(current);
        }
    }

    /** The host whose turn it is */
    get #current(): PairRestartHost | undefined {
        return this.#status?.hosts.find(({ state }) => state !== 'done');
    }

    /** What is done */
    get #action(): PairAction {
        return this.#status!.action;
    }

    /** ID of this host. It is another one after the restart */
    get #ownId(): string | undefined {
        const { pair } = this.#options;
        return this.#action.type === 'system' ? pair.systemRestart?.bootId : pair.processId;
    }

    /** ID of the slave, undefined if it is not connected */
    get #slaveId(): string | undefined {
        const host = this.#options.pair.slaveInfo?.host;
        return this.#action.type === 'system' ? host?.restart?.bootId : host?.processId;
    }

    /**
     * Restart or update the next host
     *
     * @throws {Error} if it is not possible
     */
    async #restartNext(): Promise<void> {
        const { pair, partner, canMove, logger, logPrefix } = this.#options;
        const host = this.#current!;
        if (host.address === partner) {
            const id = this.#slaveId;
            if (!id) {
                throw new Error(
                    pair.slaveInfo
                        ? `ioBroker cannot restart the system of ${partner}`
                        : `The other host ${partner} is not connected`,
                );
            }
            this.#running = pair.progress?.running ?? [];
            try {
                await pair.restartSlave(this.#action);
            } catch (e) {
                throw new Error(`The other host ${partner} does not restart: ${e.message}`);
            }
            this.#setState(host, 'restarting', id);
            return;
        }
        const id = this.#ownId;
        if (!id) {
            throw new Error(`ioBroker cannot restart the system of ${host.address}`);
        }
        this.#setState(host, 'restarting', id);
        setTimeout(() => {
            if (!this.isRunning) {
                return;
            }
            if (!canMove()) {
                this.#fail(`The other host ${partner} is not ready to be the master anymore`);
                return;
            }
            logger.warn(`${logPrefix} This host ends now, and ${partner} becomes the master`);
            pair.restartOwnHost(this.#action).catch(e => this.#fail(`${host.address} does not restart: ${e.message}`));
        }, OWN_RESTART_DELAY);
    }

    /**
     * Look how far the slave is
     *
     * @param host its entry
     */
    #checkSlave(host: PairRestartHost): void {
        const { pair, partner, logger, logPrefix } = this.#options;
        const time = performance.now() - this.#since;
        if (host.state === 'restarting') {
            const id = this.#slaveId;
            if (id && id !== host.id) {
                if (this.#checkVersion(host, pair.slaveInfo!.version)) {
                    logger.info(`${logPrefix} ${partner} is back after ${Math.round(time / 1_000)} s`);
                    this.#setState(host, 'copying');
                }
            } else if (id && time >= STOP_TIMEOUT) {
                this.#fail(`${partner} does not restart`);
            } else if (time >= RESTART_TIMEOUT) {
                this.#fail(`${partner} has not come back`);
            }
            return;
        }
        if (!this.#isSlaveReady) {
            this.#readySince = null;
            if (time >= COPY_TIMEOUT) {
                this.#fail(`${partner} is back, but does not have all data`);
            }
            return;
        }
        this.#readySince ??= performance.now();
        const readyTime = performance.now() - this.#readySince;
        const { running = [] } = pair.progress ?? {};
        const hasInstances = this.#running.every(id => running.includes(id));
        if (readyTime >= (hasInstances ? READY_TIME : INSTANCES_TIME)) {
            this.#setState(host, 'done');
        }
    }

    /** Whether the slave has everything and can take over */
    get #isSlaveReady(): boolean {
        const { pair, isRedundant } = this.#options;
        const { progress } = pair;
        return (
            isRedundant() &&
            !!progress &&
            !Object.keys(progress.copies).length &&
            !!progress.folders &&
            !!progress.packages &&
            progress.packages.state !== 'unknown' &&
            progress.packages.state !== 'copying'
        );
    }

    /**
     * This host should have been restarted
     *
     * @param host its entry
     */
    #checkOwn(host: PairRestartHost): void {
        if (this.#ownId !== host.id) {
            // nobody has taken over meanwhile, so it is the master again
            if (this.#checkVersion(host, this.#options.pair.version)) {
                this.#setState(host, 'done');
            }
        } else if (performance.now() - this.#since >= STOP_TIMEOUT) {
            this.#fail(`${host.address} does not restart`);
        }
    }

    /**
     * Look whether the update has worked, if it is one
     *
     * @param host the host that is back
     * @param version version of its js-controller
     * @returns false if it has not, and nothing goes on
     */
    #checkVersion(host: PairRestartHost, version: string): boolean {
        const action = this.#action;
        const isUpdated = action.type === 'system' || version === action.version;
        if (!isUpdated) {
            this.#fail(`js-controller of ${host.address} could not be updated to ${action.version}, its log says why`);
        }
        return isUpdated;
    }

    /**
     * A host is in another state now
     *
     * @param host its entry
     * @param state the state
     * @param id its ID before the restart
     */
    #setState(host: PairRestartHost, state: PairRestartHost['state'], id = host.id): void {
        Object.assign(host, { state, id });
        this.#since = performance.now();
        this.#readySince = null;
        if (this.#current) {
            this.#options.onChanged(this.#status!);
        } else {
            this.#end();
        }
    }

    /** All hosts are done */
    #end(): void {
        const { logger, logPrefix, onChanged } = this.#options;
        const status = this.#status!;
        status.end = Date.now();
        logger.info(`${logPrefix} Ready on ${status.hosts.map(({ address }) => address).join(' and ')}`);
        onChanged(status);
    }

    /**
     * It does not go on
     *
     * @param reason why
     */
    #fail(reason: string): void {
        const { onChanged, onFailed } = this.#options;
        const status = this.#status!;
        const waiting = status.hosts.filter(({ state }) => state === 'waiting').map(({ address }) => address);
        status.end = Date.now();
        status.error = reason;
        onChanged(status);
        onFailed(waiting.length ? `${reason}. Nothing was done on ${waiting.join(' and ')}` : reason);
    }
}
