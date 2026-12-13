/**
 *      Setup
 *
 *      Copyright 2013-2026 bluefox <dogafox@gmail.com>
 *
 *      MIT License
 *
 */
import fs from 'fs-extra';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import deepClone from 'deep-clone';
import * as url from 'node:url';
import { createRequire } from 'node:module';
import { isDeepStrictEqual } from 'node:util';
import rl from 'readline-sync';

import type { CleanDatabaseHandler, IoPackage, ProcessExitCallback, RestartController } from '@/lib/_Types.js';
import type { ProcessCommandOptions } from '@/lib/cli/cliCommand.js';
import { CLICert } from '@/lib/cli/cliCert.js';
import { needsDefaultCertificate, type SystemCertificates } from '@/lib/setup/defaultCertificate.js';
import type { Client as StatesRedisClient } from '@iobroker/db-states-redis';
import type { Client as ObjectsRedisClient } from '@iobroker/db-objects-redis';

import {
    statesDbHasServer,
    isLocalStatesDbServer,
    isLocalObjectsDbServer,
    objectsDbHasServer,
    performObjectsInterview,
    performStatesInterview,
    EXIT_CODES,
    tools,
    controllerSetup,
} from '@iobroker/js-controller-common';
import { FORBIDDEN_CHARS, getHostObject } from '@iobroker/js-controller-common-db/tools';
import {
    SYSTEM_ADAPTER_PREFIX,
    SYSTEM_HOST_PREFIX,
    SYSTEM_REPOSITORIES_ID,
} from '@iobroker/js-controller-common-db/constants';
import { migrateRepositoryContents } from '@iobroker/js-controller-common-db/repositories';

import { resetDbConnect, dbConnectAsync } from '@/lib/setup/dbConnection.js';
import { BETA_REPO_URL, STABLE_REPO_URL } from '@/lib/setup/utils.js';
import { BackupRestore } from '@/lib/setup/setupBackup.js';
import * as pluginInfos from '@/lib/setup/pluginInfos.js';
import { Upload } from '@/lib/setup/setupUpload.js';

/** The adapters of which `setup first` creates an instance on a fresh installation, if they are installed */
export const INITIAL_INSTANCES: readonly string[] = ['admin', 'discovery', 'backitup'];

// eslint-disable-next-line unicorn/prefer-module
const thisDir = url.fileURLToPath(new URL('.', import.meta.url || `file://${__filename}`));
// eslint-disable-next-line unicorn/prefer-module
const require = createRequire(import.meta.url || `file://${__filename}`);

const COLOR_RED = '\x1b[31m';
const COLOR_YELLOW = '\x1b[33m';
const COLOR_RESET = '\x1b[0m';
const COLOR_GREEN = '\x1b[32m';
const CONTROLLER_DIR = tools.getControllerDir();

/** Options for the setup command */
export interface CLISetupOptions {
    /** Handler to clean the database */
    cleanDatabase: CleanDatabaseHandler;
    /** Callback to exit the process with an exit code */
    processExit: ProcessExitCallback;
    /** Parsed CLI parameters */
    params: Record<string, any>;
    /** Handler to restart the controller */
    restartController: RestartController;
}

/** Options for running the setup command */
export interface SetupCommandOptions {
    /** Callback called afterward */
    callback: (isCreated?: boolean) => void;
    /** Used for setup first run, does setup process even though config file already exists */
    ignoreIfExist: boolean;
    /** If redis should be setup */
    useRedis: boolean;
}

/**
 * CLI command that performs the initial ioBroker setup (databases, config and objects)
 */
export class Setup {
    /** Object IDs which are not allowed to exist but could be generated due to errors in the past */
    private readonly KNOWN_GARBAGE_OBJECT_IDS = ['null', 'undefined'];
    /** Default name for redis sentinels */
    private readonly DEFAULT_SENTINEL_NAME = 'mymaster';
    private readonly processExit: ProcessExitCallback;
    private states: StatesRedisClient | undefined;
    private objects: ObjectsRedisClient | undefined;
    private readonly params: Record<string, any>;
    private readonly cleanDatabase: CleanDatabaseHandler;
    private readonly restartController: RestartController;

    /**
     * @param options Handlers for cleaning the DB, exiting and restarting, plus the CLI parameters
     */
    constructor(options: CLISetupOptions) {
        this.processExit = options.processExit;
        this.params = options.params;
        this.cleanDatabase = options.cleanDatabase;
        this.restartController = options.restartController;

        this.dbSetup = this.dbSetup.bind(this);
    }

    /**
     * Print information about the plugins configured for the controller
     *
     * @param systemConfig The system.config object, used to read the active repository
     */
    async informAboutPlugins(systemConfig?: ioBroker.SystemConfigObject | null): Promise<void> {
        if (!this.states) {
            throw new Error('States not set up, call setupObjects first');
        }

        let ioPackage: IoPackage | undefined;
        let ioConfig: ioBroker.IoBrokerJson | undefined;

        const configFile = tools.getConfigFileName();
        try {
            ioPackage = JSON.parse(fs.readFileSync(path.join(CONTROLLER_DIR, 'io-package.json'), 'utf8'));
        } catch {
            console.error('Cannot read js-controller io-package.json. Ignore plugins defined there.');
        }
        try {
            ioConfig = JSON.parse(fs.readFileSync(configFile, 'utf8'));
        } catch {
            console.error('Can not read js-controller config file. Ignore plugins defined there.');
        }

        const plugins: Record<string, any> = {};
        if (ioPackage?.common?.plugins) {
            for (const [plugin, pluginData] of Object.entries(ioPackage.common.plugins)) {
                if (pluginData.enabled !== false) {
                    plugins[plugin] = pluginData;
                }
            }
        }

        if (ioConfig?.plugins) {
            for (const [plugin, pluginData] of Object.entries(ioConfig.plugins)) {
                if (!plugins[plugin] && pluginData.enabled !== false) {
                    plugins[plugin] = pluginData;
                }
            }
        }

        let systemLang = 'en';
        let systemDiag = 'extended';
        if (systemConfig?.common) {
            systemDiag = systemConfig.common.diag || 'extended';
            systemLang = systemConfig.common.language || 'en';
        }

        for (const plugin of Object.keys(plugins)) {
            // @ts-expect-error it is our testing style
            const pluginInfo = pluginInfos.PLUGIN_INFOS[plugin];
            if (!pluginInfo) {
                // We do not have relevant information to display
                continue;
            }
            if (systemDiag === 'none' && pluginInfos.isReportingPlugin(plugin)) {
                // Reporting plugins respect "diag" and do not send information if diag is disabled
                continue;
            }

            let enabledState;
            try {
                enabledState = await this.states.getStateAsync(
                    `system.host.${tools.getHostName()}.plugins.${plugin}.enabled`,
                );
            } catch {
                // ignore
            }
            if (enabledState && enabledState.val !== undefined) {
                // already configured, so do not output again
                continue;
            }

            const infoHeadLine = pluginInfo.headline[systemLang] || pluginInfo.headline.en;
            const infoText = pluginInfo.text[systemLang] || pluginInfo.text.en;

            console.error(COLOR_RED);
            console.error(infoHeadLine);
            console.error(COLOR_YELLOW);
            console.error(infoText);
            console.error();
            console.error(COLOR_RESET);
        }
    }

