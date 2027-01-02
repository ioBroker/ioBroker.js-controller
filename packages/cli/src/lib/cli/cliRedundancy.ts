import net, { isIPv4 } from 'node:net';
import fs from 'fs-extra';
import { EXIT_CODES, tools } from '@iobroker/js-controller-common';
import { REDUNDANCY_AGENT_SOCKET } from '@iobroker/js-controller-common-db/constants';
import { isAddressAnswering } from '@/lib/setup/pairNetwork.js';
import {
    checkPairAddresses,
    checkPairSetup,
    endPair,
    getJoinCommand,
    getLocalNetwork,
    getOwnAgentService,
    getServiceCommands,
    getServiceState,
    readConfig,
    savePairSettings,
    type PairArguments,
} from '@/lib/setup/setupRedundancy.js';
import { sendToHostFromCli } from './cliTools.js';
import { CLICommand, type CLICommandOptions } from './cliCommand.js';
import { CLIHost } from './cliHost.js';
import * as CLI from './messages.js';

/** How long the host may take to answer */
const ANSWER_TIMEOUT_MS = 30_000;

/** Answer of the redundancy agent */
interface AgentAnswer {
    type: string;
    /** Why something is not possible */
    message?: string;
    /** Role of this host, null if js-controller does not run */
    role?: 'starting' | 'slave' | 'master' | null;
    /** What this host waits for */
    waiting?: string | null;
    /** After the end of the pair: whether the other host knows it already */
    isPartnerInformed?: boolean;
}

/**
 * Send a message to the redundancy agent of this host
 *
 * @param message the message
 * @param message.type what it has to do
 * @returns its answer
 */
async function askAgent(message: { type: 'force' | 'getState' | 'end' }): Promise<AgentAnswer> {
    const socket = net.connect(REDUNDANCY_AGENT_SOCKET);
    socket.setEncoding('utf8');
    socket.setTimeout(ANSWER_TIMEOUT_MS, () => socket.destroy(new Error('it does not answer')));
    socket.on('connect', () => socket.write(`${JSON.stringify(message)}\n`));
    let answer = '';
    for await (const data of socket) {
        answer += data;
        if (answer.includes('\n')) {
            // this also ends the connection
            break;
        }
    }
    if (!answer) {
        throw new Error('it has closed the connection');
    }
    return JSON.parse(answer.split('\n')[0]);
}

/** Commands that change the installed adapters. The slave gets them from the master, and cannot write into the databases */
const ADAPTER_COMMANDS = new Set(['url', 'a', 'add', 'install', 'i', 'upload', 'u', 'delete', 'del', 'upgrade']);

/**
 * Whether a command only works on the master of a redundant pair
 *
 * @param command the command, e.g. `install`
 * @param args its arguments
 */
export function isMasterCommand(command: string | number, args: (string | number)[]): boolean {
    // js-controller itself is never copied, so it has to be updated on both hosts
    return ADAPTER_COMMANDS.has(String(command)) && !(command === 'upgrade' && args[0] === 'self');
}

/**
 * Get the master, if this host is the slave of a redundant pair
 *
 * @returns address of the master, null if this host is the master, works alone, or does not run
 */
export async function getMasterOfSlave(): Promise<string | null> {
    try {
        const { redundancy } = readConfig();
        const isSlave = redundancy?.enabled && (await askAgent({ type: 'getState' })).role === 'slave';
        return isSlave ? redundancy.main.partner : null;
    } catch {
        // there are no settings yet, or the agent does not run
        return null;
    }
}

/** Command iobroker redundancy ... */
export class CLIRedundancy extends CLICommand {
    /** @param options The CLI options */
    constructor(options: CLICommandOptions) {
        super(options);
    }

    /**
     * Set up a redundant pair, show its state or move the role of the master
     *
     * @param args the command
     */
    execute(args: string[]): void {
        const { callback, showHelp } = this.options;
        const commands: Record<string, () => void> = {
            setup: () => void this.#setup(),
            service: () => this.#printService(),
            disable: () => void this.#disable(),
            status: () => void this.#showStatus(),
            move: () => this.#move(),
            restart: () => this.#restart(args[1]),
            takeover: () => void this.#takeOver(),
        };
        const command = commands[args[0]];
        if (!command) {
            CLI.error.unknownCommand('redundancy', args[0]);
            showHelp();
            return void callback(EXIT_CODES.INVALID_ARGUMENTS);
        }
        command();
    }

