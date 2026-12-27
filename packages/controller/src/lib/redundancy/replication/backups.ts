import path from 'node:path';
import fs from 'fs-extra';

/** Number of backups to keep */
const MAX_BACKUPS = 3;

/**
 * Get a new directory for what is replaced by the data of the master, and remove the oldest ones
 *
 * @param dataDir the data directory
 * @param name what is replaced
 */
export async function createBackupDir(dataDir: string, name: string): Promise<string> {
    const dir = path.join(dataDir, 'backup-redundancy', name);
    await fs.ensureDir(dir);
    const existing = (await fs.readdir(dir)).sort();
    for (const old of existing.slice(0, Math.max(0, existing.length - MAX_BACKUPS + 1))) {
        await fs.remove(path.join(dir, old));
    }
    return path.join(dir, new Date().toISOString().replaceAll(':', '-'));
}
