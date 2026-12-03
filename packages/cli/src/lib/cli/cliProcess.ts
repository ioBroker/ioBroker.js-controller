import fs from 'fs-extra';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import deepClone from 'deep-clone';
import { setTimeout as wait } from 'node:timers/promises';

import {
    isLocalStatesDbServer,
    isLocalObjectsDbServer,
    getInstancesOrderedByStartPrio,
    tools,
    EXIT_CODES,
} from '@iobroker/js-controller-common';
import * as CLI from '@/lib/cli/messages.js';
import { CLICommand } from '@/lib/cli/cliCommand.js';
import { getInstanceName, normalizeAdapterName, enumInstances } from '@/lib/cli/cliTools.js';
import type { Client as ObjectsClient } from '@iobroker/db-objects-redis';
import type { Client as StatesClient } from '@iobroker/db-states-redis';
import type { CLICommandOptions } from '@/lib/cli/cliCommand.js';

/** Time to wait after killing pid until process is assumed as stopped */
const TRY_KILL_WAIT_MS = 5_000;
/**
 * How long a stopped controller may take further to exit: 15 s to stop its instances, then its databases. A restart
 * must not look for a running controller before.
 */
const EXIT_WAIT_MS = 30_000;

// The root of this project. Change this when moving code to another directory
const rootDir = tools.getControllerDir();
const killAllScriptPath = path.join(rootDir, 'killall.sh');

/** Command ioBroker process control (start/stop/restart/status) ... */
export class CLIProcess extends CLICommand {
    /**
     * @param options The command options including context and parameters
     */
    constructor(options: CLICommandOptions) {
        super(options);
    }

    // These CLI commands have no subcommands, but belong together thematically
    // (start/stop/restart/status)

    /**
     * Starts one or more adapters or the js-controller
     *
     * @param args parsed cli arguments
     */
    async start(args: string[]): Promise<void> {
        const adapterName = normalizeAdapterName(args[0]);
        if (!adapterName) {
            const running = await this.startJSController();
            this.options.callback(running ? undefined : EXIT_CODES.UNKNOWN_ERROR);
        } else if (adapterName === 'all') {
            this.setAllAdaptersEnabled(true);
        } else if (/\.\d+$/.test(adapterName)) {
            this.setAdapterInstanceEnabled(adapterName, true);
        } else {
            this.setAdapterEnabled(adapterName, true);
        }
    }

    /**
     * Restarts one or more instances or the js-controller
     *
     * @param args parsed cli arguments
     */
    async restart(args: string[]): Promise<void> {
        const adapterName = normalizeAdapterName(args[0]);
        if (!adapterName) {
            const running = await this.restartJSController();
            this.options.callback(running ? undefined : EXIT_CODES.UNKNOWN_ERROR);
        } else if (/\.\d+$/.test(adapterName)) {
            this.setAdapterInstanceEnabled(adapterName, true, /* restartIfRunning */ true);
        } else {
            this.setAdapterEnabled(adapterName, true, /* restartIfRunning */ true);
        }
    }

    /**
     * Stops one or more adapters or the js-controller
     *
     * @param args parsed cli arguments
     */
    async stop(args: string[]): Promise<void> {
        const adapterName = normalizeAdapterName(args[0]);
        if (adapterName === undefined) {
            await CLIProcess.stopJSController();
            this.options.callback();
        } else if (adapterName === 'all') {
            this.setAllAdaptersEnabled(false);
        } else if (/\.\d+$/.test(adapterName)) {
            this.setAdapterInstanceEnabled(adapterName, false);
        } else {
            this.setAdapterEnabled(adapterName, false);
        }
    }

    /**
     * Starts or stops all adapters
     *
     * @param enabled if adapters should be started or stopped
     */
    setAllAdaptersEnabled(enabled: boolean): void {
        const { callback, dbConnect } = this.options;
        dbConnect(async params => {
            const { objects } = params;
            // Enumerate all adapter instances
            const instances = await getInstancesOrderedByStartPrio(objects, console);
            // Create a promise for each. setInstanceEnabled only starts/stops when necessary
            const instancePromises = instances
                .filter(obj => obj.common.enabled !== enabled)
                .map(obj => setInstanceEnabled(objects, obj, enabled));
            // wait for all instances to be started/stopped
            await Promise.all(instancePromises);
            callback();
        });
    }

