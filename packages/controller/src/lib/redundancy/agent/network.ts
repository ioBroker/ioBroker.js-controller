import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import { setTimeout as wait } from 'node:timers/promises';
import { execFileAsync, findAddressOwners, findMissingPrograms } from '@iobroker/js-controller-common-db/tools';
import { getProgramCall } from './memoryPrograms.js';

/** What the agent does in the network */
export interface Network {
    /** Give the shared address to this host for a short time, which can be longer if it works alone */
    holdAddress: (lifetime?: number) => Promise<void>;
    /** Take the shared address away from this host */
    dropAddress: () => Promise<void>;
    /** Tell all devices that the shared address is here now */
    announceAddress: () => Promise<void>;
    /** Get the names of the programs that are needed, but not installed */
    findMissingPrograms: () => Promise<string[]>;
    /** Ask whether another host has the shared address */
    isAddressInUse: () => Promise<boolean>;
    /** Whether this host has the shared address by its own settings, and not by {@link holdAddress} */
    isAddressPermanent: () => Promise<boolean>;
    /** Get the hardware addresses of all other devices that use an address of this host in the main network */
    findOtherOwners: (address: string) => Promise<string[]>;
    /**
     * Forget what killed processes wanted to send, or go on trying to deliver it. Otherwise a device gets an old command
     * as soon as the cable is plugged in again, while the other host already controls it
     */
    forgetUnsentData: (isForgotten: boolean) => Promise<void>;
    /** Call a function whenever the router answers, until the returned function is called */
    watchRouter: (onAnswer: () => void) => () => void;
}

/** Options of the {@link LinuxNetwork} */
export interface LinuxNetworkOptions {
    /** The shared address */
    sharedAddress: string;
    /** Length of its network prefix */
    prefixLength: number;
    /** Address of this host in the same network */
    ownAddress: string;
    /** Address of the router */
    router: string;
}

/**
 * Seconds after which the kernel removes the shared address by itself, if it is not renewed. So a host whose agent hangs
 * or was killed does not keep it
 */
const ADDRESS_LIFETIME = 2;
/** The same for a host that works alone, as nobody else needs the address then */
export const LONG_ADDRESS_LIFETIME = 30;
/** Every device in the network answers within this time, in ms */
const ARP_TIMEOUT = 400;
/** Seconds between two questions to the router */
const PING_INTERVAL = 0.2;
/**
 * How often the kernel sends the data of a process again that has ended. The default 0 means 8 times, so it can arrive
 * after more than a minute. With 1 it ends after less than a second, before the other host takes over
 */
const ORPHAN_RETRIES_FILE = '/proc/sys/net/ipv4/tcp_orphan_retries';
/** Pause before `ping` is started again, in ms */
const PING_RESTART = 500;
/** If the router does not answer to `ping` for this time, it is asked for its address, in ms */
const PING_SILENCE = 400;
/** Pause between two questions for the address of the router, in ms. There has to be an answer every second */
const ARP_INTERVAL = 300;
/** Milliseconds after which the router is most likely off */
const LONG_SILENCE = 60_000;
/** Pause between two questions then, in ms. `ping` goes on as before */
const LONG_ARP_INTERVAL = 5_000;

/** The network of a Linux host. It needs the rights CAP_NET_ADMIN and CAP_NET_RAW and the packages iproute2, iputils-ping and iputils-arping */
export class LinuxNetwork implements Network {
    readonly #options: LinuxNetworkOptions;
    /** What the administrator has set in {@link ORPHAN_RETRIES_FILE} */
    #orphanRetries: string | null = null;
    /** The last change of it, so they stay in their order */
    #orphanChange: Promise<void> = Promise.resolve();

    /**
     * @param options the options
     */
    constructor(options: LinuxNetworkOptions) {
        this.#options = options;
    }

    /** Name of the interface of the main network */
    get #interface(): string {
        for (const [name, addresses] of Object.entries(networkInterfaces())) {
            if (addresses?.some(({ address }) => address === this.#options.ownAddress)) {
                return name;
            }
        }
        throw new Error(`No network interface has the address ${this.#options.ownAddress}`);
    }

    /**
     * Give the shared address to this host for a short time
     *
     * @param lifetime how long, in seconds
     */
    async holdAddress(lifetime = ADDRESS_LIFETIME): Promise<void> {
        await this.#ip('replace', 'valid_lft', `${lifetime}`, 'preferred_lft', `${lifetime}`);
    }

    /** Take the shared address away from this host */
    async dropAddress(): Promise<void> {
        const { sharedAddress } = this.#options;
        const isHere = Object.values(networkInterfaces()).some(addresses =>
            addresses?.some(({ address }) => address === sharedAddress),
        );
        if (isHere) {
            await this.#ip('del');
        }
    }

    /** Whether this host has the shared address by its own settings, and not by {@link holdAddress} */
    async isAddressPermanent(): Promise<boolean> {
        const [program, ...args] = getProgramCall('ip');
        const { stdout } = await execFileAsync(program, [...args, '-j', '-4', 'addr', 'show'], { timeout: 2_000 });
        const cards: { addr_info?: { local?: string; valid_life_time?: number }[] }[] = JSON.parse(`${stdout}`);
        return cards
            .flatMap(({ addr_info: addresses }) => addresses ?? [])
            .some(
                ({ local, valid_life_time: lifetime = Infinity }) =>
                    local === this.#options.sharedAddress && lifetime > LONG_ADDRESS_LIFETIME,
            );
    }

