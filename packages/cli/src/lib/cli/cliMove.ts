import { EXIT_CODES, tools } from '@iobroker/js-controller-common';
import { sendToHostFromCli } from './cliTools.js';
import { CLICommand, type CLICommandOptions } from './cliCommand.js';
import * as CLI from './messages.js';

/** How long the host the instance moves to may take to answer */
const ANSWER_TIMEOUT_MS = 30_000;

/** The answer of the host to `moveInstance` */
interface MoveAnswer {
    result?: 'ok';
    fromHost?: string;
    overridden?: string[];
    warnings?: string[];
    error?: string;
}

/** Command iobroker move <adapter>.<instance> <host> */
export class CLIMove extends CLICommand {
    /** @param options The CLI options */
    constructor(options: CLICommandOptions) {
        super(options);
    }

    /**
     * Move an instance to another host. The host it moves to checks whether the instance can run there and does the
     * move, so it has to be running.
     *
     * @param args the instance and the host
     */
    execute(args: string[]): void {
        const { callback, dbConnect, showHelp } = this.options;
        const [instance, host] = args;
        const force = !!(this.options.force || this.options.f);

        if (!instance || !/^[a-z0-9_-]+\.\d+$/i.test(instance)) {
            CLI.error.requiredArgumentMissing('adapter.instance', 'iobroker move mqtt.0 raspi');
            showHelp();
            return void callback(EXIT_CODES.INVALID_ARGUMENTS);
        }
        if (!host) {
            CLI.error.requiredArgumentMissing('host', 'iobroker move mqtt.0 raspi');
            showHelp();
            return void callback(EXIT_CODES.INVALID_ARGUMENTS);
        }

        dbConnect(async ({ objects, states }) => {
            try {
                if (!(await objects.getObject(`system.host.${host}`))) {
                    CLI.error.hostDoesNotExist(host);
                    return void callback(EXIT_CODES.NON_EXISTING_HOST);
                }
                const alive = await states.getState(`system.host.${host}.alive`);
                if (!alive?.val) {
                    console.error(`The host "${host}" is not running. It checks and does the move, start it first.`);
                    return void callback(EXIT_CODES.CONTROLLER_NOT_RUNNING);
                }

                const answer = await sendToHostFromCli<MoveAnswer>(
                    states,
                    `system.host.${host}`,
                    'moveInstance',
                    { instance, force, ...tools.getCliObjectAuthor() },
                    ANSWER_TIMEOUT_MS,
                );

                if (!answer) {
                    console.error(`The host "${host}" did not answer, see its log whether "${instance}" was moved.`);
                    return void callback(EXIT_CODES.CANNOT_SET_OBJECT);
                }
                if (answer.error) {
                    console.error(`Cannot move "${instance}" to "${host}": ${answer.error}`);
                    return void callback(EXIT_CODES.CANNOT_SET_OBJECT);
                }

                for (const overridden of answer.overridden ?? []) {
                    console.warn(`Forced: ${overridden}`);
                }
                for (const warning of answer.warnings ?? []) {
                    console.warn(warning);
                }
                CLI.success.instanceHostChanged(instance, answer.fromHost ?? '', host);
                callback();
            } catch (e) {
                CLI.error.unknown(e.message);
                callback(EXIT_CODES.UNKNOWN_ERROR);
            }
        });
    }
}
