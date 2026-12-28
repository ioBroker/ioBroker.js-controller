import { spawnSync } from 'node:child_process';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import fs from 'fs-extra';
import { EXIT_CODES, tools } from '@iobroker/js-controller-common';
import { REDUNDANCY_AGENT_SOCKET } from '@iobroker/js-controller-common-db/constants';
import {
    createPairSettings,
    getAgentService,
    getJoinCommand,
    getLoader,
    getLocalNetwork,
    isPartnerRunning,
    writePairState,
    type PairArguments,
} from '@/lib/setup/setupRedundancy.js';
import { sendToHostFromCli } from './cliTools.js';
import { CLICommand, type CLICommandOptions } from './cliCommand.js';
import { CLIHost } from './cliHost.js';
import * as CLI from './messages.js';

/** How long the host may take to answer */
const ANSWER_TIMEOUT_MS = 10_000;
/** The commands that install the agent as a service */
const SERVICE_FILE = '/etc/systemd/system/iobroker-redundancy.service';

/** Answer of the redundancy agent */
interface AgentAnswer {
    type: string;
    /** Why something is not possible */
    message?: string;
    /** Role of this host, null if js-controller does not run */
    role?: 'starting' | 'slave' | 'master' | null;
    /** What this host waits for */
    waiting?: string | null;
}

/**
 * Send a message to the redundancy agent of this host
 *
 * @param message the message
 * @param message.type what it has to do
 * @returns its answer
 */
