import {
    NO_DATA_EPOCH,
    comparePositions,
    getEpoch,
    getHighestEpoch,
    isSamePosition,
    isUpToDate,
    positionToString,
    type PairPosition,
} from './position.js';

/**
 * Role of a host of a redundant pair
 *
 * - `starting`: looks for the partner, nobody knows yet who becomes the master. A former master is in this state too,
 *   until it hears that the partner took over
 * - `master`: runs the instances and has the shared address
 * - `slave`: follows the master
 */
export type RedundancyRole = 'starting' | 'master' | 'slave';

/**
 * The network interface of a host that hangs keeps the shared address for some time. How long after the takeover time the
 * slave only asks again, in ms
 */
const ADDRESS_EXPIRY_TIME = 1_500;

/**
 * If the hosts only hear each other on a serial line, the slave can take over with data that was complete within this
 * time, in ms. A host needs up to 3 seconds to find out that it is cut off
 */
const RECENT_COPY_TIME = 5_000;

/**
 * A master that lost the router and its partner at the same moment waits only this long for the partner after the router
 * is back, in ms. Most likely the partner has failed too, e.g. both had the same power supply
 */
const OUTAGE_WAIT_TIME = 60_000;
/** Not if the router was gone for longer, in ms. If the partner has taken over, it could have changed too much by then */
const MAX_OUTAGE_TIME = 600_000;

/** Why a host has become the master although its partner can have newer data. The user has to know it */
export const REASON_OUTDATED = 'No other host found, it may have newer data';

/** The two connections between the hosts */
export type HeartbeatPath = 'main' | 'direct';

/** Message both hosts send each other all the time, on every path between them */
export interface Heartbeat {
    /** Unique ID of the host, its MAC address */
    hostId: string;
    /** Changes with every start of the host, as its clock starts again too */
    session: string;
    /** When it was sent, by the clock of the sender */
    sentAt: number;
    /** The last heartbeat the sender got from the receiver. It proves that the connection works in both directions */
    echo: Pick<Heartbeat, 'session' | 'sentAt'> | null;
    /** Role of the sender, `stopped` in its last heartbeat: it does nothing anymore until it starts again */
    role: RedundancyRole | 'stopped';
    /** Priority of the sender */
    priority: number;
    /** Position of the databases of the sender */
    position: PairPosition;
    /** Whether the sender has everything the master has, so it can take over */
    synchronized: boolean;
    /** Whether the sender sees the router */
    router: boolean;
    /** The sender was the master and gives the role to the receiver, as soon as that has all changes */
    yields: boolean;
    /** Whether the sender had everything until a moment ago. It can take over if the last changes cannot be copied */
    hasRecentCopy?: boolean;
    /**
     * Time of day of the sender. Only to compare the clocks: it can jump, so nothing else may depend on it. The agent sets
     * it, and an older version does not
     */
    time?: number;
    /**
     * Set after the user has ended the pair: `active` if the sender goes on alone, `passive` if it knows that the other
     * host does, and does nothing anymore
     */
    ended?: 'active' | 'passive';
}

/** Options of the {@link Election} */
export interface ElectionOptions {
    /** Unique ID of the host, its MAC address. The higher one becomes the master if nothing else decides */
    hostId: string;
    /** Changes with every start of the host */
    session: string;
    /** The host with the higher priority becomes the master if both have the same data */
    priority?: number;
    /** Milliseconds between two calls of `tick` */
    heartbeatInterval?: number;
    /** Milliseconds without a sign of the partner and the router, after which the master stops */
    leaseTime?: number;
    /** Milliseconds without a sign of the master, after which the slave takes over */
    takeoverTime?: number;
    /** Milliseconds a host that starts alone waits for its partner */
    startWaitTime?: number;
    /** The same if the partner can have newer data. `Infinity` if only the user may decide it */
    outdatedWaitTime?: number;
    /** Whether the changes can be copied on the direct line too. A serial one is too slow for it. Default: true */
    hasDirectData?: boolean;
    /** What {@link Election.mayBeOutdated} said before this host was started */
    mayBeOutdated?: boolean;
    /** Milliseconds the partner has to get the last changes if the master gives its role away */
    handoverTime?: number;
    /**
     * Milliseconds between two checks of the shared address if the master does not hear its partner. It varies by the
     * half, so two masters that do not hear each other do not find out and stop at the same time
     */
    addressCheckInterval?: number;
    /** Get a random number between 0 and 1 */
    random?: () => number;
    /** Get the current position of the databases */
    getPosition: () => PairPosition;
    /**
     * Called when the role changes, or if the master needs a newer epoch. The master has to start the given epoch
     * before it returns
     *
     * @param role the new role
     * @param reason why it has changed, for the log
     * @param epoch the epoch to start, if the host is the master
     */
    onRole: (role: RedundancyRole, reason: string, epoch: number) => void;
}

