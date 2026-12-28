/*
 * The content of the adapter repositories, kept as files.
 *
 * `system.repositories` names the repositories and when they were read. The content of a repository,
 * the catalogue of all adapters - 17 MB with the beta repository - is a gzipped JSON file of the meta
 * object `system.repositories.files`, named in `file` of its entry. Up to js-controller 7 it was `json`
 * of the entry itself, so the objects database held it parsed in memory, every client subscribed to
 * all objects (admin) held another copy, and every update sent it to each of them and wrote it into
 * the database again - for a cache that can be downloaded again at any time.
 *
 * The entry keeps what is read often, so that nobody needs the content for it: `_repoInfo` as
 * `repoInfo`, the number of adapters and the blocked versions. `json` stays `null`: a reader of the
 * old format takes the repository for not read yet and asks the host, which answers from the file.
 */
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import { SYSTEM_REPOSITORY_FILES_ID } from '@/lib/common/constants.js';
import { ERRORS, isObject } from '@/lib/common/tools.js';

const gzip = promisify(zlib.gzip);
const gunzip = promisify(zlib.gunzip);

/** What this module needs of the objects database client */
export interface RepositoryFilesClient {
    /** Whether the object exists */
    objectExists(id: string): Promise<boolean | void>;
    /** Write an object */
    setObject(id: string, obj: ioBroker.SettableObject): Promise<unknown>;
    /** Write a file of a meta object */
    writeFileAsync(id: string, name: string, data: Buffer | string): Promise<unknown>;
    /** Read a file of a meta object */
    readFile(id: string, name: string): ioBroker.ReadFilePromise;
    /** Delete a file of a meta object */
    unlinkAsync(id: string, name: string): Promise<unknown>;
    /** List the files of a meta object */
    readDirAsync(id: string, name: string): ioBroker.ReadDirPromise;
}

/** An entry of `native.repositories` of `system.repositories`, a plain link in very old installations */
type RepositoryEntry = ioBroker.RepositoryInformation | string | null | undefined;

/**
 * The name of the file with the content of a repository
 *
 * @param repoName the name of the repository in `system.repositories`, e.g. `beta`
 */
export function repositoryFileName(repoName: string): string {
    return `${encodeURIComponent(repoName)}.json.gz`;
}

/**
 * What the entry of a repository keeps of its content: everything read too often to read the content for it
 *
 * @param json the content of the repository
 */
export function describeRepository(
    json: ioBroker.RepositoryJson,
): Required<Pick<ioBroker.RepositoryInformation, 'adapterCount' | 'blockedVersions'>> &
    Pick<ioBroker.RepositoryInformation, 'repoInfo'> {
    let adapterCount = 0;
    const blockedVersions: Record<string, string[]> = {};

    for (const [name, entry] of Object.entries(json)) {
        if (name === '_repoInfo' || !entry || typeof entry !== 'object') {
            continue;
        }
        adapterCount++;
        const blocked = (entry as ioBroker.RepositoryJsonAdapterContent).blockedVersions;
        if (Array.isArray(blocked) && blocked.length) {
            blockedVersions[name] = blocked;
        }
    }

    return {
        repoInfo: json._repoInfo ? { ...json._repoInfo } : undefined,
        adapterCount,
        blockedVersions,
    };
}

/**
 * Make sure the meta object which holds the files exists
 *
 * @param objects the objects database client
 */
async function ensureFilesObject(objects: RepositoryFilesClient): Promise<void> {
    if (await objects.objectExists(SYSTEM_REPOSITORY_FILES_ID)) {
        return;
    }
    await objects.setObject(SYSTEM_REPOSITORY_FILES_ID, {
        type: 'meta',
        common: {
            name: 'Content of the adapter repositories, see system.repositories',
            // not `meta.user`: the backup leaves it out, it is downloaded again anyway
            type: 'meta.folder',
        },
        native: {},
    });
}

