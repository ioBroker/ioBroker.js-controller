import type { InternalLogger } from '@iobroker/js-controller-common-db/tools';
import type { PairEvent, PairRestartHost, PairRestartStatus, SlaveProgress, SystemRestartDetails } from './progress.js';
import type { SlaveInfo } from './replication/frames.js';

/** A host must be back after this time. The system can check its disk at the start. In ms */
const RESTART_TIMEOUT = 20 * 60_000;
/** It must have everything again after this time, in ms */
const COPY_TIMEOUT = 60 * 60_000;
/** This host must have ended after this time, in ms */
const OWN_RESTART_TIMEOUT = 5 * 60_000;
/** The slave must be ready for this time before the next host is restarted, in ms */
const READY_TIME = 10_000;
/** Some instances may not run again on the slave. Nobody waits longer for them than this time, in ms */
const INSTANCES_TIME = 2 * 60_000;
/** The user should see that it is the turn of the master before the connection ends, in ms */
const OWN_RESTART_DELAY = 3_000;

/** The hosts the user can restart. With `both` the slave is the first one */
export type RestartTarget = 'both' | 'master' | 'slave';

/** What the restart needs to know about the pair. This host is the master */
export interface RestartedPair {
    /** What the slave says about itself, null if it is not connected */
    slaveInfo: Pick<SlaveInfo, 'host'> | null;
    /** What the slave does right now, null if it is not known */
    progress: SlaveProgress | null;
    /** The restart of the system of this host, null if ioBroker cannot restart it */
    systemRestart: SystemRestartDetails | null;
    /** Let the slave restart its system, rejected if it does not do it */
    restartSlave: () => Promise<void>;
    /** Rejected if this host may not restart its system */
    checkMayRestart: () => Promise<void>;
    /** Restart the system of this host. The role moves to the slave when js-controller ends */
    restartOwnSystem: () => void;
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
    /** Something has happened */
    onEvent: (event: Omit<PairEvent, 'ts'>) => void;
    /** It has ended before all hosts were restarted */
    onFailed: (reason: string) => void;
    /** Logger */
    logger: Pick<InternalLogger, 'info' | 'warn' | 'error'>;
    /** Prefix of all log messages */
    logPrefix: string;
}

