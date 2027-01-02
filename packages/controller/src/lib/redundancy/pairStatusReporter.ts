import type { Client as StatesClient } from '@iobroker/db-states-redis';
import type { NotificationHandler } from '@iobroker/js-controller-common';
import type { InternalLogger } from '@iobroker/js-controller-common-db/tools';
import type { TaskObject } from '@/lib/objects.js';
import { getConflictProblems } from './agent/addressWatcher.js';
import { getClockProblems } from './agent/clockWatcher.js';
import type { PairStatus } from './agent/messages.js';
import { listDevices } from './deviceCheck.js';
import type { Channel } from './position.js';
import { PairRestart, type RestartTarget, type RestartedPair } from './pairRestart.js';
import type { PackagesProgress, PairAction, PairDetails, PairEvent, SlaveProgress } from './progress.js';
import type { SlaveInfo } from './replication/frames.js';

/** Milliseconds between two reports */
const REPORT_INTERVAL = 1_000;
/** Milliseconds between two looks at the devices of this host */
const DEVICE_INTERVAL = 5_000;
/** The user has to know it if something does not work for so many milliseconds. A restart is faster */
const WARNING_TIME = 5 * 60_000;
/** Some directories change all the time. Only the copy of more bytes than these is worth to be told */
const MIN_FOLDER_COPY = 5 * 1024 * 1024;
/** Number of events that are kept */
const MAX_EVENTS = 100;

/** What the reporter needs to know about the pair */
export interface ReportedPair extends RestartedPair {
    /** Version of js-controller of this host */
    version: string;
    /** Last report of the agent */
    status: PairStatus | null;
    /** What the slave says about itself, null if it is not connected */
    slaveInfo: SlaveInfo | null;
    /** Number of changes of objects, states and files the slave does not have yet, null if it is not connected */
    behind: number | null;
    /** Why this host has become the master, if it was the slave and the former master has failed */
    takeoverReason: string | null;
    /** IDs of the enabled instances that only work on the other host */
    instancesOfPartner: string[];
    /** Directories of instances the other host does not get, with the reason */
    foldersNotCopied: string[];
    /** Directories of instances this host cannot read, with the reason */
    folderProblems: Record<string, string>;
    /** What was replaced on the other host although it had changes this one does not know */
    replacedData: string | null;
    /** Why this host is the master */
    roleReason: string;
    /** What the slave does right now, null if it is not known */
    progress: SlaveProgress | null;
    /** Get the whole copies the slave has got since the last call */
    takeCopies: () => { name: Channel; time: number; ts: number }[];
    /** Get everything the user can see about the pair */
    getDetails: () => Promise<PairDetails>;
}

/** Options of the {@link PairStatusReporter} */
export interface PairStatusReporterOptions {
    /** The pair */
    pair: ReportedPair;
    /** Settings of the pair in iobroker.json */
    settings: Pick<
        NonNullable<ioBroker.IoBrokerJson['redundancy']>,
        'main' | 'direct' | 'serial' | 'router' | 'sharedAddress'
    >;
    /** The states database */
    states: Pick<StatesClient, 'getState' | 'setState' | 'subscribe'>;
    /** ID of the host object */
    hostObjectPrefix: ioBroker.ObjectIDs.Host;
    /** Tells the user what is wrong */
    notificationHandler: Pick<NotificationHandler, 'addMessage' | 'clearNotifications'>;
    /** Give the role to the other host */
    move: () => Promise<void>;
    /** Logger */
    logger: Pick<InternalLogger, 'info' | 'warn' | 'error'>;
    /** Prefix of all log messages */
    logPrefix: string;
}

/**
 * Get the objects for the states of a pair
 *
 * @param id ID of the host object
 */
