import path from 'node:path';
import fs from 'fs-extra';
import type { InternalLogger } from '@iobroker/js-controller-common-db/tools';
import { tools } from '@iobroker/js-controller-common';
import { getConfig } from '@/lib/controller/config.js';
import { createSetupLogger } from '@/lib/controller/setupOnStart.js';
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

    const logPrefix = `host.${tools.getHostName()}`;
    const setupLogger = await createSetupLogger();
    const manager = new RedundancyManager({
        config,
        iobJson,
        logger: { silly: () => {}, debug: () => {}, ...pickLevels(setupLogger) },
        closeLogger: () => setupLogger.close?.(),
        logPrefix,
        version: fs.readJSONSync(path.join(tools.getControllerDir(), 'package.json')).version,
    });

    const stop = (): void => {
        setupLogger.info(`${logPrefix} terminated`);
        manager
            .close()
            .then(() => Promise.all([manager.databases?.objects.destroy(), manager.databases?.states.destroy()]))
            .catch(e => setupLogger.error(`${logPrefix} Cannot close the databases: ${e.message}`))
            .finally(() => process.exit());
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);

    setupLogger.info(`${logPrefix} This host belongs to a redundant pair, looking for the master`);
    await manager.start();
    await manager.waitForMaster();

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
