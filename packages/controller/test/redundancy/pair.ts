import { execFile } from 'node:child_process';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
// eslint-disable-next-line unicorn/prefer-module
const dir = path.dirname(fileURLToPath(import.meta.url || `file://${__filename}`));

/** Name of a host of the pair */
export type HostName = 'a' | 'b';

/** A command of an instance to the device */
export interface Command {
    /** When the device got it, in ms */
    time: number;
    /** Host the instance was running on */
    host: HostName;
    /** Rises with every command */
    counter: number;
    /** Setting of the instance that is different on both hosts */
    place: string;
    /** When the instance found out that it may send the command. All containers have the same clock */
    checkedAt: number;
}

/** What the device has seen */
export interface Report {
    /** Commands of an instance that knows nothing about the pair */
    commands: Command[];
    /** Commands of an instance that also runs on the slave */
    prepared: Command[];
    /** Commands of an instance that only works on the first host */
    bound: Command[];
    /** Commands of an instance on an ordinary host that uses the databases of the pair. Each one is a confirmed state */
    ordinary: (Omit<Command, 'host' | 'place' | 'checkedAt'> & { host: 'c'; pid: number })[];
    /** Answers of the shared address */
    answers: { time: number; host: HostName; counter: number }[];
    /** All objects the adapter got a confirmation for, since the start */
    objects: { time: number; id: string }[];
}

/** Content of the databases of a host */
export type Dump = Record<'objects' | 'states' | 'files', Record<string, string>>;

/**
 * Run Docker
 *
 * @param args arguments
 * @returns the output
 */
export async function docker(...args: string[]): Promise<string> {
    const { stdout } = await run('docker', args, { cwd: dir, maxBuffer: 256 * 1024 * 1024 });
    return stdout.trim();
}

const container = (name: string): string => `iob-pair-${name}-1`;

/** The two hosts, their router and their device */
export class Pair {
    /** Cables that are pulled, with the bridge they belong to */
    readonly #pulled = new Map<string, string>();

    /**
     * Get the other host
     *
     * @param host a host
     */
    static partnerOf(host: HostName): HostName {
        return host === 'a' ? 'b' : 'a';
    }

    /** Build the image and start everything */
    async start(): Promise<void> {
        await docker('compose', 'down', '--timeout', '1');
        await run(process.execPath, [path.join(dir, 'install.mjs')], { maxBuffer: 64 * 1024 * 1024 });
        await docker('build', '--tag', 'iob-pair-host', 'image');
        await docker('compose', 'up', '--detach');
        await this.waitUntilHealthy(360_000);
    }

    /** Remove everything */
    async stop(): Promise<void> {
        await docker('compose', 'down', '--timeout', '1');
    }

    /**
     * Run a command in a container
     *
     * @param name name of the container
     * @param command the command with its arguments
     */
    exec(name: string, ...command: string[]): Promise<string> {
        return docker('exec', container(name), ...command);
    }

    /**
     * Run a command of ioBroker on a host
     *
     * @param host the host
     * @param args the command with its arguments
     */
    runCli(host: HostName, ...args: string[]): Promise<string> {
        const cli = '/opt/iobroker/node_modules/iobroker.js-controller/iobroker.js';
        return docker('exec', '--user', 'node', container(host), 'node', cli, ...args);
    }

    /**
     * Switch a host off without a warning
     *
     * @param host the host
     */
    async powerOff(host: HostName): Promise<void> {
        await docker('kill', container(host));
    }

    /**
     * Switch a host on
     *
     * @param host the host
     */
    async powerOn(host: HostName): Promise<void> {
        await docker('start', container(host));
    }

    /**
     * Let everything on a host hang. Its clock goes on
     *
     * @param host the host
     */
    async freeze(host: HostName): Promise<void> {
        await docker('pause', container(host));
    }

    /**
     * Let a host go on
     *
     * @param host the host
     */
    async unfreeze(host: HostName): Promise<void> {
        await docker('unpause', container(host));
    }

    /**
     * Send a signal to a process of a host
     *
     * @param host the host
     * @param signal the signal
     * @param pattern which process
     */
    async kill(host: HostName, signal: string, pattern: string): Promise<void> {
        await this.exec(host, 'pkill', `-${signal}`, '-f', pattern);
    }

    /**
     * Pull a network cable at the switch. The host does not notice it by itself
     *
     * @param name name of the container
     * @param network which network
     */
    async pull(name: string, network: 'main' | 'direct'): Promise<void> {
        const prefix = network === 'main' ? '172.30.0.' : '172.31.0.';
        // e.g. `2: eth0    inet 172.30.0.11/24 brd ...`
        const own = await this.exec(name, 'sh', '-c', `ip -4 -o addr | grep 'inet ${prefix}' | head -n 1`);
        const index = await this.exec(name, 'cat', `/sys/class/net/${own.split(/\s+/)[1]}/iflink`);
        // e.g. `17: veth12ab@if3: <...> mtu 1500 qdisc noqueue master br-12ab state UP ...`
        const link = await this.exec('cables', 'sh', '-c', `ip -o link | grep '^${index}: '`);
        const [, port, bridge] = /^\d+: ([^@:]+).* master (\S+)/.exec(link)!;
        await this.exec('cables', 'ip', 'link', 'set', port, 'nomaster');
        this.#pulled.set(`${name}/${network}/${port}`, bridge);
    }

    /** Plug all cables in again */
    async plugAll(): Promise<void> {
        for (const [key, bridge] of this.#pulled) {
            await this.exec('cables', 'ip', 'link', 'set', key.split('/')[2], 'master', bridge).catch(() => {
                // the container has started again and has another cable
            });
        }
        this.#pulled.clear();
    }

