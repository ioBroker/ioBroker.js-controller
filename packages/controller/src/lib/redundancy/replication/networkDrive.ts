import path from 'node:path';
import fs from 'node:fs/promises';

/** File systems of other computers. The ones of `fuse` without a name are mostly such ones too, e.g. WebDAV */
const NETWORK_TYPES =
    /^(nfs4?|cifs|smb3|smbfs|ceph|afs|9p|fuse|fuse\.(sshfs|rclone|glusterfs|s3fs|curlftpfs|davfs2?))$/;
/** Links that lead to links */
const MAX_LINKS = 10;

/** A file system and where it is */
interface Mount {
    /** Its directory */
    dir: string;
    /** Its type, e.g. `ext4` */
    type: string;
}

/**
 * Get all file systems of this host
 *
 * @param text content of `/proc/self/mountinfo`
 */
export function parseMounts(text: string): Mount[] {
    return text.split('\n').flatMap(line => {
        const [mount, filesystem] = line.split(' - ');
        const dir = mount.split(' ')[4];
        const type = filesystem?.split(' ')[0];
        // spaces are written as octal numbers
        const unescaped = dir?.replace(/\\([0-7]{3})/g, (_, code) => String.fromCharCode(parseInt(code, 8)));
        return unescaped && type ? [{ dir: unescaped, type }] : [];
    });
}

/**
 * Find out whether a directory is on another computer. Nothing on the network drive itself is read: if that computer is
 * off, it could block this process for minutes
 *
 * @param dir the directory, it may not exist
 * @param mountsFile where the file systems are listed, only for tests
 * @returns the type of the file system, or null if the directory is on this host
 */
export async function findNetworkDrive(dir: string, mountsFile = '/proc/self/mountinfo'): Promise<string | null> {
    // other systems than Linux do not have this file
    const mounts = parseMounts(await fs.readFile(mountsFile, 'utf8').catch(() => ''));
    const find = (location: string): string | null => {
        // the last one hides the ones before
        const mount = mounts
            .filter(item => location === item.dir || location.startsWith(item.dir.replace(/\/*$/, '/')))
            .reduce<Mount | null>((best, item) => (item.dir.length >= (best?.dir.length ?? 0) ? item : best), null);
        return mount && NETWORK_TYPES.test(mount.type) ? mount.type : null;
    };

    // every part of the path can be a link to a network drive
    let open = path.resolve(dir).split(path.sep).filter(Boolean);
    let current = path.parse(path.resolve(dir)).root;
    let links = 0;
    while (open.length) {
        const next = path.join(current, open.shift()!);
        const type = find(next);
        if (type) {
            return type;
        }
        const target = await fs.readlink(next).catch(() => null);
        if (target === null) {
            current = next;
        } else if (++links > MAX_LINKS) {
            return null;
        } else {
            const resolved = path.resolve(current, target);
            open = [...resolved.split(path.sep).filter(Boolean), ...open];
            current = path.parse(resolved).root;
        }
    }
    return null;
}
