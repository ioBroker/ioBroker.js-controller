import type { Client as ObjectsClient } from '@iobroker/db-objects-redis';
import type { NotificationHandler } from '@iobroker/js-controller-common';
import { tools } from '@iobroker/js-controller-common';
import { SYSTEM_ADAPTER_PREFIX } from '@iobroker/js-controller-common-db/constants';

/** Everything {@link cleanUpFormerPair} needs */
export interface FormerPairOptions {
    /** Settings of the pair this host does not belong to anymore */
    settings: NonNullable<ioBroker.IoBrokerJson['redundancy']>;
    /** The connected Objects DB */
    objects: Pick<ObjectsClient, 'getObjectViewAsync' | 'setObject'>;
    /** Shows the notifications */
    notificationHandler: Pick<NotificationHandler, 'clearNotifications'>;
    /** Name of this host */
    hostname: string;
    /** ID of this host, e.g. `system.host.raspi` */
    hostObjectPrefix: `system.host.${string}`;
    /** Logger */
    logger: Pick<ioBroker.Logger, 'info'>;
    /** Prefix of the log messages */
    logPrefix: string;
}

/**
 * Let the instances go on as before on a host that does not belong to a redundant pair anymore.
 *
 * The values an instance only has on this host, e.g. the path of its serial port, become its normal settings. Otherwise
 * it would use the ones of the other host, or the user could not change them anymore. The values of the other host stay,
 * a new pair with it can use them.
 *
 * @param options everything it needs
 */
export async function cleanUpFormerPair(options: FormerPairOptions): Promise<void> {
    const { settings, objects, notificationHandler, hostname, hostObjectPrefix, logger, logPrefix } = options;
    // there is nobody anymore who could take over
    await notificationHandler.clearNotifications('system', 'redundancy', hostObjectPrefix);

    const { address } = settings.main;
    const { rows } = await objects.getObjectViewAsync('system', 'instance', {
        startkey: SYSTEM_ADAPTER_PREFIX,
        endkey: `${SYSTEM_ADAPTER_PREFIX}\u9999`,
    });
    for (const { value: instance } of rows) {
        const redundancy = instance?.common?.host === hostname ? instance.common.redundancy : undefined;
        const { [address]: values, ...others } = redundancy?.hosts ?? {};
        if (!values) {
            continue;
        }
        const { hosts: _hosts, ...common } = redundancy!;
        await objects.setObject(instance._id, {
            ...instance,
            common: {
                ...instance.common,
                redundancy: { ...common, ...(Object.keys(others).length && { hosts: others }) },
            },
            native: tools.applyHostSettings(instance.native, values),
            from: hostObjectPrefix,
            ts: Date.now(),
        });
        logger.info(
            `${logPrefix} ${instance._id} keeps the settings it had on this host: ${Object.keys(values).join(', ')}`,
        );
    }
}
