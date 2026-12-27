import path from 'node:path';
import { spawn } from 'node:child_process';
import { EXIT_CODES, tools } from '@iobroker/js-controller-common';
import { getDefaultNodeArgs } from '@iobroker/js-controller-common-db/tools';
import type { InstanceManager, InstanceManagerOptions } from '@/lib/controller/instances/instanceManager.js';
import type { InstallQueueEntry } from '@/lib/controller/types.js';
import { getCodeOnlyInstallArgs, getInstallArgsFromInstalledFrom } from '@/lib/utils.js';

/** How often the installation of an adapter is retried before it is given up */
const MAX_DOWNLOAD_RETRIES = 4;

/** Everything the install queue needs to do its work */
export type InstallQueueOptions = Pick<
    InstanceManagerOptions,
    'objects' | 'states' | 'logger' | 'hostLogPrefix' | 'hostObjectPrefix' | 'isCompactGroupController'
> & {
    /** The instances of this host, the queue starts them once they are installed */
    instances: InstanceManager;
};

/**
 * Installs and rebuilds adapters one after another, because npm cannot run in parallel
 */
export class InstallQueue {
    readonly #options: InstallQueueOptions;

    /** All adapters which are waiting for an installation or rebuild */
    #queue: InstallQueueEntry[] = [];

    /**
     * @param options Everything the install queue needs to do its work
     */
    constructor(options: InstallQueueOptions) {
        this.#options = options;
    }

    /**
     * Check if the given instance is already queued for installation or rebuild
     *
     * @param id The instance id to look for
     */
    has(id: string): boolean {
        return this.#queue.some(entry => entry.id === id);
    }

    /**
     * Get the queue entry of the given instance if it exists
     *
     * @param id The instance id to look for
     */
    find(id: string): InstallQueueEntry | undefined {
        return this.#queue.find(entry => entry.id === id);
    }

    /**
     * Add an adapter to the installation queue and start the processing if it is not running yet
     *
     * @param entry The adapter which needs to be installed or rebuilt
     */
    push(entry: InstallQueueEntry): void {
        this.#queue.push(entry);

        // start install queue if not started
        if (this.#queue.length === 1) {
            this.#processQueue();
        }
    }

    /**
     * Install or rebuild the first adapter of the queue
     */
    #processQueue(): void {
        const { logger, hostLogPrefix, hostObjectPrefix, instances, isCompactGroupController } = this.#options;

        if (!this.#queue.length) {
            return;
        }

        const task = this.#queue[0];
        if (task.inProgress) {
            return;
        }

        let name = task.id.split('.')[2];
        if (task.version && !task.rebuild) {
            name += `@${task.version}`;
        }

        const commandScope = task.rebuild ? 'rebuild' : 'install';
        if (isCompactGroupController && !task.rebuild) {
            logger.info(
                `${hostLogPrefix} adapter ${name} is not installed, installation will be handled by main controller ... waiting `,
            );
            setImmediate(() => {
                this.#queue.shift();
                this.#processQueue();
            });
            return;
        }

        const { codeOnly } = task;
        // An adapter which is only needed for its code has no process entry on this host, its task counts itself
        const proc = codeOnly ?? instances.procs[task.id];
        proc.downloadRetry = proc.downloadRetry ?? 0;

        if (proc.downloadRetry >= MAX_DOWNLOAD_RETRIES) {
            if (codeOnly) {
                logger.error(
                    `${hostLogPrefix} Cannot install adapter "${name}" for the web extension of ${task.id} on another host. To retry it restart this host. Also check the error messages in the log!`,
                );
            } else if (task.rebuild) {
                logger.error(
                    `${hostLogPrefix} Cannot rebuild adapter "${name}". To retry it disable/enable the adapter or restart host. Also check the error messages in the log or execute "npm install --production" in adapter directory manually!`,
                );
            } else {
                logger.error(
                    `${hostLogPrefix} Cannot download and install adapter "${name}". To retry it disable/enable the adapter or restart host. Also check the error messages in the log!`,
                );
            }
            setTimeout(() => {
                this.#queue.shift();
                codeOnly?.onDone();
                this.#processQueue();
            }, 500);
            return;
        }

        proc.downloadRetry++;

        if (codeOnly) {
            logger.info(
                `${hostLogPrefix} adapter "${name}" is needed for the web extension of ${task.id}, which runs on another host. Try to install it... ${proc.downloadRetry} attempt`,
            );
        } else if (task.rebuild) {
            logger.warn(
                `${hostLogPrefix} adapter "${name}" seems to be installed for a different version of Node.js. Trying to rebuild it... ${
                    instances.procs[task.id].rebuildCounter
                } attempt`,
            );
        } else {
            logger.warn(
                `${hostLogPrefix} startInstance cannot find adapter "${name}". Try to install it... ${proc.downloadRetry} attempt`,
            );
        }

        const mainFile = path.join(tools.getControllerDir(), `${tools.appName.toLowerCase()}.js`);
        const installArgs = [];
        const installOptions = { windowsHide: true };

