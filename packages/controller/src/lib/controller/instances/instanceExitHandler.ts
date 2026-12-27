import { EXIT_CODES } from '@iobroker/js-controller-common';
import type cp from 'node:child_process';
import { cleanErrors, getErrorText } from '@/lib/controller/helpers.js';
import type { InstanceManager, InstanceManagerOptions } from '@/lib/controller/instances/instanceManager.js';
import type { Process } from '@/lib/controller/types.js';

/** Everything the exit handler needs to do its work */
export type InstanceExitHandlerOptions = Pick<
    InstanceManagerOptions,
    | 'states'
    | 'logger'
    | 'hostLogPrefix'
    | 'hostObjectPrefix'
    | 'notificationHandler'
    | 'statistics'
    | 'state'
    | 'requestRebuild'
> & {
    /** The instances of this host */
    instances: InstanceManager;
};

/** Everything the exit handler needs to know about the instance it belongs to */
export interface InstanceLaunchContext {
    /** The id of the instance, like `system.adapter.hm-rpc.0` */
    id: ioBroker.ObjectIDs.Instance;
    /** The instance object */
    instance: ioBroker.InstanceObject;
    /** The mode the instance has been started with */
    mode: string;
    /** If the instance has only been started to be woken up */
    wakeUp: boolean;
}

/** After this time without a crash, the crash counter of an instance is reset */
const CRASH_RESET_TIME = 1_000 * 600;
/** How often an instance may crash in a row before the controller stops restarting it */
export const MAX_CRASHES = 3;
/** How often the rebuild of an adapter is tried before it is given up */
const MAX_REBUILDS = 4;

/**
 * Count a crash of an instance; the counter is reset after `CRASH_RESET_TIME` without a crash
 *
 * @param options logger and log prefix
 * @param id The id of the instance, like `system.adapter.hm-rpc.0`
 * @param proc The process entry of the instance
 * @returns the number of crashes in a row
 */
export function countCrash(
    options: Pick<InstanceManagerOptions, 'logger' | 'hostLogPrefix'>,
    id: string,
    proc: Process,
): number {
    const { logger, hostLogPrefix } = options;

    proc.crashCount = proc.crashCount ?? 0;
    proc.crashCount++;
    logger.debug(`${hostLogPrefix} Crash count of ${id}: ${proc.crashCount}`);

    if (proc.crashResetTimer) {
        logger.debug(`${hostLogPrefix} Reset crash timer of ${id}, to be initialized anew`);
        clearTimeout(proc.crashResetTimer);
    }

    // after 10 minutes without a crash, we reset the counter
    logger.debug(`${hostLogPrefix} Initialize crash timer of ${id}`);
    proc.crashResetTimer = setTimeout(() => {
        logger.debug(`${hostLogPrefix} Cleared crash counter of ${id}, because 10 minutes no crash`);
        // check that process id still exists - could be moved to another host
        if (proc) {
            proc.crashCount = 0;
        }
    }, CRASH_RESET_TIME);

    return proc.crashCount;
}

/**
 * Run the exit handling of an instance once, whether its process ended or never came up
 *
 * `spawn()` reports a program it cannot run - a missing or non-executable Python interpreter, a working
 * directory that is gone - through the `error` event and not by throwing, and it emits no `exit` afterwards.
 * Two things follow from that, and both are handled here:
 *
 * - without an `error` listener Node rethrows, which ends the whole controller and every adapter on this host;
 * - without the exit path the instance would keep its `alive` state with no process behind it, and nothing
 *   would ever restart it.
 *
 * A process that is up can report an `error` too - a signal that could not be delivered, a message that could
 * not be sent - and that one is not an end: the adapter keeps running. Only a process which never came up is
 * treated as gone, which is what its missing pid says.
 *
 * `error` and `exit` can both arrive, so the handler runs once.
 *
 * @param options Everything the exit handling needs to do its work
 * @param id The id of the instance, like `system.adapter.hm-rpc.0`
 * @param child The process which was started for it
 * @param onExit What the caller does when the instance is gone
 */
export function handleProcessEnd(
    options: Pick<InstanceExitHandlerOptions, 'logger' | 'hostLogPrefix' | 'instances'>,
    id: ioBroker.ObjectIDs.Instance,
    child: cp.ChildProcess,
    onExit: (code: number, signal: string) => void,
): void {
    const { logger, hostLogPrefix, instances } = options;
    let handled = false;

    const handleOnce = (code: number, signal: string): void => {
        if (handled) {
            return;
        }
        handled = true;
        onExit(code, signal);
    };

    child.on('error', (e: Error) => {
        // A process that came up keeps running after an error of its own, so ending the instance here would
        // leave an adapter behind that this host no longer tracks: it would neither stop nor restart it, and
        // the next start would run a second copy. Its `exit` is still to come and does the ending.
        if (child.pid !== undefined) {
            logger.error(`${hostLogPrefix} instance ${id} reported an error: ${e.message}`);
            return;
        }

        logger.error(`${hostLogPrefix} instance ${id} could not be started: ${e.message}`);
        handleOnce(EXIT_CODES.UNKNOWN_ERROR, '');

        // nothing is running under this entry, and leaving it behind would refuse every later start
        const proc = instances.procs[id];
        if (proc?.process === child) {
            delete proc.process;
        }
    });

    child.on('exit', handleOnce);
}

