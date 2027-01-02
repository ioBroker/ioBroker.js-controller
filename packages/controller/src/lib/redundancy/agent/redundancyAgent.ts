import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import type { RedundancyConfig, RedundancySerial } from '@/lib/redundancy/config.js';
import {
    Election,
    type Heartbeat,
    type HeartbeatPath,
    type RedundancyRole,
    type Waiting,
} from '@/lib/redundancy/election.js';
import { CHANNELS, NO_DATA_EPOCH, getEpoch, type PairPosition } from '@/lib/redundancy/position.js';
import { REDUNDANCY_AGENT_SOCKET, REDUNDANCY_LEASE_FILE } from '@iobroker/js-controller-common-db/constants';
import { AddressWatcher } from './addressWatcher.js';
import { ClockWatcher } from './clockWatcher.js';
import { createEndHeartbeat } from './endedPair.js';
import { HeartbeatSerial } from './heartbeatSerial.js';
import { HeartbeatSocket, decodeHeartbeat, encodeHeartbeat, type HeartbeatLink } from './heartbeatSocket.js';
import { STATUS_INTERVAL, receiveMessages, sendMessage, type ControllerMessage, type PairStatus } from './messages.js';
import type { Network } from './network.js';
import { PairStateFile } from './pairState.js';
import { ProcessWatcher } from './processes.js';

/** Milliseconds between two heartbeats */
const HEARTBEAT_INTERVAL = 200;
/** Milliseconds between two renewals of the shared address, less than half of its lifetime */
const ADDRESS_INTERVAL = 500;
/**
 * The address is announced several times, as a device can miss it, in ms after the change of the master or after the other
 * host came back
 */
const ANNOUNCE_AFTER = [0, 500, 2_000, 10_000];
/** Milliseconds between two searches for the processes of the controller */
const PROCESS_INTERVAL = 1_000;
/** Milliseconds between two checks whether missing programs were installed meanwhile */
const PROGRAM_INTERVAL = 10_000;
/** A path works if a heartbeat arrived within this time, in ms */
const PATH_TIMEOUT = 1_000;
/** With a restored backup the epoch rises so much that the other host cannot have a newer one */
const RESTORED_EPOCHS = 1_000;
/** A controller that does not report for this time hangs, and the other host takes over, in ms */
const CONTROLLER_TIMEOUT = 15_000;

/**
 * The instances may control the devices this long after the last heartbeat of a working master, in ms. Shorter than the
 * time after which the other host takes over
 */
const LEASE_TIME = 1_000;

/** The other host answers much faster at a normal start, in ms */
const WAITING_LOG_DELAY = 10_000;

/** Time to send the last heartbeat, in ms */
const STOP_DELAY = 200;

/** The other host confirms the end of the pair within this time, in ms. Otherwise it is off or cannot be reached */
const END_TIMEOUT = 3_000;

/** Logger of the agent */
export type AgentLogger = Record<'info' | 'warn' | 'error', (message: string) => void>;

/** Options of the {@link RedundancyAgent} */
export interface RedundancyAgentOptions {
    /** Settings of the pair */
    config: RedundancyConfig;
    /** Access to the network */
    network: Network;
    /** Logger */
    logger: AgentLogger;
    /** Path of the socket for the controller */
    socketPath?: string;
    /** Path of the file that tells the instances until when this host is the master */
    leasePath?: string;
    /** The data directory of ioBroker */
    dataDir: string;
    /** User and group that may use the socket if the agent runs as root */
    owner?: { uid: number; gid: number };
    /** End this process if js-controller was updated since its start, so the service starts the new code */
    restartIfUpdated?: () => boolean;
    /** End this process, so the service starts it with the new settings */
    restart?: () => void;
}

/** The controller that is connected, and everything that ends with it */
interface ControllerSession {
    /** ID of the session, the other host sends it back */
    id: string;
    socket: net.Socket;
    /** Position of the databases, as far as the agent knows */
    position: PairPosition;
    election: Election;
    /** Last report of the controller */
    reportedAt: number;
    /** The processes of the instances */
    processes: ProcessWatcher;
    /** ID of the epoch this host has started as the master, its databases follow a moment later */
    epochId: string;
    timers: Set<NodeJS.Timeout>;
    /** Since when this host waits for the other one, `Infinity` if the log says it already */
    waitsSince: number | null;
}