/** What a host waits for, if there is no master and the partner does not answer */
export interface Waiting {
    /** Whether this host has any data, otherwise it cannot start alone */
    hasData: boolean;
    /** Whether it sees the router, otherwise it does not start alone */
    seesRouter: boolean;
    /** Whether the partner can have newer data */
    mayBeOutdated: boolean;
    /** Milliseconds until it starts alone. `Infinity` or null if only the user can decide it */
    rest: number | null;
    /** Whether another host had the shared address when it was looked for the last time */
    isAddressInUse: boolean;
}

/** What the host has to do after a tick */
export interface ElectionStep {
    /** To send to the partner on every path */
    heartbeat: Heartbeat;
    /** Ask in the network whether another host has the shared address, and call `addressChecked` with the answer */
    checkAddress: boolean;
}

/**
 * Decides which host of a redundant pair is the master.
 *
 * It uses neither the network nor the clock: it is told what was received and how late it is. So every failure can be
 * simulated, thousands of times and always with the same result. All times are from a clock that never jumps
 * (`performance.now()`), the clocks of the two hosts do not have to agree.
 *
 * What keeps two hosts from being the master at the same time:
 * - the master only counts on a partner that answers its heartbeats. Without an answer and without the router it stops
 *   after `leaseTime`, the slave takes over after the longer `takeoverTime`
 * - the slave only takes over if it sees the router and nobody has the shared address
 * - without a master the hosts compare their data. The better one becomes the master as soon as the partner has
 *   confirmed that it knows this data, so both come to the same result
 * - if there are two masters anyway, the one with the older epoch stops. If they do not hear each other, one of them
 *   finds the shared address in use and stops
 *
 * What keeps old data from replacing newer data: a host remembers whether its partner could have been the master without
 * it. If so, it waits much longer before it starts alone, as the partner may only need more time to start
 */
export class Election {
    readonly #hostId: string;
    readonly #session: string;
    readonly #priority: number;
    readonly #leaseTime: number;
    readonly #takeoverTime: number;
    readonly #startWaitTime: number;
    readonly #outdatedWaitTime: number;
    readonly #handoverTime: number;
    readonly #addressCheckInterval: number;
    readonly #random: () => number;
    readonly #hasDirectData: boolean;
    readonly #getPosition: ElectionOptions['getPosition'];
    readonly #onRole: ElectionOptions['onRole'];

    #role: RedundancyRole = 'starting';
    /** How long to wait for the partner before starting alone, null if it depends on the data */
    #waitTime: number | null = null;
    /** Since when this host is not the master anymore, because it lost the router and the partner at the same moment */
    #outageSince: number | null = null;
    /** Whether `#waitTime` only counts as long as this host sees the router, so it would find a partner that is the master */
    #waitsConnected = false;
    #waitSince: number;
    #lastTick: number;

    /** Last heartbeat of the partner */
    #partner: Heartbeat | null = null;
    /** Last message that was received, even if it is not clear yet whether the partner has just sent it */
    #received: Heartbeat['echo'] = null;
    /** Session of the partner before its last start, late messages of it are ignored */
    #formerSession: string | null = null;
    /** When the last heartbeat arrived */
    #receivedAt = -Infinity;
    /** Since when heartbeats arrive without a gap */
    #receivedSince = -Infinity;
    /** Last sign of life of the partner. Later than the last heartbeat if this host could not hear it */
    #aliveAt: number;
    /** When the last heartbeat was sent that the partner has answered */
    #echoedAt = -Infinity;
    #routerAt = -Infinity;
    /** Since when the router answers without a gap */
    #routerSince = -Infinity;
    /** Highest epoch of both hosts */
    #highestEpoch = 0;
    #mayBeOutdated: boolean;

