/**
 * Program of the redundancy agent. It runs next to the controller as the same user, but with rights for the network.
 * `iobroker redundancy service` prints the service that starts it
 */
import fs from 'node:fs';
import path from 'node:path';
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

/** The rights CAP_NET_ADMIN and CAP_NET_RAW in the bit mask of a process */
const NETWORK_RIGHTS = (1n << 12n) | (1n << 13n);

/** Whether the programs the agent starts, e.g. `ip`, may change the network */
function canChangeNetwork(): boolean {
    if (process.getuid?.() === 0) {
        return true;
    }
    // the rights this process passes on to the ones it starts, not its own ones
    const [, ambient = '0'] = /^CapAmb:\s*(\w+)/m.exec(fs.readFileSync('/proc/self/status', 'utf8')) ?? [];
    return (BigInt(`0x${ambient}`) & NETWORK_RIGHTS) === NETWORK_RIGHTS;
}

async function main(): Promise<void> {
    if (process.platform !== 'linux') {
        throw new Error('The redundancy only works on Linux yet');
    }
    if (!canChangeNetwork()) {
        throw new Error(
            'It has no rights to move the shared address. Install the service again that `iobroker redundancy service` prints',
        );
    }
    const config = getRedundancyConfig(getConfig());
    if (!config) {
        logger.info('This host does not belong to a redundant pair');
        return;
    }

    const packageFile = path.join(tools.getControllerDir(), 'package.json');
    const readVersion = (): string => JSON.parse(fs.readFileSync(packageFile, 'utf8')).version;
    const version = readVersion();
    const { uid, gid } = fs.statSync(tools.getConfigFileName());
    const { sharedAddress, prefixLength, router, main: addresses } = config;
    const agent: RedundancyAgent = new RedundancyAgent({
        config,
        logger,
        dataDir: path.dirname(tools.getConfigFileName()),
        restartIfUpdated: () => {
            const current = readVersion();
            if (current === version) {
                return false;
            }
            logger.info(`js-controller was updated from ${version} to ${current}, the agent starts again`);
            void agent.stop().finally(() => process.exit());
            return true;
        },
        // only root can give files away, and everybody else already has the right owner
        ...(process.getuid?.() === 0 && { owner: { uid, gid } }),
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