    /**
     * Called after io-package objects are created (hence object view functionalities are now available)
     *
     * @param systemConfig the system config object
     * @param callback callback function
     */
    async setupReady(
        systemConfig: ioBroker.SystemConfigObject | undefined | null,
        callback: () => void,
    ): Promise<void> {
        if (!callback) {
            console.log(`database setup done. You can add adapters and start ${tools.appName} now`);
            return this.processExit(EXIT_CODES.NO_ERROR);
        }

        if (!this.objects) {
            throw new Error('Objects not set up, call setupObjects first');
        }

        try {
            await this._ensureHostObject();
        } catch (e) {
            console.error(`Could not ensure host object exists: ${e.message}`);
        }

        try {
            await this._ensureAdaptersPerHostObject();
        } catch (e) {
            console.error(`Could not ensure that adapters object for this host exists: ${e.message}`);
        }

        if (process.platform === 'win32') {
            // TODO: remove this fix after controller v6
            await this._fixWindowsControllerJs();
        }

        try {
            await this.removeAdapterCoreRequirement();
        } catch (e) {
            console.error(`Could not remove "@iobroker/adapter-core" override: ${e.message}`);
        }

        await this._cleanupInstallation();

        try {
            await this._migrateRepositoryContents();
        } catch (e) {
            console.error(`Cannot move the content of the repositories into files: ${e.message}`);
        }

        // special methods which are only there on objects server
        // TODO this check will lead to objects being never in the following code
        if (!('syncFileDirectory' in this.objects) || !('dirExists' in this.objects)) {
            await this.informAboutPlugins(systemConfig);
            return void callback();
        }

        // check meta.user
        try {
            const objExists = await this.objects.objectExists('meta.user');
            if (objExists) {
                // check if dir is missing
                // @ts-expect-error due to check above type gets never, we should add the methods to the interface in db
                const dirExists = this.objects.dirExists('meta.user');
                if (!dirExists) {
                    // create meta.user, so users see them as upload target
                    await this.objects.mkdirAsync('meta.user');
                    console.log('Successfully created "meta.user" directory');
                }
            }
        } catch (e) {
            console.warn(`Could not create directory "meta.user": ${e.message}`);
        }

        try {
            // @ts-expect-error due to check above type gets never, we should add the methods to the interface in db
            const { numberSuccess, notifications } = this.objects.syncFileDirectory();
            numberSuccess &&
                console.log(
                    `${numberSuccess} file(s) successfully synchronized with ioBroker storage.
Please DO NOT copy files manually into ioBroker storage directories!`,
                );
            if (notifications.length) {
                console.log();
                console.log('The following notifications happened during sync: ');
                notifications.forEach((el: string) => console.log(`- ${el}`));
                console.log();
            }
            await this.informAboutPlugins(systemConfig);
            return void callback();
        } catch (e) {
            console.error(`Error on file directory sync: ${e.message}`);
            await this.informAboutPlugins(systemConfig);
            return void callback();
        }
    }

    /**
     * Create the initial set of objects and design documents in the database
     *
     * @param iopkg The io-package.json of the controller
     * @param ignoreExisting Whether to proceed even if the config already exists
     * @param callback Called once the database has been set up
     */
    async dbSetup(iopkg: IoPackage, ignoreExisting: boolean, callback: () => void): Promise<void> {
        if (!this.objects) {
            throw new Error('Objects not set up, call setupObjects first');
        }

        if (iopkg.objects && iopkg.objects.length > 0) {
            const obj = iopkg.objects.pop()!;

            let existingObj: ioBroker.Object | undefined | null;
            try {
                existingObj = await this.objects.getObject(obj._id);
            } catch {
                // ignore
            }
            if (!existingObj || existingObj._id.startsWith('_design/')) {
                tools.setCliObjectAuthor(obj);
                obj.ts = Date.now();
                await this.objects.setObjectAsync(obj._id, obj);
                console.log(`object "${obj._id}" ${!existingObj ? 'created' : 'updated'}`);
                setTimeout(this.dbSetup, 25, iopkg, ignoreExisting, callback);
            } else {
                if (!ignoreExisting) {
                    console.log(`object "${obj._id}" already exists`);
                }
                setTimeout(this.dbSetup, 25, iopkg, ignoreExisting, callback);
            }
        } else {
            await tools.createUuid(this.objects);
            let configObj: ioBroker.SystemConfigObject | null | undefined;
            // check if encrypt secret exists
            try {
                configObj = await this.objects.getObject('system.config');
            } catch {
                return this.setupReady(configObj, callback);
            }

            const configFixed = await this.fixConfig(configObj);

            if (configFixed) {
                await this.objects.setObject('system.config', configObj!);
            }

            return this.setupReady(configObj, callback);
        }
    }

    /**
     * Fix the config object if existing
     *
     * @param configObj the current system.config object
     */
    private async fixConfig(configObj: ioBroker.SystemConfigObject | null | undefined): Promise<boolean> {
        let configFixed = false;

        if (!configObj) {
            return configFixed;
        }

        if (configObj.type !== 'config') {
            configObj.type = 'config';
            tools.setCliObjectAuthor(configObj);
            configObj.ts = Date.now();
            configFixed = true;
        }

        if (!configObj.native?.secret) {
            const buf = crypto.randomBytes(24);
            configObj.native ||= {};
            configObj.native.secret = buf.toString('hex');
            tools.setCliObjectAuthor(configObj);
            configObj.ts = Date.now();
            await this.objects!.setObject('system.config', configObj);
        }

        if (!configObj.common.adapterAutoUpgrade && configObj.common.activeRepo.length) {
            const repoName = configObj.common.activeRepo[0];

            configObj.common.adapterAutoUpgrade = {
                defaultPolicy: 'none',
                repositories: {
                    [repoName]: true,
                },
            };
        }

        return configFixed;
    }

    /**
     * Creates objects and does object related cleanup
     *
     * @param callback callback function
     * @param checkCertificateOnly if only certificate check is desired
     */
    async setupObjects(callback: () => void, checkCertificateOnly?: boolean): Promise<void> {
        const { states: _states, objects: _objects } = await dbConnectAsync(false, this.params);
        this.objects = _objects;
        this.states = _states;
        const iopkg = fs.readJsonSync(path.join(CONTROLLER_DIR, 'io-package.json'));

        await this._maybeMigrateSets();

        if (checkCertificateOnly) {
            let certObj: ioBroker.Object | undefined;
            if (iopkg?.objects) {
                for (const obj of iopkg.objects) {
                    if (obj?._id === 'system.certificates') {
                        certObj = obj;
                        break;
                    }
                }
            }

            if (certObj) {
                let obj: ioBroker.Object | null | undefined = null;
                try {
                    obj = await this.objects.getObjectAsync('system.certificates');
                } catch {
                    // ignore
                }

                if (obj?.native?.certificates?.defaultPublic !== undefined) {
                    let cert = tools.getCertificateInfo(obj.native.certificates.defaultPublic);

                    if (cert) {
                        const dateCertStart = cert.validityNotBefore.getTime();
                        const dateCertEnd = cert.validityNotAfter.getTime();

                        // check if the certificate is invalid (too old, longer then 825 days or key length too short)
                        if (
                            dateCertEnd <= Date.now() ||
                            cert.keyLength < 2048 ||
                            dateCertEnd - dateCertStart > tools.MAX_CERT_VALIDITY
                        ) {
                            // generate new certificates
                            if (cert.certificateFilename) {
                                console.log(
                                    `Existing file certificate (${cert.certificateFilename}) is invalid (too old, validity longer then 345 days or keylength too short). Please check it!`,
                                );
                            } else {
                                console.log(
                                    'Existing earlier generated certificate is invalid (too old, validity longer then 365 days or keylength too short). Generating new Certificate!',
                                );
                                cert = null;
                            }
                        } else if (!cert.certificateFilename && tools.isMalformedDefaultCertificate(cert.certificate)) {
                            console.log(
                                'Existing earlier generated certificate cannot be read by browsers because of a character like "_" in the host name. Generating new Certificate!',
                            );
                            cert = null;
                        }
                    }
                    if (!cert) {
                        const newCert = tools.generateDefaultCertificates();

                        obj.native.certificates.defaultPrivate = newCert.defaultPrivate;
                        obj.native.certificates.defaultPublic = newCert.defaultPublic;

                        try {
                            await this.objects.setObjectAsync(obj._id, obj);
                            console.log(`object ${obj._id} updated`);
                        } catch {
                            //ignore
                        }
                        return this.dbSetup(iopkg, true, callback);
                    }
                }
                return this.dbSetup(iopkg, true, callback);
            }
            return this.dbSetup(iopkg, true, callback);
        }
        return this.dbSetup(iopkg, false, callback);
    }

