import { isPythonAdapter } from '@/lib/pythonRuntime.js';

/**
 * Get what an instance does while its host is the slave of a redundant pair
 *
 * @param common `common` of the instance
 */
export function getRedundancyMode(common: ioBroker.InstanceCommon): ioBroker.RedundancyMode {
    const { mode = 'cold', supportedModes } = common.redundancy ?? {};
    if (mode === 'none') {
        return mode;
    }
    // Without preparation it would control the devices together with the instance on the master. And the role of the
    // host only gets to processes that run all the time and know what to do with it
    const isPrepared = supportedModes?.includes(mode) && common.mode === 'daemon' && !isPythonAdapter(common);
    return isPrepared ? mode : 'cold';
}

/**
 * Whether an instance can run on this host. In a redundant pair it may need something that only one host has
 *
 * @param common `common` of the instance
 * @param config the content of iobroker.json
 */
export function isAllowedOnThisHost(
    common: Partial<Pick<ioBroker.InstanceCommon, 'redundancy'>>,
    config: Pick<ioBroker.IoBrokerJson, 'redundancy'>,
): boolean {
    const { mode, host } = common.redundancy ?? {};
    return !config.redundancy?.enabled || mode !== 'none' || !host || host === config.redundancy.main.address;
}
