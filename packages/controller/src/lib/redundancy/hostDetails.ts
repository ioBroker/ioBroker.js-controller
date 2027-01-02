import os from 'node:os';
import fs from 'node:fs/promises';
import type { HostDetails, SystemRestartDetails } from './progress.js';

/**
 * Get what the user can see about this host
 *
 * @param version version of js-controller
 * @param dataDir the data directory
 * @param restart what is known about the restart of the system, null if ioBroker cannot restart it
 */
export async function getHostDetails(
    version: string,
    dataDir: string,
    restart: SystemRestartDetails | null = null,
): Promise<HostDetails> {
    const disk = await fs.statfs(dataDir).catch(() => null);
    return {
        version,
        node: process.version,
        system: `${process.platform} ${process.arch}`,
        uptime: Math.round(os.uptime()),
        load: Math.round((os.loadavg()[0] / os.availableParallelism()) * 100) / 100,
        memory: { free: await getAvailableMemory(), total: os.totalmem() },
        disk: disk && { free: disk.bavail * disk.bsize, total: disk.blocks * disk.bsize },
        ...(restart && { restart }),
    };
}

/** Get the memory programs can use. Linux uses the rest for files, but gives it back */
async function getAvailableMemory(): Promise<number> {
    const text = await fs.readFile('/proc/meminfo', 'utf8').catch(() => '');
    const [, size] = /^MemAvailable:\s+(\d+) kB/m.exec(text) ?? [];
    return size ? Number(size) * 1024 : os.freemem();
}