/**
 * Finds out which host is the master and gives it the shared address.
 *
 * It is a process of its own, as it has to work on time: the controller can be busy for seconds, e.g. with a large
 * object view. And it needs rights for the network, which neither the controller nor the
 * adapters should have.
 *
 * It only takes part while the controller of this host is connected and works. Otherwise the other host hears nothing
 * and takes over.
 */
export class RedundancyAgent {
    readonly #options: RedundancyAgentOptions;
    readonly #sockets: Partial<Record<HeartbeatPath, HeartbeatLink>> = {};
    /** When something arrived last */
    readonly #heardAt: Record<HeartbeatPath, number> = { main: -Infinity, direct: -Infinity };
    #server: net.Server | null = null;
    #session: ControllerSession | null = null;
    #partner: Heartbeat | null = null;
    #isRouterVisible = false;
    #isHolding = false;
    #stopWatching: (() => void) | null = null;
    #leaseFile: number | null = null;
    /** The kernel cannot be told to forget the data of killed instances. The user knows it already */
    #isUnsentDataKept = false;
    readonly #pairState: PairStateFile;
    /** Programs this agent needs that are not installed */
    #missingPrograms: string[] = [];
    /** Compares the time of day of both hosts */
    readonly #clockWatcher: ClockWatcher;
    /** Finds other devices with the addresses of this host */
    readonly #addressWatcher: AddressWatcher;
    /** The user has ended the pair on this host, which goes on alone */
    #isEnding = false;
    /** Called when the other host has confirmed it */
    #onEndConfirmed: (() => void) | null = null;
    /** Controllers that know already that this host does not start anymore */
    readonly #refused = new WeakSet<net.Socket>();