    /**
     * Give a host a second card in the main network, e.g. as it uses the cable and the WLAN
     *
     * @param host the host
     */
    async addCard(host: HostName): Promise<void> {
        const bridge = await docker('network', 'inspect', '--format', '{{slice .Id 0 12}}', 'iob-pair_main');
        const pid = await docker('inspect', '--format', '{{.State.Pid}}', container(host));
        for (const command of [
            'link add card type veth peer name eth9',
            `link set card master br-${bridge}`,
            'link set card up',
            `link set eth9 netns ${pid}`,
        ]) {
            await this.exec('cables', 'ip', ...command.split(' '));
        }
        await this.exec(host, 'ip', 'addr', 'add', '172.30.0.99/24', 'dev', 'eth9');
        await this.exec(host, 'ip', 'link', 'set', 'eth9', 'up');
    }

    /**
     * Remove the second card
     *
     * @param host the host
     */
    async removeCard(host: HostName): Promise<void> {
        await this.exec(host, 'ip', 'link', 'del', 'eth9');
    }

    /**
     * Get what the device has seen
     *
     * @param since from which time on
     */
    async getReport(since: number): Promise<Report> {
        const code = `fetch('http://127.0.0.1:8080/report/${since}').then(r => r.text()).then(console.log)`;
        return JSON.parse(await this.exec('device', 'node', '-e', code));
    }

    /**
     * Get the databases of a host
     *
     * @param host the host
     */
    async getDump(host: HostName): Promise<Dump> {
        return JSON.parse(await this.exec(host, 'node', '/pair/dump.mjs'));
    }

    /** Get the hosts that have the shared address */
    async getAddressOwners(): Promise<HostName[]> {
        const owners: HostName[] = [];
        for (const host of ['a', 'b'] as const) {
            const addresses = await this.exec(host, 'ip', '-4', '-o', 'addr').catch(() => '');
            if (addresses.includes('172.30.0.10/')) {
                owners.push(host);
            }
        }
        return owners;
    }

    /**
     * Get the last role of a host
     *
     * @param host the host
     */
    async getRole(host: HostName): Promise<'master' | 'slave' | null> {
        const log = await docker('logs', '--tail', '200', container(host)).catch(() => '');
        // what it says about others does not change its role
        const roles = [
            ...log.matchAll(
                /\[agent\] (This host is the (master|slave)|(?!The other host |Another device |No other device ).*)/g,
            ),
        ];
        return (roles.at(-1)?.[2] as 'master' | 'slave' | undefined) ?? null;
    }

    /** Get the end of the logs of both hosts */
    async getLogs(): Promise<string> {
        const parts: string[] = [];
        for (const host of ['a', 'b'] as const) {
            parts.push(`--- agent ${host}\n${await docker('logs', '--timestamps', '--tail', '25', container(host))}`);
            const log = await this.exec(host, 'tail', '-n', '40', '/opt/iobroker/log/iobroker.current.log').catch(
                String,
            );
            parts.push(`--- controller ${host}\n${log}`);
        }
        return parts.join('\n');
    }

    /**
     * Wait until something happens
     *
     * @param title what, for the error
     * @param condition whether it has happened
     * @param limit milliseconds to wait at most
     */
    async waitUntil(title: string, condition: () => Promise<boolean>, limit: number): Promise<void> {
        for (const end = Date.now() + limit; !(await condition()); await wait(200)) {
            if (Date.now() > end) {
                throw new Error(`Not within ${limit / 1_000} s: ${title}`);
            }
        }
    }

    /**
     * Wait until one host is the master, controls the device and the other one has the same data
     *
     * @param limit milliseconds to wait at most
     * @returns the master
     */
    async waitUntilHealthy(limit = 60_000): Promise<HostName> {
        let master: HostName | null = null;
        await this.waitUntil(
            'one master that controls the device, and a slave with the same data',
            async () => {
                const roles = { a: await this.getRole('a'), b: await this.getRole('b') };
                master = roles.a === 'master' && roles.b === 'slave' ? 'a' : roles.b === 'master' ? 'b' : null;
                if (!master || roles[Pair.partnerOf(master)] !== 'slave') {
                    return false;
                }
                const { commands, prepared, bound, ordinary } = await this.getReport(Date.now() - 1_000);
                return (
                    commands.at(-1)?.host === master &&
                    prepared.at(-1)?.host === master &&
                    !!ordinary.length &&
                    !!bound.length === (master === 'a') &&
                    (await this.isStandbyRunning(Pair.partnerOf(master))) &&
                    !(await this.getDifferences()).length
                );
            },
            limit,
        );
        return master!;
    }

    /**
     * Whether the prepared instance runs on a host
     *
     * @param host the host
     */
    async isStandbyRunning(host: HostName): Promise<boolean> {
        return !!(await this.exec(host, 'pgrep', '-f', '^io.pairtest.1').catch(() => ''));
    }

    /** Get what is different on both hosts. What the adapter is just writing does not count */
    async getDifferences(): Promise<string[]> {
        const compare = async (): Promise<string[]> => {
            const [a, b] = await Promise.all([this.getDump('a'), this.getDump('b')]);
            return (['objects', 'states', 'files'] as const).flatMap(type =>
                [...new Set([...Object.keys(a[type]), ...Object.keys(b[type])])]
                    .filter(id => a[type][id] !== b[type][id])
                    .map(id => `${type} ${id}`),
            );
        };
        const first = await compare().catch(e => [String(e)]);
        if (!first.length) {
            return first;
        }
        await wait(500);
        const second = await compare().catch(e => [String(e)]);
        // the values of these change all the time, so only a missing one is a difference
        return first.filter(
            id => second.includes(id) && !/pairtest\.\d\.(counter|expires)$|last\.json(\$%\$data)?$/.test(id),
        );
    }
}
