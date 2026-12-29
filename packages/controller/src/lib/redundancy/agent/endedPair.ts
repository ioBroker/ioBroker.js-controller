import { setTimeout as wait } from 'node:timers/promises';
import type { RedundancyConfig } from '@/lib/redundancy/config.js';
import type { Heartbeat } from '@/lib/redundancy/election.js';
import { NO_DATA_EPOCH } from '@/lib/redundancy/position.js';
import { HeartbeatSerial } from './heartbeatSerial.js';
import { HeartbeatSocket, decodeHeartbeat, encodeHeartbeat, type HeartbeatLink } from './heartbeatSocket.js';
import { LONG_ADDRESS_LIFETIME, type Network } from './network.js';
import type { AgentLogger } from './redundancyAgent.js';

/** Milliseconds between two heartbeats. The other host waits much longer at its start */
const HEARTBEAT_INTERVAL = 500;
/** Milliseconds between two renewals of the shared address, and between two attempts to get it */
const ADDRESS_INTERVAL = 5_000;
/** The address is announced several times, as a device can miss it, in ms after this host has got it */
const ANNOUNCE_AFTER = [0, 500, 2_000, 10_000];

/** Options of the {@link EndedPair} */
export interface EndedPairOptions {
    /** Settings of the former pair */
    config: RedundancyConfig;
    /** Access to the network */
    network: Network;
    /** Logger */
    logger: AgentLogger;
}

/**
 * Create a heartbeat that says that the pair has ended
 *
 * @param hostId ID of this host
 * @param ended what this host does now
 * @param echo the last heartbeat of the other host
 */
export function createEndHeartbeat(
    hostId: string,
    ended: NonNullable<Heartbeat['ended']>,
    echo: Heartbeat['echo'] = null,
): Heartbeat {
    const position = { epoch: NO_DATA_EPOCH, epochId: '', seq: 0 };
    return {
        hostId,
        session: 'ended',
        sentAt: performance.now(),
        echo,
        role: 'stopped',
        priority: 0,
        position: { objects: position, states: position, files: position },
        synchronized: false,
        router: false,
        yields: false,
        ended,
    };
}

/**
 * Runs instead of the agent on the host that goes on alone after the end of a pair.
 *
 * It keeps the shared address on this host, so no device has to be changed. And it tells the other host that the pair
 * has ended: that one can have been off at this time, and would become the master otherwise as soon as it is on again.
 */
export class EndedPair {
    readonly #options: EndedPairOptions;
    readonly #hostId: string;
    #links: HeartbeatLink[] = [];
    #echo: Heartbeat['echo'] = null;
    #timer: NodeJS.Timeout | null = null;
    readonly #stopped = new AbortController();
    #isHolding = false;
    #running: Promise<void> = Promise.resolve();
    /** What the log says already */
    readonly #logged = new Set<string>();

    /**
     * @param options the options
     * @param hostId ID of this host
     */
    constructor(options: EndedPairOptions, hostId: string) {
        this.#options = options;
        this.#hostId = hostId;
    }

    /** Tell the other host about the end, and keep the shared address */
    start(): void {
        const { config, logger } = this.#options;
        const { main, direct, serial, port, sharedAddress } = config;
        const receive = (message: Buffer): void => this.#receive(message);
        this.#links = [main, direct].flatMap(path => (path ? [new HeartbeatSocket(path, port, receive)] : []));
        if (serial) {
            this.#links.push(new HeartbeatSerial(serial, receive, () => {}));
        }
        this.#timer = setInterval(() => {
            const message = encodeHeartbeat(createEndHeartbeat(this.#hostId, 'active', this.#echo), config.key);
            this.#links.forEach(link => link.send(message));
        }, HEARTBEAT_INTERVAL);
        logger.info(
            `The pair with ${main.partner} has ended, this host works alone. It keeps the address ${sharedAddress} as long as this service runs`,
        );
        this.#running = this.#keepAddress();
    }

    /** Take the shared address away from this host */
    async stop(): Promise<void> {
        this.#stopped.abort();
        this.#timer && clearInterval(this.#timer);
        this.#links.forEach(link => link.close());
        await this.#running;
        const { network, logger } = this.#options;
        try {
            if (this.#isHolding && !(await network.isAddressPermanent())) {
                await network.dropAddress();
            }
        } catch (e) {
            logger.error(`Cannot remove the shared address: ${e.message}`);
        }
    }

    /**
     * The other host does something
     *
     * @param message its message
     */
    #receive(message: Buffer): void {
        const heartbeat = decodeHeartbeat(message, this.#options.config.key);
        if (!heartbeat || heartbeat.hostId === this.#hostId) {
            return;
        }
        if (heartbeat.ended) {
            this.#logOnce('info', 'The other host knows that the pair has ended');
        } else {
            // it only believes a message that answers its own one
            this.#echo = { session: heartbeat.session, sentAt: heartbeat.sentAt };
        }
    }

    async #keepAddress(): Promise<void> {
        const { network, config } = this.#options;
        const { signal } = this.#stopped;
        while (!signal.aborted) {
            try {
                if (await network.isAddressPermanent()) {
                    // renewing it would limit its lifetime
                    this.#isHolding = false;
                    this.#logOnce(
                        'info',
                        `This host has the address ${config.sharedAddress} in its own settings now, so this service leaves it alone`,
                    );
                } else if (this.#isHolding) {
                    await network.holdAddress(LONG_ADDRESS_LIFETIME);
                } else if (await network.isAddressInUse()) {
                    this.#logOnce('warn', `Another host has the address ${config.sharedAddress}, trying again`);
                } else {
                    await network.holdAddress(LONG_ADDRESS_LIFETIME);
                    this.#isHolding = true;
                    for (const delay of ANNOUNCE_AFTER) {
                        setTimeout(() => {
                            if (this.#isHolding && !signal.aborted) {
                                network.announceAddress().catch(() => {});
                            }
                        }, delay).unref();
                    }
                }
            } catch (e) {
                this.#isHolding = false;
                this.#logOnce('error', `Cannot set the address ${config.sharedAddress}: ${e.message}`);
            }
            await wait(ADDRESS_INTERVAL, undefined, { signal }).catch(() => {});
        }
    }

    #logOnce(level: keyof AgentLogger, message: string): void {
        if (!this.#logged.has(message)) {
            this.#logged.add(message);
            this.#options.logger[level](message);
        }
    }
}