async function askAgent(message: { type: 'force' | 'getState' }): Promise<AgentAnswer> {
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
            disable: () => this.#disable(),
            status: () => void this.#showStatus(),
            move: () => this.#move(),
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

    /** Print the service of the agent. It runs as the user the settings belong to */
    #printService(): void {
        const { uid } = fs.statSync(tools.getConfigFileName());
        const { uid: ownUid, username } = os.userInfo();
        process.stdout.write(
            getAgentService({
                controllerDir: tools.getControllerDir(),
                nodePath: process.execPath,
                loader: getLoader(process.execPath),
                user: uid === ownUid ? username : `${uid}`,
            }),
        );
        this.options.callback();
    }

    /** Check the settings of this host, and give it and its instances the common name of the pair */
    async #setup(): Promise<void> {
        const { callback } = this.options;
        const options = this.options as PairArguments & { hostname?: string };
        if (process.platform !== 'linux') {
            console.error('A redundant pair only works on Linux yet.');
            return void callback(EXIT_CODES.INVALID_ARGUMENTS);
        }
        const file = tools.getConfigFileName();
        const config: ioBroker.IoBrokerJson = fs.readJSONSync(file);
        const former = config.redundancy;
        if (!options.key && !options.join && former?.enabled && former.key) {
            // The other host may have it already. After the end of a pair it must not have it: the data of its former
            // partner would look like the newer one
            options.key = former.key;
        }
        const isNewPair = !options.key;
        let settings;
        try {
            const missing = tools.findMissingPrograms();
            if (missing.length) {
                throw new Error(`please install the missing programs first: sudo apt install ${missing.join(' ')}`);
            }
            const problems = tools.findPairDatabaseProblems(config);
            if (problems.length) {
                throw new Error(problems.join('; '));
            }
            settings = createPairSettings(options, getLocalNetwork());
        } catch (e) {
            console.error(`Cannot set up the pair: ${e.message}`);
            return void callback(EXIT_CODES.INVALID_ARGUMENTS);
        }
        if (isNewPair && (await isPartnerRunning(settings))) {
            // it does not know the new key, so both would work alone. And later its data would be replaced
            console.error(
                `Cannot set up the pair: ${settings.main.partner} is running and still belongs to a pair. To use its data here, run "iobroker redundancy setup" there, it shows the command for this host. To use the data of this host, run "iobroker redundancy disable" there and restart ioBroker.`,
            );
            return void callback(EXIT_CODES.INVALID_ARGUMENTS);
        }
        const formerName = tools.getHostName();
        const name = options.hostname ?? formerName;
        if (settings.copy || name === formerName) {
            // a host that joins gets the instances of the other one
            return this.#writeSettings(settings, name);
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
            callback: exitCode => (exitCode ? callback(exitCode) : this.#writeSettings(settings, name)),
        }).renameHost(formerName, name);
    }

    /**
     * Write the settings of this host, and show what to do on the other one
     *
     * @param settings the settings of the pair
     * @param name the common name of both hosts
     */
    #writeSettings(settings: ReturnType<typeof createPairSettings>, name: string): void {
        const { callback } = this.options;
        const file = tools.getConfigFileName();
        const config: ioBroker.IoBrokerJson = fs.readJSONSync(file);
        const former = config.redundancy;
        config.system.hostname = name;
        // what the user has added by hand stays
        const { port, priority, startWaitTime, outdatedWaitTime, instanceStartInterval } = former ?? {};
        config.redundancy = JSON.parse(
            JSON.stringify({ port, priority, startWaitTime, outdatedWaitTime, instanceStartInterval, ...settings }),
        );
        if (settings.copy) {
            // the data of a former pair must not count
            writePairState(path.dirname(file), { mayBeOutdated: false, hasCopy: false });
        } else if (!former?.enabled) {
            // Its data counts more than everything the other host has, even if that is from a former pair with this one
            writePairState(path.dirname(file), { mayBeOutdated: false, hasCopy: true, isRestored: true });
        }
        fs.writeFileSync(file, JSON.stringify(config, null, 2));

        const { main, sharedAddress, router } = settings;
        const isAnswering = spawnSync('ping', ['-n', '-c', '3', '-i', '0.3', '-W', '1', router]).status === 0;
        // it is enough if it has told its address, not every router answers to ping
        if (
            !isAnswering &&
            !spawnSync('ip', ['neigh', 'show', router], { encoding: 'utf8' }).stdout?.includes(' lladdr ')
        ) {
            console.warn(
                `WARNING: The router ${router} does not answer. No host can take over if it does not see the router, so please check the address (--router).`,
            );
        }
        console.log(`This host ${main.address} works together with ${main.partner} now, both have the name "${name}".`);
        console.log(`The devices use the address ${sharedAddress}, the router is ${router}.`);
        console.log('');
        console.log('Install the agent on this host and restart ioBroker:');
        console.log(`    iobroker redundancy service | sudo tee ${SERVICE_FILE}`);
        console.log('    sudo systemctl daemon-reload');
        console.log('    sudo systemctl enable iobroker-redundancy');
        // it can be running already with other settings
        console.log('    sudo systemctl restart iobroker-redundancy');
        console.log('    iobroker restart');
        if (settings.copy) {
            console.log('');
            console.log('This host gets all objects, states and files of the other one. Its own ones are replaced.');
        } else {
            console.log('');
            console.log('Then run this on the other host. It contains the key of the pair, so keep it secret:');
            console.log(`    ${getJoinCommand(settings, name)}`);
        }
        callback();
    }

    /** This host works alone again */
    #disable(): void {
        const { callback } = this.options;
        const file = tools.getConfigFileName();
        const config: ioBroker.IoBrokerJson = fs.readJSONSync(file);
        if (config.redundancy) {
            config.redundancy.enabled = false;
            fs.writeFileSync(file, JSON.stringify(config, null, 2));
        }
        console.log('This host does not belong to a redundant pair anymore. Now stop the agent and restart ioBroker:');
        console.log('    sudo systemctl disable --now iobroker-redundancy');
        console.log('    iobroker restart');
        console.log('Do not run ioBroker on both hosts at the same time, they would both control the devices.');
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
            console.error('This host does not belong to a redundant pair.');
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
                console.log(`Slave:                       ${master === address ? partner : address}`);
                console.log(`This host:                   ${address}, ${master === address ? 'master' : 'slave'}`);
                console.log(`The slave can take over:     ${yesNo(await get('synchronized'))}`);
                console.log(`The slave answers:           ${yesNo(await get('partner'))}`);
                console.log(`  in the main network:       ${yesNo(await get('mainNetwork'))}`);
                console.log(
                    `  on the direct line:        ${settings.direct ? yesNo(await get('directLine')) : 'not configured'}`,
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
                    console.log(`Problem on the slave:        ${id}: ${reason as string}`);
                }
                for (const folder of JSON.parse(((await get('notCopied')) as string) || '[]') as string[]) {
                    console.log(`Not copied to the slave:     ${folder}`);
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

    #move(): void {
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
                    'redundancyMove',
                    null,
                    ANSWER_TIMEOUT_MS,
                );
                if (!answer || answer.error) {
                    console.error(`Cannot move the role: ${answer?.error ?? 'js-controller does not answer'}`);
                    return void callback(EXIT_CODES.UNKNOWN_ERROR);
                }
                console.log(`${partner} becomes the master now, and this host stops all instances.`);
                callback();
            } catch (e) {
                CLI.error.unknown(e.message);
                callback(EXIT_CODES.UNKNOWN_ERROR);
            }
        });
    }
}