    /**
     * Asks the user if he wants to migrate objects if it makes sense and performs migration according to input
     *
     * @param newConfig - updated config
     * @param oldConfig - previous config
     */
    async migrateObjects(newConfig: ioBroker.IoBrokerJson, oldConfig: ioBroker.IoBrokerJson): Promise<EXIT_CODES> {
        // allow migration if one of the db types changed or host changed of redis
        const oldStatesHasServer = await statesDbHasServer(oldConfig.states.type);
        const oldObjectsHasServer = await statesDbHasServer(oldConfig.objects.type);
        const newStatesHasServer = await statesDbHasServer(newConfig.states.type);
        const newObjectsHasServer = await statesDbHasServer(newConfig.objects.type);

        const oldStatesLocalServer = await isLocalStatesDbServer(oldConfig.states.type, oldConfig.states.host);
        const oldObjectsLocalServer = await isLocalObjectsDbServer(oldConfig.objects.type, oldConfig.objects.host);
        const newStatesLocalServer = await isLocalStatesDbServer(newConfig.states.type, newConfig.states.host);
        const newObjectsLocalServer = await isLocalObjectsDbServer(newConfig.objects.type, newConfig.objects.host);

        if (
            oldConfig &&
            (oldConfig.states.type !== newConfig.states.type ||
                oldConfig.objects.type !== newConfig.objects.type ||
                (!oldStatesHasServer && oldConfig.states.host !== newConfig.states.host) ||
                (!oldObjectsHasServer && oldConfig.objects.host !== newConfig.objects.host))
        ) {
            let fromMaster: boolean | null = oldStatesLocalServer || oldObjectsLocalServer;
            let toMaster: boolean | null = newStatesLocalServer || newObjectsLocalServer;

            if (!oldStatesHasServer && !oldObjectsHasServer) {
                fromMaster = null; // Master can not be detected, check new
            }
            if (!newStatesHasServer && !newObjectsHasServer) {
                toMaster = null; // new
            }

            let allowMigration;
            if (fromMaster) {
                if (!toMaster) {
                    const answer = rl.question(
                        `Please choose if this is a Master/single host (enter "m") or a Slave host (enter "S") you are about to edit. For Slave hosts the data migration will be skipped. [S/m]: `,
                        {
                            limit: /^[SsMm]?$/,
                            defaultInput: 'S',
                        },
                    );
                    allowMigration = !(answer === 'S' || answer === 's');
                } else {
                    const answer = rl.question(
                        `This host appears to be a Master or a Single host system. Is this correct? [Y/n]: `,
                        {
                            limit: /^[YyNnJj]?$/,
                            defaultInput: 'Y',
                        },
                    );
                    allowMigration = answer === 'Y' || answer === 'y' || answer === 'J' || answer === 'j';
                }
            } else {
                if (toMaster) {
                    const answer = rl.question(
                        `It appears that you want to convert this slave host into a Master or Single host system. Is this correct? [Y/n]: `,
                        {
                            limit: /^[YyNnJj]?$/,
                            defaultInput: 'Y',
                        },
                    );
                    allowMigration = answer === 'Y' || answer === 'y' || answer === 'J' || answer === 'j';
                } else {
                    const answer = rl.question(
                        `This host appears to be an ioBroker SLAVE system. Migration will be skipped. Is this correct? [Y/n]: `,
                        {
                            limit: /^[YyNnJj]?$/,
                            defaultInput: 'Y',
                        },
                    );
                    allowMigration = !(answer === 'Y' || answer === 'y' || answer === 'J' || answer === 'j');
                }
            }

            if (oldObjectsHasServer && !newObjectsHasServer) {
                console.log(COLOR_YELLOW);
                if (allowMigration) {
                    console.log('');
                    console.log('');
                    console.log('Important #2: If you already did the migration on an other host');
                    console.log('please *do not* migrate again! This can destroy your system!');
                    console.log('');
                    console.log('');
                    console.log('Important #3: The process will migrate all files that were officially');
                    console.log('uploaded into the ioBroker system. If you have manually copied files into');
                    console.log('iobroker-data/files/... into own directories then these files will NOT be');
                    console.log('migrated! Make sure all files are in adapter directories inside the files');
                    console.log('directory!');
                }
                console.log(COLOR_RESET);
            }

            // FileDB -> JSONL migration is handled in the DB classes. Skip migration if both DBs are changed from File -> JsonL
            if (
                (oldConfig.states.type === newConfig.states.type ||
                    (oldConfig.states.type === 'file' && newConfig.states.type === 'jsonl')) &&
                (oldConfig.objects.type === newConfig.objects.type ||
                    (oldConfig.objects.type === 'file' && newConfig.objects.type === 'jsonl'))
            ) {
                console.log('Explicit migration from file to jsonl is not necessary, skipping...');
                allowMigration = false;
            }

            let answer = 'N';
            if (allowMigration) {
                console.log();
                answer = rl.question(
                    `Do you want to migrate objects and states from "${oldConfig.objects.type}/${oldConfig.states.type}" to "${newConfig.objects.type}/${newConfig.states.type}" [y/N]: `,
                    {
                        limit: /^[YyNnJj]?$/,
                        defaultInput: 'N',
                    },
                );

                if (
                    newConfig.objects.type !== oldConfig.objects.type &&
                    (answer === 'Y' || answer === 'y' || answer === 'J' || answer === 'j')
                ) {
                    console.log(COLOR_YELLOW);
                    answer = rl.question(
                        `Migrating the objects database will overwrite all objects! Are you sure that this is not a slave host and you want to migrate the data? [y/N]: `,
                        {
                            limit: /^[YyNnJj]?$/,
                            defaultInput: 'N',
                        },
                    );
                    console.log(COLOR_RESET);
                }
            }

            if (answer === 'Y' || answer === 'y' || answer === 'J' || answer === 'j') {
                console.log(`Connecting to previous DB "${oldConfig.states.type}/${oldConfig.objects.type}"...`);

                const { objects: objectsOld, states: statesOld, isOffline } = await dbConnectAsync(false, this.params);

                if (!isOffline) {
                    console.error(COLOR_RED);
                    console.error('Cannot migrate DB while js-controller is still running!');
                    console.error(`Please stop ioBroker and try again. No settings have been changed.${COLOR_RESET}`);
                    return EXIT_CODES.CONTROLLER_RUNNING;
                }

                // TODO: rm this if processExit is gone from BackupRestore
                // eslint-disable-next-line no-async-promise-executor
                return new Promise(async resolve => {
                    const backupCreate = new BackupRestore({
                        states: statesOld,
                        objects: objectsOld,
                        cleanDatabase: this.cleanDatabase,
                        restartController: this.restartController,
                        processExit: resolve,
                    });

                    console.log('Creating backup ...');
                    console.log(`${COLOR_GREEN}This can take some time ... please be patient!${COLOR_RESET}`);

                    // TODO: this can call processExit internally we want to get rid of this in the future
                    let filePath = await backupCreate.createBackup('', true);
                    const origBackupPath = filePath;
                    filePath = filePath.replace('.tar.gz', '-migration.tar.gz');
                    try {
                        fs.renameSync(origBackupPath, filePath);
                    } catch {
                        filePath = origBackupPath;
                        console.log('[Not Critical Error] Could not rename Backup file');
                    }

                    console.log(`Backup created: ${filePath}`);
                    await resetDbConnect();

                    console.log(`updating conf/${tools.appName.toLowerCase()}.json`);
                    fs.writeFileSync(`${tools.getConfigFileName()}.bak`, JSON.stringify(oldConfig, null, 2));
                    fs.writeFileSync(tools.getConfigFileName(), JSON.stringify(newConfig, null, 2));

                    console.log('');
                    console.log(
                        `Connecting to new DB "${newConfig.states.type}/${newConfig.objects.type}" (can take up to 20s) ...`,
                    );

                    const { objects: objectsNew, states: statesNew } = await dbConnectAsync(true, {
                        ...this.params,
                        timeout: 20_000,
                    });

                    this.objects = objectsNew;
                    this.states = statesNew;

                    if (!statesNew || !objectsNew) {
                        console.error(COLOR_RED);
                        console.log(
                            `New Database could not be connected. Please check your settings. No settings have been changed.${COLOR_RESET}`,
                        );

                        console.log(`restoring conf/${tools.appName.toLowerCase()}.json`);
                        fs.writeFileSync(tools.getConfigFileName(), JSON.stringify(oldConfig, null, 2));
                        fs.unlinkSync(`${tools.getConfigFileName()}.bak`);

                        return resolve(EXIT_CODES.MIGRATION_ERROR);
                    }

                    const backupRestore = new BackupRestore({
                        states: statesNew,
                        objects: objectsNew,
                        cleanDatabase: this.cleanDatabase,
                        restartController: this.restartController,
                        processExit: resolve,
                        dbMigration: true,
                    });
                    console.log('Restore backup ...');
                    console.log(`${COLOR_GREEN}This can take some time ... please be patient!${COLOR_RESET}`);
                    const { objects, states, exitCode } = await backupRestore.restoreBackup({
                        name: filePath,
                        force: false,
                        dontDeleteAdapters: true,
                    });

                    this.objects = objects;
                    this.states = states;

                    if (exitCode) {
                        console.log(`Error happened during restore. Exit-Code: ${exitCode}`);
                        console.log();
                        console.log(`restoring conf/${tools.appName.toLowerCase()}.json`);
                        fs.writeFileSync(tools.getConfigFileName(), JSON.stringify(oldConfig, null, 2));
                        fs.unlinkSync(`${tools.getConfigFileName()}.bak`);
                    } else {
                        await this._maybeMigrateSets();
                        console.log('Backup restored - Migration successful');
                        console.log(COLOR_YELLOW);
                        console.log('Important: If your system consists of multiple hosts please execute ');
                        console.log('"iobroker upload all" on the master AFTER all other hosts/slaves have ');
                        console.log('also been updated to this states/objects database configuration AND are');
                        console.log(`running!${COLOR_RESET}`);
                    }

                    resolve(exitCode ? EXIT_CODES.MIGRATION_ERROR : EXIT_CODES.NO_ERROR);
                });
            } else if (!newObjectsHasServer) {
                console.log('');
                console.log('No Database migration was done.');
                console.log(
                    `${COLOR_YELLOW}If this was done on your master host please execute "iobroker setup first" to newly initialize all objects.${COLOR_RESET}`,
                );
                console.log('');
            }
        }
        console.log(`updating conf/${tools.appName.toLowerCase()}.json`);
        fs.writeFileSync(tools.getConfigFileName(), JSON.stringify(newConfig, null, 2));
        return EXIT_CODES.NO_ERROR;
    }

