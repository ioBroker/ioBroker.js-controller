import path from 'node:path';
import fs from 'fs-extra';

/** Number of backups to keep */
const MAX_BACKUPS = 3;
/** Number of backups with changes the master does not know */
const MAX_CONFLICTS = 10;

/**
 * Get a new directory for what is replaced by the data of the master, and remove the oldest ones
 *
 * @param dataDir the data directory
 * @param name what is replaced
 * @param isConflict whether it has changes the master does not know. Then it goes to a directory of its own, so later
 *   copies do not remove it
 */
export async function createBackupDir(dataDir: string, name: string, isConflict = false): Promise<string> {
    const dir = path.join(dataDir, 'backup-redundancy', ...(isConflict ? ['conflicts'] : []), name);
    await fs.ensureDir(dir);
    const existing = (await fs.readdir(dir)).sort();
    const max = isConflict ? MAX_CONFLICTS : MAX_BACKUPS;
    for (const old of existing.slice(0, Math.max(0, existing.length - max + 1))) {
        await fs.remove(path.join(dir, old));
    }
    return path.join(dir, new Date().toISOString().replaceAll(':', '-'));
}
