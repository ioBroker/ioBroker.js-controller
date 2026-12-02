import type { Client as ObjectsClient } from '@iobroker/db-objects-redis';
import {
    HIGHEST_UNICODE_SYMBOL,
    SYSTEM_ADAPTER_PREFIX,
    SYSTEM_CONFIG_ID,
    SYSTEM_REPOSITORIES_ID,
} from '@iobroker/js-controller-common-db/constants';
import semver from 'semver';

interface BlocklistManagerOptions {
    /** The objects client */
    objects: ObjectsClient;
}

interface AdapterVersionBlockedOptions {
    /** The version of the adapter instance */
    version: string;
    /** Name of the adapter */
    adapterName: string;
}

interface InternalAdapterVersionBlockedOptions extends AdapterVersionBlockedOptions {
    /** The system repository object */
    systemRepoObj: ioBroker.RepositoryObject;
    /** The system config object */
    systemConfigObj: ioBroker.SystemConfigObject;
}

/**
 * Checks adapters and their versions against the configured block list
 */
export class BlocklistManager {
    /** The objects client */
    private readonly objects: ObjectsClient;

    /**
     * @param options The objects client used to read the block list
     */
    constructor(options: BlocklistManagerOptions) {
        this.objects = options.objects;
    }

    /**
     * Iterates over all instances, disables blocklisted once if enabled
     *
     * @returns A list of disabled instances
     */
    async disableAllBlocklistedInstances(): Promise<ioBroker.InstanceObject[]> {
        /** List of instances which we have disabled */
        const disabledList: ioBroker.InstanceObject[] = [];

        const systemRepoObj = await this.objects.getObject(SYSTEM_REPOSITORIES_ID);
        const systemConfigObj = await this.objects.getObject(SYSTEM_CONFIG_ID);

        if (!systemConfigObj || !systemRepoObj) {
            return disabledList;
        }

        const instancesView = await this.objects.getObjectViewAsync('system', 'instance', {
            startkey: SYSTEM_ADAPTER_PREFIX,
            endkey: SYSTEM_ADAPTER_PREFIX + HIGHEST_UNICODE_SYMBOL,
        });

        for (const row of instancesView.rows) {
            const obj = row.value;

            if (!obj.common.enabled) {
                continue;
            }

            const isBlocked = this.internalIsAdapterVersionBlocked({
                systemConfigObj,
                systemRepoObj,
                adapterName: obj.common.name,
                version: obj.common.version,
            });

            if (!isBlocked) {
                continue;
            }

            obj.common.enabled = false;

            await this.objects.setObject(obj._id, obj);
            disabledList.push(row.value);
        }

        return disabledList;
    }

    /**
     * Check if version of a specific adapter is blocked
     *
     * @param options adapter version and name information
     * @returns A boolean indicating if the adapter version is blocked
     */
    async isAdapterVersionBlocked(options: AdapterVersionBlockedOptions): Promise<boolean> {
        const systemRepoObj = await this.objects.getObject(SYSTEM_REPOSITORIES_ID);
        const systemConfigObj = await this.objects.getObject(SYSTEM_CONFIG_ID);

        if (!systemConfigObj || !systemRepoObj) {
            return false;
        }

        return this.internalIsAdapterVersionBlocked({ ...options, systemRepoObj, systemConfigObj });
    }

    /**
     * Check if version of a specific adapter is blocked
     *
     * @param options information about adapter, version and cached objects
     * @returns A boolean indicating if the adapter version is blocked
     */
    private internalIsAdapterVersionBlocked(options: InternalAdapterVersionBlockedOptions): boolean {
        const { adapterName, version, systemRepoObj, systemConfigObj } = options;

        for (const activeRepoName of systemConfigObj.common.activeRepo) {
            if (!(activeRepoName in systemRepoObj.native.repositories)) {
                return false;
            }

            const repo = systemRepoObj.native.repositories[activeRepoName];
            // The entry keeps the blocked versions, so every start of an instance does not read the whole repository.
            // An object of js-controller 7 that was not migrated yet has them only in its content
            const legacyEntry = repo.json?.[adapterName];
            const blockedVersions =
                repo.blockedVersions?.[adapterName] ??
                (legacyEntry && 'blockedVersions' in legacyEntry ? legacyEntry.blockedVersions : undefined);

            if (!blockedVersions) {
                return false;
            }

            for (const blockedVersion of blockedVersions) {
                if (semver.satisfies(version, blockedVersion, { includePrerelease: true })) {
                    return true;
                }
            }
        }

        return false;
    }
}