    /**
     * Interactively configure the databases and write the configuration file
     */
    async setupCustom(): Promise<EXIT_CODES> {
        let config: ioBroker.IoBrokerJson;
        // read actual configuration
        try {
            if (fs.existsSync(tools.getConfigFileName())) {
                config = fs.readJsonSync(tools.getConfigFileName());
            } else {
                config = fs.readJsonSync(path.join(CONTROLLER_DIR, 'conf', `${tools.appName.toLowerCase()}-dist.json`));
            }
        } catch {
            config = fs.readJsonSync(path.join(CONTROLLER_DIR, 'conf', `${tools.appName.toLowerCase()}-dist.json`));
        }
        const originalConfig: ioBroker.IoBrokerJson = deepClone(config);

        const currentObjectsType = originalConfig.objects.type || 'jsonl';
        const currentStatesType = originalConfig.states.type || 'jsonl';
        console.log('Current configuration:');
        console.log('- Objects database:');
        console.log(`  - Type: ${originalConfig.objects.type}`);
        console.log(
            `  - Host/Unix Socket: ${Array.isArray(originalConfig.objects.host) ? originalConfig.objects.host.join(',') : originalConfig.objects.host}`,
        );
        console.log(
            `  - Port: ${Array.isArray(originalConfig.objects.port) ? originalConfig.objects.port.join(',') : originalConfig.objects.port}`,
        );
        if (Array.isArray(originalConfig.objects.host)) {
            console.log(
                `  - Sentinel-Master-Name: ${
                    originalConfig.objects.sentinelName
                        ? originalConfig.objects.sentinelName
                        : this.DEFAULT_SENTINEL_NAME
                }`,
            );
        }
        console.log('- States database:');
        console.log(`  - Type: ${originalConfig.states.type}`);
        console.log(
            `  - Host/Unix Socket: ${Array.isArray(originalConfig.states.host) ? originalConfig.states.host.join(',') : originalConfig.states.host}`,
        );
        console.log(
            `  - Port: ${Array.isArray(originalConfig.states.port) ? originalConfig.states.port.join(',') : originalConfig.states.port}`,
        );
        if (Array.isArray(originalConfig.states.host)) {
            console.log(
                `  - Sentinel-Master-Name: ${
                    originalConfig.states.sentinelName ? originalConfig.states.sentinelName : this.DEFAULT_SENTINEL_NAME
                }`,
            );
        }

        const hasObjectsServer = await objectsDbHasServer(originalConfig.objects.type);
        const hasStatesServer = await statesDbHasServer(originalConfig.states.type);

        if (hasObjectsServer || hasStatesServer) {
            console.log(`- Data Directory: ${tools.getDefaultDataDir()}`);
        }
        if (originalConfig?.system?.hostname) {
            console.log(`- Host name: ${originalConfig.system.hostname}`);
        }
        console.log('');

        let oType = rl.question(
            `Type of objects DB [(j)sonl, (f)ile, (r)edis, ...], default [${currentObjectsType}]: `,
            {
                defaultInput: currentObjectsType,
            },
        );
        oType = oType.toLowerCase();

        if (oType === 'r') {
            oType = 'redis';
        } else if (oType === 'f') {
            oType = 'file';
        } else if (oType === 'j') {
            oType = 'jsonl';
        }

        let getDefaultObjectsPort;
        try {
            const path = require.resolve(`@iobroker/db-objects-${oType}`);

            getDefaultObjectsPort = require(path).getDefaultPort;
        } catch {
            console.log(`${COLOR_RED}Unknown objects type: ${oType}${COLOR_RESET}`);
            if (oType !== 'file' && oType !== 'redis') {
                console.log(COLOR_YELLOW);
                console.log(`Please check that the objects db type you entered is really correct!`);
                console.log(`If yes please use "npm i @iobroker/db-objects-${oType}" to install it manually.`);
                console.log(`You also need to make sure you stay up to date with this package in the future!`);
                console.log(COLOR_RESET);
            }
            return EXIT_CODES.INVALID_ARGUMENTS;
        }

        if (oType === 'redis' && originalConfig.objects.type !== 'redis') {
            console.log(COLOR_YELLOW);
            console.log('When Objects and Files are stored in a Redis database please consider the following:');
            console.log('1. All data will be stored in RAM, make sure to have enough free RAM available!');
            console.log(
                '2. Make sure to check Redis persistence options to make sure a Redis problem will not cause data loss!',
            );
            console.log('3. The Redis persistence files can get big, make sure not to use an SD card to store them.');
            console.log(COLOR_RESET);
        }

        const defaultObjectsHost =
            oType === originalConfig.objects.type ? originalConfig.objects.host : tools.getLocalAddress();
        let oHost: string | string[] = rl.question(
            `Host / Unix Socket of objects DB(${oType}), default[${
                Array.isArray(defaultObjectsHost) ? defaultObjectsHost.join(',') : defaultObjectsHost
            }]: `,
            {
                defaultInput: Array.isArray(defaultObjectsHost) ? defaultObjectsHost.join(',') : defaultObjectsHost,
            },
        );
        oHost = oHost.toLowerCase();

        const op = getDefaultObjectsPort(oHost);
        const oSentinel = oType === 'redis' && oHost.includes(',');

        if (oSentinel) {
            oHost = oHost.split(',').map(host => host.trim());
        }

        const defaultObjectsPort =
            oType === originalConfig.objects.type && oHost === originalConfig.objects.host
                ? originalConfig.objects.port
                : op;

        const userObjPort = rl.question(
            `Port of objects DB(${oType}), default[${
                Array.isArray(defaultObjectsPort) ? defaultObjectsPort.join(',') : defaultObjectsPort
            }]: `,
            {
                defaultInput: Array.isArray(defaultObjectsPort) ? defaultObjectsPort.join(',') : defaultObjectsPort,
                limit: /^[0-9, ]+$/,
            },
        );
        let oPort: number | number[];
        if (userObjPort.includes(',')) {
            try {
                oPort = userObjPort.split(',').map(port => {
                    const parsedPort = parseInt(port.trim(), 10);
                    if (isNaN(parsedPort)) {
                        console.log(`${COLOR_RED}Invalid objects port: ${parsedPort}${COLOR_RESET}`);
                        throw new Error(`Invalid objects port: ${parsedPort}`);
                    } else {
                        return parsedPort;
                    }
                });
            } catch {
                return EXIT_CODES.INVALID_ARGUMENTS;
            }
        } else {
            oPort = parseInt(userObjPort, 10);
            if (isNaN(oPort)) {
                console.log(`${COLOR_RED}Invalid objects port: ${oPort}${COLOR_RESET}`);
                return EXIT_CODES.INVALID_ARGUMENTS;
            }
        }

        config.objects = await performObjectsInterview({ dbType: oType, config: config.objects });

        let oSentinelName = null;
        if (oSentinel) {
            const defaultSentinelName = originalConfig.objects.sentinelName
                ? originalConfig.objects.sentinelName
                : this.DEFAULT_SENTINEL_NAME;
            oSentinelName = rl.question(`Objects Redis Sentinel Master Name [${defaultSentinelName}]: `, {
                defaultInput: defaultSentinelName,
            });
        }

        let defaultStatesType = currentStatesType;
        try {
            require.resolve(`@iobroker/db-states-${oType}`);
            defaultStatesType = oType as 'jsonl' | 'file' | 'redis'; // if states db is also available with same type we use as default
        } catch {
            // ignore, unchanged
        }

        let sType = rl.question(
            `Type of states DB [(j)sonl, (f)file, (r)edis, ...], default [${defaultStatesType}]: `,
            {
                defaultInput: defaultStatesType,
            },
        );
        sType = sType.toLowerCase();

        if (sType === 'r') {
            sType = 'redis';
        } else if (sType === 'f') {
            sType = 'file';
        } else if (sType === 'j') {
            sType = 'jsonl';
        }

        let getDefaultStatesPort;
        try {
            const path = require.resolve(`@iobroker/db-states-${sType}`);

            getDefaultStatesPort = require(path).getDefaultPort;
        } catch {
            console.log(`${COLOR_RED}Unknown states type: ${sType}${COLOR_RESET}`);
            if (sType !== 'file' && sType !== 'redis') {
                console.log(COLOR_YELLOW);
                console.log(`Please check that the states db type you entered is really correct!`);
                console.log(`If yes please use "npm i @iobroker/db-states-${sType}" to install it manually.`);
                console.log(`You also need to make sure you stay up to date with this package in the future!`);
                console.log(COLOR_RESET);
            }
            return EXIT_CODES.INVALID_ARGUMENTS;
        }

        if (sType === 'redis' && originalConfig.states.type !== 'redis' && oType !== 'redis') {
            console.log(COLOR_YELLOW);
            console.log('When States are stored in a Redis database please make sure to configure Redis');
            console.log('persistence to make sure a Redis problem will not cause data loss!');
            console.log(COLOR_RESET);
        }

        let defaultStatesHost =
            sType === originalConfig.states.type ? originalConfig.states.host : oHost || tools.getLocalAddress();
        if (sType === oType) {
            defaultStatesHost = oHost;
        }
        let sHost: string | string[] = rl.question(
            `Host / Unix Socket of states DB (${sType}), default[${
                Array.isArray(defaultStatesHost) ? defaultStatesHost.join(',') : defaultStatesHost
            }]: `,
            {
                defaultInput: Array.isArray(defaultStatesHost) ? defaultStatesHost.join(',') : defaultStatesHost,
            },
        );
        sHost = sHost.toLowerCase();

        const sp = getDefaultStatesPort(sHost);
        const sSentinel = sType === 'redis' && sHost.includes(',');

        if (sSentinel) {
            sHost = sHost.split(',').map(host => host.trim());
        }

        let defaultStatesPort =
            sType === originalConfig.states.type && sHost === originalConfig.states.host
                ? originalConfig.states.port
                : sp;

        const statesHasServer = await statesDbHasServer(sType);

        if (sType === oType && !statesHasServer && sHost === oHost) {
            defaultStatesPort = oPort;
        }
        const userStatePort = rl.question(
            `Port of states DB (${sType}), default[${
                Array.isArray(defaultStatesPort) ? defaultStatesPort.join(',') : defaultStatesPort
            }]: `,
            {
                defaultInput: Array.isArray(defaultStatesPort) ? defaultStatesPort.join(',') : defaultStatesPort,
                limit: /^[0-9, ]+$/,
            },
        );
        let sPort: number | number[];
        if (userStatePort.includes(',')) {
            sPort = [];
            sPort = userStatePort.split(',').map(port => {
                try {
                    const parsedPort = parseInt(port.trim(), 10);
                    if (isNaN(parsedPort)) {
                        console.log(`${COLOR_RED}Invalid states port: ${parsedPort}${COLOR_RESET}`);
                        throw new Error(`Invalid states port: ${parsedPort}`);
                    } else {
                        return parsedPort;
                    }
                } catch {
                    return EXIT_CODES.INVALID_ARGUMENTS;
                }
            });
        } else {
            sPort = parseInt(userStatePort, 10);
            if (isNaN(sPort)) {
                console.log(`${COLOR_RED}Invalid states port: ${sPort}${COLOR_RESET}`);
                return EXIT_CODES.INVALID_ARGUMENTS;
            }
        }

        config.states = await performStatesInterview({ dbType: sType, config: config.states });

        let sSentinelName = null;
        if (sSentinel) {
            const defaultSentinelName = originalConfig.states.sentinelName
                ? originalConfig.states.sentinelName
                : oSentinelName && oPort === sPort
                  ? oSentinelName
                  : this.DEFAULT_SENTINEL_NAME;
            sSentinelName = rl.question(`States Redis Sentinel Master Name [${defaultSentinelName}]: `, {
                defaultInput: defaultSentinelName,
            });
        }

        let dir: string | undefined;
        let hname: string;

        const hasLocalObjectsServer = await isLocalObjectsDbServer(oType, oHost);
        const hasLocalStatesServer = await isLocalStatesDbServer(sType, sHost);

        if (hasLocalStatesServer || hasLocalObjectsServer) {
            let validDataDir = false;

            while (!validDataDir) {
                dir = rl.question(`Data directory (file), default[${tools.getDefaultDataDir()}]: `, {
                    defaultInput: tools.getDefaultDataDir(),
                });

                const validationInfo = tools.validateDataDir(dir);

                validDataDir = validationInfo.valid;

                if (!validDataDir) {
                    console.warn(
                        `${COLOR_YELLOW}The data directory is invalid. ${validationInfo.reason}${COLOR_RESET}`,
                    );
                    console.warn(`The current directory resolves to "${validationInfo.path}"`);
                }
            }

            hname = rl.question(
                `Host name of this machine [${
                    originalConfig && originalConfig.system
                        ? originalConfig.system.hostname || os.hostname()
                        : os.hostname()
                }]: `,
                {
                    defaultInput: (originalConfig && originalConfig.system && originalConfig.system.hostname) || '',
                },
            );
        } else {
            hname = rl.question(`Host name of this machine [${os.hostname()}]: `, {
                defaultInput: '',
            });
        }

        if (hname.match(/\s/)) {
            console.log(`${COLOR_RED}Invalid host name: ${hname}${COLOR_RESET}`);
            return EXIT_CODES.INVALID_ARGUMENTS;
        }

        config.system ||= {} as ioBroker.IoBrokerJson['system'];
        config.system.hostname = hname;
        config.objects.host = oHost;
        config.objects.type = oType as 'jsonl' | 'file' | 'redis';
        config.objects.port = oPort;
        config.states.host = sHost;
        config.states.type = sType as 'jsonl' | 'file' | 'redis';
        config.states.port = sPort;
        config.states.dataDir = undefined;
        config.objects.dataDir = undefined;
        if (dir) {
            config.objects.dataDir = dir;
        }
        if (dir) {
            config.states.dataDir = dir;
        }
        if (
            config.objects.type === 'redis' &&
            oSentinel &&
            oSentinelName &&
            oSentinelName !== this.DEFAULT_SENTINEL_NAME
        ) {
            config.objects.sentinelName = oSentinelName;
        }
        if (
            config.states.type === 'redis' &&
            sSentinel &&
            sSentinelName &&
            sSentinelName !== this.DEFAULT_SENTINEL_NAME
        ) {
            config.states.sentinelName = sSentinelName;
        }

        return await this.migrateObjects(config, originalConfig);
    }

