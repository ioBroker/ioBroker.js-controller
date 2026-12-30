import type { AgentLogger } from './redundancyAgent.js';

/** Another device in the network that uses an address of this host */
export interface AddressConflict {
    /** The address */
    address: string;
    /** Hardware address of the other device */
    device: string;
}

/** Milliseconds between two checks as long as everything is fine */
const CHECK_INTERVAL = 5 * 60_000;
/** The same if another device was found, to be sure of it and to notice when it is gone */
const RECHECK_INTERVAL = 30_000;
/**
 * How often another device has to be found, one after the other. Right after a takeover the former master can still answer
 * for the shared address
 */
const NEEDED_FINDS = 2;
/** A phone sleeps most of the time and does not answer to everything, so it has to be missing that often */
const NEEDED_MISSES = 10;

/** Options of the {@link AddressWatcher} */
export interface AddressWatcherOptions {
    /** Get the addresses this host has right now */
    getAddresses: () => string[];
    /** Get the hardware addresses of all other devices with an address. Fails if this is not possible right now */
    findOwners: (address: string) => Promise<string[]>;
    /** Logger */
    logger: AgentLogger;
}

/**
 * Finds other devices that use an address of this host too. The network delivers to one of them then, so this host seems
 * to fail again and again, or nobody can reach it, although everything works on it. Nothing else explains this to the user
 */
export class AddressWatcher {
    readonly #options: AddressWatcherOptions;
    /** What was found, by address */
    readonly #found = new Map<string, { device: string; finds: number; misses: number }>();
    #timer: NodeJS.Timeout | null = null;
    #isStopped = false;

    /**
     * @param options the options
     */
    constructor(options: AddressWatcherOptions) {
        this.#options = options;
    }

    /** What is certain by now */
    get conflicts(): AddressConflict[] {
        return [...this.#found]
            .filter(([, { finds }]) => finds >= NEEDED_FINDS)
            .map(([address, { device }]) => ({ address, device }));
    }

    /** Check it from now on */
    start(): void {
        void this.check().then(() => {
            if (!this.#isStopped) {
                this.#timer = setTimeout(() => this.start(), this.#found.size ? RECHECK_INTERVAL : CHECK_INTERVAL);
            }
        });
    }

    /** Do not check it anymore */
    stop(): void {
        this.#isStopped = true;
        this.#timer && clearTimeout(this.#timer);
    }

    /** Ask once for all addresses */
    async check(): Promise<void> {
        const { getAddresses, findOwners } = this.#options;
        const addresses = getAddresses();
        for (const address of this.#found.keys()) {
            if (!addresses.includes(address)) {
                // the other host is the master now
                this.#found.delete(address);
            }
        }
        for (const address of addresses) {
            try {
                const [device] = await findOwners(address);
                // the role can have moved while the devices were asked
                if (getAddresses().includes(address)) {
                    this.#update(address, device);
                }
            } catch {
                // e.g. the cable is not plugged in, so nobody can be asked
            }
        }
    }

    #update(address: string, device: string | undefined): void {
        const { logger } = this.#options;
        const former = this.#found.get(address);
        if (device) {
            const finds = (former?.finds ?? 0) + 1;
            this.#found.set(address, { device, finds, misses: 0 });
            if (finds === NEEDED_FINDS) {
                logger.warn(describeConflict({ address, device }));
            }
        } else if (former && (former.finds < NEEDED_FINDS || ++former.misses >= NEEDED_MISSES)) {
            this.#found.delete(address);
            if (former.finds >= NEEDED_FINDS) {
                logger.info(`No other device uses the address ${address} anymore`);
            }
        }
    }
}

/**
 * Tell the user about a conflict
 *
 * @param conflict the conflict
 */
export function describeConflict({ address, device }: AddressConflict): string {
    return `Another device with the hardware address ${device} uses the address ${address} too, so the network does not find this host reliably. Please give that device another address`;
}

/**
 * Get the conflicts as problems of a host, by address
 *
 * @param conflicts the conflicts
 */
export function getConflictProblems(conflicts: AddressConflict[] = []): Record<string, string> {
    return Object.fromEntries(
        conflicts.map(({ address, device }) => [
            address,
            `another device with the hardware address ${device} uses this address too`,
        ]),
    );
}
