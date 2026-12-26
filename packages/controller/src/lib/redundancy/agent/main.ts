/**
 * Program of the redundancy agent. It runs as root next to the controller: `node build/cjs/lib/redundancy/agent/main.js`
 */
import fs from 'node:fs';
import { tools } from '@iobroker/js-controller-common';
import { getConfig } from '@/lib/controller/config.js';
import { getRedundancyConfig } from '@/lib/redundancy/config.js';
import { LinuxNetwork } from './network.js';
import { RedundancyAgent, type AgentLogger } from './redundancyAgent.js';

/** Write to the output, the service manager adds the time and stores it */
const logger: AgentLogger = {
    info: message => console.log(message),
    warn: message => console.warn(message),
    error: message => console.error(message),
};

async function main(): Promise<void> {
    if (process.platform !== 'linux') {
        throw new Error('The redundancy only works on Linux yet');
    }
    if (process.getuid?.() !== 0) {
        throw new Error('The redundancy agent must run as root to move the shared address');
    }
    const config = getRedundancyConfig(getConfig());
    if (!config) {
        logger.info('This host does not belong to a redundant pair');
        return;
    }

    const { uid, gid } = fs.statSync(tools.getConfigFileName());
    const { sharedAddress, prefixLength, router, main: addresses } = config;
    const agent = new RedundancyAgent({
        config,
        logger,
        owner: { uid, gid },
        network: new LinuxNetwork({ sharedAddress, prefixLength, router, ownAddress: addresses.address }),
    });
    await agent.start();

    for (const signal of ['SIGINT', 'SIGTERM'] as const) {
        process.once(signal, () => void agent.stop().finally(() => process.exit()));
    }
}

process.title = `${tools.appNameLowerCase}.redundancy-agent`;
main().catch(e => {
    logger.error(`Cannot start the redundancy agent: ${e.message}`);
    process.exit(1);
});