    /**
     * Checks if single host setup and if so migrates and activates Redis Sets Usage
     */
    private async _maybeMigrateSets(): Promise<void> {
        if (!this.objects) {
            throw new Error('Objects not set up, call setupObjects first');
        }

        try {
            // if we have a single host system, we need to ensure that existing objects are migrated to sets before doing anything else
            if (await tools.isSingleHost(this.objects)) {
                await this.objects.activateSets();
                const noMigrated = await this.objects.migrateToSets();

                if (noMigrated) {
                    console.log(`Successfully migrated ${noMigrated} objects to Redis Sets`);
                }
            }
        } catch (e) {
            console.warn(`Could not migrate objects to corresponding sets: ${e.message}`);
        }
    }

    /**
     * Ensure that host object exists
     */
    private async _ensureHostObject(): Promise<void> {
        if (!this.objects) {
            throw new Error('Objects not set up, call setupObjects first');
        }

        const hostname = tools.getHostName();

        const id = `system.host.${hostname}`;
        const objExists = await this.objects.objectExists(id);

        if (!objExists) {
            await this.objects.setObject(id, await getHostObject());
            console.log(`Created host object "${id}"`);
        }
    }

    /**
     * Remove, if required, adapter-core in the overrides field of the root package.json and call install there to apply it
     */
    private async removeAdapterCoreRequirement(): Promise<void> {
        if (tools.isDevInstallation()) {
            return;
        }

        const rootDir = tools.getRootDir();
        const packPath = path.join(rootDir, 'package.json');
        const packJson = await fs.readJson(packPath);

        if (!packJson.overrides?.['@iobroker/adapter-core']) {
            console.log(`The "@iobroker/adapter-core" override is already removed`);
            return;
        }

        delete packJson.overrides['@iobroker/adapter-core'];
        if (!Object.keys(packJson.overrides).length) {
            delete packJson.overrides;
        }
        await fs.writeJson(packPath, packJson, { spaces: 4 });
        console.log(`Successfully removed override for "@iobroker/adapter-core"`);
    }