export function getPairObjects(id: string): TaskObject[] {
    const create = (
        name: string,
        common: Pick<ioBroker.StateCommon, 'name' | 'type' | 'role' | 'desc' | 'unit'>,
    ): TaskObject => ({
        _id: `${id}.redundancy.${name}`,
        type: 'state',
        common: { read: true, write: false, ...common },
        native: {},
    });
    const indicator = { type: 'boolean', role: 'indicator' } as const;
    return [
        create('master', { name: 'Address of the master', type: 'string', role: 'info.ip' }),
        create('slave', { name: 'Address of the slave', type: 'string', role: 'info.ip' }),
        create('sharedAddress', { name: 'Address the devices use', type: 'string', role: 'info.ip' }),
        create('synchronized', {
            ...indicator,
            name: 'The other host can take over',
            desc: 'It is running, sees the router and has all data',
        }),
        create('partner', { ...indicator, role: 'indicator.reachable', name: 'The other host answers' }),
        create('mainNetwork', { ...indicator, name: 'The other host answers in the main network' }),
        create('directLine', {
            ...indicator,
            name: 'The other host answers on the direct line',
            desc: 'null if there is none',
        }),
        create('router', { ...indicator, name: 'This host sees the router' }),
        create('partnerRouter', { ...indicator, name: 'The other host sees the router' }),
        create('behind', {
            name: 'Changes the other host does not have yet',
            desc: 'null if it is not connected',
            type: 'number',
            role: 'value',
        }),
        create('copying', {
            name: 'What the other host is copying',
            desc: 'objects, states, files, folders, adapters, backups or empty',
            type: 'string',
            role: 'text',
        }),
        create('progress', {
            name: 'How much of it is copied',
            desc: 'null if nothing is copied or if it is not known',
            type: 'number',
            role: 'value',
            unit: '%',
        }),
        create('events', {
            name: 'What has happened to the pair',
            desc: 'JSON array, the last event is the first one',
            type: 'string',
            role: 'json',
        }),
        create('restart', {
            name: 'Restart or update of both hosts one after another',
            desc: 'JSON object with the state of every host, missing if this has not happened yet',
            type: 'string',
            role: 'json',
        }),
        create('devices', {
            name: 'Serial ports and sticks of both hosts',
            desc: 'JSON object with a list per address of the host',
            type: 'string',
            role: 'json',
        }),
        create('problems', {
            name: 'What does not work',
            desc: 'JSON object with the reasons per instance, on the other host or because of it',
            type: 'string',
            role: 'json',
        }),
        create('notCopied', {
            name: 'Directories the other host does not get',
            desc: 'JSON array of directories of instances, each with the reason',
            type: 'string',
            role: 'json',
        }),
        {
            _id: `${id}.redundancy.move`,
            type: 'state',
            common: {
                name: 'Give the role of the master to the other host',
                type: 'boolean',
                role: 'button',
                read: false,
                write: true,
            },
            native: {},
        },
    ];
}

/** Shows the state of the pair in states of the master, and tells the user if something is wrong */
export class PairStatusReporter {
    readonly #options: PairStatusReporterOptions;
    readonly #reported = new Map<string, ioBroker.StateValue>();
    #timer: NodeJS.Timeout | null = null;
    #deviceTimer: NodeJS.Timeout | null = null;
    /** Serial ports and sticks of this host */
    #devices: string[] = [];
    /** Since when something does not work */
    #warningSince: number | null = null;
    /** What the user knows already */
    #warning: string | null = null;
    #replacedData: string | null = null;
    /** What has happened, the last event is the first one. Null until the ones of the former master are read */
    #events: PairEvent[] | null = null;
    /** Events that have not been written yet */
    #newEvents: PairEvent[] = [];
    /** What worked the last time, per name of the event */
    readonly #works = new Map<string, boolean>();
    #problems: Record<string, string> = {};
    /** The adapters on the slave */
    #adapters: PackagesProgress['adapters'] | null = null;
    readonly #restart: PairRestart;