    /**
     * Starts or stops a single or all instances of adapter.
     * If there are multiple instances, all will be started/stopped/restarted
     *
     * @param adapter The adapter to start
     * @param enabled If adapter should be started or stopped
     * @param [restartIfRunning] Whether running instances should be restarted
     */
    setAdapterEnabled(adapter: string, enabled: boolean, restartIfRunning?: boolean): void {
        const { callback, dbConnect } = this.options;
        dbConnect(async params => {
            const { objects } = params;

            try {
                // Enumerate all adapter instances
                const adapterInstances = await enumInstances(objects, adapter);
                if (adapterInstances.length === 0) {
                    CLI.error.noInstancesFound(adapter);
                    return void callback(EXIT_CODES.UNKNOWN_ERROR);
                }
                for (const instance of adapterInstances) {
                    await setInstanceEnabled(objects, instance, enabled, restartIfRunning);
                }
                return void callback();
            } catch (e) {
                CLI.error.unknown(e.message);
                return void callback(EXIT_CODES.UNKNOWN_ERROR);
            }
        });
    }

    /**
     * Starts or stops a specific adapter instance
     *
     * @param instance The instance to start, e.g. "adaptername.0"
     * @param enabled If the instance should be started or stopped
     * @param [restartIfRunning] Whether running instances should be restarted
     */
    setAdapterInstanceEnabled(instance: string, enabled: boolean, restartIfRunning?: boolean): void {
        const { callback, dbConnect } = this.options;
        dbConnect(async params => {
            const { objects } = params;

            const obj = (await objects.getObject(`system.adapter.${instance}`)) as
                ioBroker.InstanceObject | ioBroker.AdapterObject;

            if (!obj || obj.type !== 'instance') {
                CLI.error.invalidInstance(instance);
                return void callback();
            }

            try {
                await setInstanceEnabled(objects, obj, enabled, restartIfRunning);
                return void callback();
            } catch (e) {
                CLI.error.unknown(e.message);
                return void callback(EXIT_CODES.UNKNOWN_ERROR);
            }
        });
    }

    /**
     * Starts the JS controller
     *
     * @returns true if the controller was started or is already running, false if it could not be started
     */
    async startJSController(): Promise<boolean> {
        let memoryLimitMB = 0;
        try {
            const config: ioBroker.IoBrokerJson = fs.readJSONSync(tools.getConfigFileName(), { encoding: 'utf-8' });
            if (config?.system?.memoryLimitMB) {
                memoryLimitMB = Math.round(config.system.memoryLimitMB);
            }
        } catch {
            console.warn('Cannot read memoryLimitMB');
            console.warn(
                `May be config file does not exist.\nPlease call "${tools.appName} setup first" to initialize the settings.`,
            );
        }

        let pid: number | undefined;
        try {
            pid = await tools.getControllerPid();
        } catch (e) {
            console.error(`Could not read pid file: ${e.message}`);
        }

        if (pid) {
            const staleReason = await getStalePidsFileReason(pid);

            if (!staleReason) {
                console.log(`Controller is already running with pid ${pid}`);
                return true;
            }

            // The pids file survived an unclean shutdown, e.g. a power loss. Without removing it
            // here every "start" would keep refusing and only "restart" would work, because that
            // one deletes the file on its way through stop.
            console.log(`Ignoring left over ${tools.getPidsFileName()}: ${staleReason}`);

            const pidsFileName = tools.getPidsFileName();
            try {
                await fs.unlink(pidsFileName);
            } catch (e) {
                if (e.code !== 'ENOENT') {
                    console.error(`Could not remove ${pidsFileName}: ${e.message}`);
                    console.error(`Please delete the file manually and run "${tools.appName} start" again.`);
                    return false;
                }
            }
        }

        // `npm install` of a new version replaces the directory of the controller, and with it the pids file, while the
        // controller keeps running. A second controller would write the alive of the same host and start the same
        // instances.
        const runningPids = await tools.findRunningControllerPids();
        if (runningPids.length) {
            console.log(
                `Controller is already running with pid ${runningPids.join(', ')}, without ${tools.getPidsFileName()}, e.g. because "npm install" replaced the directory of the controller`,
            );
            return true;
        }

        const args = [path.join(rootDir, 'controller.js')];
        if (memoryLimitMB) {
            args.push(`--max-old-space-size=${memoryLimitMB}`);
        }

        const child = spawn(process.execPath, args, {
            env: process.env,
            detached: true,
            stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
            windowsHide: true,
            cwd: rootDir,
        });

        child.unref();
        return true;
    }