/**
 * Create the handler which is called as soon as the process of an instance has exited
 *
 * It takes care of the log redirection, the restart of the instance, the crash loop detection
 * and the rebuild of native modules.
 *
 * @param options Everything the exit handler needs to do its work
 * @param ctx Information about the instance which has been started
 */
export function createInstanceExitHandler(
    options: InstanceExitHandlerOptions,
    ctx: InstanceLaunchContext,
): (code: number, signal: string) => void {
    const { id, instance, mode, wakeUp } = ctx;

    /**
     * Handle the exit of the instance process
     *
     * @param code The exit code of the process
     * @param signal The signal which has terminated the process
     */
    const handleExit = async (code: number, signal: string): Promise<void> => {
        const { logger, hostLogPrefix, hostObjectPrefix, instances, statistics, state } = options;
        const { procs, compactProcs, stopTimeouts } = instances;

        instances.setInstanceOfflineStates(id).catch(e => {
            // while the host stops, the databases may already be closing
            if (state.isStopping) {
                logger.debug(`${hostLogPrefix} Cannot set instance ${id} offline while stopping: ${e.message}`);
            } else {
                logger.error(`${hostLogPrefix} Cannot set instance ${id} offline: ${e.message}`);
            }
        });

        // if we have waiting kill timeouts from stopInstance clear them
        // and resolve the pending stop because the process ended now
        const stopTimeout = stopTimeouts[id];
        if (stopTimeout?.timeout) {
            clearTimeout(stopTimeout.timeout);
            stopTimeout.timeout = null;
            if (stopTimeout.resolve) {
                stopTimeout.resolve();
                stopTimeout.resolve = null;
            }
        }

        // on a full stop all instances end anyway, so there is nothing to clean
        if (!state.isStopping) {
            await instances.cleanAutoSubscribes(id);
        }

        const proc = procs[id];

        // @ts-expect-error `deleted` is only set by the object change handler, see there
        if (proc?.config?.common.logTransporter && !proc.config.deleted) {
            statistics.countOutput();
            console.log(`================================== > LOG REDIRECT ${id} => false [Process stopped]`);
            options.states
                .setState(`${id}.logging`, { val: false, ack: true, from: hostObjectPrefix })
                .catch(e => logger.error(`${hostLogPrefix} Cannot set ${id}.logging: ${e.message}`));
        }

        // show stored errors
        cleanErrors({
            procObj: proc,
            now: null,
            doOutput:
                code !== EXIT_CODES.START_IMMEDIATELY_AFTER_STOP && code !== EXIT_CODES.ADAPTER_REQUESTED_TERMINATION,
            logger,
            logPrefix: hostLogPrefix,
        });

        if (mode !== 'once') {
            if (signal) {
                logger.warn(`${hostLogPrefix} instance ${id} terminated due to ${signal}`);
            } else if (code === null) {
                logger.error(`${hostLogPrefix} instance ${id} terminated abnormally`);
            }

            if (proc?.stopping || state.isStopping || wakeUp) {
                logger.info(
                    `${hostLogPrefix} instance ${id} terminated with code ${code} (${getErrorText(code) || ''})`,
                );

                if (proc) {
                    if (proc.stopping !== undefined) {
                        delete proc.stopping;
                    }

                    if (proc.process) {
                        delete proc.process;
                    }
                }

                if (state.isStopping) {
                    logger.silly(`${hostLogPrefix} Check Stopping ${id}`);
                    for (const proc of Object.values(procs)) {
                        if (proc.process) {
                            logger.silly(`${hostLogPrefix} ${proc.config.common.name} still running`);
                            return;
                        }
                    }
                    for (const [i, compactProc] of Object.entries(compactProcs)) {
                        if (compactProc.process) {
                            logger.silly(`${hostLogPrefix} Compact group ${i} still running`);
                            return;
                        }
                    }
                    logger.info(`${hostLogPrefix} All instances are stopped.`);
                    instances.allInstancesStopped = true;
                }
                instances.storePids();
                return;
            }

            if (code === EXIT_CODES.ADAPTER_REQUESTED_TERMINATION && proc?.restartExpected) {
                logger.info(`${hostLogPrefix} instance ${id} terminated for restart.`);
            } else if (code === EXIT_CODES.ADAPTER_REQUESTED_TERMINATION) {
                logger.info(
                    `${hostLogPrefix} instance ${id} terminated by request of the instance itself and will not be restarted, before user restarts it.`,
                );
            } else if (code === EXIT_CODES.START_IMMEDIATELY_AFTER_STOP && proc?.config?.common.restartSchedule) {
                logger.info(
                    `${hostLogPrefix} instance ${id} scheduled normal terminated and will be restarted on schedule.`,
                );
            } else if (code === EXIT_CODES.ADAPTER_REQUESTED_REBUILD && proc) {
                logger.info(
                    `${hostLogPrefix} instance ${id} requested a rebuild of its dependencies and will be restarted after that is done.`,
                );
                proc.needsRebuild = true;
            } else {
                const text = `${hostLogPrefix} instance ${id} terminated with code ${code} (${
                    getErrorText(code) || ''
                })`;
                if (
                    !code ||
                    code === EXIT_CODES.ADAPTER_REQUESTED_TERMINATION ||
                    code === EXIT_CODES.NO_ERROR ||
                    code === EXIT_CODES.START_IMMEDIATELY_AFTER_STOP
                ) {
                    logger.info(text);
                } else {
                    logger.error(text);
                }
            }
        }

        if (proc?.process) {
            delete proc.process;
        }

        if (proc?.needsRebuild) {
            proc.rebuildCounter = proc.rebuildCounter ?? 0;
            proc.rebuildCounter++;
            if (proc.rebuildCounter < MAX_REBUILDS) {
                logger.info(
                    `${hostLogPrefix} Adapter ${id} needs rebuild ${
                        proc.rebuildArgs ? `of ${proc.rebuildArgs.module} ` : ''
                    }and will be restarted afterwards.`,
                );
                const msg: ioBroker.SendableMessage = {
                    command: 'rebuildAdapter',
                    message: { id: instance._id },
                    from: hostObjectPrefix,
                };

                // if rebuild args are given, send them
                if (proc.rebuildArgs) {
                    msg.message.rebuildArgs = proc.rebuildArgs;
                    delete proc.rebuildArgs;
                }

                options.requestRebuild(msg);
            } else {
                logger.info(
                    `${hostLogPrefix} Rebuild for adapter ${id} not successful in 3 tries. Adapter will not be restarted again. Please execute "npm install --production" in adapter directory manually.`,
                );
            }

            instances.storePids();
            return;
        }

        if (proc) {
            proc.rebuildCounter = 0;
        }

        if (
            code !== EXIT_CODES.ADAPTER_REQUESTED_TERMINATION &&
            !wakeUp &&
            state.connected &&
            !state.isStopping &&
            proc?.config?.common.enabled &&
            // Only an instance of mode `extension` runs inside the web adapter when it names a web instance.
            // A daemon that brings a web extension too (e.g. puppeteer, frigate) is a process of its own and is restarted
            (proc.config.common.mode !== 'extension' || !proc.config.native.webInstance) &&
            mode !== 'once'
        ) {
            if (code === EXIT_CODES.UNCAUGHT_EXCEPTION) {
                // if it's an uncaught exception, detect restart loop
                countCrash(options, id, proc);
            } else {
                // reset crash count and timer because non-crash exit
                logger.debug(`${hostLogPrefix} Reset crash count of ${id}, because non-crash exit`);
                proc.crashCount = 0;
                if (proc.crashResetTimer) {
                    logger.debug(`${hostLogPrefix} Cleared crash timer of ${id}, because non-crash exit`);
                    clearTimeout(proc.crashResetTimer);
                    delete proc.crashResetTimer;
                }
            }

            logger.info(`${hostLogPrefix} Restart adapter ${id} because enabled`);

            const restartTimerExisting = !!proc.restartTimer;
            if (proc.restartTimer) {
                clearTimeout(proc.restartTimer);
            }

            if (!proc.crashCount || proc.crashCount < MAX_CRASHES) {
                instances.scheduleStart(
                    id,
                    code === EXIT_CODES.START_IMMEDIATELY_AFTER_STOP
                        ? 1_000
                        : proc.config.common.restartSchedule || restartTimerExisting
                          ? 1_000
                          : 30_000,
                );
                // 156 is special code that adapter wants itself to be restarted immediately
            } else {
                // 3 crashes - do not restart anymore
                logger.warn(`${hostLogPrefix} Do not restart adapter ${id} because restart loop detected`);
                await options.notificationHandler.addMessage({
                    scope: 'system',
                    category: 'restartLoop',
                    message: 'Restart loop detected',
                    instance: id,
                });
                proc.crashCount = 0;
                if (proc.crashResetTimer) {
                    logger.debug(`${hostLogPrefix} Cleared crash timer of ${id}, because adapter stopped`);
                    clearTimeout(proc.crashResetTimer);
                    delete proc.crashResetTimer;
                }
            }
        } else if (code === EXIT_CODES.ADAPTER_REQUESTED_TERMINATION && proc && proc.restartExpected) {
            logger.info(`${hostLogPrefix} Adapter ${id} will be restarted automatically`);
        } else if (code === EXIT_CODES.ADAPTER_REQUESTED_TERMINATION) {
            logger.info(`${hostLogPrefix} Do not restart adapter ${id} because desired by instance`);
        } else if (mode !== 'once') {
            logger.info(`${hostLogPrefix} Do not restart adapter ${id} because disabled or deleted`);
        } else {
            logger.info(`${hostLogPrefix} instance ${id} terminated while should be started once`);
        }

        instances.storePids();
    };

    return (code: number, signal: string): void => {
        handleExit(code, signal).catch(e =>
            options.logger.error(`${options.hostLogPrefix} Cannot handle exit of instance ${id}: ${e.message}`),
        );
    };
}