    /**
     * Create the adapters object per host if not yet existing
     */
    private async _ensureAdaptersPerHostObject(): Promise<void> {
        if (!this.objects) {
            throw new Error('Objects not set up, call setupObjects first');
        }

        if (!this.states) {
            throw new Error('States not set up, call setupObjects first');
        }

        const hostname = tools.getHostName();
        const adaptersId = `system.host.${hostname}.adapter`;

        const adaptersExist = await this.objects.objectExists(adaptersId);

        if (adaptersExist) {
            return;
        }

        console.log(`Creating adapter objects for host "${hostname}"`);

        await this.objects.setObject(adaptersId, {
            type: 'folder',
            common: {
                name: {
                    en: 'Installed adapters',
                    de: 'Installierte Adapter',
                    ru: 'Установленные адаптеры',
                    pt: 'Adaptadores instalados',
                    nl: 'Geïnstalleerde adapters',
                    fr: 'Adaptateurs installés',
                    it: 'Adattatori installati',
                    es: 'Adaptadores instalados',
                    pl: 'Zainstalowane adaptery',
                    uk: 'Встановлені адаптери',
                    'zh-cn': '已安装的适配器',
                },
                desc: {
                    en: 'Installed adapters on this host',
                    de: 'Installierte Adapter auf diesem Host',
                    ru: 'Установленные адаптеры на этом хосте',
                    pt: 'Adaptadores instalados neste anfitrião',
                    nl: 'Geïnstalleerde adapters op deze host',
                    fr: 'Adaptateurs installés sur cet hôte',
                    it: 'Adattatori installati su questo host',
                    es: 'Adaptadores instalados en este host',
                    pl: 'Zainstalowane karty na tym hoście',
                    uk: 'Встановлені адаптери на цьому хості',
                    'zh-cn': '该主机上已安装的适配器',
                },
            },
            native: {},
        });

        const adaptersView = await this.objects.getObjectViewAsync('system', 'adapter', {
            startkey: SYSTEM_ADAPTER_PREFIX,
            endkey: `${SYSTEM_ADAPTER_PREFIX}\u9999`,
        });

        const rootPackJson = await fs.readJSON(path.join(tools.getRootDir(), 'package.json'));

        const setupUpload = new Upload({ objects: this.objects, states: this.states });

        for (const row of adaptersView.rows) {
            const { name } = row.value.common;

            if (!rootPackJson.dependencies[`iobroker.${name}`]) {
                continue;
            }

            await setupUpload.upgradeAdapterObjects(name);
        }
    }

    /**
     * Replace the `controller.js` file in the root directory to work with ESM
     */
    async _fixWindowsControllerJs(): Promise<void> {
        const content = `import('./node_modules/iobroker.js-controller/controller.js');\n`;
        const filePath = path.join(tools.getRootDir(), 'controller.js');

        try {
            await fs.writeFile(filePath, content, { encoding: 'utf-8' });
        } catch (e) {
            console.error(`Could not fix "${filePath}": ${e.message}`);
        }
    }

    /**
     * Move the content of the repositories, which js-controller 7 kept in `system.repositories` itself, into the files
     * of js-controller 8. Needs no download: the object is only made small, as early as possible
     */
    private async _migrateRepositoryContents(): Promise<void> {
        const objects = this.objects;
        if (!objects) {
            throw new Error('Objects not set up, call setup first');
        }
        const systemRepos = await objects.getObject(SYSTEM_REPOSITORIES_ID);
        if (!systemRepos?.native?.repositories || !(await migrateRepositoryContents(objects, systemRepos))) {
            return;
        }
        console.log('Moved the content of the repositories into files');
        tools.setCliObjectAuthor(systemRepos);
        systemRepos.ts = Date.now();
        await objects.setObject(SYSTEM_REPOSITORIES_ID, systemRepos);
    }

    /**
     * Perform multiple cleanup operations, to clean up inconsistent states due to past bugs or edge case errors
     */
    private async _cleanupInstallation(): Promise<void> {
        console.log('Clean up binary states ...');
        try {
            await this._cleanupBinaryStates();
        } catch (e) {
            console.error(`Cannot clean up binary states: ${e.message}`);
        }

        console.log('Clean up invalid group assignments ...');
        try {
            await this._cleanupInvalidGroupAssignments();
        } catch (e) {
            console.error(`Cannot clean up invalid user group assignments: ${e.message}`);
        }

        console.log('Clean up garbage objects ...');
        try {
            await this._cleanupGarbageObjects();
        } catch (e) {
            console.error(`Cannot clean up garbage objects: ${e.message}`);
        }

        console.log('Clean up leftover adapters ...');
        try {
            await this._cleanupLeftoverAdapters();
        } catch (e) {
            console.error(`Cannot clean up leftover adapters: ${e.message}`);
        }

        console.log('Clean up objects and states with forbidden characters ...');
        try {
            await this._cleanupForbiddenIds();
        } catch (e) {
            console.error(`Cannot clean up objects and states with forbidden IDs: ${e.message}`);
        }
    }

    /**
     * Cleanup adapter objects from already removed adapters, which are still there due to errors or past bugs
     */
    private async _cleanupLeftoverAdapters(): Promise<void> {
        if (!this.objects) {
            throw new Error('Objects not set up, call setupObjects first');
        }

        const hostsView = await this.objects.getObjectViewAsync('system', 'host', {
            startkey: SYSTEM_HOST_PREFIX,
            endkey: `${SYSTEM_HOST_PREFIX}\u9999`,
        });

        const hostIds = hostsView.rows.map(row => row.id);

        for (const hostId of hostIds) {
            const hasAdapters = await this.objects.objectExists(`${hostId}.adapter`);

            if (!hasAdapters) {
                console.log(
                    `Skipping cleanup leftover adapters, because host "${hostId}" is not yet migrated to a supporting controller version`,
                );
                return;
            }
        }

        const adaptersViewPerHost = await this.objects.getObjectViewAsync('system', 'adapter', {
            startkey: SYSTEM_HOST_PREFIX,
            endkey: `${SYSTEM_HOST_PREFIX}\u9999`,
        });

        const installedAdapterNames = adaptersViewPerHost.rows.map(row => row.value.common.name);

        const adaptersView = await this.objects.getObjectViewAsync('system', 'adapter', {
            startkey: SYSTEM_ADAPTER_PREFIX,
            endkey: `${SYSTEM_ADAPTER_PREFIX}\u9999`,
        });

        for (const row of adaptersView.rows) {
            if (!installedAdapterNames.includes(row.value.common.name)) {
                await this.objects.delObject(row.id);
                console.log(`Cleaned up leftover adapter object "${row.id}"`);
            }
        }
    }