    /** Tell all devices that the shared address is here now */
    async announceAddress(): Promise<void> {
        const { sharedAddress } = this.#options;
        const [program, ...start] = getProgramCall('arping');
        // as a question and as an answer, some devices only accept one of them
        for (const mode of ['-U', '-A']) {
            await execFileAsync(
                program,
                [...start, mode, '-q', '-c', '1', '-I', this.#interface, '-s', sharedAddress, sharedAddress],
                { timeout: 2_000 },
            ).catch(() => {
                // nobody has to answer
            });
        }
    }

    /** Get the names of the programs that are needed, but not installed */
    findMissingPrograms(): Promise<string[]> {
        return Promise.resolve(findMissingPrograms());
    }

    /** Ask whether another host has the shared address */
    isAddressInUse(): Promise<boolean> {
        return this.#hasAddress(this.#options.sharedAddress);
    }

    /**
     * Get the hardware addresses of all other devices that use an address of this host in the main network
     *
     * @param address the address
     */
    async findOtherOwners(address: string): Promise<string[]> {
        return findAddressOwners(address, this.#interface);
    }

    /**
     * Ask the main network who has an address
     *
     * @param address the address
     * @returns whether another host has it
     */
    #hasAddress(address: string): Promise<boolean> {
        return new Promise((resolve, reject) => {
            // Ends as soon as someone answers. It asks with the address of this host and not without one (`-D`): if this
            // host has a second card in the same network, Linux would answer there, as if another host had the address
            const question = ['-q', '-f', '-c', '1', '-w', '1', '-I', this.#interface];
            const [program, ...start] = getProgramCall('arping');
            const arping = spawn(program, [...start, ...question, '-s', this.#options.ownAddress, address], {
                stdio: 'ignore',
            });
            const timer = setTimeout(() => {
                arping.kill();
                resolve(false);
            }, ARP_TIMEOUT);
            arping.on('error', e => {
                clearTimeout(timer);
                reject(e);
            });
            arping.on('exit', code => {
                clearTimeout(timer);
                if (code === 0 || code === 1) {
                    resolve(code === 0);
                } else {
                    reject(new Error(`arping has ended with ${code}`));
                }
            });
        });
    }

    /**
     * Forget what killed processes wanted to send, or go on trying to deliver it
     *
     * @param isForgotten whether to forget it
     */
    forgetUnsentData(isForgotten: boolean): Promise<void> {
        const change = async (): Promise<void> => {
            const current = (await fs.readFile(ORPHAN_RETRIES_FILE, 'utf8')).trim();
            // 1 can be left from an agent that was killed
            this.#orphanRetries ??= current === '1' ? '0' : current;
            const value = isForgotten ? '1' : this.#orphanRetries;
            if (value !== current) {
                await fs.writeFile(ORPHAN_RETRIES_FILE, value);
            }
        };
        this.#orphanChange = this.#orphanChange.catch(() => {}).then(change);
        return this.#orphanChange;
    }

    /**
     * Call a function whenever the router answers. Some routers do not answer to every ping, e.g. as they limit their
     * number. As long as there is no answer, it is asked for its address too, every device in the network has to answer
     * to this
     *
     * @param onAnswer the function
     * @returns a function to stop it
     */
    watchRouter(onAnswer: () => void): () => void {
        const { router, ownAddress } = this.#options;
        let ping: ChildProcess;
        let timer: NodeJS.Timeout | undefined;
        let isStopped = false;
        let answeredAt = performance.now();
        const start = (): void => {
            const [program, ...args] = getProgramCall('ping');
            ping = spawn(program, [...args, '-n', '-i', `${PING_INTERVAL}`, '-I', ownAddress, router], {
                stdio: ['ignore', 'pipe', 'ignore'],
                env: { ...process.env, LC_ALL: 'C' },
            });
            // one line for every answer. The first one only says what is going to happen
            ping.stdout!.on('data', (data: Buffer) => {
                if (data.includes('bytes from')) {
                    answeredAt = performance.now();
                    onAnswer();
                }
            });
            const restart = (): void => {
                clearTimeout(timer);
                if (!isStopped) {
                    timer = setTimeout(start, PING_RESTART);
                }
            };
            ping.on('error', restart);
            ping.on('exit', restart);
        };
        const ask = async (): Promise<void> => {
            while (!isStopped) {
                const silence = performance.now() - answeredAt;
                if (silence < PING_SILENCE) {
                    await wait(PING_SILENCE - silence);
                    continue;
                }
                // without a network or without `arping` there is just no answer
                const isThere = await this.#hasAddress(router).catch(() => false);
                if (isThere && !isStopped) {
                    onAnswer();
                }
                await wait(isThere || silence < LONG_SILENCE ? ARP_INTERVAL : LONG_ARP_INTERVAL);
            }
        };
        start();
        void ask();
        return () => {
            isStopped = true;
            clearTimeout(timer);
            ping.kill();
        };
    }

    async #ip(command: string, ...args: string[]): Promise<void> {
        const { sharedAddress, prefixLength } = this.#options;
        const [program, ...start] = getProgramCall('ip');
        await execFileAsync(
            program,
            [...start, 'addr', command, `${sharedAddress}/${prefixLength}`, 'dev', this.#interface, ...args],
            { timeout: 2_000 },
        );
    }
}