    /**
     * @param options the options
     */
    constructor(options: PairStatusReporterOptions) {
        this.#options = options;
        const { pair, settings, logger, logPrefix } = options;
        this.#restart = new PairRestart({
            pair,
            address: settings.main.address,
            partner: settings.main.partner,
            canMove: () => this.#canMove,
            isRedundant: () => this.isRedundant,
            onChanged: status => this.#write('restart', JSON.stringify(status)),
            onFailed: reason => {
                const text = `The restart or the update of both hosts one after another has ended: ${reason}`;
                logger.error(`${logPrefix} ${text}`);
                this.#notify(text);
            },
            logger,
            logPrefix,
        });
    }

    /** Start to report. This host is the master */
    start(): void {
        const { states, hostObjectPrefix, logger, logPrefix, pair, settings } = this.#options;
        states
            .subscribe(`${hostObjectPrefix}.redundancy.move`)
            .catch(e => logger.error(`${logPrefix} Cannot subscribe to redundancy.move: ${e.message}`));
        if (pair.takeoverReason) {
            const { address, partner } = settings.main;
            this.#notify(`${address} has replaced ${partner} as the master: ${pair.takeoverReason}`);
        }
        this.#addEvent({ type: 'master', ok: true, host: settings.main.address, text: pair.roleReason });
        void this.#readEvents();
        void this.#readRestart();
        this.#report();
        this.#timer = setInterval(() => this.#report(), REPORT_INTERVAL);
        const readDevices = (): Promise<void> => listDevices().then(devices => void (this.#devices = devices));
        void readDevices();
        this.#deviceTimer = setInterval(readDevices, DEVICE_INTERVAL);
    }

    /** Stop to report */
    stop(): void {
        for (const timer of [this.#timer, this.#deviceTimer]) {
            if (timer) {
                clearInterval(timer);
            }
        }
    }

    /** Get everything the user can see about the pair */
    getDetails(): Promise<PairDetails> {
        return this.#options.pair.getDetails();
    }

    /** Get the events of the former master, they are in the same state */
    async #readEvents(): Promise<void> {
        const { states, hostObjectPrefix, logger, logPrefix } = this.#options;
        let events: unknown;
        try {
            const state = await states.getState(`${hostObjectPrefix}.redundancy.events`);
            events = JSON.parse((state?.val as string | undefined) || '[]');
        } catch (e) {
            logger.warn(`${logPrefix} Cannot read the former events of the pair: ${e.message}`);
        }
        this.#events = Array.isArray(events) ? (events as PairEvent[]) : [];
        this.#writeEvents();
    }

    /** Go on with a restart of the hosts that the former master has started, it is in the same state */
    async #readRestart(): Promise<void> {
        const { states, hostObjectPrefix, logger, logPrefix } = this.#options;
        try {
            const state = await states.getState(`${hostObjectPrefix}.redundancy.restart`);
            this.#restart.resume(JSON.parse((state?.val as string | undefined) || 'null'));
        } catch (e) {
            logger.warn(`${logPrefix} Cannot read how far the restart of the hosts is: ${e.message}`);
        }
    }

    /**
     * Restart the systems of the hosts or update js-controller there, one after another
     *
     * @param action what to do
     * @param target on which hosts
     * @throws {Error} if this is not possible
     */
    restart(action: PairAction, target?: RestartTarget): Promise<void> {
        return this.#restart.start(action, target);
    }

    /**
     * Something has happened
     *
     * @param event what
     */
    #addEvent(event: Omit<PairEvent, 'ts'> & { ts?: number }): void {
        this.#newEvents.unshift({ ts: Date.now(), ...event });
    }

    #writeEvents(): void {
        if (this.#events && this.#newEvents.length) {
            this.#events = [...this.#newEvents, ...this.#events].slice(0, MAX_EVENTS);
            this.#newEvents = [];
            this.#write('events', JSON.stringify(this.#events));
        }
    }

    /**
     * Remember it if something works again or does not work anymore
     *
     * @param type type of the event
     * @param ok whether it works
     * @param host address of the host it is about
     */
    #checkEvent(type: PairEvent['type'], ok: boolean, host: string): void {
        const key = `${type}/${host}`;
        const former = this.#works.get(key);
        this.#works.set(key, ok);
        // after the start only what does not work is worth to be told
        if (former === undefined ? !ok && type !== 'synchronized' && type !== 'partner' : former !== ok) {
            this.#addEvent({ type, ok, host });
        }
    }

    /**
     * Find out what has changed
     *
     * @param problems what does not work on the other host
     */
    #checkEvents(problems: Record<string, string>): void {
        const { pair, settings } = this.#options;
        const { status, progress } = pair;
        const { address, partner } = settings.main;
        this.#checkEvent('partner', !!status?.partner, partner);
        if (status?.partner) {
            this.#checkEvent('mainNetwork', status.paths.main, partner);
            if (this.#hasDirectLine) {
                this.#checkEvent('directLine', status.paths.direct, partner);
            }
            this.#checkEvent('router', status.partner.isRouterVisible, partner);
        }
        if (status) {
            this.#checkEvent('router', status.isRouterVisible, address);
        }
        this.#checkEvent('synchronized', this.isRedundant, partner);
        for (const { name, time, ts } of pair.takeCopies()) {
            this.#addEvent({ type: 'copied', ok: true, host: partner, name, time, ts });
        }

        const isNew = (id: string): boolean => id in problems && !(id in this.#problems);
        const isSolved = (id: string): boolean => !(id in problems) && id in this.#problems;
        if (pair.slaveInfo) {
            for (const id of Object.keys({ ...this.#problems, ...problems })) {
                if (isNew(id) || isSolved(id)) {
                    this.#addEvent({
                        type: 'problem',
                        ok: isSolved(id),
                        host: partner,
                        name: id.replace(/^system\.adapter\./, ''),
                        text: problems[id] ?? this.#problems[id],
                    });
                }
            }
            this.#problems = problems;
        }

        if (progress?.packages && progress.packages.state !== 'unknown') {
            const { adapters } = progress.packages;
            for (const [name, { installed, replacedAt }] of Object.entries(adapters)) {
                const former = this.#adapters?.[name];
                const isNew = former?.installed !== installed || (!!replacedAt && former.replacedAt !== replacedAt);
                if (this.#adapters && installed && isNew) {
                    this.#addEvent({ type: 'adapter', ok: true, host: partner, name, text: installed });
                }
            }
            this.#adapters = adapters;
        }
        this.#writeEvents();
    }

    /** Write what the slave is copying right now. All details are in the answer to the message `redundancyDetails` */
    #reportCopy(): void {
        const { progress } = this.#options.pair;
        const [copy] = Object.entries(progress?.copies ?? {});
        const missing = Object.values(progress?.folders ?? {}).reduce((sum, { missingSize }) => sum + missingSize, 0);
        const size = Object.values(progress?.folders ?? {}).reduce((sum, folder) => sum + folder.size, 0);
        const packages = progress?.packages?.copy;
        const { backups } = progress ?? {};
        const [name, done, total] = copy
            ? [copy[0], copy[1].done, copy[1].total]
            : packages
              ? ['adapters', packages.done, packages.total]
              : missing > MIN_FOLDER_COPY || (missing > 0 && this.#reported.get('copying') === 'folders')
                ? ['folders', size - missing, size]
                : backups?.missingSize
                  ? ['backups', backups.size - backups.missingSize, backups.size]
                  : ['', 0, null];
        this.#write('copying', name);
        this.#write('progress', name && total ? Math.floor((100 * done) / total) : null);
    }

    /** Whether the other host can become the master if this one gives its role away */
    get #canMove(): boolean {
        const { status } = this.#options.pair;
        return !!status?.canPartnerTakeOver && status.partner?.role === 'slave';
    }

    /** Whether the other host could take over right now if this one fails. Without the router it would not do it */
    get isRedundant(): boolean {
        const { status, slaveInfo } = this.#options.pair;
        return this.#canMove && !!status?.partner?.isRouterVisible && !slaveInfo?.missingPrograms?.length;
    }

    /**
     * Give the role of the master to the other host
     *
     * @param onAccepted called before this host stops
     * @throws {Error} if the other host is not ready
     */
    async move(onAccepted?: () => void): Promise<void> {
        const { logger, logPrefix, settings, move } = this.#options;
        const { partner } = settings.main;
        if (!this.#canMove) {
            throw new Error(`The other host ${partner} is not ready to be the master`);
        }
        logger.info(`${logPrefix} The user gives the role of the master to ${partner}`);
        onAccepted?.();
        await move();
    }

    /**
     * The user has pressed the button
     *
     * @param state the new state
     */
    async handleMoveState(state: ioBroker.State | null | undefined): Promise<void> {
        const { logger, logPrefix } = this.#options;
        if (state?.val && !state.ack) {
            await this.move().catch(e => logger.warn(`${logPrefix} Cannot move the role: ${e.message}`));
        }
    }

    /** Whether there is a second connection, by network or serial */
    get #hasDirectLine(): boolean {
        const { direct, serial } = this.#options.settings;
        return !!(direct || serial);
    }

    #report(): void {
        const { pair, settings } = this.#options;
        const { status, slaveInfo, behind, instancesOfPartner, foldersNotCopied } = pair;
        const { address, partner } = settings.main;
        const problems = {
            ...Object.fromEntries(
                instancesOfPartner.map(id => [
                    id,
                    `only works on ${partner}, so it does not run while that is the slave`,
                ]),
            ),
            ...getConflictProblems(status?.addressConflicts),
            ...getClockProblems(status?.clockDifference),
            ...(slaveInfo && this.#getProblems()),
        };
        this.#write('master', address);
        this.#write('slave', partner);
        this.#write('sharedAddress', settings.sharedAddress.split('/')[0]);
        this.#write('synchronized', this.isRedundant);
        this.#write('partner', !!status?.partner);
        this.#write('mainNetwork', !!status?.paths.main);
        this.#write('directLine', this.#hasDirectLine ? !!status?.paths.direct : null);
        this.#write('router', !!status?.isRouterVisible);
        this.#write('partnerRouter', !!status?.partner?.isRouterVisible);
        this.#write('behind', behind);
        this.#write('devices', JSON.stringify({ [address]: this.#devices, [partner]: slaveInfo?.devices ?? [] }));
        this.#write('problems', JSON.stringify(problems));
        this.#reportCopy();
        this.#restart.check();
        this.#checkEvents(problems);
        this.#write('notCopied', JSON.stringify(foldersNotCopied));
        this.#checkWarning();
        this.#checkReplacedData();
    }

    /** What does not work on the other host */
    #getProblems(): Record<string, string> {
        const { slaveInfo, version, folderProblems } = this.#options.pair;
        return {
            ...(slaveInfo &&
                slaveInfo.version !== version && {
                    'js-controller': `the slave has version ${slaveInfo.version}, the master ${version}`,
                }),
            ...slaveInfo?.problems,
            ...folderProblems,
        };
    }

    /** What the user has to repair, null if everything works */
    #findWarning(): string | null {
        const { pair, settings } = this.#options;
        const { partner } = settings.main;
        const { status, slaveInfo } = pair;
        // it can be the reason for everything else
        const [conflict] = [...(status?.addressConflicts ?? []), ...(slaveInfo?.addressConflicts ?? [])];
        const conflictWarning =
            conflict &&
            `Another device with the hardware address ${conflict.device} uses the address ${conflict.address} of the pair too. Please give it another one`;
        if (this.#canMove && !status!.partner!.isRouterVisible && !status!.isRouterVisible) {
            return `No host sees the router ${settings.router}, so ${partner} cannot take over if this one fails. Please check the address`;
        }
        if (!this.isRedundant) {
            const reason = !status?.partner
                ? 'It does not answer'
                : !status.partner.isRouterVisible
                  ? 'It does not see the router'
                  : slaveInfo?.missingPrograms?.length
                    ? `Please install ${slaveInfo.missingPrograms.join(', ')} there`
                    : 'It does not have all data';
            const warning = `The other host ${partner} cannot take over if this one fails: ${reason}`;
            return conflictWarning ? `${warning}. ${conflictWarning}` : warning;
        }
        if (conflictWarning) {
            return conflictWarning;
        }
        if (!status?.paths.main) {
            return `The other host ${partner} does not answer in the main network, only on the direct line`;
        }
        if (this.#hasDirectLine && !status.paths.direct) {
            return `The direct line to the other host ${partner} does not work`;
        }
        if (status.missingPrograms?.length) {
            return `Please install ${status.missingPrograms.join(', ')} on ${settings.main.address}, the pair needs it`;
        }
        if (status.clockDifference) {
            // without the number: while a clock is corrected slowly, it would be another message again and again
            return `The clocks of ${settings.main.address} and ${partner} show a different time, so the time of all new values jumps if the role moves. Please check the time synchronization (NTP) of both hosts`;
        }
        const [problem] = Object.entries(slaveInfo ? this.#getProblems() : {});
        return problem ? `Not everything works on the other host ${partner}: ${problem[0]}: ${problem[1]}` : null;
    }

    /** Tell the user if something does not work for some time. Nobody would notice it before the master fails */
    #checkWarning(): void {
        const { settings, hostObjectPrefix, notificationHandler, logger, logPrefix } = this.#options;
        const { partner } = settings.main;
        if (this.#restart.isRunning) {
            // it is normal that a host is missing now, and the restart tells the user if it does not come back
            this.#warningSince = null;
            return;
        }
        const warning = this.#findWarning();
        if (!warning) {
            this.#warningSince = null;
            if (this.#warning) {
                this.#warning = null;
                logger.info(`${logPrefix} The other host ${partner} can take over again`);
                notificationHandler
                    .clearNotifications('system', 'redundancy', hostObjectPrefix)
                    .catch(e => logger.error(`${logPrefix} Cannot clear the notification: ${e.message}`));
            }
            return;
        }
        this.#warningSince ??= performance.now();
        if (warning !== this.#warning && performance.now() - this.#warningSince >= WARNING_TIME) {
            this.#warning = warning;
            logger.warn(`${logPrefix} ${warning}`);
            this.#notify(warning);
        }
    }

    /** Tell the user that both hosts have worked without each other, so changes of one of them are gone */
    #checkReplacedData(): void {
        const { pair, settings } = this.#options;
        const { replacedData } = pair;
        if (replacedData && replacedData !== this.#replacedData) {
            this.#replacedData = replacedData;
            this.#notify(
                `The other host ${settings.main.partner} had changes of ${replacedData} that this one does not know, as both have worked without each other. They were replaced by the data of this host. A backup is on the other host in iobroker-data/backup-redundancy/conflicts`,
                'redundancyConflict',
            );
        }
    }

    #notify(message: string, category: 'redundancy' | 'redundancyConflict' = 'redundancy'): void {
        const { notificationHandler, hostObjectPrefix, logger, logPrefix } = this.#options;
        notificationHandler
            .addMessage({ scope: 'system', category, message, instance: hostObjectPrefix })
            .catch(e => logger.error(`${logPrefix} Cannot add a notification: ${e.message}`));
    }

    /**
     * Write a state if it has changed
     *
     * @param name name of the state
     * @param val the new value
     */
    #write(name: string, val: ioBroker.StateValue): void {
        if (this.#reported.get(name) === val) {
            return;
        }
        this.#reported.set(name, val);
        const { states, hostObjectPrefix, logger, logPrefix } = this.#options;
        states
            .setState(`${hostObjectPrefix}.redundancy.${name}`, { val, ack: true, from: hostObjectPrefix })
            .catch(e => {
                this.#reported.delete(name);
                logger.warn(`${logPrefix} Cannot write redundancy.${name}: ${e.message}`);
            });
    }
}