    /**
     * Cleanup all states and objects which contain forbidden chars in their id
     */
    private async _cleanupForbiddenIds(): Promise<void> {
        if (!this.objects) {
            throw new Error('Objects not set up, call setupObjects first');
        }

        if (!this.states) {
            throw new Error('States not set up, call setupObjects first');
        }

        const objIds = await this.objects.getKeys('*');

        if (objIds) {
            for (const id of objIds) {
                if (FORBIDDEN_CHARS.test(id)) {
                    await this.objects.delObject(id);
                    console.log(`Deleted object "${id}" because it contains forbidden characters`);
                }
            }
        }

        const stateIds = await this.states.getKeys('*');

        if (stateIds) {
            for (const id of stateIds) {
                if (FORBIDDEN_CHARS.test(id)) {
                    await this.states.delState(id);
                    console.log(`Deleted state "${id}" because it contains forbidden characters`);
                }
            }
        }
    }

    /**
     * Cleanup objects which are known to be created on accident in the past by adapters or controller
     */
    private async _cleanupGarbageObjects(): Promise<void> {
        if (!this.objects) {
            throw new Error('Objects not set up, call setupObjects first');
        }

        for (const garbageId of this.KNOWN_GARBAGE_OBJECT_IDS) {
            const isExisting = await this.objects.objectExists(garbageId);

            if (isExisting) {
                await this.objects.delObject(garbageId);
                console.log(`Successfully removed garbage object "${garbageId}"`);
            }
        }
    }

    /**
     * Removes all binary state related objects and states
     */
    private async _cleanupBinaryStates(): Promise<void> {
        if (!this.objects) {
            throw new Error('Objects not set up, call setupObjects first');
        }

        if (!this.states) {
            throw new Error('States not set up, call setupObjects first');
        }

        const hostsView = await this.objects.getObjectViewAsync('system', 'host', {
            startkey: SYSTEM_HOST_PREFIX,
            endkey: `${SYSTEM_HOST_PREFIX}\u9999`,
        });

        const hostIds = hostsView.rows.map(row => row.id);

        for (const hostId of hostIds) {
            const zipId = `${hostId}.zip`;
            const zipFolderExists = await this.objects.objectExists(zipId);

            if (!zipFolderExists) {
                continue;
            }

            await this.objects.delObject(zipId);
            console.log(`Deleted object "${zipId}" during binary state clean up`);
        }

        const statesView = await this.objects.getObjectViewAsync('system', 'state', {
            startkey: '',
            endkey: '\u9999',
        });

        for (const row of statesView.rows) {
            if ((row.value.common.type as ioBroker.CommonType | 'file') === 'file') {
                await this.objects.delObject(row.id);
                await this.states.delState(row.id);
                console.log(`Deleted object "${row.id}" during binary state clean up`);
            }
        }
    }

    /**
     * Removes non-existing users from groups
     */
    private async _cleanupInvalidGroupAssignments(): Promise<void> {
        if (!this.objects) {
            throw new Error('Objects not set up, call setupObjects first');
        }

        const usersView = await this.objects.getObjectViewAsync('system', 'user');
        const groupView = await this.objects.getObjectViewAsync('system', 'group');

        const existingUsers = usersView.rows.map(obj => obj.value._id);

        for (const group of groupView.rows) {
            // reference for readability
            const groupMembers = group.value.common.members;

            if (!Array.isArray(groupMembers)) {
                // fix legacy objects
                const obj = group.value;
                obj.common.members = [];
                await this.objects.setObjectAsync(obj._id, obj);
                continue;
            }

            let changed = false;

            for (let i = groupMembers.length - 1; i >= 0; i--) {
                if (!existingUsers.includes(groupMembers[i])) {
                    // we have found a non-existing user, so remove it
                    changed = true;
                    console.log(`Removed non-existing user "${groupMembers[i]}" from group "${group.value._id}"`);
                    groupMembers.splice(i, 1);
                }
            }

            if (changed) {
                await this.objects.setObjectAsync(group.value._id, group.value);
            }
        }
    }

    /**
     * Set up the installation with config file, host object, scripts etc
     *
     * @param options setup options
     */
    setup(options: SetupCommandOptions): void {
        const { ignoreIfExist, useRedis, callback } = options;

        let config: ioBroker.IoBrokerJson;
        let isCreated = false;
        const platform = os.platform();
        const otherInstallDirs = [];

        // copy reinstall.js file into root
        if (fs.existsSync(path.join(CONTROLLER_DIR, '..', '..', 'node_modules'))) {
            try {
                if (fs.existsSync(path.join(CONTROLLER_DIR, 'reinstall.js'))) {
                    fs.writeFileSync(
                        path.join(CONTROLLER_DIR, '..', '..', 'reinstall.js'),
                        fs.readFileSync(path.join(CONTROLLER_DIR, 'reinstall.js')),
                    );
                }
            } catch (e) {
                console.warn(`Cannot write file. Not critical: ${e.message}`);
            }
        }
        // Delete files for other OS
        if (platform.startsWith('win')) {
            otherInstallDirs.push(path.join(CONTROLLER_DIR, tools.appName));
            otherInstallDirs.push(path.join(CONTROLLER_DIR, tools.appName.substring(0, 3)));
            otherInstallDirs.push(path.join(CONTROLLER_DIR, 'killall.sh'));
            otherInstallDirs.push(path.join(CONTROLLER_DIR, 'reinstall.sh'));
        } else {
            // copy scripts to root directory
            if (fs.existsSync(path.join(CONTROLLER_DIR, '..', '..', 'node_modules'))) {
                const startFile = `#!/usr/bin/env node
require('${path.normalize(`${thisDir}/..`)}/setup').execute();`;

                try {
                    if (fs.existsSync(path.join(CONTROLLER_DIR, 'killall.sh'))) {
                        fs.writeFileSync(
                            path.join(CONTROLLER_DIR, '..', '..', 'killall.sh'),
                            fs.readFileSync(path.join(CONTROLLER_DIR, 'killall.sh')),
                            { mode: 492 /* 0754 */ },
                        );
                    }
                    if (fs.existsSync(path.join(CONTROLLER_DIR, 'reinstall.sh'))) {
                        fs.writeFileSync(
                            path.join(CONTROLLER_DIR, '..', '..', 'reinstall.sh'),
                            fs.readFileSync(path.join(CONTROLLER_DIR, 'reinstall.sh')),
                            { mode: 492 /* 0754 */ },
                        );
                    }
                    if (!fs.existsSync(path.join(CONTROLLER_DIR, '..', '..', `${tools.appName.substring(0, 3)}`))) {
                        fs.writeFileSync(
                            path.join(CONTROLLER_DIR, '..', '..', `${tools.appName.substring(0, 3)}`),
                            startFile,
                            {
                                mode: 492 /* 0754 */,
                            },
                        );
                    }
                    if (!fs.existsSync(path.join(CONTROLLER_DIR, '..', '..', `${tools.appName}`))) {
                        fs.writeFileSync(path.join(CONTROLLER_DIR, '..', '..', `${tools.appName}`), startFile, {
                            mode: 492 /* 0754 */,
                        });
                    }
                } catch (e) {
                    console.warn(`Cannot write file. Not critical: ${e.message}`);
                }
            }
        }

        for (let t = 0; t < otherInstallDirs.length; t++) {
            if (fs.existsSync(otherInstallDirs[t])) {
                const stat = fs.statSync(otherInstallDirs[t]);
                if (stat.isDirectory()) {
                    const files = fs.readdirSync(otherInstallDirs[t]);
                    for (let f = 0; f < files.length; f++) {
                        fs.unlinkSync(path.join(otherInstallDirs[t], files[f]));
                    }
                    fs.rmdirSync(otherInstallDirs[t]);
                } else {
                    try {
                        fs.unlinkSync(otherInstallDirs[t]);
                    } catch (e) {
                        console.warn(`Cannot delete file. Not critical: ${e.message}`);
                    }
                }
            }
        }

        // Create log and tmp directory
        if (!fs.existsSync(`${CONTROLLER_DIR}/tmp`)) {
            fs.mkdirSync(`${CONTROLLER_DIR}/tmp`);
        }

        const configFileName = tools.getConfigFileName();

        // only change config if non-existing - else setup custom has to be used
        if (!fs.existsSync(configFileName)) {
            isCreated = true;
            config = fs.readJsonSync(path.join(CONTROLLER_DIR, 'conf', `${tools.appName.toLowerCase()}-dist.json`));

            console.log(`creating conf/${tools.appName.toLowerCase()}.json`);
            config.objects.host = this.params.objects || tools.getLocalAddress();
            config.states.host = this.params.states || tools.getLocalAddress();
            if (useRedis) {
                config.states.type = 'redis';
                config.states.port = this.params.port || 6379;
                config.objects.type = 'redis';
                config.objects.port = this.params.port || 6379;
            }

            // this path is relative to js-controller
            config.dataDir = tools.getDefaultDataDir();

            fs.mkdirSync(path.join(CONTROLLER_DIR, config.dataDir), { recursive: true });

            const dirName = path.dirname(configFileName);

            if (!fs.existsSync(dirName)) {
                fs.mkdirSync(dirName.replace(/\\/g, '/'), { recursive: true });
            }

            // Create default data dir
            fs.writeFileSync(configFileName, JSON.stringify(config, null, 2));

            try {
                // Create
                if (
                    thisDir
                        .toLowerCase()
                        .replace(/\\/g, '/')
                        .includes(`node_modules/${tools.appName.toLowerCase()}.js-controller`)
                ) {
                    const parts = config.dataDir.split('/');
                    // Remove appName-data/
                    parts.pop();
                    parts.pop();
                    const path_ = parts.join('/');

                    if (!fs.existsSync(path.join(CONTROLLER_DIR, path_, 'log'))) {
                        fs.mkdirSync(path.join(CONTROLLER_DIR, path_, 'log'));
                    }
                } else {
                    if (!fs.existsSync(path.join(CONTROLLER_DIR, 'log'))) {
                        fs.mkdirSync(path.join(CONTROLLER_DIR, 'log'));
                    }
                }
            } catch (e) {
                console.log(`Non-critical error: ${e.message}`);
            }
        } else if (ignoreIfExist) {
            // it is a setup first run and config exists yet
            this.setupObjects(() => callback?.(), true).catch(e => console.error(`Cannot setup objects: ${e.message}`));
            return;
        }

        this.setupObjects(() => callback?.(isCreated)).catch(e => console.error(`Cannot setup objects: ${e.message}`));
    }
}