    /** Slave: whether it has everything the master has */
    #synchronized = false;
    /** Slave: since when it is synchronized. The master has to know it, else it does not stop for this slave */
    #synchronizedSince = -Infinity;
    /** Slave: when it was synchronized the last time */
    #synchronizedAt = -Infinity;
    /** Slave: what it has to reach to be synchronized */
    #target: { position: PairPosition; since: number } | null = null;
    /** When the network was asked for the shared address, null if there is no question open */
    #checkingSince: number | null = null;
    /** Slave: how often the master was not heard, but had the shared address */
    #addressInUse = 0;
    /** The user wants this host to be the master */
    #isForced = false;

    /** Master: whether the partner could become the master if it does not hear this host anymore */
    #partnerCanTakeOver = false;
    /** Master: since when it does not hear the partner, but sees the router */
    #aloneSince: number | null = null;
    /** Master: since when only the partner sees the router */
    #cutOffSince: number | null = null;
    /** When this host has heard the partner in the main network */
    #connectedAt = -Infinity;
    #moveRequested = false;
    /** Master: when to check whether another host has the shared address too, null while the partner is heard */
    #nextAddressCheck: number | null = null;
    /** Whether this master has found another host with the shared address, and asks once more before it stops */
    #hasFoundOwner = false;

    /** Until when the partner can get the role this host gives away */
    #yieldsUntil: number | null = null;
    /** What the partner has to know before this host becomes the master, and since when it is sent */
    #claim = '';
    #claimSince: number;

    /**
     * @param now the current time
     * @param options the options
     */
    constructor(now: number, options: ElectionOptions) {
        this.#hostId = options.hostId;
        this.#session = options.session;
        this.#priority = options.priority ?? 0;
        this.#leaseTime = options.leaseTime ?? 1_000;
        this.#takeoverTime = options.takeoverTime ?? 2_000;
        this.#startWaitTime = options.startWaitTime ?? 30_000;
        this.#outdatedWaitTime = options.outdatedWaitTime ?? 600_000;
        this.#mayBeOutdated = !!options.mayBeOutdated;
        this.#handoverTime = options.handoverTime ?? 10_000;
        this.#addressCheckInterval = options.addressCheckInterval ?? 5_000;
        this.#random = options.random ?? Math.random;
        this.#hasDirectData = options.hasDirectData ?? true;
        this.#getPosition = options.getPosition;
        this.#onRole = options.onRole;

        // the master notices with the next tick that its time is over, the last heartbeat can be one interval old
        const interval = options.heartbeatInterval ?? 200;
        if (this.#takeoverTime < this.#leaseTime + 3 * interval) {
            throw new Error(
                `The slave must take over later than the master stops: takeoverTime ${this.#takeoverTime} ms, leaseTime ${this.#leaseTime} ms, heartbeatInterval ${interval} ms`,
            );
        }

        this.#waitSince = now;
        this.#lastTick = now;
        this.#aliveAt = now;
        this.#claimSince = now;
    }

    /** Current role */
    get role(): RedundancyRole {
        return this.#role;
    }

    /** Whether this host has everything the master has */
    get synchronized(): boolean {
        return this.#role === 'master' || this.#synchronized;
    }

    /** Whether the partner could become the master if this host fails now, so it must have every change */
    get canPartnerTakeOver(): boolean {
        return this.#role === 'master' && this.#partnerCanTakeOver;
    }

    /**
     * Whether the partner can have newer data than this host, as it is the master or could have become it. It has to be
     * stored for the next start
     */
    get mayBeOutdated(): boolean {
        return this.#mayBeOutdated;
    }