/**
 * Restarts the systems of both hosts one after another, so one of them always runs the instances: first the slave, and
 * as soon as it has everything again, the master. The role moves only once then, and the former slave, which is the
 * master from then on, looks whether the other host comes back.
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

    /** Whether a host is being restarted or is still waiting for it */
    get isRunning(): boolean {
        return !!this.#status && !this.#status.end;
    }

    /**
     * The user wants to restart the hosts
     *
     * @param target which ones
     * @throws {Error} if this is not possible. Nothing is restarted then
     */
    async start(target: RestartTarget): Promise<void> {
        const { pair, address, partner, canMove, logger, logPrefix } = this.#options;
        if (this.isRunning || this.#isBusy) {
            throw new Error('The hosts are being restarted already');
        }
        const addresses = { both: [partner, address], master: [address], slave: [partner] }[target];
        this.#isBusy = true;
        try {
            if (addresses.includes(address)) {
                await pair.checkMayRestart();
                if (!canMove()) {
                    throw new Error(`The other host ${partner} is not ready to be the master`);
                }
            }
            logger.info(`${logPrefix} The user restarts the system of ${addresses.join(' and then of ')}`);
            this.#status = { start: Date.now(), hosts: addresses.map(item => ({ address: item, state: 'waiting' })) };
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
        const { pair, partner } = this.#options;
        const former = status as PairRestartStatus | null | undefined;
        if (this.#status || !Array.isArray(former?.hosts) || former.end) {
            return;
        }
        this.#status = former;
        this.#since = performance.now();
        const current = this.#current;
        const isExpected =
            !current ||
            (current.address === partner
                ? current.state !== 'waiting'
                : !!pair.systemRestart && !!current.bootId && current.bootId !== pair.systemRestart.bootId);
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

    /**
     * Restart the next host
     *
     * @throws {Error} if it is not possible
     */
    async #restartNext(): Promise<void> {
        const { pair, partner, canMove, logger, logPrefix } = this.#options;
        const host = this.#current!;
        if (host.address === partner) {
            const details = pair.slaveInfo?.host?.restart;
            if (!details) {
                throw new Error(
                    pair.slaveInfo
                        ? `ioBroker cannot restart the system of ${partner}`
                        : `The other host ${partner} is not connected`,
                );
            }
            this.#running = pair.progress?.running ?? [];
            try {
                await pair.restartSlave();
            } catch (e) {
                throw new Error(`The other host ${partner} does not restart: ${e.message}`);
            }
            this.#setState(host, 'restarting', details.bootId);
            return;
        }
        if (!pair.systemRestart) {
            throw new Error(`ioBroker cannot restart the system of ${host.address}`);
        }
        this.#setState(host, 'restarting', pair.systemRestart.bootId);
        setTimeout(() => {
            if (!this.isRunning) {
                return;
            }
            if (!canMove()) {
                this.#fail(`The other host ${partner} is not ready to be the master anymore`);
                return;
            }
            logger.warn(`${logPrefix} Restarting the system of this host, ${partner} becomes the master`);
            pair.restartOwnSystem();
        }, OWN_RESTART_DELAY);
    }

    /**
     * Look how far the slave is
     *
     * @param host its entry
     */
    #checkSlave(host: PairRestartHost): void {
        const { pair, partner, logger, logPrefix, onEvent } = this.#options;
        const time = performance.now() - this.#since;
        if (host.state === 'restarting') {
            const bootId = pair.slaveInfo?.host?.restart?.bootId;
            if (bootId && bootId !== host.bootId) {
                logger.info(`${logPrefix} The system of ${partner} was restarted after ${Math.round(time / 1_000)} s`);
                onEvent({ type: 'restart', ok: true, host: partner });
                this.#setState(host, 'copying');
            } else if (time >= RESTART_TIMEOUT) {
                this.#fail(`${partner} has not come back after the restart of its system`);
            }
            return;
        }
        if (!this.#isSlaveReady) {
            this.#readySince = null;
            if (time >= COPY_TIMEOUT) {
                this.#fail(`${partner} does not have all data after the restart of its system`);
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
        const { pair, onEvent } = this.#options;
        if (pair.systemRestart && pair.systemRestart.bootId !== host.bootId) {
            // nobody has taken over meanwhile, so it is the master again
            onEvent({ type: 'restart', ok: true, host: host.address });
            this.#setState(host, 'done');
        } else if (performance.now() - this.#since >= OWN_RESTART_TIMEOUT) {
            this.#fail(`The system of ${host.address} does not restart`);
        }
    }

    /**
     * A host is in another state now
     *
     * @param host its entry
     * @param state the state
     * @param bootId ID of the start of its system
     */
    #setState(host: PairRestartHost, state: PairRestartHost['state'], bootId = host.bootId): void {
        Object.assign(host, { state, bootId });
        this.#since = performance.now();
        this.#readySince = null;
        if (this.#current) {
            this.#options.onChanged(this.#status!);
        } else {
            this.#end();
        }
    }

    /** All hosts were restarted */
    #end(): void {
        const { logger, logPrefix, onChanged } = this.#options;
        const status = this.#status!;
        status.end = Date.now();
        logger.info(`${logPrefix} ${status.hosts.map(({ address }) => address).join(' and ')} restarted, all is ready`);
        onChanged(status);
    }

    /**
     * It does not go on
     *
     * @param reason why
     */
    #fail(reason: string): void {
        const { onChanged, onEvent, onFailed } = this.#options;
        const status = this.#status!;
        const host = this.#current;
        const waiting = status.hosts.filter(({ state }) => state === 'waiting').map(({ address }) => address);
        status.end = Date.now();
        status.error = reason;
        onEvent({ type: 'restart', ok: false, host: host?.address, text: reason });
        onChanged(status);
        onFailed(waiting.length ? `${reason}, so ${waiting.join(' and ')} was not restarted` : reason);
    }
}
