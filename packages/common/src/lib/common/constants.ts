/**
 * Constants needed for adapter.js and controller
 */

/** Using the const array just for type inference */
const SUPPORTED_FEATURES_INTERNAL = [
    'ALIAS', // Alias Feature supported, Since `js-controller` 2.0
    'ALIAS_SEPARATE_READ_WRITE_ID', // Alias support separated ids for read and write, Since `js-controller` 3.0
    'ADAPTER_GETPORT_BIND', // getPort method of adapter supports second parameter to bind to a special network interface, Since js-controller 2.0
    'ADAPTER_DEL_OBJECT_RECURSIVE', // delObject supports options.recursive flag to delete objects structures recursive, Since js-controller 2.2
    'ADAPTER_SET_OBJECT_SETS_DEFAULT_VALUE', // setObject(*) methods set the default (def) value via setState after the object is created. Since js-controller 2.0
    'ADAPTER_AUTO_DECRYPT_NATIVE', // all native attributes that are listed in an array `encryptedNative` in io-pack will be automatically decrypted and encrypted. Since js-controller 3.0
    'PLUGINS', // configurable plugins supported. Since `js-controller` 3.0
    'CONTROLLER_NPM_AUTO_REBUILD', // Automatic rebuild when node version mismatch is detected. Since `js-controller` 3.0
    'CONTROLLER_READWRITE_BASE_SETTINGS', // If base settings could be read and written. Since js-controller 3.0
    'CONTROLLER_MULTI_REPO', // Controller supports multiple repositories
    'CONTROLLER_LICENSE_MANAGER', // Controller can read licenses from iobroker.net. Since js-controller 4.0
    'CONTROLLER_OS_PACKAGE_UPGRADE', // Controller can upgrade OS packages
    'DEL_INSTANCE_CUSTOM', // instances/adapter can be deleted with --custom flag to remove corresponding custom of all objects. Since js-controller 4.0
    'CUSTOM_FULL_VIEW', // `getObjectView('system', 'custom-full', ...)` will return full objects and not only `common.custom` part. Since `js-controller` 5.0
    'ADAPTER_GET_OBJECTS_BY_ARRAY', // getForeignObjects supports an array of ids too. Since js-controller 5.0
    'CONTROLLER_UI_UPGRADE', // Controller can be updated via sendToHost('upgradeController', ...)
    'ADAPTER_WEBSERVER_UPGRADE', // Controller supports upgrading adapter and provides a webserver (triggered via sendToHost). Since `js-controller` 5.0
    'CONTROLLER_CMD_EXEC_FILES', // cmdExec host message supports sending files together with the command. Since `js-controller` 7.2
    'CONTROLLER_FEATURE_REQUEST', // js-controller supports feature support requests via host messages. Since `js-controller` 7.2
    'CONTROLLER_USED_RESOURCES', // js-controller maintains a registry of exclusive resources (serial/TCP/UDP ports, ...) used by instances. Since `js-controller` 8.0
    'CONTROLLER_GET_LOGS_LOG_LEVEL', // getLogs host message accepts an object with an optional `logLevel` to filter by severity. Since `js-controller` 8.0
    'CONTROLLER_SEARCH_LOGS', // Host command `searchLogs` searches the log files of the host and returns only the matching entries. Since `js-controller` 8.0
    'CONTROLLER_PYTHON_ADAPTERS', // Controller can start adapters with `common.platform: "Python"`. Since `js-controller` 8.0
    'CONTROLLER_REPOSITORY_COMPACT', // sendToHost('getRepositoryCompact') answers with the version and the icon per adapter instead of the whole repository. Since `js-controller` 8.0
    'CONTROLLER_CHECK_DOCKER', // sendToHost('checkDocker', { instance }) answers whether the instance can use Docker on that host, checked by its `@iobroker/plugin-docker`. Since `js-controller` 8.0
    'CONTROLLER_ADAPTER_FILES', // sendToHost('listAdapterDir'), sendToHost('readAdapterFile') and sendToHost('readAdapterFiles') hand out a directory of an adapter installed on the host, e.g. its `widgets`, which `adapter.fetchAdapterDir()` uses. Since `js-controller` 8.0
    'CONTROLLER_READ_DISK_DIR', // sendToHost('readDiskDir', { root, path, filter, dirsOnly, showHidden, access }) lists a directory on the disk of the host, only with the entries the user of ioBroker may read, and says which may be selected for `access` (read, write, execute). Since `js-controller` 8.0
    'CONTROLLER_DISK_FILES', // sendToHost('readDiskFile', { namespace, path, offset, length }) hands out files below the data directory of an instance in pieces, sendToHost('deleteDiskFile', { namespace, path }) deletes one, for `iobdisk://` URLs. Since `js-controller` 8.0
    'CONTROLLER_REPOSITORY_FILES', // The content of a repository is a gzipped file of `system.repositories.files`, named in `file` of its entry in `system.repositories`, whose `json` stays null. Since `js-controller` 8.0
    'CONTROLLER_STATE_USAGES', // sendToHost('getStateUsages', { instance, ids?, lang? }) starts the `common.stateUsagesCollector` of the instance on the host and answers where it uses states and objects, also if the instance does not run. Since `js-controller` 8.1
    'CONTROLLER_UPGRADE_FROM_FILE', // sendToHost('upgradeAdapterWithWebserver', { ..., url }) installs the adapter from a `.tgz` file on the host instead of a version of the repository, e.g. admin itself from a file uploaded to admin. Since `js-controller` 8.1
    'CONTROLLER_OS_UPGRADE', // sendToHost('upgradeOs', { full }) upgrades all OS packages with updates, or with `full: true` the whole system (`apt-get full-upgrade`); progress in `system.host.<host>.osUpgradeStatus`, a required restart of the system in `system.host.<host>.rebootRequired` and `rebootRequiredPackages`. Since `js-controller` 8.1
    'CONTROLLER_OS_REBOOT', // sendToHost('rebootSystem') restarts the system of the host (Linux, not Docker) if the user of ioBroker may run `reboot`. Since `js-controller` 8.1
    'CONTROLLER_DOCKER_UPDATE', // sendToHost('updateDockerImage', { backup }) updates the Docker container of the host to the newest image of its tag through iob-docker-agent, sendToHost('checkDockerImage') looks for one; the agent in `system.host.<host>.dockerAgent`, the progress in `dockerUpdateStatus`. Since `js-controller` 8.1
    'CONTROLLER_REDUNDANCY', // sendToHost('redundancySetupInfo') tells what the host has for a redundant pair (network cards, serial ports, what is missing), sendToHost('redundancyCheckAddresses', { addresses }) which addresses answer, and sendToHost('redundancySetup', { shared, partner, ... }) writes the settings and answers the commands for both hosts. sendToHost('redundancyRestart', { hosts: 'both' }) restarts the systems of a pair one after another, and sendToHost('redundancyUpgrade', { version, adminInstance }) updates js-controller there. Since `js-controller` 8.1
] as const;

export const SUPPORTED_FEATURES = [...SUPPORTED_FEATURES_INTERNAL];

export type SupportedFeature = (typeof SUPPORTED_FEATURES)[number];

// Compile-time guarantee that the runtime list stays in sync with the public `ioBroker.SupportedFeature` type (defined in @iobroker/types-dev)
type AssertExtends<T extends U, U> = T;
// eslint-disable-next-line @typescript-eslint/no-unused-vars
type _AssertFeaturesInSync = AssertExtends<SupportedFeature, ioBroker.SupportedFeature> &
    AssertExtends<ioBroker.SupportedFeature, SupportedFeature>;
