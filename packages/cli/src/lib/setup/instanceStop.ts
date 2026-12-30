import { setTimeout as wait } from 'node:timers/promises';
import { tools } from '@iobroker/js-controller-common';
import type { Client as StatesRedisClient } from '@iobroker/db-states-redis';

/** ms between two looks at the `alive` state of an instance */
const POLL_INTERVAL_MS = 200;
/** ms the controller has on top of the stop timeout of an instance, to notice that it is disabled and to kill it */
const STOP_MARGIN_MS = 5_000;

/**
 * Get how long an instance may take to stop: the controller kills it after the timeout from its `common`
 *
 * @param common common part of the instance object
 */
function getStopTimeout(common: ioBroker.InstanceCommon): number {
    const supportStopInstance: boolean | number | undefined = common.supportStopInstance;
    const stopInstance = common.supportedMessages?.stopInstance;
    return (
        Math.max(
            common.stopTimeout || 0,
            typeof supportStopInstance === 'number' ? supportStopInstance : 0,
            typeof stopInstance === 'number' ? stopInstance : 0,
        ) + STOP_MARGIN_MS
    );
}

/**
 * Wait until the processes of disabled instances of this host have ended
 *
 * Disabling an instance only asks the controller to stop it, the process may need many seconds for that.
 *
 * @param states the states database client
 * @param instances the disabled instances
 * @returns ids of the instances which still run after their stop timeout
 */
export async function waitForInstancesToStop(
    states: Pick<StatesRedisClient, 'getState'>,
    instances: ioBroker.InstanceObject[],
): Promise<string[]> {
    if (!instances.length) {
        return [];
    }

    // without a running controller, there is nobody who stops an instance or updates its state
    const hostAlive = await states.getState(`system.host.${tools.getHostName()}.alive`);
    if (!hostAlive?.val) {
        return [];
    }

    const start = Date.now();
    const stillRunning: string[] = [];

    for (const { _id: id, common } of instances) {
        const deadline = start + getStopTimeout(common);

        while (true) {
            const alive = await states.getState(`${id}.alive`);
            // an instance sets it to `false` itself shortly before its process ends, the controller does it after that
            if (!alive || (!alive.val && alive.from !== id)) {
                break;
            }
            if (Date.now() >= deadline) {
                stillRunning.push(id);
                break;
            }
            await wait(POLL_INTERVAL_MS);
        }
    }

    return stillRunning;
}