    /**
     * What this host waits for, if nobody is the master and the partner does not answer
     *
     * @param now the current time
     * @returns null if it does not wait
     */
    getWaiting(now: number): Waiting | null {
        const isSynchronized = this.#role === 'slave' && this.#synchronized;
        const isHeard = now - this.#aliveAt < this.#takeoverTime && !this.#addressInUse;
        if (this.#role === 'master' || isSynchronized || isHeard) {
            return null;
        }
        const isCutOff = this.#mayBeOutdated && !this.#seesRouter(now);
        const waited = this.#getWaited(isCutOff ? this.#routerAt : now);
        const hasData = getEpoch(this.#getPosition()) !== NO_DATA_EPOCH;
        return {
            hasData,
            seesRouter: this.#seesRouter(now),
            mayBeOutdated: this.#mayBeOutdated,
            // a slave that has not got everything only starts if the user wants it
            rest: this.#role === 'slave' || !hasData ? null : Math.max(0, this.#getWaitTime(now) - waited),
            isAddressInUse: this.#addressInUse > 0,
        };
    }

    /** Whether this host was the master and waits for the partner to take over with all changes */
    get yields(): boolean {
        return this.#yieldsUntil !== null;
    }

    /**
     * Whether this host may act as the master right now. The right ends by itself if `tick` is not called: a host that
     * hangs does not know that its partner took over in the meantime
     *
     * @param now the current time
     */
    isActive(now: number): boolean {
        return this.#role === 'master' && now - this.#lastTick < this.#leaseTime;
    }

    /**
     * Give the role to the partner, because the user wants it
     *
     * @throws {Error} if this host is not the master or the partner cannot take over
     */
    move(): void {
        if (this.#role !== 'master') {
            throw new Error('Only the master can give its role away');
        }
        if (!this.#partnerCanTakeOver || !this.#partner?.synchronized) {
            throw new Error('The other host is not synchronized');
        }
        this.#moveRequested = true;
    }

    /**
     * Become the master although this host does not have all data, because the user knows that the other one is off. The
     * shared address is still checked
     *
     * @param now the current time
     * @throws {Error} if this host is the master or the partner works
     */
    force(now: number): void {
        if (this.#role === 'master') {
            throw new Error('This host is the master already');
        }
        if (now - this.#receivedAt < this.#takeoverTime) {
            throw new Error('The other host works, so it has to give its role away');
        }
        this.#isForced = true;
    }

    /**
     * The router has answered
     *
     * @param now the current time
     */
    routerSeen(now: number): void {
        if (!this.#seesRouter(now)) {
            this.#routerSince = now;
            if (this.#mayBeOutdated) {
                // While this host was cut off, nobody could hear the partner with the newer data. So this time does not count
                this.#waitSince = now - this.#getWaited(this.#routerAt);
            }
            if (this.#waitsConnected) {
                this.#waitTime = null;
            }
            // this host may have been cut off from the network, and another one could take the address
            this.#nextAddressCheck &&= now;
        }
        this.#routerAt = now;
    }

    /**
     * A heartbeat was received
     *
     * @param now the current time
     * @param heartbeat the heartbeat
     * @param isInMainNetwork whether it has come through the main network and not on the direct line
     */
    receive(now: number, heartbeat: Heartbeat, isInMainNetwork = false): void {
        const { hostId, session, sentAt, echo } = heartbeat;
        if (hostId === this.#hostId || session === this.#formerSession) {
            return;
        }
        const received = this.#received;
        if (isInMainNetwork && session === received?.session && received.sentAt - sentAt < this.#leaseTime) {
            // also if it was faster on the direct line
            this.#connectedAt = now;
        }
        const isNewSession = session !== this.#partner?.session;
        if (isNewSession && this.#partner?.role !== 'stopped' && now - this.#receivedAt < this.#leaseTime) {
            // the partner is there and cannot have started again
            return;
        }
        if (session === this.#received?.session && sentAt <= this.#received.sentAt) {
            // got it already on the other path
            return;
        }
        this.#received = { session, sentAt };
        if (echo?.session !== this.#session) {
            // Only the partner of right now can know the session of this host. Anything else can be an old message that
            // someone has recorded and sends again. The partner knows it as soon as it gets the next heartbeat
            return;
        }

        if (isNewSession) {
            this.#formerSession = this.#partner?.session ?? null;
        }
        if (isNewSession || now - this.#receivedAt >= this.#leaseTime) {
            this.#receivedSince = now;
        }
        this.#partner = heartbeat;
        this.#isForced = false;
        this.#receivedAt = now;
        this.#aliveAt = now;
        this.#addressInUse = 0;
        this.#highestEpoch = Math.max(this.#highestEpoch, getHighestEpoch(heartbeat.position));
        this.#echoedAt = Math.max(this.#echoedAt, echo.sentAt);
    }

    /**
     * The network was asked for the shared address
     *
     * @param now the current time
     * @param inUse whether another host has it
     */
    addressChecked(now: number, inUse: boolean): void {
        const isOutdated = this.#checkingSince === null || now - this.#checkingSince >= this.#leaseTime;
        this.#checkingSince = null;
        if (this.#role === 'master') {
            if (isOutdated || this.#nextAddressCheck === null) {
                return;
            }
            if (inUse && !this.#hasFoundOwner) {
                // A former master that was paused as a whole machine has the address for a moment when it goes on. Until
                // the second question it has heard this host and has stopped
                this.#hasFoundOwner = true;
                this.#nextAddressCheck = now + this.#leaseTime;
            } else if (inUse) {
                // most likely the partner is the master, it only cannot be heard
                this.#mayBeOutdated = true;
                this.#lookForPartner(now, 'Another host has the shared address');
            } else {
                this.#hasFoundOwner = false;
            }
            return;
        }
        if (isOutdated || !this.#mayStartAlone(now)) {
            // this host was hanging, the partner is back or the router is gone
            return;
        }
        if (!inUse) {
            const reason =
                this.#role === 'slave' && !this.#isForced
                    ? 'The master does not answer'
                    : this.#mayBeOutdated && this.#waitTime === null
                      ? REASON_OUTDATED
                      : 'No other host found';
            this.#becomeMaster(now, reason);
            return;
        }

        if (now - this.#receivedAt < this.#takeoverTime + ADDRESS_EXPIRY_TIME) {
            // the master may be hanging, then its address disappears in a moment. The next tick asks again
            return;
        }
        // a sign of life: the master works, only its heartbeats do not arrive
        this.#aliveAt = now;
        this.#waitSince = now;
        this.#waitTime = null;
        this.#outageSince = null;
        this.#mayBeOutdated = true;
        this.#addressInUse++;
        if (this.#addressInUse > 1) {
            // so its changes do not arrive either
            this.#synchronized = false;
        }
    }

    /**
     * Has to be called every `heartbeatInterval`
     *
     * @param now the current time
     */
    tick(now: number): ElectionStep {
        const position = this.#getPosition();
        this.#highestEpoch = Math.max(this.#highestEpoch, getHighestEpoch(position));
        if (this.#partner?.role === 'stopped') {
            // nobody has to wait for its next sign of life
            this.#aliveAt = -Infinity;
        }

        const pause = now - this.#lastTick;
        if (pause >= this.#leaseTime) {
            // this host was hanging: what it knows about the others is old, they had no chance to be heard
            this.#aliveAt = now;
            this.#aloneSince = null;
            this.#cutOffSince = null;
            if (this.#role === 'master') {
                // after a long time the partner can have been the master and be off again
                const waitTime = pause < this.#startWaitTime ? this.#takeoverTime : null;
                this.#lookForPartner(now, 'This host was hanging', waitTime);
            }
        }
        this.#lastTick = now;

        if (this.#yieldsUntil !== null && now >= this.#yieldsUntil) {
            this.#yieldsUntil = null;
        }
        const claim = `${positionToString(position)}/${this.#yieldsUntil !== null}`;
        if (claim !== this.#claim) {
            this.#claim = claim;
            this.#claimSince = now;
        }

        if (this.#role === 'master') {
            this.#checkMaster(now, position);
        } else {
            this.#checkFollower(now, position);
        }

        const hasToCheckAddress =
            this.#role === 'master'
                ? this.#nextAddressCheck !== null && now >= this.#nextAddressCheck
                : this.#mayStartAlone(now);
        const checkAddress = hasToCheckAddress && this.#checkingSince === null;
        if (checkAddress) {
            this.#checkingSince = now;
            this.#nextAddressCheck &&= now + this.#addressCheckInterval * (0.5 + this.#random());
        }
        return { checkAddress, heartbeat: this.#createHeartbeat(now) };
    }

    /**
     * This host does not take part anymore. Everything it does as the master must have ended before
     *
     * @param now the current time
     * @returns the last heartbeat, with it the partner does not have to wait before it takes over
     */
    stop(now: number): Heartbeat {
        this.#yieldsUntil = null;
        return { ...this.#createHeartbeat(now), role: 'stopped', synchronized: false };
    }

    /**
     * Get the heartbeat to send
     *
     * @param now the current time
     */
    #createHeartbeat(now: number): Heartbeat {
        return {
            hostId: this.#hostId,
            session: this.#session,
            sentAt: now,
            echo: this.#received,
            role: this.#role,
            priority: this.#priority,
            // a new master has a new epoch now
            position: this.#getPosition(),
            synchronized: this.synchronized,
            router: this.#seesRouter(now),
            yields: this.yields,
            ...(!this.#hasDirectData && { hasRecentCopy: this.#hasRecentCopy(now) }),
        };
    }

    /**
     * Whether this slave had everything until a moment ago. Without a master this ends too, so nobody takes over with it
     * much later
     *
     * @param now the current time
     */
    #hasRecentCopy(now: number): boolean {
        return now - this.#synchronizedAt < RECENT_COPY_TIME;
    }

    /**
     * Whether both hosts hear each other in the main network
     *
     * @param now the current time
     */
    #isConnected(now: number): boolean {
        return now - this.#connectedAt < this.#leaseTime;
    }

    /**
     * Whether the router has answered lately
     *
     * @param now the current time
     */
    #seesRouter(now: number): boolean {
        return now - this.#routerAt < this.#leaseTime;
    }