/**
 * Process the `setup` command
 *
 * @param options the command options
 */
export async function processCommandSetup(options: ProcessCommandOptions): Promise<void> {
    const { args, params, callback, commandOptions, cleanDatabase, restartController } = options;

    const setup = new Setup({
        processExit: callback,
        cleanDatabase,
        restartController,
        params,
    });
    if (args[0] === 'custom' || params.custom) {
        const exitCode = await setup.setupCustom();
        callback(exitCode);
        return;
    }

    let isFirst = false;
    let isRedis = false;

    // we support "first" and "redis" without "--" flag
    for (const arg of args) {
        if (arg === 'first') {
            isFirst = true;
        } else if (arg === 'redis') {
            isRedis = true;
        }
    }

    // and as --flag
    isRedis = (params.redis as boolean) || isRedis;
    isFirst = (params.first as boolean) || isFirst;

    setup.setup({
        callback: async () => {
            const { states, objects } = await dbConnectAsync(false, params);
            if (isFirst) {
                // Creates all instances that are needed on a fresh installation
                const { Install } = await import('@/lib/setup/setupInstall.js');
                const install = new Install({
                    objects,
                    states,
                    processExit: callback,
                    params,
                });
                // And try to install each of them
                for (const instance of INITIAL_INSTANCES) {
                    try {
                        const adapterInstalled = !!require.resolve(`${tools.appName.toLowerCase()}.${instance}`);

                        if (adapterInstalled) {
                            let otherInstanceExists = false;
                            try {
                                // check if another instance exists
                                const res = await objects.getObjectViewAsync('system', 'instance', {
                                    startkey: `system.adapter.${instance}`,
                                    endkey: `system.adapter.${instance}\u9999`,
                                });

                                otherInstanceExists = !!res.rows.length;
                            } catch {
                                // ignore - on install we have no object views
                            }

                            if (!otherInstanceExists) {
                                await install.createInstance(instance, {
                                    enabled: true,
                                    ignoreIfExists: true,
                                });
                            }
                        }
                    } catch {
                        // not found, just continue
                    }
                }

                let certificates: SystemCertificates | undefined;
                try {
                    const certificatesObj = await objects.getObject('system.certificates');
                    certificates = certificatesObj?.native?.certificates;
                } catch {
                    // cannot be read, so create one as on a fresh installation
                }

                // only a fresh installation has no certificate yet: `setup first` runs on every upgrade too
                if (needsDefaultCertificate(certificates)) {
                    await new Promise(resolve => {
                        // Create a new instance of the cert command,
                        // but use the resolve method as a callback
                        const cert = new CLICert({ ...commandOptions, callback: resolve });
                        cert.create().catch(e => console.error(`Cannot create certificate: ${e.message}`));
                    });
                }
            }

            // we update existing things, in first as well as normal setup
            // Rename repositories
            const { Repo } = await import('@/lib/setup/setupRepo.js');
            const repo = new Repo({ objects, states });

            try {
                await repo.rename('default', 'stable', STABLE_REPO_URL);
                await repo.rename('latest', 'beta', BETA_REPO_URL);
            } catch (err) {
                console.warn(`Cannot rename: ${err.message}`);
            }

            // there has been a bug that user can upload js-controller
            try {
                await objects.delObjectAsync('system.adapter.js-controller');
            } catch {
                // ignore
            }

            try {
                const configFile = tools.getConfigFileName();

                const configOrig = fs.readJSONSync(configFile);
                const config = deepClone(configOrig);

                config.objects.options = config.objects.options || {
                    auth_pass: null,
                    retry_max_delay: 5_000,
                };
                if (config.objects.options.retry_max_delay === 15_000 || !config.objects.options.retry_max_delay) {
                    config.objects.options.retry_max_delay = 5_000;
                }
                config.states.options = config.states.options || {
                    auth_pass: null,
                    retry_max_delay: 5_000,
                };
                if (config.states.options.retry_max_delay === 15_000 || !config.states.options.retry_max_delay) {
                    config.states.options.retry_max_delay = 5_000;
                }

                let migrated = '';
                // We migrate file to jsonl
                if (config.states.type === 'file') {
                    config.states.type = 'jsonl';

                    const hasLocalStatesServer = await isLocalStatesDbServer('file', config.states.host);
                    if (hasLocalStatesServer) {
                        // silent config change on secondaries
                        console.log('States DB type migrated from "file" to "jsonl"');
                        migrated += 'States';
                    }
                }

                if (config.objects.type === 'file') {
                    config.objects.type = 'jsonl';

                    const hasLocalObjectsServer = await isLocalObjectsDbServer('file', config.objects.host);
                    if (hasLocalObjectsServer) {
                        // silent config change on secondaries
                        console.log('Objects DB type migrated from "file" to "jsonl"');
                        migrated += migrated ? ' and Objects' : 'Objects';
                    }
                }

                if (migrated) {
                    const { NotificationHandler } = await import('@iobroker/js-controller-common');

                    const hostname = tools.getHostName();

                    const notificationSettings = {
                        states,
                        objects,
                        log: console,
                        logPrefix: '',
                        host: hostname,
                    };

                    const notificationHandler = new NotificationHandler(notificationSettings);

                    try {
                        const ioPackage = fs.readJsonSync(path.join(tools.getControllerDir(), 'io-package.json'));
                        await notificationHandler.addConfig(ioPackage.notifications);

                        await notificationHandler.addMessage({
                            scope: 'system',
                            category: 'fileToJsonl',
                            message: `Migrated: ${migrated}`,
                            instance: `system.host.${hostname}`,
                        });

                        notificationHandler.storeNotifications();
                    } catch (e) {
                        console.warn(`Could not add File-to-JSONL notification: ${e.message}`);
                    }
                }

                if (!isDeepStrictEqual(config, configOrig)) {
                    fs.writeFileSync(configFile, JSON.stringify(config, null, 2));
                    console.log('ioBroker configuration updated');
                }
            } catch (err) {
                console.log(`Could not update ioBroker configuration: ${err.message}`);
            }

            if (isFirst) {
                // The controller runs `setup first` on its first start after an installation or an upgrade, as npm
                // >= 12 does not run the install scripts of dependencies. This tells it that it is done for this version
                try {
                    await controllerSetup.writeControllerSetupVersion(
                        await controllerSetup.getInstalledControllerVersion(),
                    );
                } catch (err) {
                    console.warn(`Cannot record that the setup is done: ${err.message}`);
                }
            }

            return void callback();
        },
        ignoreIfExist: isFirst,
        useRedis: isRedis,
    });
}