/**
 * Write the content of a repository into its file and describe it in its entry
 *
 * The entry gets `file`, `repoInfo`, `adapterCount` and `blockedVersions`, and `json` becomes `null`.
 * The entry is changed in place, writing `system.repositories` is up to the caller.
 *
 * @param objects the objects database client
 * @param repoName the name of the repository in `system.repositories`
 * @param entry its entry in `native.repositories`
 * @param json the content
 */
export async function writeRepositoryContent(
    objects: RepositoryFilesClient,
    repoName: string,
    entry: ioBroker.RepositoryInformation,
    json: ioBroker.RepositoryJson,
): Promise<void> {
    await ensureFilesObject(objects);
    const file = repositoryFileName(repoName);
    // gzipped: a binary file is not kept as a string in the memory of the objects server, and it is a third of the size
    await objects.writeFileAsync(SYSTEM_REPOSITORY_FILES_ID, file, await gzip(JSON.stringify(json)));
    if (entry.file && entry.file !== file) {
        // the repository was renamed, e.g. in admin, which does not know the files
        await unlinkFile(objects, entry.file);
    }

    Object.assign(entry, describeRepository(json), { file, json: null });
}

/**
 * Make sure that the stored content is the one of a repository
 *
 * A download that was not valid JSON was stored as text by earlier versions.
 *
 * @param content the stored content
 */
function checkContent(content: unknown): ioBroker.RepositoryJson {
    if (!isObject(content)) {
        throw new Error('the stored content is damaged');
    }
    return content as ioBroker.RepositoryJson;
}

/**
 * Read the content of a repository
 *
 * It throws if the content is damaged, and has to be downloaded again then.
 *
 * An entry that still has its content in `json`, as js-controller 7 wrote it, is answered with that.
 *
 * @param objects the objects database client
 * @param entry its entry in `native.repositories`
 * @returns the content, or null if the repository was not read yet or its file is missing
 */
export async function readRepositoryContent(
    objects: RepositoryFilesClient,
    entry: RepositoryEntry,
): Promise<ioBroker.RepositoryJson | null> {
    if (!entry || typeof entry === 'string') {
        return null;
    }
    if (entry.json) {
        return checkContent(entry.json);
    }
    if (!entry.file) {
        return null;
    }

    let file: string | Buffer | null;
    try {
        ({ file } = await objects.readFile(SYSTEM_REPOSITORY_FILES_ID, entry.file));
    } catch (e) {
        if (e.message === ERRORS.ERROR_NOT_FOUND) {
            return null;
        }
        throw e;
    }
    if (!file) {
        return null;
    }

    const buffer = typeof file === 'string' ? Buffer.from(file, 'binary') : file;
    return checkContent(JSON.parse((await gunzip(buffer)).toString('utf8')));
}

/**
 * Merge the content of the given repositories, a later one replacing an entry of an earlier one, as the host does it
 *
 * @param objects the objects database client
 * @param systemRepos the object `system.repositories`
 * @param repoNames the repositories to merge, in their order
 * @returns the merged content; a repository that was not read yet adds nothing
 */
export async function readRepositoriesContent(
    objects: RepositoryFilesClient,
    systemRepos: ioBroker.RepositoryObject,
    repoNames: string[],
): Promise<ioBroker.RepositoryJson> {
    const merged = {} as ioBroker.RepositoryJson;
    for (const repoName of repoNames) {
        const content = await readRepositoryContent(objects, systemRepos.native.repositories[repoName]);
        if (content) {
            Object.assign(merged, content);
        }
    }
    return merged;
}

/**
 * Delete a file of the repositories, if it exists
 *
 * @param objects the objects database client
 * @param file the name of the file
 */
async function unlinkFile(objects: RepositoryFilesClient, file: string): Promise<void> {
    try {
        await objects.unlinkAsync(SYSTEM_REPOSITORY_FILES_ID, file);
    } catch (e) {
        if (e.message !== ERRORS.ERROR_NOT_FOUND) {
            throw e;
        }
    }
}