    /**
     * Stops the JS controller
     */
    static async stopJSController(): Promise<void> {
        let pid: number | undefined;
        try {
            pid = await tools.getControllerPid();
        } catch (e) {
            console.error(`Could not read pid file: ${e.message}`);
        }

        // Stopping the controller is fine, shooting at whoever inherited its pid after a reboot
        // is not - so a pid which provably belongs to a different program is only cleaned up
        if (pid && tools.isProcessRunning(pid) && (await tools.isForeignProcess(pid))) {
            console.log(`Not stopping pid ${pid}, it belongs to a different program`);

            try {
                await fs.unlink(tools.getPidsFileName());
            } catch (e) {
                if (e.code !== 'ENOENT') {
                    console.error(`Could not remove ${tools.getPidsFileName()}: ${e.message}`);
                }
            }
            pid = undefined;
        }

        let pids = pid ? [pid] : [];
        if (!pids.length) {
            // `npm install` of a new version removes the pids file of a running controller, see startJSController
            pids = await tools.findRunningControllerPids();
            if (!pids.length) {
                return;
            }
            console.log(
                `Stopping the controller with pid ${pids.join(', ')}, which runs without ${tools.getPidsFileName()}`,
            );
        }

        for (const runningPid of pids) {
            await tryKill(runningPid);
        }
        await waitForExit(pids);

        // On non-Windows OSes start a KILLALL script
        // to make sure nothing keeps running
        if (os.platform() !== 'win32') {
            let data = '';
            if (fs.existsSync(killAllScriptPath)) {
                fs.chmodSync(killAllScriptPath, '777');
                const child = spawn(killAllScriptPath, [], { windowsHide: true });
                child.stdout.on('data', _data => (data += _data.toString().replace(/\n/g, '')));
                child.stderr.on('data', _data => (data += _data.toString().replace(/\n/g, '')));
                return new Promise(resolve => {
                    child.on('exit', exitCode => {
                        console.log(`Exit code for "killall.sh": ${exitCode}`);
                        resolve();
                    });
                });
            }
            console.log('No "killall.sh" script found. Just stop.');
        }

        try {
            // delete pids.txt file
            fs.unlinkSync(tools.getPidsFileName());
        } catch {
            // ignore
        }
    }

    /**
     * Restarts the JS controller
     *
     * @returns true if the controller is running afterwards, false if it could not be started
     */
    async restartJSController(): Promise<boolean> {
        await CLIProcess.stopJSController();
        return this.startJSController();
    }

    /**
     * Checks if ioBroker is running or not
     *
     * @param args parsed cli arguments
     */
    status(args: string[]): void {
        const { callback, dbConnect } = this.options;
        const adapterName = normalizeAdapterName(args[0]);
        const showEntireConfig = adapterName === 'all';

        dbConnect(async params => {
            const { objects, states, config, isOffline } = params;

            if (!adapterName || showEntireConfig) {
                // we want host info or/and whole config
                const hostAlive = await states.getState(`system.host.${tools.getHostName()}.alive`);

                const alive = hostAlive ? (hostAlive.val as boolean) : false;
                CLI.success.controllerStatus(alive);
                console.log();

                const hasLocalStatesServer = await isLocalStatesDbServer(config.states.type, config.states.host);
                const hasLocalObjectsServer = await isLocalObjectsDbServer(config.objects.type, config.objects.host);

                if (!hasLocalStatesServer && !hasLocalObjectsServer) {
                    CLI.success.systemStatus(!isOffline);
                }

                console.log();
                if (showEntireConfig) {
                    await showAllInstancesStatus(states, objects);
                    console.log();
                    showConfig(config);
                } else {
                    console.log(`Objects type: ${config.objects.type}`);
                    console.log(`States  type: ${config.states.type}`);
                }
                return void callback(isOffline ? EXIT_CODES.CONTROLLER_NOT_RUNNING : undefined);
            }
            // we want to know the status of an adapter
            if (/\.\d+$/.test(adapterName)) {
                // instance specified
                await showInstanceStatus(states, adapterName);
                return void callback();
            }
            const adapterInstances = await enumInstances(objects, adapterName);
            // If there are multiple instances of this adapter, ask the user to specify which one
            if (adapterInstances.length > 1) {
                CLI.error.specifyInstance(
                    adapterName,
                    adapterInstances.map(obj => obj._id.substring('system.adapter.'.length)),
                );
                return void callback(EXIT_CODES.INVALID_ADAPTER_ID);
            } else if (adapterInstances.length === 0) {
                CLI.error.noInstancesFound(adapterName);
                return void callback(EXIT_CODES.UNKNOWN_ERROR);
            }

            const instanceId = adapterInstances[0]._id.split('.').pop();
            await showInstanceStatus(states, `${adapterName}.${instanceId}`);
            return void callback();
        });
    }
}