        if (codeOnly || task.isUpdate) {
            installArgs.push(
                ...getCodeOnlyInstallArgs({
                    adapterName: task.id.split('.')[2],
                    version: task.version,
                    installedFrom: task.installedFrom,
                    isInstalled: codeOnly?.isInstalled ?? true,
                    // two tries with installed location, afterward we try the normal npm version install
                    useInstalledFrom: proc.downloadRetry < 3,
                }),
            );
        } else if (!task.rebuild && task.installedFrom && proc.downloadRetry < 3) {
            // two tries with installed location, afterward we try the normal npm version install
            installArgs.push(...getInstallArgsFromInstalledFrom(task.installedFrom, task.id.split('.')[2]));
        } else {
            installArgs.push(commandScope);
            if (!task.rebuild) {
                installArgs.push(name);
            } else if (task.rebuildArgs) {
                installArgs.push(`${task.rebuildArgs.module}@${task.rebuildArgs.version}`);
                if (task.rebuildArgs.path) {
                    installArgs.push('--path');
                    installArgs.push(task.rebuildArgs.path);
                }
            }
        }

        // the code of a web extension is installed from installedFrom only if another host can reach it
        const usesInstalledFrom =
            codeOnly || task.isUpdate ? installArgs[0] === 'url' : proc.downloadRetry < 3 && !!task.installedFrom;
        logger.info(
            `${hostLogPrefix} ${tools.appName.toLowerCase()} ${installArgs.join(' ')}${
                task.rebuild ? '' : ` using ${usesInstalledFrom ? 'installedFrom' : 'installedVersion'}`
            }`,
        );

        installArgs.unshift(...getDefaultNodeArgs(mainFile), mainFile);

        /**
         * Start the instance of a finished task or tell the user why it is not started
         *
         * @param task The task which has been processed
         */
        const finishTask = (task: InstallQueueEntry): void => {
            if (task.codeOnly) {
                // nothing to start here, whoever needs the code checks the result
                task.codeOnly.onDone();
                return;
            }

            if (!instances.procs[task.id]) {
                return;
            }

            instances.procs[task.id].needsRebuild = false;

            if (task.disabled) {
                logger.debug(
                    `${hostLogPrefix} ${tools.appName} ${commandScope} successful but the instance is disabled`,
                );
                return;
            }

            if (!instances.procs[task.id].config.common.enabled) {
                logger.info(
                    `${hostLogPrefix} startInstance ${task.id}: instance is disabled but should be started, re-enabling it`,
                );
                this.#options.states
                    .setState(`${task.id}.alive`, {
                        val: true,
                        ack: false,
                        from: hostObjectPrefix,
                    })
                    .catch(e => logger.error(`${hostLogPrefix} Cannot set ${task.id}.alive: ${e.message}`));
            } else if (task.rebuild) {
                // on rebuild, we send a restart signal via object change to also reach compact group processes.
                // With from and ts of this host, so that the audit log does not take it for the last writer's.
                this.#options.objects
                    .extendObject(task.id, { from: hostObjectPrefix, ts: Date.now() })
                    .catch(e => logger.error(`${hostLogPrefix} Cannot rebuild ${task.id}: ${e.message}`));
            } else {
                instances
                    .startInstance(task.id, task.wakeUp)
                    .catch(e => logger.error(`${hostLogPrefix} Cannot start instance ${task.id}: ${e.message}`));
            }
        };

        try {
            task.inProgress = true;
            const child = spawn(process.execPath, installArgs, installOptions);
            if (child.stdout) {
                child.stdout.on('data', data => {
                    data = data.toString().replace(/\n/g, '');
                    logger.info(`${hostLogPrefix} ${tools.appName} npm-${commandScope}: ${data}`);
                });
            }
            if (child.stderr) {
                child.stderr.on('data', data => {
                    data = data.toString().replace(/\n/g, '');
                    logger.error(`${hostLogPrefix} ${tools.appName} npm-${commandScope}: ${data}`);
                });
            }

            child.on('exit', exitCode => {
                logger.info(`${hostLogPrefix} ${tools.appName} npm-${commandScope}: exit ${exitCode}`);
                if (exitCode === EXIT_CODES.CANNOT_INSTALL_NPM_PACKET) {
                    task.inProgress = false;
                    // Move task to the end of the queue to try again (up to 3 times)
                    this.#queue.shift();
                    this.#queue.push(task);
                } else if (task.rebuild) {
                    // This was a rebuild - find all tasks that required a rebuild and "finish" them (including the current one)
                    // Since we rebuild globally now, they should all be done too.
                    const rebuildTasks = this.#queue.filter(t => t.rebuild);
                    // Remove all rebuild tasks from the queue
                    this.#queue = this.#queue.filter(t => !t.rebuild);
                    rebuildTasks.forEach(t => finishTask(t));
                } else {
                    this.#queue.shift();
                    finishTask(task);
                }

                setTimeout(() => this.#processQueue(), 1_000);
            });
            child.on('error', err => {
                logger.error(
                    `${hostLogPrefix} Cannot execute "${tools.getControllerDir()}/${tools.appName.toLowerCase()}.js ${commandScope} ${name}: ${
                        err.message
                    }`,
                );
                setTimeout(() => {
                    this.#queue.shift();
                    codeOnly?.onDone();
                    this.#processQueue();
                }, 1_000);
            });
        } catch (err) {
            logger.error(
                `${hostLogPrefix} Cannot execute "${tools.getControllerDir()}/${tools.appName.toLowerCase()}.js ${commandScope} ${name}: ${err}`,
            );
            setTimeout(() => {
                this.#queue.shift();
                codeOnly?.onDone();
                this.#processQueue();
            }, 1_000);
        }
    }
}