/**
 * Delete the content of a repository, so it is downloaded again when it is needed
 *
 * The entry is changed in place, writing `system.repositories` is up to the caller.
 *
 * @param objects the objects database client
 * @param entry its entry in `native.repositories`
 * @returns whether the entry changed
 */
export async function removeRepositoryContent(
    objects: RepositoryFilesClient,
    entry: RepositoryEntry,
): Promise<boolean> {
    if (!entry || typeof entry === 'string') {
        return false;
    }
    if (!entry.json && !entry.file && !entry.hash && !entry.time && !entry.repoInfo) {
        return false;
    }

    if (entry.file) {
        await unlinkFile(objects, entry.file);
    }

    entry.json = null;
    entry.hash = '';
    delete entry.time;
    delete entry.file;
    delete entry.repoInfo;
    delete entry.adapterCount;
    delete entry.blockedVersions;
    return true;
}

/**
 * Delete the content of every repository that is neither active nor requested
 *
 * Nothing reads the catalogue of a repository that is not active (#3427).
 *
 * @param objects the objects database client
 * @param systemRepos the object `system.repositories`, changed in place
 * @param active `common.activeRepo` of `system.config`; without it nothing is deleted
 * @param requested repositories to keep in addition, e.g. the ones a command asked for
 * @returns whether the object changed
 */
export async function removeInactiveRepositoryContents(
    objects: RepositoryFilesClient,
    systemRepos: ioBroker.RepositoryObject,
    active: string | string[] | undefined,
    requested: string[] = [],
): Promise<boolean> {
    if (active === undefined) {
        return false;
    }

    const retained = new Set([...(Array.isArray(active) ? active : [active]), ...requested]);
    let changed = false;
    for (const [repoName, entry] of Object.entries(systemRepos.native.repositories)) {
        if (!retained.has(repoName) && (await removeRepositoryContent(objects, entry))) {
            changed = true;
        }
    }
    await removeOrphanedRepositoryFiles(objects, systemRepos);
    return changed;
}

/**
 * Delete the files that no entry names any more, e.g. of a repository that was deleted in admin, which does not know
 * the files
 *
 * @param objects the objects database client
 * @param systemRepos the object `system.repositories`
 */
async function removeOrphanedRepositoryFiles(
    objects: RepositoryFilesClient,
    systemRepos: ioBroker.RepositoryObject,
): Promise<void> {
    let files: ioBroker.ReadDirResult[];
    try {
        files = await objects.readDirAsync(SYSTEM_REPOSITORY_FILES_ID, '');
    } catch {
        // no repository was read into a file yet
        return;
    }

    const named = new Set(
        Object.values(systemRepos.native.repositories).map(entry =>
            entry && typeof entry === 'object' ? entry.file : undefined,
        ),
    );
    for (const { file, isDir } of files) {
        if (!isDir && !named.has(file)) {
            await unlinkFile(objects, file);
        }
    }
}

/**
 * Move the content that js-controller 7 kept in `json` of the entries into the files
 *
 * Needs no download, except for a damaged content, which is dropped. The object is changed in place, writing it is
 * up to the caller.
 *
 * @param objects the objects database client
 * @param systemRepos the object `system.repositories`
 * @returns whether the object changed
 */
export async function migrateRepositoryContents(
    objects: RepositoryFilesClient,
    systemRepos: ioBroker.RepositoryObject,
): Promise<boolean> {
    let changed = false;
    for (const [repoName, entry] of Object.entries(systemRepos.native?.repositories || {})) {
        if (entry && typeof entry === 'object' && entry.json) {
            if (isObject(entry.json)) {
                await writeRepositoryContent(objects, repoName, entry, entry.json);
            } else {
                await removeRepositoryContent(objects, entry);
            }
            changed = true;
        }
    }
    // the repositories of very old installations, nothing reads them any more
    for (const entry of Object.values(systemRepos.native?.oldRepositories || {})) {
        if (entry && typeof entry === 'object' && entry.json) {
            entry.json = null;
            changed = true;
        }
    }
    return changed;
}