/**
 * Outputs the status of all existing adapter instances
 *
 * @param states The States DB
 * @param objects The Objects DB
 */
async function showAllInstancesStatus(states: StatesClient, objects: ObjectsClient): Promise<void> {
    const allInstances = await enumInstances(objects);
    for (const instance of allInstances) {
        const instanceId = instance._id.split('.').pop();
        await showInstanceStatus(states, `${instance.common.name}.${instanceId}`);
    }
    return Promise.resolve();
}

/**
 * Outputs the status of an adapter instance
 *
 * @param states the states object
 * @param adapterInstance <adapterName>.<instanceId>
 */
async function showInstanceStatus(states: StatesClient, adapterInstance: string): Promise<void> {
    const state = await states.getState(`system.adapter.${adapterInstance}.alive`);
    if (state?.val === true) {
        console.log(`Instance "${adapterInstance}" is running`);
    } else {
        console.log(`Instance "${adapterInstance}" is not running`);
    }
}

/**
 * Prints the config file to the console
 *
 * @param config the ioBroker json file content
 * @param root The path of the current config section being printed
 */
function showConfig(config: ioBroker.IoBrokerJson, root?: string[]): void {
    if (!tools.isObject(config)) {
        return;
    }
    root ||= [];
    const prefix = root.join('/').toUpperCase();
    for (const attr of Object.keys(config)) {
        if (attr.match(/comment$/i)) {
            continue;
        }
        if (typeof (config as Record<string, any>)[attr] === 'object') {
            const nextRoot = deepClone(root);
            nextRoot.push(attr);
            showConfig((config as Record<string, any>)[attr], nextRoot);
        } else {
            console.log(`${prefix}${(prefix ? '/' : '') + attr}: ${(config as Record<string, any>)[attr]}`);
        }
    }
}

/**
 * Sets the enabled state of an instance to the given value
 *
 * @param objects The objects DB
 * @param instanceObj The instance object to change
 * @param enabled Whether the instance should be enabled or not
 * @param force Whether the object should be updated always
 */
async function setInstanceEnabled(
    objects: ObjectsClient,
    instanceObj: ioBroker.InstanceObject,
    enabled: boolean,
    force?: boolean,
): Promise<void> {
    if (!force && instanceObj.common.enabled === enabled) {
        return;
    }

    instanceObj.common.enabled = enabled;
    tools.setCliObjectAuthor(instanceObj);
    instanceObj.ts = Date.now();
    await objects.setObject(instanceObj._id, instanceObj);
    const instanceName = getInstanceName(instanceObj._id);
    if (enabled) {
        CLI.success.adapterStarted(instanceName);
    } else {
        CLI.success.adapterStopped(instanceName);
    }
}

/**
 * Determine whether the pids file is a leftover instead of belonging to a running controller
 *
 * @param pid the controller pid recorded in the pids file
 * @returns a human readable reason if the file is stale, else undefined
 */
async function getStalePidsFileReason(pid: number): Promise<string | undefined> {
    if (!tools.isProcessRunning(pid)) {
        return `process ${pid} is not running any more`;
    }

    // The pid is in use, but that alone proves nothing: after a reboot the operating system may
    // have handed it to an unrelated program. Only a positive identification counts here - if the
    // process cannot be inspected we leave it alone, because starting a second controller makes
    // both of them fail with EADDRINUSE.
    if (await tools.isForeignProcess(pid)) {
        return `pid ${pid} belongs to a different program, not to a controller`;
    }

    return undefined;
}

/**
 * Kills a process by its PID
 *
 * @param pid The PID of the process to kill
 */
async function tryKill(pid: number): Promise<void> {
    try {
        process.kill(pid, 'SIGTERM');
    } catch (e) {
        console.warn(`Could not send "SIGTERM" to process ${pid}: ${e.message}`);
    }

    await wait(TRY_KILL_WAIT_MS);
}

/**
 * Wait until stopped controllers have exited, so that a following start does not find them still running
 *
 * @param pids The PIDs of the stopped controllers
 */
async function waitForExit(pids: number[]): Promise<void> {
    const end = Date.now() + EXIT_WAIT_MS;
    let running = pids.filter(pid => tools.isProcessRunning(pid));
    while (running.length && Date.now() < end) {
        await wait(500);
        running = running.filter(pid => tools.isProcessRunning(pid));
    }
    if (running.length) {
        console.warn(`The controller with pid ${running.join(', ')} did not exit within ${EXIT_WAIT_MS / 1_000} s`);
    }
}
