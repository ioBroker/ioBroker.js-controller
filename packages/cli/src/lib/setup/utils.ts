import semver from 'semver';

import { tools, EXIT_CODES } from '@iobroker/js-controller-common';
import type { Client as ObjectsClient } from '@iobroker/db-objects-redis';
import { SYSTEM_REPOSITORIES_ID } from '@iobroker/js-controller-common-db/constants';
import {
    migrateRepositoryContents,
    readRepositoryContent,
    writeRepositoryContent,
} from '@iobroker/js-controller-common-db/repositories';
import { IoBrokerError } from '@/lib/setup/customError.js';

interface GetRepositoryOptions {
    /** The objects DB client */
    objects: ObjectsClient;
    /** Name of the repository */
    repoName?: string;
}

/**
 * Get JSON of the given repository
 *
 * @param options Repository specific options
 */
export async function getRepository(options: GetRepositoryOptions): Promise<ioBroker.RepositoryJson> {
    const { objects, repoName } = options;

    let repoNameOrArray: string | string[] | undefined = repoName;
    if (!repoName || repoName === 'auto') {
        const systemConfig = await objects.getObject('system.config');
        repoNameOrArray = systemConfig!.common.activeRepo;
    }

    const repoArr = !Array.isArray(repoNameOrArray) ? [repoNameOrArray!] : repoNameOrArray;

    const systemRepos = (await objects.getObject(SYSTEM_REPOSITORIES_ID))!;

    const allSources: ioBroker.RepositoryJson = {} as ioBroker.RepositoryJson;
    // An object of js-controller 7, e.g. from a restored backup, has the content in the object itself
    let changed = await migrateRepositoryContents(objects, systemRepos);
    let anyFound = false;
    for (const repoName of repoArr) {
        const repo = systemRepos.native.repositories[repoName];
        if (repo) {
            if (typeof repo === 'string') {
                systemRepos.native.repositories[repoName] = {
                    link: repo,
                    json: null,
                };
                changed = true;
            }
            const entry = systemRepos.native.repositories[repoName];

            let content: ioBroker.RepositoryJson | null = null;
            try {
                content = await readRepositoryContent(objects, entry);
            } catch (e) {
                // e.g. a damaged file: it is downloaded again
                console.warn(`Cannot read the content of repository "${repoName}": ${e.message}`);
            }

            // If repo is not yet loaded
            if (!content) {
                console.log(`Update repository "${repoName}" under "${entry.link}"`);
                const data = await tools.getRepositoryFileAsync(entry.link, undefined, true);
                if (data.json) {
                    content = data.json;
                    await writeRepositoryContent(objects, repoName, entry, content);
                    entry.hash = data.hash;
                    entry.time = new Date().toISOString();
                    changed = true;
                }
            }

            if (content) {
                Object.assign(allSources, content);
                anyFound = true;
            }
        }
    }

    if (changed) {
        tools.setCliObjectAuthor(systemRepos);
        systemRepos.ts = Date.now();
        await objects.setObject(SYSTEM_REPOSITORIES_ID, systemRepos);
    }

    if (!anyFound) {
        let message: string;
        if (repoArr.length) {
            message = `ERROR: No repositories defined matching "${repoArr.join(
                ' | ',
            )}". Please use one of ${Object.keys(systemRepos.native.repositories)
                .map(repo => `"${repo}"`)
                .join(', ')}.`;
        } else {
            message = `ERROR: No repositories defined. Please define one repository as active: "iob repo set <${Object.keys(
                systemRepos.native.repositories,
            ).join(' | ')}>"`;
        }

        throw new IoBrokerError({ message, code: EXIT_CODES.INVALID_REPO });
    } else {
        return allSources;
    }
}

interface VersionOptions {
    /** The adapter name to check the version for */
    adapterName: string;
    /** The objects DB instance */
    objects: ObjectsClient;
}

interface IgnoreVersionOptions extends VersionOptions {
    /** The version which will be checked */
    version: string;
}

/**
 * Get info if a specific version should be ignored of this adapter
 *
 * @param options name and target version of the adapter
 */
export async function isVersionIgnored(options: IgnoreVersionOptions): Promise<boolean> {
    const { adapterName, version, objects } = options;
    const obj = await objects.getObject(`system.host.${tools.getHostName()}.adapter.${adapterName}`);

    if (obj?.common.ignoreVersion === undefined) {
        return false;
    }

    return semver.satisfies(version, obj?.common.ignoreVersion);
}

/**
 * Ignore a specific version of an adapter
 *
 * @param options name and target version of the adapter
 */
export async function ignoreVersion(options: IgnoreVersionOptions): Promise<void> {
    const { adapterName, version, objects } = options;
    const id = `system.host.${tools.getHostName()}.adapter.${adapterName}`;
    const obj = await objects.getObject(id);

    if (!obj) {
        throw new IoBrokerError({ code: EXIT_CODES.CANNOT_SET_OBJECT, message: `Object "${id}" does not exist` });
    }

    obj.common.ignoreVersion = version;

    await objects.setObject(id, obj);
}

/**
 * Recognize all updates of adapter again
 *
 * @param options name of the adapter
 */
export async function recognizeVersion(options: VersionOptions): Promise<void> {
    const { adapterName, objects } = options;
    const id = `system.host.${tools.getHostName()}.adapter.${adapterName}`;
    const obj = await objects.getObject(id);

    if (!obj) {
        throw new IoBrokerError({ code: EXIT_CODES.CANNOT_SET_OBJECT, message: `Object "${id}" does not exist` });
    }

    delete obj.common.ignoreVersion;

    await objects.setObject(id, obj);
}

/**
 * Check if user input is an integer
 *
 * @param input input string to check
 */
export function isIntegerLikeInput(input: string): boolean {
    return /^\d+$/.test(input);
}

/** URL of the official stable repository */
export const STABLE_REPO_URL = 'http://download.iobroker.net/sources-dist.json';

/** URL of the official beta repository */
export const BETA_REPO_URL = 'http://download.iobroker.net/sources-dist-latest.json';