    /**
     * Check whether this host can stay the master
     *
     * @param now the current time
     * @param position current position of the databases
     */
    #checkMaster(now: number, position: PairPosition): void {
        const partner = this.#partner;
        const heard = !!partner && now - this.#receivedAt < this.#leaseTime;
        const echoed = now - this.#echoedAt < this.#leaseTime;
        const router = this.#seesRouter(now);

        if (heard && partner.role === 'master' && this.#isNewerMaster(partner, position)) {
            this.#setRole(now, 'slave', 'The other host is the newer master');
            return;
        }

        if (heard && echoed) {
            this.#aloneSince = null;
            this.#nextAddressCheck = null;
            this.#hasFoundOwner = false;
            this.#partnerCanTakeOver = this.#canBecomeMaster(partner);
            const isOtherData = partner.position.objects.epochId !== position.objects.epochId;
            if (isOtherData && getHighestEpoch(partner.position) >= getEpoch(position)) {
                // It was the master while this host was off. Without a newer epoch its data would look like the better one
                this.#highestEpoch++;
                this.#onRole('master', 'The other host has different data of the same epoch', this.#highestEpoch);
            }
        } else if (router && !heard) {
            // The partner is off, or it finds the shared address in use and knows that it is not synchronized anymore
            this.#aloneSince ??= now;
            if (now - this.#aloneSince >= 3 * this.#takeoverTime) {
                this.#partnerCanTakeOver = false;
            }
        }
        this.#mayBeOutdated = this.#partnerCanTakeOver;

