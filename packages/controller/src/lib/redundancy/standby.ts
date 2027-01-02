import path from 'node:path';
import fs from 'fs-extra';
import type { InternalLogger } from '@iobroker/js-controller-common-db/tools';
import { tools } from '@iobroker/js-controller-common';
import { getConfig } from '@/lib/controller/config.js';
import { createSetupLogger, runAndLog } from '@/lib/controller/setupOnStart.js';
import { getRedundancyConfig } from './config.js';
import { RedundancyManager } from './redundancyManager.js';

/**
 * Wait until this host is the master of a redundant pair. Until then it only keeps its databases up to date
 *
 * @returns the redundant pair, or null at once if this host works alone
 * @throws {Error} if the settings of the pair are not valid
 */
export async function waitUntilMaster(): Promise<RedundancyManager | null> {
    const iobJson = getConfig();
    const config = getRedundancyConfig(iobJson);
    if (!config) {
        return null;
    }

    // the same name as on the master
    process.title = `${tools.appName}.js-controller`;
    const logPrefix = `host.${tools.getHostName()}`;
    const setupLogger = await createSetupLogger();
    const { version } = fs.readJSONSync(path.join(tools.getControllerDir(), 'package.json'));
    const manager = new RedundancyManager({
        config,
        iobJson,
        logger: { silly: () => {}, debug: () => {}, ...pickLevels(setupLogger) },
        closeLogger: () => setupLogger.close?.(),
        logPrefix,
        version,
    });

    let isStopping = false;
    const stop = (): void => {
        if (isStopping) {
            return;
        }
        isStopping = true;
        setupLogger.info(`${logPrefix} terminated`);
        manager
            .close()
            .then(() => manager.destroyServers())
            .catch(e => setupLogger.error(`${logPrefix} Cannot close the databases: ${e.message}`))
            .finally(() => process.exit());
    };
    // Not `once`: the lock of the databases ends the process at once if nobody else listens to the signal anymore, and
    // then this host needs a whole copy after every restart
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);

    setupLogger.info(`${logPrefix} This host belongs to a redundant pair, looking for the master`);
    await manager.start();
    await manager.waitForMaster();

    // The databases are the ones of the former master. If it had an older js-controller, the objects of this version are
    // missing, although this host was set up after its update
    const host = await manager.databases.objects.getObject(`system.host.${tools.getHostName()}`).catch(() => null);
    const formerVersion = (host?.common as ioBroker.HostCommon | undefined)?.installedVersion;
    if (formerVersion && formerVersion !== version) {
        const reason = `the former master had version ${formerVersion}, but this host has ${version}`;
        await runAndLog(setupLogger, { hostLogPrefix: logPrefix }, version, reason);
    }

    // from now on the controller does it
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
    return manager;
}

/**
 * Get the functions of a logger that every logger has
 *
 * @param logger the logger
 */
function pickLevels(
    logger: Pick<InternalLogger, 'info' | 'warn' | 'error'>,
): Pick<InternalLogger, 'info' | 'warn' | 'error'> {
    return {
        info: message => logger.info(message),
        warn: message => logger.warn(message),
        error: message => logger.error(message),
    };
}
