/** Arguments for the process of an instance */
export interface ProcessArguments {
    /** For the code of the adapter */
    args: string[];
    /** For Node.js */
    execArgv: string[];
}

/**
 * Get the arguments an instance is started with
 *
 * @param instance the instance
 */
export function getProcessArguments(instance: Pick<ioBroker.InstanceObject, '_id' | 'common'>): ProcessArguments {
    const { loglevel, memoryLimitMB, nodeProcessParams } = instance.common;
    const execArgv: string[] = [];

    // define memory limit for adapter
    if (memoryLimitMB && Math.round(memoryLimitMB)) {
        execArgv.push(`--max-old-space-size=${Math.round(memoryLimitMB)}`);
    }
    if (Array.isArray(nodeProcessParams)) {
        execArgv.push(...nodeProcessParams);
    }
    return {
        args: ['--instance', instance._id.split('.').pop() || '0', '--loglevel', loglevel || 'info'],
        execArgv,
    };
}