        if (!heard) {
            this.#nextAddressCheck ??= now + this.#addressCheckInterval * (0.5 + this.#random());
        }

        if (!echoed) {
            if (!this.#partnerCanTakeOver) {
                return;
            }
            if (!router) {
                this.#lookForPartner(now, 'Neither the other host nor the router answers');
                this.#outageSince = now;
            } else if (
                partner?.router &&
                heard &&
                // it still sends, but has not heard this host for so long. If it is just off, both end together
                this.#receivedAt - this.#echoedAt >= this.#leaseTime &&
                // not right after the connection is back, the partner needs a moment to answer
                now - this.#receivedSince >= this.#leaseTime
            ) {
                this.#lookForPartner(now, 'The other host does not hear this one', this.#startWaitTime, true);
            }
            return;
        }

        this.#cutOffSince = !router && partner?.router ? (this.#cutOffSince ?? now) : null;
        // If both hosts hear each other in the main network, the cable is not the reason: some routers just do not answer
        // to everything. The devices are still there, and they would be without a master while the role moves
        const isConnected = this.#isConnected(now);
        const maxTime = isConnected ? this.#startWaitTime : this.#leaseTime;
        const isCutOff = this.#cutOffSince !== null && now - this.#cutOffSince >= maxTime;
        if (!partner?.synchronized) {
            // With a pulled cable it takes the other path for the data, and has everything again a moment later. A serial
            // line cannot do this. Then the last changes get lost, as without the line
            const isLastChance = !this.#hasDirectData && !isConnected && isCutOff && partner?.hasRecentCopy;
            this.#moveRequested = false;
            if (!isLastChance) {
                return;
            }
        }
        if (this.#moveRequested || isCutOff) {
            const reason = isCutOff ? 'Only the other host sees the router' : 'The user moves the role';
            this.#lookForPartner(now, reason, router ? this.#startWaitTime : null, true);
            this.#yieldsUntil = now + this.#handoverTime;
        }
    }

    /**
     * Check whether this host follows a master or has to become it
     *
     * @param now the current time
     * @param position current position of the databases
     */
    #checkFollower(now: number, position: PairPosition): void {
        const partner = this.#partner;
        if (
            this.#role === 'slave' &&
            this.#synchronized &&
            !this.#seesRouter(now) &&
            now - this.#receivedAt >= 2 * this.#takeoverTime
        ) {
            // The master may still work, and soon it does not wait for this host anymore, see `#checkMaster`
            this.#lookForPartner(now, 'This host is cut off from the network');
            return;
        }
        if (!partner || partner.role === 'stopped' || now - this.#receivedAt >= this.#takeoverTime) {
            return;
        }

        if (partner.role === 'master') {
            if (this.#synchronized) {
                this.#synchronizedAt = now;
            }
            if (this.#role !== 'slave') {
                const hasYielded = this.yields;
                this.#setRole(now, 'slave', 'The other host is the master');
                // it had everything until a moment ago, so it can take the role back if the new master fails at once
                this.#synchronized = hasYielded;
                this.#synchronizedSince = -Infinity;
            }
            this.#checkSynchronized(now, position, partner.position);
            return;
        }

        if (getEpoch(position) === NO_DATA_EPOCH) {
            return;
        }
        // Nobody is the master. The partner decides the same way, so it has to know the data of this host first
        const echoed = now - this.#echoedAt < this.#leaseTime && this.#echoedAt >= this.#claimSince;
        if (echoed && this.#isBetterThan(now, partner, position)) {
            this.#becomeMaster(
                now,
                partner.yields ? 'The other host gives its role away' : 'This host has the best data',
            );
        }
    }

    /**
     * Check whether this slave has everything the master has
     *
     * @param now the current time
     * @param position position of this host
     * @param master position of the master
     */
    #checkSynchronized(now: number, position: PairPosition, master: PairPosition): void {
        this.#target ??= { position: master, since: now };
        if (isUpToDate(position, this.#target.position)) {
            if (!this.#synchronized) {
                this.#synchronized = true;
                this.#synchronizedSince = now;
            }
            this.#target = isUpToDate(position, master) ? null : { position: master, since: now };
        } else if (this.#receivedAt - this.#target.since >= this.#leaseTime) {
            // By the time of the last heartbeat: what the master could not send before it died does not count
            this.#synchronized = false;
            // the epoch can have changed
            this.#target = { position: master, since: now };
        }
    }

    /**
     * Whether the partner becomes the master if it does not hear this host anymore
     *
     * @param partner last heartbeat of the partner
     * @param partner.role
     * @param partner.synchronized
     * @param partner.hasRecentCopy
     */
    #canBecomeMaster({ role, synchronized, hasRecentCopy }: Heartbeat): boolean {
        // while it is still looking for a master, it starts alone after some time
        return role === 'starting' || (role === 'slave' && (synchronized || !!hasRecentCopy));
    }

    /**
     * Whether this host can become the master without its partner. The shared address has to be checked too
     *
     * @param now the current time
     */
    #mayStartAlone(now: number): boolean {
        if (now - this.#aliveAt < this.#takeoverTime || getEpoch(this.#getPosition()) === NO_DATA_EPOCH) {
            return false;
        }
        if (this.#isForced) {
            return true;
        }
        // The partner may come back together with the router, so there has to be time to hear it
        if (!this.#seesRouter(now) || now - this.#routerSince < this.#leaseTime) {
            return false;
        }
        return (
            (this.#role === 'slave' && this.#synchronized && this.#echoedAt >= this.#synchronizedSince) ||
            (this.#role === 'starting' && this.#getWaited(now) >= this.#getWaitTime(now))
        );
    }

    /**
     * How long this host had already waited for the partner
     *
     * @param time at this time
     */
    #getWaited(time: number): number {
        return Math.max(0, time - Math.max(this.#waitSince, this.#aliveAt));
    }

    /**
     * How long this host waits for the partner before it starts alone
     *
     * @param now the current time
     */
    #getWaitTime(now: number): number {
        if (this.#waitTime !== null || !this.#mayBeOutdated) {
            return this.#waitTime ?? this.#startWaitTime;
        }
        const outageEnd = this.#seesRouter(now) ? this.#routerSince : now;
        const isShortOutage = this.#outageSince !== null && outageEnd - this.#outageSince <= MAX_OUTAGE_TIME;
        // without a limit only the user may decide it
        return isShortOutage && Number.isFinite(this.#outdatedWaitTime)
            ? Math.min(OUTAGE_WAIT_TIME, this.#outdatedWaitTime)
            : this.#outdatedWaitTime;
    }

    /**
     * Whether the partner is the one to keep of two masters. Not by the number of changes, both still make some
     *
     * @param partner heartbeat of the partner
     * @param position position of this host
     */
    #isNewerMaster(partner: Heartbeat, position: PairPosition): boolean {
        const difference =
            getEpoch(partner.position) - getEpoch(position) ||
            partner.priority - this.#priority ||
            (partner.hostId > this.#hostId ? 1 : -1);
        return difference > 0;
    }

    /**
     * Whether this host becomes the master if there is none
     *
     * @param now the current time
     * @param partner heartbeat of the partner
     * @param position position of this host
     */
    #isBetterThan(now: number, partner: Heartbeat, position: PairPosition): boolean {
        if (this.#yieldsUntil !== null) {
            return false;
        }
        if (partner.yields && !this.#hasDirectData && !this.#isConnected(now) && this.#hasRecentCopy(now)) {
            // it cannot send its last changes, and it does not reach the devices anymore
            return true;
        }
        const difference =
            comparePositions(position, partner.position) ||
            (partner.yields && isSamePosition(position, partner.position) ? 1 : 0) ||
            this.#priority - partner.priority ||
            (this.#hostId > partner.hostId ? 1 : -1);
        return difference > 0;
    }

    /**
     * Become the master with a new epoch
     *
     * @param now the current time
     * @param reason why this host becomes the master
     */
    #becomeMaster(now: number, reason: string): void {
        this.#highestEpoch++;
        this.#aloneSince = null;
        this.#cutOffSince = null;
        this.#moveRequested = false;
        this.#nextAddressCheck = null;
        this.#hasFoundOwner = false;
        // A former master that does not answer is off or hangs. If it goes on, it looks for this host first
        this.#partnerCanTakeOver = !!this.#partner && this.#canBecomeMaster(this.#partner);
        this.#mayBeOutdated = this.#partnerCanTakeOver;
        this.#setRole(now, 'master', reason);
    }

    /**
     * Stop being the master without knowing who will be it
     *
     * @param now the current time
     * @param reason why this host stops
     * @param waitTime how long to wait for the partner before starting alone, if this does not depend on the data
     * @param isConnected whether this only counts as long as this host sees the router
     */
    #lookForPartner(now: number, reason: string, waitTime: number | null = null, isConnected = false): void {
        this.#waitTime = waitTime;
        this.#waitsConnected = isConnected;
        this.#waitSince = now;
        this.#setRole(now, 'starting', reason);
    }

    /**
     * Change the role
     *
     * @param now the current time
     * @param role the new role
     * @param reason why it changes
     */
    #setRole(now: number, role: RedundancyRole, reason: string): void {
        this.#role = role;
        this.#synchronized = false;
        this.#synchronizedAt = -Infinity;
        this.#target = null;
        this.#yieldsUntil = null;
        this.#outageSince = null;
        this.#addressInUse = 0;
        this.#isForced = false;
        this.#claimSince = now;
        if (role === 'slave') {
            this.#mayBeOutdated = true;
        }
        this.#onRole(role, reason, this.#highestEpoch);
    }
}