    /**
     * @param options the options
     */
    constructor(options: RedundancyAgentOptions) {
        this.#options = options;
        this.#pairState = new PairStateFile(options.dataDir, message => this.#log('error', message), options.owner);
        const { config, network, logger } = options;
        this.#clockWatcher = new ClockWatcher(logger);
        this.#addressWatcher = new AddressWatcher({
            getAddresses: () => [
                config.main.address,
                ...(this.#session && this.#isMaster(this.#session) ? [config.sharedAddress] : []),
            ],
            findOwners: address => network.findOtherOwners(address),
            logger,
        });
    }

    /** Wait for the controller */
    async start(): Promise<void> {
        const {
            config,
            network,
            socketPath = REDUNDANCY_AGENT_SOCKET,
            leasePath = REDUNDANCY_LEASE_FILE,
            owner,
        } = this.#options;
        await this.#checkPrograms();
        // the last run could have ended without cleaning up
        await network.dropAddress();
        await this.#forgetUnsentData(true);

        for (const name of ['main', 'direct'] as const) {
            const addresses = config[name];
            if (addresses) {
                this.#sockets[name] = new HeartbeatSocket(addresses, config.port, message =>
                    this.#receive(name, message),
                );
            }
        }
        if (config.serial) {
            this.#openSerial(config.serial);
        }
        this.#addressWatcher.start();
        this.#stopWatching = network.watchRouter(() => this.#session?.election.routerSeen(performance.now()));

        await fs.promises.mkdir(path.dirname(socketPath), { recursive: true });
        await fs.promises.mkdir(path.dirname(leasePath), { recursive: true });
        await fs.promises.rm(socketPath, { force: true });
        this.#leaseFile = fs.openSync(leasePath, 'w', 0o644);
        this.#writeLease(false);
        this.#server = net.createServer(socket => this.#connect(socket));
        this.#server.listen(socketPath);
        await once(this.#server, 'listening');
        await fs.promises.chmod(socketPath, 0o600);
        if (owner) {
            await fs.promises.chown(socketPath, owner.uid, owner.gid);
        }
        this.#log('info', 'Waiting for the controller');
    }

    /**
     * Use a serial line as the direct one
     *
     * @param serial the port
     */
    #openSerial(serial: RedundancySerial): void {
        let former: string | null = null;
        this.#sockets.direct = new HeartbeatSerial(
            serial,
            message => this.#receive('direct', message),
            error => {
                if (error !== former) {
                    former = error;
                    const [level, state] = error
                        ? (['warn', `does not work: ${error}`] as const)
                        : (['info', 'works'] as const);
                    this.#log(level, `The serial port ${serial.port} ${state}`);
                }
            },
        );
    }

    /** Without them this host could not take over, and nobody would notice it before */
    async #checkPrograms(): Promise<void> {
        const former = this.#missingPrograms;
        this.#missingPrograms = await this.#options.network.findMissingPrograms();
        if (this.#missingPrograms.join() === former.join()) {
            return;
        }
        if (this.#missingPrograms.length) {
            this.#log('error', `Please install ${this.#missingPrograms.join(', ')}, this host cannot work without it`);
        } else {
            this.#log('info', 'All programs are installed now');
        }
    }

    /** End everything and take the shared address away from this host */
    async stop(): Promise<void> {
        this.#disconnect('The agent stops');
        this.#stopWatching?.();
        this.#addressWatcher.stop();
        // the last heartbeat goes out meanwhile
        await wait(STOP_DELAY);
        Object.values(this.#sockets).forEach(socket => socket.close());
        this.#server?.close();
        if (this.#leaseFile !== null) {
            fs.closeSync(this.#leaseFile);
            this.#leaseFile = null;
        }
        await this.#dropAddress();
        await this.#forgetUnsentData(false);
        await this.#pairState.close();
    }

    /**
     * Forget what killed instances wanted to send, or go on trying to deliver it
     *
     * @param isForgotten whether to forget it
     */
    async #forgetUnsentData(isForgotten: boolean): Promise<void> {
        try {
            await this.#options.network.forgetUnsentData(isForgotten);
        } catch (e) {
            if (!this.#isUnsentDataKept) {
                this.#isUnsentDataKept = true;
                this.#log('warn', `Devices can get old commands of killed instances for some time: ${e.message}`);
            }
        }
    }

    /**
     * A controller has connected
     *
     * @param socket the connection
     */
    #connect(socket: net.Socket): void {
        socket.on('error', () => {});
        socket.on('close', () => this.#session?.socket === socket && this.#disconnect('The controller has stopped'));
        receiveMessages<ControllerMessage>(socket, message => {
            if (message.type === 'report') {
                this.#report(socket, message);
            } else if (message.type === 'force') {
                this.#force(socket);
            } else if (message.type === 'dataLost') {
                this.#pairState.setOutdated(true);
            } else if (message.type === 'getState') {
                const election = this.#session?.election;
                const waiting = election?.getWaiting(performance.now());
                const text = waiting ? describeWaiting(waiting) : this.#endDescription;
                sendMessage(socket, { type: 'state', role: election?.role ?? null, waiting: text });
            } else if (message.type === 'end') {
                void this.#end(socket);
            } else if (message.type === 'move' && this.#session?.socket === socket) {
                this.#move(this.#session);
            }
        });
    }

    /**
     * The controller works
     *
     * @param socket its connection
     * @param report its report
     */
    #report(socket: net.Socket, report: Extract<ControllerMessage, { type: 'report' }>): void {
        const position = this.#getEffectivePosition(report.position);
        if (!this.#session && this.#options.restartIfUpdated?.()) {
            // the controller connects again
            return;
        }
        if (!this.#session) {
            // the CLI can have set up another pair
            this.#pairState.reload();
            const message = this.#endDescription;
            if (message) {
                if (!this.#refused.has(socket)) {
                    this.#refused.add(socket);
                    sendMessage(socket, { type: 'refused', message });
                }
                return;
            }
        }
        if (this.#session?.socket !== socket) {
            this.#disconnect('Another controller has connected');
            this.#pairState.reload();
            this.#startSession(socket, { ...report, position: this.#getEffectivePosition(report.position) });
            return;
        }
        this.#session.reportedAt = performance.now();
        // A new master knows its epoch before its databases have started it. An old position would confuse the partner
        if (this.#session.election.role !== 'master' || position.objects.epochId === this.#session.epochId) {
            this.#session.position = position;
        }
    }

    /**
     * Get the position that counts in the election.
     *
     * The data of a host that has joined an existing system counts nothing before it has the one of the other host. It
     * can be from a former pair, so the number of its epoch does not tell it. And a restored backup counts more than
     * everything else, although it is older
     *
     * @param position what the controller says
     */
    #getEffectivePosition(position: PairPosition): PairPosition {
        const { isRestored, hasCopy = getEpoch(position) > 0 } = this.#pairState.state;
        const isWorthless = this.#options.config.isCopy && !hasCopy;
        if (!isRestored && !isWorthless) {
            return position;
        }
        const result = { ...position };
        for (const channel of CHANNELS) {
            const { epoch } = position[channel];
            result[channel] = { ...position[channel], epoch: isRestored ? epoch + RESTORED_EPOCHS : NO_DATA_EPOCH };
        }
        return result;
    }

    /**
     * Take part in the election
     *
     * @param socket connection of the controller
     * @param report its first report
     */
    #startSession(socket: net.Socket, report: Extract<ControllerMessage, { type: 'report' }>): void {
        const { pid, position } = report;
        const { config } = this.#options;
        const now = performance.now();
        const id = randomUUID();
        const session: ControllerSession = {
            id,
            socket,
            position,
            reportedAt: now,
            epochId: '',
            processes: new ProcessWatcher(pid),
            timers: new Set(),
            waitsSince: null,
            election: new Election(now, {
                hostId: this.#hostId,
                session: id,
                priority: config.priority,
                heartbeatInterval: HEARTBEAT_INTERVAL,
                startWaitTime: config.startWaitTime,
                outdatedWaitTime: config.outdatedWaitTime,
                hasDirectData: !config.serial,
                mayBeOutdated: this.#pairState.state.mayBeOutdated,
                getPosition: () => session.position,
                onRole: (role, reason, epoch) => this.#onRole(session, role, reason, epoch),
            }),
        };
        this.#session = session;
        this.#log('info', 'The controller has connected, looking for the other host');
        // they can have been installed meanwhile
        void this.#checkPrograms();
        session.timers.add(setInterval(() => this.#tick(session), HEARTBEAT_INTERVAL));
        session.timers.add(setInterval(() => this.#sendStatus(session), STATUS_INTERVAL));
        session.timers.add(setInterval(() => session.processes.update(), PROCESS_INTERVAL));
        session.timers.add(
            setInterval(() => this.#missingPrograms.length && void this.#checkPrograms(), PROGRAM_INTERVAL),
        );
        session.timers.add(
            setInterval(() => session.election.role === 'master' && this.#holdAddress(session), ADDRESS_INTERVAL),
        );
        this.#tick(session);
    }

    /**
     * Do not take part in the election anymore
     *
     * @param reason why, for the log
     */
    #disconnect(reason: string): void {
        const session = this.#session;
        if (!session) {
            return;
        }
        this.#session = null;
        this.#writeLease(false);
        session.timers.forEach(timer => clearInterval(timer));
        session.socket.destroy();
        void this.#forgetUnsentData(true);
        const { killed, left } = session.processes.kill();
        // at the end of the pair nobody takes over
        const next = this.#isEnding || this.#pairState.state.hasEnded ? '' : ', the other host can take over';
        this.#log('warn', `${reason}${next}${killed ? `. Killed ${killed} processes` : ''}`);
        if (left.length) {
            this.#log(
                'error',
                `Cannot kill processes of the instances, they belong to another user: ${left.join(', ')}`,
            );
        }
        // Nothing controls the devices anymore. As soon as the address is free too, the other host does not have to wait
        void this.#dropAddress().then(() => {
            this.#send(session.election.stop(performance.now()));
            if (this.#isEnding) {
                // it goes on with other settings
                this.#options.restart?.();
            }
        });
    }

    /**
     * Send a heartbeat on every path
     *
     * @param heartbeat the heartbeat
     */
    #send(heartbeat: Heartbeat): void {
        const message = encodeHeartbeat(
            { ...heartbeat, time: Date.now(), ...(this.#isEnding && { ended: 'active' }) },
            this.#options.config.key,
        );
        Object.values(this.#sockets).forEach(socket => socket.send(message));
    }

    get #hostId(): string {
        return getHostId(this.#options.config);
    }

    #tick(session: ControllerSession): void {
        const now = performance.now();
        if (now - session.reportedAt >= CONTROLLER_TIMEOUT) {
            this.#disconnect(`The controller does not answer for ${CONTROLLER_TIMEOUT / 1_000} s`);
            return;
        }

        const { heartbeat, checkAddress } = session.election.tick(now);
        this.#writeLease(session.election.isActive(now), now);
        this.#pairState.setOutdated(session.election.mayBeOutdated);
        this.#logWaiting(session, now);
        if (session.election.synchronized) {
            this.#pairState.setCopied();
        }
        this.#isRouterVisible = heartbeat.router;
        this.#send(heartbeat);

        if (checkAddress) {
            this.#options.network
                .isAddressInUse()
                .catch(e => {
                    this.#log('error', `Cannot check the shared address: ${e.message}`);
                    // Without this check there could be two masters. But a master that works must not stop because of it
                    return session.election.role !== 'master';
                })
                .then(
                    isInUse => session === this.#session && session.election.addressChecked(performance.now(), isInUse),
                )
                .catch(e => this.#log('error', e.message));
        }
    }

    /**
     * A message has arrived
     *
     * @param name path of the message
     * @param message the message
     */
    #receive(name: HeartbeatPath, message: Buffer): void {
        const heartbeat = decodeHeartbeat(message, this.#options.config.key);
        const isSerial = name === 'direct' && !!this.#options.config.serial;
        if (!heartbeat) {
            // a serial line is not protected against noise, and another key is noticed in the main network
            if (!isSerial) {
                this.#warnAboutKey();
            }
            return;
        }
        if (heartbeat.hostId === this.#hostId) {
            if (!this.#isEchoLogged) {
                this.#isEchoLogged = true;
                this.#log(
                    'warn',
                    'This host hears itself on the serial line. TX of each host has to be connected with RX of the other one, and the port must not be used for a login',
                );
            }
            return;
        }
        if (heartbeat.ended === 'active') {
            this.#stopForever(heartbeat);
            return;
        }
        if (heartbeat.ended === 'passive') {
            this.#onEndConfirmed?.();
            return;
        }
        const now = performance.now();
        const isBack = now - Math.max(this.#heardAt.main, this.#heardAt.direct) >= PATH_TIMEOUT;
        const isMasterToo = heartbeat.role === 'master' && this.#partner?.role !== 'master';
        this.#heardAt[name] = now;
        this.#partner = heartbeat;
        this.#clockWatcher.receive(heartbeat.time);
        const session = this.#session;
        session?.election.receive(now, heartbeat, name === 'main');
        if (session && (isBack || isMasterToo) && this.#isMaster(session)) {
            // A host that was paused or cut off as the master still had the address when it came back, and may have told it
            // to devices. They would send everything to the wrong host until they ask again, which can take minutes
            this.#announceSeveralTimes(session);
        }
    }

    #isWarned = false;
    #isEchoLogged = false;

    #warnAboutKey(): void {
        if (!this.#isWarned) {
            this.#isWarned = true;
            this.#log('error', 'The other host has another key, so both cannot work together');
        }
    }

    #move(session: ControllerSession): void {
        try {
            session.election.move();
        } catch (e) {
            sendMessage(session.socket, { type: 'error', message: e.message });
        }
    }

    /**
     * The user ends the pair. This host goes on alone, and the other one must know it before it misses the heartbeats
     *
     * @param socket connection of the controller or of the CLI
     */
    async #end(socket: net.Socket): Promise<void> {
        const session = this.#session;
        // a host that waits for the other one can go on alone too, e.g. if that one is broken
        if (!session || (session.election.role !== 'starting' && !this.#isMaster(session))) {
            sendMessage(socket, { type: 'error', message: 'Only the master can end the pair' });
            return;
        }
        if (session.election.role === 'starting' && (await this.#options.network.isAddressInUse().catch(() => false))) {
            const message = 'The other host has the shared address, so it works. End the pair there';
            sendMessage(socket, { type: 'error', message });
            return;
        }
        this.#log('info', 'The user ends the pair, this host goes on alone');
        this.#isEnding = true;
        const confirmed = new Promise<boolean>(resolve => (this.#onEndConfirmed = () => resolve(true)));
        void Promise.race([confirmed, wait(END_TIMEOUT, false)]).then(isPartnerInformed => {
            this.#onEndConfirmed = null;
            const [level, state] = isPartnerInformed
                ? (['info', 'knows it'] as const)
                : (['warn', 'does not answer, it is told later'] as const);
            this.#log(level, `The other host ${state}`);
            sendMessage(socket, { type: 'ended', isPartnerInformed });
        });
    }

    /**
     * The user has ended the pair on the other host, so this one must not control anything anymore. Not even if it is
     * the master right now, e.g. as the other host was off for some time
     *
     * @param heartbeat what the other host says
     */
    #stopForever(heartbeat: Heartbeat): void {
        if (!this.#pairState.state.hasEnded) {
            // Only an answer to this session is new. Anything else can be an old message that someone sends again
            if (!this.#session || heartbeat.echo?.session !== this.#session.id) {
                return;
            }
            this.#pairState.setEnded();
            this.#disconnect('The user has ended the pair on the other host');
        }
        // it waits for this
        void this.#pairState.close().then(() => this.#send(createEndHeartbeat(this.#hostId, 'passive')));
    }

    /** Why this host does not start anymore, null if the pair has not ended */
    get #endDescription(): string | null {
        const { config } = this.#options;
        return this.#pairState.state.hasEnded
            ? `The pair has ended, and ${config.main.partner} goes on alone. So ioBroker does not start here, both would control the same devices. To use this host again, let it join with the command that \`iobroker redundancy setup\` shows on ${config.main.partner}. Or let it work alone with its copy of all instances: \`iobroker redundancy disable\``
            : null;
    }

    /**
     * Tell the user why nothing works yet after a start
     *
     * @param session the session
     * @param now the current time
     */
    #logWaiting(session: ControllerSession, now: number): void {
        const waiting = session.election.getWaiting(now);
        session.waitsSince = waiting && (session.waitsSince ?? now);
        if (waiting && now - session.waitsSince! >= WAITING_LOG_DELAY) {
            session.waitsSince = Infinity;
            this.#log('warn', describeWaiting(waiting));
        }
    }

    /**
     * The user wants this host to be the master
     *
     * @param socket connection of the CLI
     */
    #force(socket: net.Socket): void {
        try {
            if (this.#endDescription) {
                throw new Error(this.#endDescription);
            }
            if (!this.#session) {
                throw new Error('js-controller does not run on this host');
            }
            this.#session.election.force(performance.now());
            this.#log('info', 'The user wants this host to be the master');
            sendMessage(socket, { type: 'forced' });
        } catch (e) {
            sendMessage(socket, { type: 'error', message: e.message });
        }
    }

    #onRole(session: ControllerSession, role: RedundancyRole, reason: string, epoch: number): void {
        if (role === 'slave') {
            this.#pairState.setOutdated(true);
        }
        this.#log('info', `This host is ${role === 'starting' ? 'not the master anymore' : `the ${role}`}: ${reason}`);
        if (role === 'master') {
            session.epochId = randomUUID();
            const position = { ...session.position };
            for (const channel of CHANNELS) {
                position[channel] = { epoch, epochId: session.epochId, seq: position[channel].seq };
            }
            session.position = position;
            this.#writeLease(true);
            void this.#forgetUnsentData(false);
            this.#announceSeveralTimes(session);
        } else {
            this.#writeLease(false);
            void this.#forgetUnsentData(true);
            void this.#dropAddress();
        }
        const { epochId } = session;
        // `yields` is set after this call
        queueMicrotask(() =>
            sendMessage(session.socket, {
                type: 'role',
                role,
                reason,
                epoch,
                epochId,
                yields: session.election.yields,
            }),
        );
    }

    #announceSeveralTimes(session: ControllerSession): void {
        for (const delay of ANNOUNCE_AFTER) {
            const timer = setTimeout(() => {
                session.timers.delete(timer);
                void this.#announceAddress(session);
            }, delay);
            session.timers.add(timer);
        }
    }

    async #announceAddress(session: ControllerSession): Promise<void> {
        await this.#holdAddress(session);
        if (this.#isMaster(session)) {
            await this.#options.network
                .announceAddress()
                .catch(e => this.#log('error', `Cannot announce the shared address: ${e.message}`));
        }
    }

    /**
     * Whether this host is the master right now
     *
     * @param session the session
     */
    #isMaster(session: ControllerSession): boolean {
        return session === this.#session && session.election.isActive(performance.now());
    }

    async #holdAddress(session: ControllerSession): Promise<void> {
        if (!this.#isMaster(session)) {
            return;
        }
        this.#isHolding = true;
        await this.#options.network
            .holdAddress()
            .catch(e => this.#log('error', `Cannot set the shared address: ${e.message}`));
        if (!this.#isMaster(session)) {
            // the role has changed meanwhile
            await this.#dropAddress();
        }
    }

    async #dropAddress(): Promise<void> {
        if (this.#isHolding) {
            this.#isHolding = false;
            await this.#options.network
                .dropAddress()
                .catch(e => this.#log('error', `Cannot remove the shared address: ${e.message}`));
        }
    }

    /**
     * Tell the instances whether they can control the devices. They read it directly before they send something, so a
     * host that was hanging does not disturb the new master
     *
     * @param isMaster whether this host is the master
     * @param now when this was found out. If the host was hanging since then, the lease is over already
     */
    #writeLease(isMaster: boolean, now = performance.now()): void {
        if (this.#leaseFile === null) {
            return;
        }
        // the instances use this clock. It is read first, so hanging right here cannot make the lease longer either
        const time = process.hrtime.bigint();
        const rest = LEASE_TIME - (performance.now() - now);
        const until = isMaster ? time + BigInt(Math.round(rest * 1_000_000)) : 0n;
        const data = Buffer.alloc(8);
        data.writeBigInt64LE(until);
        // in memory and so small that nobody can read only a part of it
        fs.writeSync(this.#leaseFile, data, 0, data.length, 0);
    }

    #sendStatus(session: ControllerSession): void {
        const now = performance.now();
        const paths = {
            main: now - this.#heardAt.main < PATH_TIMEOUT,
            direct: now - this.#heardAt.direct < PATH_TIMEOUT,
        };
        const status: PairStatus = {
            role: session.election.role,
            isSynchronized: session.election.synchronized,
            canPartnerTakeOver: session.election.canPartnerTakeOver,
            isRouterVisible: this.#isRouterVisible,
            missingPrograms: this.#missingPrograms,
            addressConflicts: this.#addressWatcher.conflicts,
            clockDifference: this.#clockWatcher.difference,
            paths,
        };
        if (this.#partner && (paths.main || paths.direct)) {
            const { role, router, position } = this.#partner;
            status.partner = { role, isRouterVisible: router, position };
        }
        sendMessage(session.socket, { type: 'status', status });
    }

    #log(level: keyof AgentLogger, message: string): void {
        this.#options.logger[level](message);
    }
}