    /** Print the service of the agent */
    #printService(): void {
        process.stdout.write(getOwnAgentService());
        this.options.callback();
    }

    /** Check the settings of this host, and give it and its instances the common name of the pair */
    async #setup(): Promise<void> {
        const { callback } = this.options;
        const options = this.options as PairArguments & { hostname?: string };
        const former = readConfig().redundancy;
        let settings;
        try {
            settings = await checkPairSetup(options);
        } catch (e) {
            console.error(`Cannot set up the pair: ${e.message}`);
            return void callback(EXIT_CODES.INVALID_ARGUMENTS);
        }
        const formerName = tools.getHostName();
        const name = options.hostname ?? formerName;
        if (settings.copy || name === formerName) {
            // a host that joins gets the instances of the other one
            return void this.#writeSettings(settings, name);
        }
        if (former?.enabled) {
            console.error(
                `Cannot set up the pair: both hosts already have the name "${formerName}". To change it, end the pair with "iobroker redundancy disable" on both hosts first.`,
            );
            return void callback(EXIT_CODES.INVALID_ARGUMENTS);
        }
        // else the instances would belong to a host that does not exist anymore, and nobody would start them
        new CLIHost({
            ...this.options,
            callback: exitCode => (exitCode ? callback(exitCode) : void this.#writeSettings(settings, name)),
        }).renameHost(formerName, name);
    }

    /**
     * Write the settings of this host, and show what to do on the other one
     *
     * @param settings the settings of the pair
     * @param name the common name of both hosts
     */
    async #writeSettings(settings: Awaited<ReturnType<typeof checkPairSetup>>, name: string): Promise<void> {
        const { callback } = this.options;
        savePairSettings(settings, name);

        const { main, sharedAddress, router, direct, serial } = settings;
        if (!(await isAddressAnswering(router))) {
            console.warn(
                `WARNING: The router ${router} does not answer. No host can take over if it does not see the router, so please check the address (--router).`,
            );
        }
        const { conflicts } = await checkPairAddresses([main.address, main.partner]);
        for (const [address, devices] of Object.entries(conflicts).filter(([, { length }]) => length)) {
            const whose = address === main.address ? 'this host' : 'the other host';
            console.warn(
                `WARNING: Another device uses the address ${address} of ${whose} too: ${devices.join(', ')}. Please give it another address, otherwise the hosts do not find each other reliably.`,
            );
        }
        if (direct && !getLocalNetwork().addresses.some(({ address }) => address === direct.address)) {
            console.warn(
                `WARNING: This host does not have the address ${direct.address} yet. The direct line works as soon as you have given it to a network card.`,
            );
        }
        if (serial && !fs.existsSync(serial.port)) {
            console.warn(`WARNING: This host does not have the serial port ${serial.port} yet.`);
        }
        console.log(`This host ${main.address} works together with ${main.partner} now, both have the name "${name}".`);
        console.log(`The devices use the address ${sharedAddress}, the router is ${router}.`);
        console.log('');
        console.log('Install the agent on this host and restart ioBroker:');
        getServiceCommands().forEach(command => console.log(`    ${command}`));
        if (settings.copy) {
            console.log('');
            console.log('This host gets all objects, states and files of the other one. Its own ones are replaced.');
        } else {
            console.log('');
            console.log('Then run this on the other host. It contains the key of the pair, so keep it secret:');
            console.log(`    ${getJoinCommand(settings, name)}`);
            if (serial) {
                console.log('If the serial port has another name there, change --serial.');
            }
        }
        callback();
    }

    /** This host works alone again. If it is the master, the other host does not start anymore */
    async #disable(): Promise<void> {
        const { callback } = this.options;
        const { redundancy } = readConfig();
        const role = redundancy?.enabled
            ? await askAgent({ type: 'getState' }).then(
                  answer => answer.role,
                  () => null,
              )
            : null;
        if (role === 'slave') {
            console.error(
                `This host is the slave. Run this command on the master, which goes on alone then: ${redundancy!.main.partner}`,
            );
            return void callback(EXIT_CODES.INVALID_ARGUMENTS);
        }
        // without js-controller nobody knows whether the other host works
        if (!role) {
            endPair(false);
            if (redundancy?.ended) {
                console.log(
                    `This host gives up the address ${redundancy.sharedAddress} as soon as you stop the service:`,
                );
                console.log('    sudo systemctl disable --now iobroker-redundancy');
                console.log(
                    'Give it to this host in the settings of its network afterwards, if other devices need it.',
                );
                return void callback();
            }
            console.log(
                'This host does not belong to a redundant pair anymore. Now stop the agent and restart ioBroker:',
            );
            console.log('    sudo systemctl disable --now iobroker-redundancy');
            console.log('    iobroker restart');
            console.log('Do not run ioBroker on both hosts at the same time, they would both control the devices.');
            return void callback();
        }

        // First the settings: if this host fails now, it must know it, as the other one does not start anymore
        const undo = endPair(true);
        const answer = await askAgent({ type: 'end' }).catch(() => null);
        if (answer?.type === 'error') {
            undo();
            console.error(`The pair cannot be ended: ${answer.message}`);
            return void callback(EXIT_CODES.UNKNOWN_ERROR);
        }
        const { main, sharedAddress } = redundancy!;
        console.log(`The pair has ended. This host ${main.address} goes on alone as soon as you restart ioBroker:`);
        console.log('    iobroker restart');
        console.log('');
        console.log(
            answer?.isPartnerInformed
                ? `ioBroker does not start on the other host ${main.partner} anymore, so only one of them controls the devices.`
                : `The other host ${main.partner} does not answer. If it is switched on again, this host tells it not to start.`,
        );
        console.log(
            `This host keeps the address ${sharedAddress}, so you do not have to change any device. The service iobroker-redundancy is still needed for it.`,
        );
        callback();
    }

    /**
     * Get the settings of this host
     *
     * @returns the settings, or null after telling the user that it works alone
     */
    #getSettings(): NonNullable<ioBroker.IoBrokerJson['redundancy']> | null {
        const { redundancy } = fs.readJSONSync(tools.getConfigFileName()) as ioBroker.IoBrokerJson;
        if (!redundancy?.enabled) {
            console.error(
                redundancy?.ended
                    ? `The pair with ${redundancy.main.partner} has ended, this host works alone. It keeps the address ${redundancy.sharedAddress} as long as the service iobroker-redundancy runs.`
                    : 'This host does not belong to a redundant pair.',
            );
            this.options.callback(EXIT_CODES.INVALID_ARGUMENTS);
            return null;
        }
        return redundancy;
    }

    /** Show the state of the pair. The databases know it, but without a master they only have an old one */
    async #showStatus(): Promise<void> {
        const { callback, dbConnect } = this.options;
        const settings = this.#getSettings();
        if (!settings) {
            return;
        }
        try {
            const { role, waiting } = await askAgent({ type: 'getState' });
            if (!role && waiting) {
                console.error(waiting);
                return void callback(EXIT_CODES.UNKNOWN_ERROR);
            }
            if (!role) {
                console.error('js-controller does not run on this host, or it has not connected to the agent yet.');
                return void callback(EXIT_CODES.UNKNOWN_ERROR);
            }
            if (role === 'starting' || waiting) {
                console.log(`Shared address:              ${settings.sharedAddress}`);
                console.log(`This host:                   ${settings.main.address}, no master`);
                console.log(waiting ?? 'It is looking for the other host.');
                return void callback(EXIT_CODES.UNKNOWN_ERROR);
            }
        } catch (e) {
            console.error(`Cannot talk to the redundancy agent of this host: ${e.message}`);
            console.error(
                'Without it this host cannot be the master. Check it with: systemctl status iobroker-redundancy',
            );
            return void callback(EXIT_CODES.UNKNOWN_ERROR);
        }
        dbConnect(async ({ states }) => {
            try {
                const prefix = `system.host.${tools.getHostName()}.redundancy`;
                const get = async (name: string): Promise<ioBroker.StateValue | undefined> =>
                    (await states.getState(`${prefix}.${name}`))?.val;
                const master = await get('master');
                const { address, partner } = settings.main;
                const yesNo = (value: unknown): string => (value ? 'yes' : 'NO');

                console.log(`Shared address:              ${settings.sharedAddress}`);
                console.log(`Master:                      ${master}`);
                const slave = master === address ? partner : address;
                console.log(`Slave:                       ${slave}`);
                console.log(`This host:                   ${address}, ${master === address ? 'master' : 'slave'}`);
                console.log(`The slave can take over:     ${yesNo(await get('synchronized'))}`);
                console.log(`The slave answers:           ${yesNo(await get('partner'))}`);
                console.log(`  in the main network:       ${yesNo(await get('mainNetwork'))}`);
                console.log(
                    `  on the direct line:        ${settings.direct || settings.serial ? yesNo(await get('directLine')) : 'not configured'}`,
                );
                console.log(`The master sees the router:  ${yesNo(await get('router'))}`);
                const partnerRouter = await get('partnerRouter');
                if (partnerRouter !== undefined) {
                    // a master with an older version does not say it
                    console.log(`The slave sees the router:   ${yesNo(partnerRouter)}`);
                }
                console.log(`Changes still to copy:       ${(await get('behind')) ?? 'everything'}`);
                const problems = Object.entries(JSON.parse(((await get('problems')) as string) || '{}'));
                for (const [id, reason] of problems) {
                    if (id === 'clock') {
                        console.log(`Problem of both hosts:       ${reason as string}`);
                        continue;
                    }
                    // an address that is used twice is the only problem of the master
                    const isOnMaster = isIPv4(id) && id !== slave;
                    const label = isOnMaster ? 'Problem on the master:      ' : 'Problem on the slave:       ';
                    console.log(`${label} ${id}: ${reason as string}`);
                }
                for (const folder of JSON.parse(((await get('notCopied')) as string) || '[]') as string[]) {
                    console.log(`Not copied to the slave:     ${folder}`);
                }
                if (getServiceState() === 'outdated') {
                    console.log('\nThe service of this host was made by another version. To install it again:');
                    // js-controller connects to it again
                    const commands = getServiceCommands().filter(command => command !== 'iobroker restart');
                    commands.forEach(command => console.log(`    ${command}`));
                }
                callback();
            } catch (e) {
                CLI.error.unknown(e.message);
                callback(EXIT_CODES.UNKNOWN_ERROR);
            }
        });
    }

    /** Make this host the master although it does not have all data */
    async #takeOver(): Promise<void> {
        const { callback } = this.options;
        try {
            const { type, message } = await askAgent({ type: 'force' });
            if (type === 'error') {
                console.error(`This host cannot become the master: ${message}`);
                return void callback(EXIT_CODES.UNKNOWN_ERROR);
            }
        } catch (e) {
            console.error(`Cannot talk to the redundancy agent of this host: ${e.message}`);
            return void callback(EXIT_CODES.UNKNOWN_ERROR);
        }
        console.log('This host becomes the master in a few seconds, if nobody else has the shared address.');
        console.log('Changes that only the other host has get lost as soon as it is on again.');
        callback();
    }

    /** Give the role of the master to the other host */
    #move(): void {
        this.#sendToMaster(
            'redundancyMove',
            null,
            'Cannot move the role',
            partner => `${partner} becomes the master now, and this host stops all instances.`,
        );
    }

    /**
     * Restart the systems of the hosts one after another
     *
     * @param hosts `both`, `master` or `slave`
     */
    #restart(hosts = 'both'): void {
        this.#sendToMaster('redundancyRestart', { hosts }, 'Cannot restart the hosts', (partner, own) =>
            hosts === 'master'
                ? `This host restarts now, and ${partner} becomes the master.`
                : hosts === 'slave'
                  ? `${partner} restarts now.`
                  : `${partner} restarts now. As soon as it has everything again, ${own} follows and ${partner} becomes the master.`,
        );
    }

    /**
     * Send a command to js-controller of this host, which has to be the master
     *
     * @param command the command
     * @param message its content
     * @param failure what does not work if there is an error
     * @param getResult get the text to show if it works
     */
    #sendToMaster(
        command: string,
        message: Record<string, unknown> | null,
        failure: string,
        getResult: (partner: string, own: string) => string,
    ): void {
        const { callback, dbConnect } = this.options;
        const settings = this.#getSettings();
        if (!settings) {
            return;
        }
        dbConnect(async ({ states }) => {
            try {
                const host = `system.host.${tools.getHostName()}`;
                const master = (await states.getState(`${host}.redundancy.master`))?.val;
                const { address, partner } = settings.main;
                if (master !== address) {
                    console.error(`This host is the slave. Run this command on the master ${master as string}.`);
                    return void callback(EXIT_CODES.INVALID_ARGUMENTS);
                }
                const answer = await sendToHostFromCli<{ error?: string }>(
                    states,
                    host,
                    command,
                    message,
                    ANSWER_TIMEOUT_MS,
                );
                if (!answer || answer.error) {
                    console.error(`${failure}: ${answer?.error ?? 'js-controller does not answer'}`);
                    return void callback(EXIT_CODES.UNKNOWN_ERROR);
                }
                console.log(getResult(partner, address));
                callback();
            } catch (e) {
                CLI.error.unknown(e.message);
                callback(EXIT_CODES.UNKNOWN_ERROR);
            }
        });
    }
}