/**
 * Get the ID that decides if nothing else does. The addresses of both hosts differ, and both know them
 *
 * @param config settings of the pair
 */
export function getHostId(config: Pick<RedundancyConfig, 'main'>): string {
    return config.main.address
        .split('.')
        .map(part => part.padStart(3, '0'))
        .join('.');
}

/**
 * Tell the user what this host waits for
 *
 * @param waiting what the election says
 */
export function describeWaiting(waiting: Waiting): string {
    const { hasData, seesRouter, mayBeOutdated, rest, isAddressInUse } = waiting;
    if (!hasData) {
        return 'This host has not got the data of the other one yet, so it waits for it';
    }
    if (isAddressInUse) {
        return 'Another host has the shared address, but does not answer to this one, so this one cannot start. If it is from a former pair, end that there with `iobroker redundancy disable` and restart ioBroker';
    }
    const takeover = '`iobroker redundancy takeover` starts it at once';
    if (rest === null) {
        return `The other host does not answer, and this one does not have all of its data, so it waits for it. ${takeover}`;
    }
    if (!seesRouter) {
        return `Neither the other host nor the router answers, so this host waits for them. ${takeover}`;
    }
    const seconds = Math.ceil(rest / 1_000);
    const time = seconds > 90 ? `${Math.ceil(seconds / 60)} minutes` : `${seconds} s`;
    const reason = `The other host does not answer${mayBeOutdated ? ' and can have newer data' : ''}, so this one waits for it`;
    return `${reason}${rest === Infinity ? '' : ` and starts alone in ${time}`}. ${takeover}`;
}
