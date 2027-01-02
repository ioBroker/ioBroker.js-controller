/**
 *      Install adapter
 *
 *      Copyright 2013-2024 bluefox <dogafox@gmail.com>
 *
 *      MIT License
 *
 */

import path from 'node:path';
import child_process from 'node:child_process';
import { URL } from 'node:url';
import { createRequire } from 'node:module';
import axios from 'axios';
import type { CommandResult } from '@alcalzone/pak';
import fs from 'fs-extra';
import semver from 'semver';

import { tools, EXIT_CODES } from '@iobroker/js-controller-common';
import { Upload } from '@/lib/setup/setupUpload.js';
import { type AdapterCompatibilityProblem, checkAdapterCompatibility } from '@/lib/setup/adapterCompatibility.js';
import { PacketManager } from '@/lib/setup/setupPacketManager.js';
import { getRepository } from '@/lib/setup/utils.js';
import { waitForInstancesToStop } from '@/lib/setup/instanceStop.js';
import type { Client as StatesRedisClient } from '@iobroker/db-states-redis';
import type { Client as ObjectsRedisClient } from '@iobroker/db-objects-redis';
import type { ProcessExitCallback } from '@/lib/_Types.js';
import type { ProcessCommandOptions } from '@/lib/cli/cliCommand.js';
import { IoBrokerError } from '@/lib/setup/customError.js';
import { dbConnect } from '@/lib/setup/dbConnection.js';
import * as CLITools from '@/lib/cli/cliTools.js';
import { sendToHostFromCli } from '@/lib/cli/cliTools.js';
import { SYSTEM_ADAPTER_PREFIX } from '@iobroker/js-controller-common-db/constants';

// eslint-disable-next-line unicorn/prefer-module
const require = createRequire(import.meta.url || `file://${__filename}`);

const hostname = tools.getHostName();
const osPlatform = process.platform;

/** npm versions below this one get a warning on an installation */
const RECOMMENDED_NPM_VERSION = 8;

interface NpmInstallResult {
    installDir: string;
    _url: string;
}

interface NpmInstallOptions {
    /** url of the package */
    npmUrl: string;
    /** Additional options*/
    options: CLIDownloadPacketOptions;
    /** if debug logging is desired */
    debug: boolean;
    /** if it is a retry, do not perform special error handling again */
    isRetry: boolean;
}

interface NotEmptyErrorOptions extends Omit<NpmInstallOptions, 'isRetry'> {
    /** Result of the failed installation process */
    result: CommandResult;
}

/** Options for the install command */
export interface CLIInstallOptions {
    /** Parsed CLI parameters */
    params: Record<string, any>;
    /** The states database client */
    states: StatesRedisClient;
    /** The objects database client */
    objects: ObjectsRedisClient;
    /** Callback to exit the process with an exit code */
    processExit: ProcessExitCallback;
}

type Dependencies = string[] | Record<string, string>[] | string | Record<string, string>;

interface DownloadPacketReturnObject {
    stoppedList: ioBroker.InstanceObject[];
    packetName: string;
}

/** Options for downloading an adapter packet */
export interface CLIDownloadPacketOptions {
    /** will stop the db before upgrade ONLY use it for controller upgrade */
    stopDb?: boolean;
    /** name of the packet */
    packetName?: string;
    /** uninstall the packet first, for a clean installation of the same version */
    reinstall?: boolean;
    /** instances which were stopped for the installation and are enabled again if it fails */
    stoppedList?: ioBroker.InstanceObject[];
}

interface CreateInstanceOptions {
    instance?: number;
    ignoreIfExists?: boolean;
    enabled?: boolean;
    host?: string;
    port?: number;
}

/** js-controller waits 2 minutes for the other host of a redundant pair, in ms */
const OTHER_HOST_TIMEOUT = 130_000;

/**
 * CLI command to install and download adapters and create their instances
 */
export class Install {
    private readonly objects: ObjectsRedisClient;
    private readonly states: StatesRedisClient;
    private readonly processExit: ProcessExitCallback;
    private readonly params: Record<string, any>;
    private readonly tarballRegex: RegExp;
    private upload: Upload;
    private packetManager?: PacketManager;

    /**
     * @param options The states/objects clients, CLI parameters and the process-exit callback
     */
    constructor(options: CLIInstallOptions) {
        options = options || {};

        if (!options.states) {
            throw new Error('Invalid arguments: states is missing');
        }
        if (!options.objects) {
            throw new Error('Invalid arguments: objects is missing');
        }
        if (!options.processExit) {
            throw new Error('Invalid arguments: processExit is missing');
        }

        this.objects = options.objects;
        this.states = options.states;
        this.processExit = options.processExit;
        this.params = options.params || {};

        this.tarballRegex = /\/tarball\/[^/]+$/;

        this.upload = new Upload(options);
    }

    /**
     * Enables or disables given instances
     *
     * @param instances all instance objects
     * @param enabled if enable or disable
     */
    async enableInstances(instances: ioBroker.InstanceObject[], enabled: boolean): Promise<void> {
        if (instances?.length) {
            const ts = Date.now();
            for (const instance of instances) {
                const updatedObj = {
                    common: {
                        enabled,
                    },
                    ...tools.getCliObjectAuthor(),
                    ts,
                };
                console.log(`host.${hostname} Adapter "${instance._id}" is ${enabled ? 'started' : 'stopped.'}`);
                await this.objects.extendObject(instance._id, updatedObj);
            }
        }
    }

    /**
     * Stop the instances of an adapter on this host and wait until they have ended, if its files must not be replaced
     * while it runs: with the flag `stopBeforeUpdate`, and always on Windows because of issue #1436
     *
     * @param adapter adapter name
     * @param source repository entry of the adapter, if it is installed from there
     * @returns the stopped instances, they have to be enabled again after the installation
     */
    private async _stopBeforeUpdate(
        adapter: string,
        source?: ioBroker.RepositoryJsonAdapterContent,
    ): Promise<ioBroker.InstanceObject[]> {
        if (osPlatform !== 'win32' && !source?.stopBeforeUpdate) {
            // it is the installed version that has to be stopped, and only that one is known without a repository
            const installed = await this.objects.getObject(`system.adapter.${adapter}`);
            if (!installed?.common.stopBeforeUpdate) {
                return [];
            }
        }

        const instances = await this._getInstancesOfAdapter(adapter);
        await this.enableInstances(instances, false);

        for (const id of await waitForInstancesToStop(this.states, instances)) {
            console.warn(`host.${hostname} Adapter "${id}" is still running, it did not stop in time`);
        }

        return instances;
    }

    /**
     * Exit the process after a failed installation. The instances which were stopped for it are enabled again.
     *
     * @param options options of the packet
     * @param exitCode exit code of the process
     */
    private async _exitFailedInstall(options: CLIDownloadPacketOptions, exitCode: EXIT_CODES): Promise<void> {
        await this.enableInstances(options.stoppedList ?? [], true);
        return this.processExit(exitCode);
    }

    /**
     * Download given packet
     *
     * @param repoUrlOrRepo repository url or already the repository object
     * @param packetName name of the package to install
     * @param options options.stopDb will stop the db before upgrade ONLY use it for controller upgrade - db is gone afterwards, does not work with stoppedList
     * @param stoppedList list of stopped instances (as instance objects)
     */
    async downloadPacket(
        repoUrlOrRepo: string | undefined | ioBroker.RepositoryJson,
        packetName: string,
        options?: CLIDownloadPacketOptions,
        stoppedList?: ioBroker.InstanceObject[],
    ): Promise<DownloadPacketReturnObject> {
        if (!options || typeof options !== 'object') {
            options = {};
        }

        stoppedList ||= [];
        let sources: ioBroker.RepositoryJson;

        if (!repoUrlOrRepo || !tools.isObject(repoUrlOrRepo)) {
            sources = await getRepository({ repoName: repoUrlOrRepo, objects: this.objects });
        } else {
            sources = repoUrlOrRepo;
        }

        if (options.stopDb && stoppedList.length) {
            console.warn('[downloadPacket] stoppedList cannot be used if stopping of databases is requested');
            stoppedList = [];
        }

        const debug = process.argv.includes('--debug');

        let version;
        // check if the adapter has format adapter@1.0.0
        if (packetName.includes('@')) {
            const parts = packetName.split('@');
            packetName = parts[0];
            version = parts[1];
        } else {
            // always take a version from repository
            if ((sources[packetName] as ioBroker.RepositoryJsonAdapterContent)?.version) {
                version = (sources[packetName] as ioBroker.RepositoryJsonAdapterContent).version;
            } else {
                version = '';
            }
        }

        const source = sources[packetName] as ioBroker.RepositoryJsonAdapterContent;

        if (!source) {
            const errMessage = `Unknown packet name ${packetName}. Please install packages from outside the repository using "${tools.appNameLowerCase} url <url-or-package>"!`;
            console.error(`host.${hostname} ${errMessage}`);
            throw new IoBrokerError({
                code: EXIT_CODES.UNKNOWN_PACKET_NAME,
                message: errMessage,
            });
        }

        options.packetName = packetName;

        if (!stoppedList.length) {
            stoppedList = await this._stopBeforeUpdate(packetName, source);
        }
        options.stoppedList = stoppedList;

        if (options.reinstall) {
            const installedPacket = `${tools.appNameLowerCase}.${packetName}`;
            try {
                await this._npmUninstall(installedPacket, debug);
            } catch (e) {
                console.warn(`Could not uninstall npm packet "${installedPacket}": ${e.message}`);
            }
        }

        if (options.stopDb) {
            if (this.objects.destroy) {
                await this.objects.destroy();
                console.log('Stopped Objects DB');
            }
            if (this.states.destroy) {
                await this.states.destroy();
                console.log('Stopped States DB');
            }
        }

        // vendor packages could be scoped and thus differ in the package name
        const npmPacketName = source.packetName
            ? `${tools.appName.toLowerCase()}.${packetName}@npm:${source.packetName}`
            : `${tools.appName.toLowerCase()}.${packetName}`;

        // Install node modules
        await this._npmInstallWithCheck(`${npmPacketName}${version ? `@${version}` : ''}`, options, debug);

        return { packetName, stoppedList };
    }

    /**
     * Install npm module from url
     *
     * @param npmUrl parameter passed to `npm install <npmUrl>`
     * @param options additional packet download options
     * @param debug if debug output should be printed
     */
    private async _npmInstallWithCheck(
        npmUrl: string,
        options: CLIDownloadPacketOptions,
        debug: boolean,
    ): Promise<void | NpmInstallResult> {
        // Get npm version
        try {
            let npmVersion;
            try {
                npmVersion = child_process.execSync('npm -v', { encoding: 'utf8' });
                if (npmVersion) {
                    npmVersion = semver.valid(npmVersion.trim());
                }
                console.log(`NPM version: ${npmVersion}`);
            } catch (e) {
                console.error(`Error trying to check npm version: ${e.message}`);
            }

            if (!npmVersion) {
                console.error('!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!');
                console.error('Aborting install because the npm version could not be checked!');
                console.error('Please check that npm is installed correctly.');
                console.error(
                    `Use "npm install -g npm@${RECOMMENDED_NPM_VERSION}" or "npm install -g npm@latest" to install a supported version.`,
                );
                console.error(
                    'You need to make sure to repeat this step after installing an update to NodeJS and/or npm',
                );
                console.error('!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!');
                return this._exitFailedInstall(options, EXIT_CODES.INVALID_NPM_VERSION);
            } else if (semver.gte(npmVersion, '5.0.0') && semver.lt(npmVersion, '5.7.1')) {
                console.error('!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!');
                console.error('NPM 5 is only supported starting with version 5.7.1!');
                console.error(
                    `Please use "npm install -g npm@${RECOMMENDED_NPM_VERSION}" to upgrade npm to ${RECOMMENDED_NPM_VERSION}.x or `,
                );
                console.error('use "npm install -g npm@latest" to install a supported version of npm!');
                console.error(
                    'You need to make sure to repeat this step after installing an update to NodeJS and/or npm',
                );
                console.error('!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!');
                return this._exitFailedInstall(options, EXIT_CODES.INVALID_NPM_VERSION);
            }
        } catch (e) {
            console.error(`Could not check npm version: ${e.message}`);
            console.error('Assuming that correct version is installed.');
        }

        try {
            const result = await this._npmInstall({ npmUrl, options, debug, isRetry: false });
            if (result && !options.stopDb) {
                await this.#copyToOtherHost();
            }
            return result;
        } catch (e) {
            console.error(`Could not install ${npmUrl}: ${e.message}`);
        }
    }

    /**
     * On a redundant pair the other host copies the installed adapter. It has to be there before the database says that
     * this version is used: if this host fails, the other one goes on with its own files
     */
    async #copyToOtherHost(): Promise<void> {
        const { redundancy } = (await fs.readJSON(tools.getConfigFileName())) as ioBroker.IoBrokerJson;
        const host = `system.host.${hostname}`;
        if (!redundancy?.enabled || !(await this.states.getState(`${host}.alive`))?.val) {
            return;
        }
        console.log(`Copying the installed packages to the other host ${redundancy.main.partner}...`);
        const start = Date.now();
        const answer = await sendToHostFromCli<{ result?: 'ok'; error?: string }>(
            this.states,
            host,
            'redundancySyncAdapters',
            null,
            OTHER_HOST_TIMEOUT,
        );
        if (answer?.result) {
            console.log(`The other host has them after ${((Date.now() - start) / 1_000).toFixed(1)} s`);
        } else {
            console.warn(`The other host does not have them yet: ${answer?.error ?? 'js-controller does not answer'}`);
        }
    }

    /**
     * Extract the adapterName e.g. `hm-rpc` from url
     *
     * @param npmUrl url of the npm packet
     */
    private getAdapterNameFromUrl(npmUrl: string): string {
        npmUrl = npmUrl
            .replace(/\\/g, '/') // it could be the Windows path
            .replace(/\.git$/, '') // it could be https://github.com/ioBroker/ioBroker.NAME.git
            .toLowerCase();

        // If the user installed a git commit-ish, the url contains stuff that doesn't belong in a folder name
        // e.g. iobroker/iobroker.javascript#branch-name
        if (npmUrl.includes('#')) {
            npmUrl = npmUrl.substring(0, npmUrl.indexOf('#'));
        }
        if (npmUrl.includes('/') && !npmUrl.startsWith('@')) {
            // only scoped packages (e.g., @types/node) may have a slash in their path
            npmUrl = npmUrl.substring(npmUrl.lastIndexOf('/') + 1);
        }
        if (!npmUrl.startsWith('@')) {
            // it is a version, so cut off the version
            npmUrl = npmUrl.split('@')[0];
        }

        return npmUrl;
    }

    /**
     * Perform npm installation of given package
     *
     * @param installOptions options of package to install
     */
    private async _npmInstall(installOptions: NpmInstallOptions): Promise<void | NpmInstallResult> {
        const { npmUrl, debug, isRetry } = installOptions;
        let { options } = installOptions;

        if (!tools.isObject(options)) {
            options = {};
        }

        console.log(`Installing ${npmUrl}... (System call)`);

        const result = await tools.installNodeModule(npmUrl, { debug: !!debug });

        // code 1 is sometimes a real error and sometimes a strange error, where everything is installed but still the error
        const isSuccess =
            result.success ||
            (result.exitCode === 1 && !result.stderr.startsWith('npm ERR!') && !result.stderr.startsWith('npm error '));

        if (isSuccess) {
            // Determine where the packet would be installed if npm succeeds
            // TODO: There's probably a better way to figure this out
            let packetDirName: string;
            if (options.packetName) {
                packetDirName = `${tools.appName.toLowerCase()}.${options.packetName}`;
            } else {
                packetDirName = this.getAdapterNameFromUrl(npmUrl);
            }
            const installDir = tools.getAdapterDir(packetDirName);

            // inject the installedFrom information in io-package
            if (installDir && fs.existsSync(installDir)) {
                const ioPackPath = path.join(installDir, 'io-package.json');
                let ioPackContent: Record<string, any> | null;
                try {
                    ioPackContent = fs.readJSONSync(ioPackPath);
                } catch {
                    ioPackContent = null;
                }
                if (ioPackContent) {
                    ioPackContent.common = ioPackContent.common || {};
                    ioPackContent.common.installedFrom = npmUrl;
                    try {
                        fs.writeJsonSync(ioPackPath, ioPackContent, { encoding: 'utf8', spaces: 2 });
                    } catch {
                        // OK
                    }
                }
            } else {
                // npm exists with code 1 but adapter not installed
                console.error(result.stderr);
                console.error(`host.${hostname} Cannot install ${npmUrl}: ${result.exitCode}`);
                return this._exitFailedInstall(options, EXIT_CODES.CANNOT_INSTALL_NPM_PACKET);
            }

            // command succeeded
            return { _url: npmUrl, installDir: path.dirname(installDir) };
        }
        if (!isRetry && result.stderr.includes('ENOTEMPTY')) {
            return this.handleNpmNotEmptyError({ npmUrl, options, debug, result });
        }

        console.error(result.stderr);
        console.error(`host.${hostname} Cannot install ${npmUrl}: ${result.exitCode}`);
        return this._exitFailedInstall(options, EXIT_CODES.CANNOT_INSTALL_NPM_PACKET);
    }

    /**
     * Handle the NPM `ENOTEMPTY` error, by deleting different affected directories and retrying installation
     *
     * @param notEmptyErrorOptions options of package to install
     */
    private handleNpmNotEmptyError(
        notEmptyErrorOptions: NotEmptyErrorOptions,
    ): Promise<void | NpmInstallResult> | void {
        const { debug, npmUrl, options, result } = notEmptyErrorOptions;

        console.info('Try to solve ENOTEMPTY error automatically');

        const errorFilePath = result.stderr
            .split('\n')
            ?.find(line => line.startsWith('npm ERR! dest') || line.startsWith('npm error dest'))
            ?.split('dest')[1]
            .trim();

        const affectedNodeModulesPath = errorFilePath ? path.join(errorFilePath, '..') : undefined;

        if (affectedNodeModulesPath) {
            const parts = affectedNodeModulesPath.replace(/\\/g, '/').split('/');
            if (parts[parts.length - 1] === 'node_modules') {
                // node modules detected, so scan it for ".*-????????"
                let foundNpmGarbage = false;
                fs.readdirSync(affectedNodeModulesPath).forEach(file => {
                    if (file.match(/^\..*-[a-zA-Z0-9]{8}$/) && file !== '.local-chromium') {
                        fs.rmSync(path.join(affectedNodeModulesPath, file), { recursive: true, force: true });
                        foundNpmGarbage = true;
                        console.warn(`host.${hostname} deleted npm temp directory: "${file}")`);
                    }
                });

                if (foundNpmGarbage) {
                    return this._npmInstall({ npmUrl, options, debug, isRetry: true });
                }
            }
        }

        console.error('Could not handle ENOTEMPTY, because no deletable files were found');
        console.error(result.stderr);
        console.error(`host.${hostname} Cannot install ${npmUrl}: ${result.exitCode}`);
        return this._exitFailedInstall(options, EXIT_CODES.CANNOT_INSTALL_NPM_PACKET);
    }

    private async _npmUninstall(packageName: string, debug: boolean): Promise<void> {
        const result = await tools.uninstallNodeModule(packageName, { debug: !!debug });
        if (!result.success) {
            throw new Error(`host.${hostname}: Cannot uninstall ${packageName}: ${result.exitCode}`);
        }
    }

    // this command is executed always on THIS host
    private async _checkDependencies(
        deps: Dependencies,
        globalDeps: Dependencies,
        _options: Record<string, any>,
    ): Promise<void> {
        if (!deps && !globalDeps) {
            return;
        }

        deps = tools.parseDependencies(deps);
        globalDeps = tools.parseDependencies(globalDeps);

        // combine both dependencies
        const allDeps = { ...deps, ...globalDeps };

        // Get all installed adapters
        const objs = await this.objects.getObjectViewAsync('system', 'instance', {
            startkey: SYSTEM_ADAPTER_PREFIX,
            endkey: `${SYSTEM_ADAPTER_PREFIX}\u9999`,
        });

        if (objs.rows.length) {
            for (const dName in allDeps) {
                let isFound = false;

                if (dName === 'js-controller') {
                    const version = allDeps[dName];
                    // Check only if version not *, else we don't have to read io-pack unnecessarily
                    if (version !== '*') {
                        const packJson = fs.readJSONSync(`${tools.getControllerDir()}/package.json`);
                        if (!semver.satisfies(packJson.version, version, { includePrerelease: true })) {
                            console.error(
                                `host.${hostname} Invalid version of "${dName}". Installed "${packJson.version}", required "${version}"`,
                            );
                            return this.processExit(EXIT_CODES.INVALID_DEPENDENCY_VERSION);
                        }
                        isFound = true;
                    } else {
                        isFound = true;
                    }
                }

                if (!isFound) {
                    let gInstances: ioBroker.GetObjectViewItem<ioBroker.InstanceObject>[] = [];
                    let locInstances: ioBroker.GetObjectViewItem<ioBroker.InstanceObject>[] = [];
                    // if global dep get all instances of adapter
                    if (globalDeps[dName] !== undefined) {
                        gInstances = objs.rows.filter(obj => obj.value.common && obj.value.common.name === dName);
                    }
                    if (deps[dName] !== undefined) {
                        // local dependencies: get all instances on the same host
                        locInstances = objs.rows.filter(
                            obj =>
                                obj.value.common &&
                                obj.value.common.name === dName &&
                                tools.isInstanceAssignedToHost(obj.value, hostname),
                        );
                        if (locInstances.length === 0) {
                            console.error(`host.${hostname} Required dependency "${dName}" not found on this host.`);
                        }
                    }

                    // we check that all existing instances match - respect different versions for local and global deps
                    for (const instance of locInstances) {
                        const instanceVersion = instance.value.common.version;
                        if (
                            !semver.satisfies(instanceVersion, deps[dName], {
                                includePrerelease: true,
                            })
                        ) {
                            console.error(
                                `host.${hostname} Invalid version of "${dName}". Installed "${instanceVersion}", required "${deps[dName]}"`,
                            );
                            return this.processExit(EXIT_CODES.INVALID_DEPENDENCY_VERSION);
                        }
                        isFound = true;
                    }

                    for (const instance of gInstances) {
                        const instanceVersion = instance.value.common.version;
                        if (
                            !semver.satisfies(instanceVersion, globalDeps[dName], {
                                includePrerelease: true,
                            })
                        ) {
                            console.error(
                                `host.${hostname} Invalid version of "${dName}". Installed "${instanceVersion}", required "${globalDeps[dName]}"`,
                            );
                            return this.processExit(EXIT_CODES.INVALID_DEPENDENCY_VERSION);
                        }
                        isFound = true;
                    }
                }

                // if required dependency not found => install it
                if (!isFound) {
                    await this.createInstance(dName, _options);
                }
            }
        }
    }

    private async _uploadStaticObjects(adapter: string, _adapterConf?: Record<string, any>): Promise<void> {
        let adapterConf: Record<string, any>;
        if (!_adapterConf) {
            const adapterDir = tools.getAdapterDir(adapter);
            if (!adapterDir || !fs.existsSync(path.join(adapterDir, 'io-package.json'))) {
                const message = `Adapter directory "${adapterDir}" does not exists`;
                console.error(`host.${hostname} ${message}`);
                throw new Error(message);
            }
            try {
                adapterConf = await fs.readJSON(path.join(adapterDir, 'io-package.json'));
            } catch (e) {
                const message = `error reading io-package.json: ${e.message}`;
                console.error(`host.${hostname} ${message}`, adapter);
                throw new Error(message);
            }
        } else {
            adapterConf = _adapterConf;
        }

        let objs;
        if (adapterConf.objects && adapterConf.objects?.length > 0) {
            objs = adapterConf.objects;
        } else {
            objs = [];
        }

        // check if some dependencies are missing and install them if some found
        await this._checkDependencies(
            adapterConf.common.dependencies,
            adapterConf.common.globalDependencies,
            this.params,
        );
        adapterConf.common.installedVersion = adapterConf.common.version;

        if (adapterConf.common.news) {
            delete adapterConf.common.news; // remove this information as it will be taken from repo
        }

        objs.push({
            _id: `system.adapter.${adapterConf.common.name}`,
            type: 'adapter',
            common: adapterConf.common,
            native: adapterConf.native,
        });

        if (objs?.length) {
            for (let i = 0; i < objs.length; i++) {
                const obj = objs[i];
                tools.setCliObjectAuthor(obj);
                obj.ts = Date.now();

                try {
                    await this.objects.extendObject(obj._id, obj);
                } catch (err) {
                    console.error(`host.${hostname} error setObject ${obj._id} ${err.message}`);
                    return;
                }

                console.log(`host.${hostname} object ${obj._id} created/updated`);
            }
        }
    }

    /**
     * Installs given adapter
     *
     * @param adapter The adapter name
     * @param repoUrl Optional repository URL to install the adapter from
     * @param _installCount Internal recursion counter limiting the number of dependency installs
     */
    async installAdapter(adapter: string, repoUrl?: string, _installCount?: number): Promise<string | void> {
        _installCount = _installCount || 0;
        const fullName = adapter;
        if (adapter.includes('@')) {
            adapter = adapter.split('@')[0];
        }
        const adapterDir = tools.getAdapterDir(adapter);

        console.log(`host.${hostname} install adapter ${fullName}`);

        if (!adapterDir || !fs.existsSync(path.join(adapterDir, 'io-package.json'))) {
            if (_installCount === 2) {
                console.error(`host.${hostname} Cannot install ${adapter}`);
                return this.processExit(EXIT_CODES.CANNOT_INSTALL_NPM_PACKET);
            }
            _installCount++;

            const { stoppedList } = await this.downloadPacket(repoUrl, fullName);
            await this.installAdapter(adapter, repoUrl, _installCount);
            await this.enableInstances(stoppedList, true); // even if unlikely make sure to re-enable disabled instances
            return adapter;
        }
        let adapterConf: ioBroker.AdapterObject;
        try {
            adapterConf = fs.readJSONSync(path.join(adapterDir, 'io-package.json'));
        } catch (err) {
            console.error(`host.${hostname} error: reading io-package.json ${err.message}`);
            return this.processExit(EXIT_CODES.INVALID_IO_PACKAGE_JSON);
        }

        let packageJson: { engines?: { node?: string } } | null = null;
        try {
            // read directly from disk and not via require to allow "on the fly" updates of adapters.
            packageJson = await fs.readJSON(path.join(adapterDir, 'package.json'), 'utf8');
        } catch {
            console.error(`host.${hostname}: Cannot read and parse "${adapterDir}/package.json"`);
        }

        // Check if the operating system and the Node.js version are supported
        const problem = checkAdapterCompatibility({ ioPackage: adapterConf, packageJson });
        if (problem) {
            console.error(`host.${hostname} ${problem.message}`);
            return this.processExit(problem.exitCode);
        }

        if (adapterConf.common.osDependencies) {
            // install linux/osx libraries
            await this.installOSPackages(adapterConf.common.osDependencies);
        }

        await this.upload.uploadAdapter(adapter, true, true);
        await this.upload.uploadAdapter(adapter, false, true);
        await this.callInstallOfAdapter(adapter, adapterConf);
        await this._uploadStaticObjects(adapter);
        await this.upload.upgradeAdapterObjects(adapter);
        return adapter;
    }

    /**
     * Install the OS packages required by an adapter
     *
     * @param osDependencies The OS dependencies declared by the adapter, keyed by platform
     */
    async installOSPackages(osDependencies: NonNullable<ioBroker.AdapterCommon['osDependencies']>): Promise<void> {
        if (osPlatform in osDependencies) {
            try {
                this.packetManager = this.packetManager || new PacketManager();
                await this.packetManager.update();
                // @ts-expect-error we have checked that platform is a valid key
                await this.packetManager.install(osDependencies[osPlatform]);
            } catch (err) {
                console.error(`host.${hostname} Could not install required OS packages: ${err.message}`);
            }
        }
    }

    /**
     * Run the custom install script of an adapter if it defines one
     *
     * @param adapter The adapter name
     * @param config The adapter object containing the install configuration
     */
    async callInstallOfAdapter(adapter: string, config: ioBroker.AdapterObject): Promise<string | void> {
        if (config.common.install) {
            // Install node modules
            let cmd = 'node ';

            let fileFullName: string;
            try {
                fileFullName = await tools.resolveAdapterMainFile(adapter);
            } catch {
                return;
            }

            return new Promise(resolve => {
                cmd += `"${fileFullName}" --install`;
                console.log(`host.${hostname} command: ${cmd}`);
                const child = child_process.exec(cmd, { windowsHide: true });
                if (child.stderr) {
                    tools.pipeLinewise(child.stderr, process.stdout);
                }
                child.on('exit', () => resolve(adapter));
            });
        }
    }

    /**
     * Create adapter instance
     *
     * @param adapter The adapter name
     * @param options Additional instance creation options
     */
    async createInstance(adapter: string, options?: CreateInstanceOptions): Promise<void> {
        let ignoreIfExists = false;
        options = options || {};
        options.host = options.host || hostname;

        if (options.ignoreIfExists !== undefined) {
            ignoreIfExists = !!options.ignoreIfExists;
            delete options.ignoreIfExists;
        }

        let obj;
        let err;
        try {
            obj = await this.objects.getObject(`system.adapter.${adapter}`);
        } catch (_err) {
            err = _err;
        }
        // Adapter is not installed - install it now
        if (err || !obj || !obj.common.installedVersion) {
            await this.installAdapter(adapter);
            obj = await this.objects.getObject(`system.adapter.${adapter}`);
        }

        if (!obj) {
            console.error('Adapter object not found, cannot create instance');
            return void this.processExit(EXIT_CODES.ADAPTER_NOT_FOUND);
        }

        // Check if some web pages should be uploaded
        await this.upload.uploadAdapter(adapter, true, false);
        await this.upload.uploadAdapter(adapter, false, false);

        const res = await this.objects.getObjectViewAsync('system', 'instance', {
            startkey: `${SYSTEM_ADAPTER_PREFIX}${adapter}.`,
            endkey: `${SYSTEM_ADAPTER_PREFIX}${adapter}.\u9999`,
        });
        const systemConfig = await this.objects.getObject('system.config');
        const defaultLogLevel = systemConfig?.common?.defaultLogLevel;
        if (!res) {
            console.error(`host.${hostname} error: view instanceStats`);
            return this.processExit(EXIT_CODES.CANNOT_READ_INSTANCES);
        }

        // Count started instances
        if (obj.common.singleton && res.rows.length) {
            if (ignoreIfExists) {
                return;
            }
            console.error(`host.${hostname} error: this adapter does not allow multiple instances`);
            return this.processExit(EXIT_CODES.NO_MULTIPLE_INSTANCES_ALLOWED);
        }

        // check singletonHost one on host
        if (obj.common.singletonHost) {
            for (const row of res.rows) {
                if (tools.isInstanceAssignedToHost(row.value, hostname)) {
                    if (ignoreIfExists) {
                        return;
                    }
                    console.error(`host.${hostname} error: this adapter does not allow multiple instances on one host`);
                    return this.processExit(EXIT_CODES.NO_MULTIPLE_INSTANCES_ALLOWED_ON_HOST);
                }
            }
        }

        let instance: null | number = null;

        if (options.instance !== undefined) {
            instance = options.instance;
            // find max instance
            if (res.rows.find(obj => parseInt(obj.id.split('.').pop()!, 10) === instance)) {
                console.error(`host.${hostname} error: instance yet exists`);
                return this.processExit(EXIT_CODES.INSTANCE_ALREADY_EXISTS);
            }
        } else {
            // find max instance
            for (const row of res.rows) {
                const iInstance = parseInt(row.id.split('.').pop()!, 10);
                if (instance === null || iInstance > instance) {
                    instance = iInstance;
                }
            }
            if (instance === null) {
                instance = 0;
            } else {
                instance++;
            }
        }

        // We are now converting the adapter object to an instance object
        const instanceObj: ioBroker.InstanceObject = {
            ...obj,
            common: { ...obj.common, host: options.host },
            type: 'instance',
            _id: `system.adapter.${adapter}.${instance}`,
        };

        if (instanceObj.common.news) {
            delete instanceObj.common.news; // remove this information as it could be big, but it will be taken from repo
        }

        instanceObj.common.enabled =
            options.enabled === true || options.enabled === false
                ? options.enabled
                : instanceObj.common.enabled === true || instanceObj.common.enabled === false
                  ? instanceObj.common.enabled
                  : false;

        if (options.port) {
            instanceObj.native = instanceObj.native || {};
            instanceObj.native.port = options.port;
        }

        if (instanceObj.common.dataFolder && instanceObj.common.dataFolder.includes('%INSTANCE%')) {
            instanceObj.common.dataFolder = instanceObj.common.dataFolder.replace(/%INSTANCE%/g, instance.toString());
        }

        if (defaultLogLevel) {
            instanceObj.common.loglevel = defaultLogLevel;
        } else if (!instanceObj.common.loglevel) {
            instanceObj.common.loglevel = 'info';
        }

        console.log(`host.${hostname} create instance ${adapter}`);

        let objs: ioBroker.StateObject[];
        // Instances in mode "once" run like "schedule" ones: the host and the adapter write alive, sigKill, logLevel, ...
        if (!instanceObj.common.onlyWWW) {
            objs = tools.getInstanceIndicatorObjects(`${adapter}.${instance}`, instanceObj.common);
        } else {
            objs = [];
        }

        const adapterDir = tools.getAdapterDir(adapter);

        if (!adapterDir) {
            console.error(`host.${hostname} error: reading io-package.json ${err.message}`);
            return this.processExit(EXIT_CODES.INVALID_IO_PACKAGE_JSON);
        }

        if (fs.existsSync(path.join(adapterDir, 'www'))) {
            objs.push({
                _id: `system.adapter.${adapter}.upload`,
                type: 'state',
                common: {
                    name: `${adapter}.upload`,
                    type: 'number',
                    read: true,
                    write: false,
                    role: 'indicator.state',
                    unit: '%',
                    def: 0,
                    desc: 'Upload process indicator',
                },
                native: {},
            });
        }

        let adapterConf: Record<string, any>;

        try {
            adapterConf = fs.readJSONSync(path.join(adapterDir, 'io-package.json'));
        } catch (err) {
            console.error(`host.${hostname} error: reading io-package.json ${err.message}`);
            return this.processExit(EXIT_CODES.INVALID_IO_PACKAGE_JSON);
        }

        adapterConf.instanceObjects = adapterConf.instanceObjects || [];
        adapterConf.objects = adapterConf.objects || [];

        const defStates: Map<string, ioBroker.SettableState> = new Map();

        // Create only for this instance the predefined in io-package.json objects
        // It is not necessary to write "system.adapter.name.N." in the object '_id'
        for (const instanceObject of adapterConf.instanceObjects) {
            instanceObject._id = `${adapter}.${instance}${instanceObject._id ? `.${instanceObject._id}` : ''}`;

            if (instanceObject.common) {
                if (instanceObject.common.name) {
                    // if name has many languages
                    if (typeof instanceObject.common.name === 'object') {
                        Object.keys(instanceObject.common.name).forEach(
                            lang =>
                                (instanceObject.common.name[lang] = instanceObject.common.name[lang].replace(
                                    '%INSTANCE%',
                                    instance,
                                )),
                        );
                    } else {
                        instanceObject.common.name = instanceObject.common.name.replace('%INSTANCE%', instance);
                    }
                }
                if (instanceObject.common.desc) {
                    // if name has many languages
                    if (typeof instanceObject.common.desc === 'object') {
                        Object.keys(instanceObject.common.desc).forEach(
                            lang =>
                                (instanceObject.common.desc[lang] = instanceObject.common.desc[lang].replace(
                                    '%INSTANCE%',
                                    instance,
                                )),
                        );
                    } else {
                        instanceObject.common.desc = instanceObject.common.desc.replace('%INSTANCE%', instance);
                    }
                }
            }

            objs.push(instanceObject);
            if (instanceObject.common && instanceObject.common.def !== undefined) {
                defStates.set(instanceObject._id, {
                    val: instanceObject.common.def,
                });
            }
        }

        // upload all objects
        for (const obj of objs) {
            try {
                tools.validateGeneralObjectProperties(obj);
            } catch (e) {
                console.warn(`host.${hostname} Object ${obj._id} is invalid: ${e.message}`);
                continue;
            }

            tools.setCliObjectAuthor(obj);
            obj.ts = Date.now();
            try {
                await this.objects.setObjectAsync(obj._id, obj);
                console.log(`host.${hostname} object ${obj._id} created`);
            } catch (err) {
                console.error(`host.${hostname} error: ${err.message}`);
            }
        }

        // sets the default states if any given
        for (const [id, defState] of defStates) {
            defState.ack = true;
            defState.from = tools.getCliObjectFrom();
            try {
                await this.states.setStateAsync(id, defState);
                console.log(`host.${hostname} Set default value of ${id}: ${defState.val}`);
            } catch (err) {
                console.error(`host.${hostname} error: ${err.message}`);
            }
        }

        tools.setCliObjectAuthor(instanceObj);
        instanceObj.ts = Date.now();

        try {
            await this.objects.setObjectAsync(instanceObj._id, instanceObj);
            console.log(`host.${hostname} object ${instanceObj._id} created`);
        } catch (err) {
            console.error(`host.${hostname} error: ${err.message}`);
        }
    }

    /**
     * Enumerate all instances of an adapter
     *
     * @param knownObjIDs Accumulator of object IDs found so far
     * @param notDeleted Accumulator of object IDs that must not be deleted
     * @param adapter The adapter name
     * @param instance Optional instance number to restrict the search to
     */
    private async _enumerateAdapterInstances(
        knownObjIDs: string[],
        notDeleted: string[],
        adapter: string,
        instance?: number,
    ): Promise<void> {
        if (!notDeleted) {
            notDeleted = [];
        }

        // We need to filter the instances using RegExp, because the naive approach with startkey/endkey
        //   startkey: system.adapter.mqtt
        //   endkey: system.adapter.mqtt.\u9999
        // matches system.adapter.mqtt AND system.adapter.mqtt-client
        const instanceRegex =
            instance !== undefined
                ? new RegExp(`^system\\.adapter\\.${adapter}\\.${instance}$`)
                : new RegExp(`^system\\.adapter\\.${adapter}\\.\\d+$`);

        try {
            const doc = await this.objects.getObjectView('system', 'instance', {
                startkey: `system.adapter.${adapter}${instance !== undefined ? `.${instance}` : ''}`,
                endkey: `system.adapter.${adapter}${instance !== undefined ? `.${instance}` : ''}\u9999`,
            });

            // add non-duplicates to the list (if instance not given -> only for this host)
            const newObjIDs = doc.rows
                // only the ones with an ID ...
                .filter(row => !!row.value._id)
                //  ... that matches the pattern
                .filter(row => instanceRegex.test(row.value._id))
                // if instance given, also delete it from foreign host else only instance on this host
                .filter(row => {
                    if (
                        instance !== undefined ||
                        !row.value.common?.host ||
                        tools.isInstanceAssignedToHost(row.value, hostname)
                    ) {
                        return true;
                    }
                    if (!notDeleted.includes(row.value._id)) {
                        notDeleted.push(row.value._id);
                    }
                    return false;
                })
                .map(row => row.value._id)
                .filter(id => !knownObjIDs.includes(id));

            knownObjIDs.push(...newObjIDs);

            if (newObjIDs.length > 0) {
                console.log(
                    `host.${hostname} Counted ${newObjIDs.length} instances of ${adapter}${
                        instance !== undefined ? `.${instance}` : ''
                    }`,
                );
            }
        } catch (err) {
            err !== tools.ERRORS.ERROR_NOT_FOUND &&
                err.message !== tools.ERRORS.ERROR_NOT_FOUND &&
                console.error(`host.${hostname} error: ${err.message}`);
        }
    }

    /**
     * Enumerate all meta objects of an adapter
     *
     * @param knownObjIDs Accumulator of object IDs found so far
     * @param adapter The adapter name
     * @param metaFilesToDelete Accumulator of meta files that should be deleted
     */
    async _enumerateAdapterMeta(knownObjIDs: string[], adapter: string, metaFilesToDelete: string[]): Promise<void> {
        try {
            const doc = await this.objects.getObjectViewAsync('system', 'meta', {
                startkey: `${adapter}.`,
                endkey: `${adapter}.\u9999`,
            });

            if (doc.rows.length) {
                const adapterRegex = new RegExp(`^${adapter}\\.`);

                // add non-duplicates to the list
                const newObjs = doc.rows
                    .filter(row => row.value._id)
                    .map(row => row.value._id)
                    .filter(id => adapterRegex.test(id))
                    .filter(id => knownObjIDs.indexOf(id) === -1);
                knownObjIDs.push(...newObjs);
                // meta ids can also be present as files
                metaFilesToDelete.push(...newObjs);

                if (newObjs.length) {
                    console.log(`host.${hostname} Counted ${newObjs.length} meta of ${adapter}`);
                }
            }
        } catch (err) {
            err !== tools.ERRORS.ERROR_NOT_FOUND &&
                err.message !== tools.ERRORS.ERROR_NOT_FOUND &&
                console.error(`host.${hostname} error: ${err.message}`);
        }
    }

    private async _enumerateAdapters(
        knownObjIDs: string[],
        adapter: string,
    ): Promise<EXIT_CODES.CANNOT_DELETE_NON_DELETABLE | EXIT_CODES.NO_ERROR | void> {
        // This does not really enumerate the adapters, but finds the adapter object
        // if it exists and adds it to the list
        try {
            const obj = await this.objects.getObjectAsync(`system.adapter.${adapter}`);
            if (obj) {
                if (obj.common && obj.common.nondeletable) {
                    // If the adapter is non-deletable, mark it as not installed
                    console.log(
                        `host.${hostname} Adapter ${adapter} cannot be deleted completely, because it is marked non-deletable.`,
                    );
                    obj.common.installedVersion = '';
                    tools.setCliObjectAuthor(obj);
                    obj.ts = Date.now();
                    await this.objects.setObjectAsync(obj._id, obj);

                    return EXIT_CODES.CANNOT_DELETE_NON_DELETABLE;
                }
                // The adapter is deletable, remember it for deletion
                knownObjIDs.push(obj._id);
                console.log(`host.${hostname} Counted 1 adapter for ${adapter}`);

                return EXIT_CODES.NO_ERROR;
            }
        } catch (err) {
            console.error(`host.${hostname} Cannot enumerate adapters: ${err.message}`);
        }
    }

    /**
     * Enumerates the devices of an adapter (or instance)
     *
     * @param knownObjIDs The already known object ids
     * @param adapter The adapter to enumerate the devices for
     * @param instance The instance to enumerate the devices for (optional)
     */
    private async _enumerateAdapterDevices(knownObjIDs: string[], adapter: string, instance?: number): Promise<void> {
        const adapterRegex = new RegExp(`^${adapter}${instance !== undefined ? `\\.${instance}` : ''}\\.`);

        try {
            const doc = await this.objects.getObjectViewAsync('system', 'device', {
                startkey: `${adapter}${instance !== undefined ? `.${instance}` : ''}`,
                endkey: `${adapter}${instance !== undefined ? `.${instance}` : ''}\u9999`,
            });

            if (doc.rows.length) {
                // add non-duplicates to the list
                const newObjs = doc.rows
                    .filter(row => row.value._id)
                    .map(row => row.value._id)
                    .filter(id => adapterRegex.test(id))
                    .filter(id => !knownObjIDs.includes(id));

                knownObjIDs.push(...newObjs);
                if (newObjs.length > 0) {
                    console.log(
                        `host.${hostname} Counted ${newObjs.length} devices of ${adapter}${
                            instance !== undefined ? `.${instance}` : ''
                        }`,
                    );
                }
            }
        } catch (err) {
            err !== tools.ERRORS.ERROR_NOT_FOUND &&
                err.message !== tools.ERRORS.ERROR_NOT_FOUND &&
                console.error(`host.${hostname} error: ${err.message}`);
        }
    }

    /**
     * Enumerates the channels of an adapter (or instance)
     *
     * @param knownObjIDs The already known object ids
     * @param adapter The adapter to enumerate the channels for
     * @param instance The instance to enumerate the channels for (optional)
     */
    private async _enumerateAdapterChannels(knownObjIDs: string[], adapter: string, instance?: number): Promise<void> {
        const adapterRegex = new RegExp(`^${adapter}${instance !== undefined ? `\\.${instance}` : ''}\\.`);
        try {
            const doc = await this.objects.getObjectViewAsync('system', 'channel', {
                startkey: `${adapter}${instance !== undefined ? `.${instance}` : ''}`,
                endkey: `${adapter}${instance !== undefined ? `.${instance}` : ''}\u9999`,
            });

            if (doc.rows.length) {
                // add non-duplicates to the list
                const newObjs = doc.rows
                    .filter(row => row.value._id)
                    .map(row => row.value._id)
                    .filter(id => adapterRegex.test(id))
                    .filter(id => !knownObjIDs.includes(id));

                knownObjIDs.push(...newObjs);
                if (newObjs.length > 0) {
                    console.log(
                        `host.${hostname} Counted ${newObjs.length} channels of ${adapter}${
                            instance !== undefined ? `.${instance}` : ''
                        }`,
                    );
                }
            }
        } catch (err) {
            err !== tools.ERRORS.ERROR_NOT_FOUND &&
                err.message !== tools.ERRORS.ERROR_NOT_FOUND &&
                console.error(`host.${hostname} error: ${err.message}`);
        }
    }

    /**
     * Enumerates the states of an adapter (or instance)
     *
     * @param knownObjIDs The already known object ids
     * @param adapter The adapter to enumerate the states for
     * @param instance The instance to enumerate the states for (optional)
     */
    async _enumerateAdapterStateObjects(knownObjIDs: string[], adapter: string, instance?: number): Promise<void> {
        const adapterRegex = new RegExp(`^${adapter}${instance !== undefined ? `\\.${instance}` : ''}\\.`);
        const sysAdapterRegex = new RegExp(
            `^system\\.adapter\\.${adapter}${instance !== undefined ? `\\.${instance}` : ''}\\.`,
        );

        try {
            let doc = await this.objects.getObjectViewAsync('system', 'state', {
                startkey: `${adapter}${instance !== undefined ? `.${instance}` : ''}`,
                endkey: `${adapter}${instance !== undefined ? `.${instance}` : ''}\u9999`,
            });

            if (doc.rows.length) {
                // add non-duplicates to the list
                const newObjs = doc.rows
                    .filter(row => row.value._id)
                    .map(row => row.value._id)
                    .filter(id => adapterRegex.test(id))
                    .filter(id => !knownObjIDs.includes(id));

                knownObjIDs.push(...newObjs);

                if (newObjs.length > 0) {
                    console.log(
                        `host.${hostname} Counted ${newObjs.length} states of ${adapter}${
                            instance !== undefined ? `.${instance}` : ''
                        }`,
                    );
                }
            }

            doc = await this.objects.getObjectViewAsync('system', 'state', {
                startkey: `system.adapter.${adapter}${instance !== undefined ? `.${instance}` : ''}`,
                endkey: `system.adapter.${adapter}${instance !== undefined ? `.${instance}` : ''}\u9999`,
            });

            if (doc.rows.length) {
                // add non-duplicates to the list
                const newObjs = doc.rows
                    .filter(row => row.value._id)
                    .map(row => row.value._id)
                    .filter(id => sysAdapterRegex.test(id))
                    .filter(id => !knownObjIDs.includes(id));

                knownObjIDs.push(...newObjs);

                if (newObjs.length > 0) {
                    console.log(
                        `host.${hostname} Counted ${newObjs.length} states of system.adapter.${adapter}${
                            instance !== undefined ? `.${instance}` : ''
                        }`,
                    );
                }
            }
        } catch (err) {
            err !== tools.ERRORS.ERROR_NOT_FOUND &&
                err.message !== tools.ERRORS.ERROR_NOT_FOUND &&
                console.error(`host.${hostname} error: ${err.message}`);
        }
    }

    /**
     * Enumerates the docs of an adapter (or instance)
     *
     * @param knownObjIDs The already known object ids
     * @param adapter The adapter to enumerate the states for
     * @param instance The instance to enumerate the states for (optional)
     */
    private async _enumerateAdapterDocs(knownObjIDs: string[], adapter: string, instance?: number): Promise<void> {
        const adapterRegex = new RegExp(`^${adapter}${instance !== undefined ? `\\.${instance}` : ''}\\.`);
        const sysAdapterRegex = new RegExp(
            `^system\\.adapter\\.${adapter}${instance !== undefined ? `\\.${instance}` : ''}\\.`,
        );

        try {
            const doc = await this.objects.getObjectListAsync({ include_docs: true });
            if (doc.rows.length) {
                // add non-duplicates to the list
                const newObjs = doc.rows
                    .map(row => row.value._id)
                    .filter(id => adapterRegex.test(id) || sysAdapterRegex.test(id))
                    .filter(id => !knownObjIDs.includes(id));

                knownObjIDs.push(...newObjs);
                if (newObjs.length > 0) {
                    console.log(
                        `host.${hostname} Counted ${newObjs.length} objects of ${adapter}${
                            instance !== undefined ? `.${instance}` : ''
                        }`,
                    );
                }
            }
        } catch (err) {
            err !== tools.ERRORS.ERROR_NOT_FOUND &&
                err.message !== tools.ERRORS.ERROR_NOT_FOUND &&
                console.error(`host.${hostname} error: ${err.message}`);
        }
    }

    /**
     * Enumerate all state IDs of an adapter (or instance)
     *
     * @param knownStateIDs Accumulator of state IDs found so far
     * @param adapter The adapter name
     * @param instance Optional instance number to restrict the search to
     */
    async _enumerateAdapterStates(knownStateIDs: string[], adapter: string, instance?: number): Promise<void> {
        for (const pattern of [
            `io.${adapter}.${instance !== undefined ? `${instance}.` : ''}*`,
            `messagebox.${adapter}.${instance !== undefined ? `${instance}.` : ''}*`,
            `log.${adapter}.${instance !== undefined ? `${instance}.` : ''}*`,
            `${adapter}.${instance !== undefined ? `${instance}.` : ''}*`,
            `system.adapter.${adapter}.${instance !== undefined ? `${instance}.` : ''}*`,
        ]) {
            try {
                const ids = await this.states.getKeys(pattern);
                if (ids?.length) {
                    // add non-duplicates to the list
                    const newStates = ids.filter(id => !knownStateIDs.includes(id));

                    knownStateIDs.push(...newStates);

                    if (newStates.length) {
                        console.log(`host.${hostname} Counted ${newStates.length} states (${pattern}) from states`);
                    }
                }
            } catch (err) {
                console.error(`host.${hostname} Cannot get keys async: ${err.message}`);
            }
        }
    }

    /**
     * delete WWW pages, objects and meta files
     *
     * @param adapter The adapter name
     * @param metaFilesToDelete The meta files that should be deleted
     */
    private async _deleteAdapterFiles(adapter: string, metaFilesToDelete: string[]): Promise<void> {
        // special files, which are not meta (vis widgets), combined with meta object ids
        const filesToDelete: { id: string; name?: string }[] = [
            { id: 'vis', name: `widgets/${adapter}` },
            { id: 'vis', name: `widgets/${adapter}.html` },
            { id: 'vis-2', name: `widgets/${adapter}` },
            { id: 'vis-2', name: `widgets/${adapter}.html` },
            { id: adapter },
            { id: `${adapter}.admin` },
            ...metaFilesToDelete.map(id => ({ id })),
        ];

        for (const file of filesToDelete) {
            const id = typeof file === 'object' ? file.id : file;
            try {
                await this.objects.unlinkAsync(id, file.name ?? '');
                console.log(`host.${hostname} file ${id + (file.name ? `/${file.name}` : '')} deleted`);
            } catch (err) {
                err !== tools.ERRORS.ERROR_NOT_FOUND &&
                    err.message !== tools.ERRORS.ERROR_NOT_FOUND &&
                    console.error(`host.${hostname} Cannot delete ${id} files folder: ${err.message}`);
            }
        }

        for (const objId of [adapter, `${adapter}.admin`]) {
            try {
                await this.objects.delObjectAsync(objId);
                console.log(`host.${hostname} object ${objId} deleted`);
            } catch (err) {
                err !== tools.ERRORS.ERROR_NOT_FOUND &&
                    err.message !== tools.ERRORS.ERROR_NOT_FOUND &&
                    console.error(`host.${hostname} cannot delete objects: ${err.message}`);
            }
        }
    }

    private async _deleteAdapterStates(stateIDs: string[]): Promise<void> {
        if (stateIDs.length > 1_000) {
            console.log(`host.${hostname} Deleting ${stateIDs.length} state(s). Be patient...`);
        } else if (stateIDs.length) {
            console.log(`host.${hostname} Deleting ${stateIDs.length} state(s).`);
        }

        while (stateIDs.length > 0) {
            if (stateIDs.length % 200 === 0) {
                // write a progress report
                console.log(`host.${hostname}: Only ${stateIDs.length} states left to be deleted.`);
            }
            // try to delete the current state
            try {
                await this.states.delState(stateIDs.pop()!);
            } catch (e) {
                // yep, that works!
                e !== tools.ERRORS.ERROR_NOT_FOUND &&
                    e.message !== tools.ERRORS.ERROR_NOT_FOUND &&
                    console.error(`host.${hostname} Cannot delete states: ${e.message}`);
            }
        }
    }

    private async _deleteAdapterObjects(objIDs: string[]): Promise<void> {
        if (objIDs.length > 1_000) {
            console.log(`host.${hostname} Deleting ${objIDs.length} object(s). Be patient...`);
        } else if (objIDs.length) {
            console.log(`host.${hostname} Deleting ${objIDs.length} object(s).`);
        }

        let allEnums;

        if (objIDs.length > 1) {
            try {
                // cache all enums, else it will be slow to delete many objects
                allEnums = await tools.getAllEnums(this.objects);
            } catch (e) {
                console.error(`host.${hostname}: Could not retrieve all enums: ${e.message}`);
            }
        }

        while (objIDs.length > 0) {
            if (objIDs.length % 200 === 0) {
                // write a progress report
                console.log(`host.${hostname}: Only ${objIDs.length} objects left to be deleted.`);
            }
            // try to delete the current object
            try {
                const id = objIDs.pop()!;
                await this.objects.delObjectAsync(id);
                await tools.removeIdFromAllEnums(this.objects, id, allEnums);
            } catch (e) {
                if (e !== tools.ERRORS.ERROR_NOT_FOUND && e.message !== tools.ERRORS.ERROR_NOT_FOUND) {
                    console.error(`host.${hostname} cannot delete objects: ${e.message}`);
                }
            }
        }
    }

    /**
     * Deletes given adapter from filesystem and removes all instances
     *
     * @param adapter adapter name
     */
    async deleteAdapter(adapter: string): Promise<EXIT_CODES> {
        const knownObjectIDs: string[] = [];
        const metaFilesToDelete: string[] = [];
        const notDeletedObjectIDs: string[] = [];
        const knownStateIDs: string[] = [];
        let resultCode = EXIT_CODES.NO_ERROR;

        const _uninstallNpm = async (): Promise<void> => {
            try {
                // find the adapter's io-package.json
                const adapterNpm = `${tools.appName.toLowerCase()}.${adapter}`;
                const ioPackPath = require.resolve(`${adapterNpm}/io-package.json`);
                const ioPack = await fs.readJSON(ioPackPath);

                if (!ioPack.common || !ioPack.common.nondeletable) {
                    await this._npmUninstall(adapterNpm, false);
                    // the adapter is not installed on this host anymore
                    await this._deleteHostAdapterObject(adapter);

                    // after uninstalling, we have to restart the defined adapters
                    if (ioPack.common.restartAdapters) {
                        if (!Array.isArray(ioPack.common.restartAdapters)) {
                            // it's not an array, now it can only be a single adapter as string
                            if (typeof ioPack.common.restartAdapters !== 'string') {
                                return;
                            }
                            ioPack.common.restartAdapters = [ioPack.common.restartAdapters];
                        }
                        if (ioPack.common.restartAdapters.length && ioPack.common.restartAdapters[0]) {
                            const instances = await tools.getAllInstances(ioPack.common.restartAdapters, this.objects);
                            if (instances?.length) {
                                for (const instance of instances) {
                                    const obj = await this.objects.getObjectAsync(instance);
                                    // if instance is enabled
                                    if (obj?.common?.enabled) {
                                        try {
                                            obj.common.enabled = false; // disable instance
                                            tools.setCliObjectAuthor(obj);
                                            obj.ts = Date.now();

                                            await this.objects.setObjectAsync(obj._id, obj);

                                            obj.common.enabled = true; // enable instance

                                            tools.setCliObjectAuthor(obj);
                                            obj.ts = Date.now();

                                            await this.objects.setObjectAsync(obj._id, obj);
                                            console.log(`Adapter "${obj._id}" restarted.`);
                                        } catch (err) {
                                            console.error(`Cannot restart adapter "${obj._id}": ${err.message}`);
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            } catch (e) {
                console.error(`Error deleting adapter ${adapter} from disk: ${e.message}`);
                console.error(`You might have to delete it yourself!`);
            }
        };

        try {
            // detect if all instances on this host, if not so the www and admin must not be deleted
            await this._enumerateAdapterInstances(knownObjectIDs, notDeletedObjectIDs, adapter);

            if (notDeletedObjectIDs.length) {
                // just delete all instances on this host and then delete npm
                for (const knownObjectID of knownObjectIDs) {
                    await this.deleteInstance(adapter, parseInt(knownObjectID.split('.').pop()!));
                }

                // remove adapter from custom
                await this._removeCustomFromObjects([adapter]);
                await _uninstallNpm();
                await this._removePythonEnvironment(adapter);
            } else {
                // we are not allowed to delete the last instance if another instance depends on us
                const dependentInstance = await this._hasDependentInstances(adapter);

                if (dependentInstance) {
                    console.log(
                        `Cannot remove adapter "${adapter}", because instance "${dependentInstance}" depends on it!`,
                    );
                    return EXIT_CODES.CANNOT_DELETE_DEPENDENCY;
                }

                const instances = knownObjectIDs.map(id => `${adapter}.${id.split('.').pop()}`);
                await this._enumerateAdapterMeta(knownObjectIDs, adapter, metaFilesToDelete);
                resultCode = (await this._enumerateAdapters(knownObjectIDs, adapter)) || resultCode;

                await this._enumerateAdapterDevices(knownObjectIDs, adapter);
                await this._enumerateAdapterChannels(knownObjectIDs, adapter);
                await this._enumerateAdapterStateObjects(knownObjectIDs, adapter);
                await this._enumerateAdapterStates(knownStateIDs, adapter);
                await this._enumerateAdapterDocs(knownObjectIDs, adapter);
                await this._deleteAdapterFiles(adapter, metaFilesToDelete);
                await this._deleteAdapterObjects(knownObjectIDs);
                await this._deleteAdapterStates(knownStateIDs);
                // this path removes the instance objects itself instead of going through deleteInstance,
                // so the registry entries of every instance of the adapter have to be freed here as well
                await this._freeUsedResources(adapter);

                if (this.params.custom) {
                    // remove adapter from custom
                    await this._removeCustomFromObjects([...instances, adapter]);
                }

                await _uninstallNpm();
                await this._removePythonEnvironment(adapter);
            }
        } catch (e) {
            console.error(`There was an error uninstalling ${adapter} on ${hostname}: ${e.message}`);
        }

        return resultCode;
    }

    /**
     * Delete the adapter object of this host, `system.host.<hostname>.adapter.<adapter>`, which says that the adapter
     * is installed here and in which version
     *
     * It was never deleted: the list of objects to delete had `system.host.<hostname>.adapters.<adapter>`, which does
     * not exist. So the object stayed after the adapter was gone, and the audit log of the host could not tell that.
     *
     * @param adapter adapter name, e.g. "mqtt"
     */
    private async _deleteHostAdapterObject(adapter: string): Promise<void> {
        const id = `system.host.${hostname}.adapter.${adapter}`;
        try {
            await this.objects.delObjectAsync(id);
        } catch (e) {
            if (e.message !== tools.ERRORS.ERROR_NOT_FOUND) {
                console.error(`host.${hostname} Cannot delete "${id}": ${e.message}`);
            }
        }
    }

    /**
     * Remove the virtual environment a Python adapter leaves behind in the data directory
     *
     * Host-local state like `node_modules` - rebuildable, but easily a few hundred megabytes - so it goes when
     * the adapter goes. Deliberately not part of the npm uninstall: that one starts by resolving the adapter's
     * `io-package.json`, so for a half-removed installation, where the package directory is already gone, it
     * throws before ever getting here - and that is precisely the case which leaves the environment behind with
     * nothing pointing at it.
     *
     * Removed without looking at `common.platform` for the same reason: the directory only exists for Python
     * adapters, and the `io-package.json` that would say so may no longer be there.
     *
     * @param adapter adapter name, e.g. "pyexample"
     */
    private async _removePythonEnvironment(adapter: string): Promise<void> {
        try {
            const pythonEnvDir = tools.getPythonEnvDir(adapter);

            if (await fs.pathExists(pythonEnvDir)) {
                await fs.remove(pythonEnvDir);
                console.log(`host.${hostname} Python environment "${pythonEnvDir}" deleted`);
            }
        } catch (e) {
            console.error(`Cannot delete the Python environment of ${adapter}: ${e.message}`);
        }
    }

    /**
     * Deletes given instance of an adapter
     *
     * @param adapter adapter name like hm-rpc
     * @param instance e.g. 1, if undefined deletes all instances
     */
    async deleteInstance(adapter: string, instance?: number): Promise<void | EXIT_CODES.CANNOT_DELETE_DEPENDENCY> {
        const knownObjectIDs: string[] = [];
        const knownStateIDs: string[] = [];

        // we are not allowed to delete the last instance if another instance depends on us
        const dependentInstance = await this._hasDependentInstances(adapter, instance);

        if (dependentInstance) {
            console.log(
                `Cannot remove instance "${adapter}.${instance}", because instance "${dependentInstance}" depends on it!`,
            );
            return EXIT_CODES.CANNOT_DELETE_DEPENDENCY;
        }

        await this._removeInstancesInstalledNodeModules(adapter, instance);

        await this._enumerateAdapterInstances(knownObjectIDs, [], adapter, instance);
        await this._enumerateAdapterDevices(knownObjectIDs, adapter, instance);
        await this._enumerateAdapterChannels(knownObjectIDs, adapter, instance);
        await this._enumerateAdapterStateObjects(knownObjectIDs, adapter, instance);
        await this._enumerateAdapterStates(knownStateIDs, adapter, instance);
        await this._enumerateAdapterDocs(knownObjectIDs, adapter, instance);

        await this._deleteAdapterObjects(knownObjectIDs);
        await this._deleteAdapterStates(knownStateIDs);
        await this._freeUsedResources(adapter, instance);
        if (this.params.custom) {
            // delete instance from custom
            await this._removeCustomFromObjects([`${adapter}.${instance}`]);
        }
    }

    /**
     * Free all exclusive resources (serial ports, TCP/UDP ports, ...) the given instance(s) had registered.
     *
     * This is needed because an instance can be deleted via the CLI while a js-controller is not running: it
     * cannot notice that the instance object disappeared, so its `system.host.<host>.usedResources.<type>`
     * states would keep listing the resources of an instance that no longer exists.
     *
     * Hosts that are running are deliberately skipped. Such a host cleans its own registry up when it sees the
     * instance object being deleted, and it holds the registry in memory: it rewrites the state from that copy
     * on its next change, which would silently undo a write made here.
     *
     * @param adapter adapter name, e.g. "mqtt"
     * @param instance instance number; if undefined, all instances of the adapter are freed
     */
    private async _freeUsedResources(adapter: string, instance?: number): Promise<void> {
        const matches = (namespace: string): boolean =>
            instance !== undefined ? namespace === `${adapter}.${instance}` : namespace.startsWith(`${adapter}.`);

        let keys: string[] | null | undefined;
        try {
            keys = await this.states.getKeys('system.host.*.usedResources.*');
        } catch (e) {
            console.warn(`Cannot read the used resources registry: ${e.message}`);
            return;
        }
        if (!keys?.length) {
            return;
        }

        const hostPrefix = 'system.host.';
        const registryMarker = '.usedResources.';
        /** whether a host is currently running, queried once per host */
        const hostIsRunning = new Map<string, boolean>();

        for (const id of keys) {
            const markerIndex = id.lastIndexOf(registryMarker);
            if (!id.startsWith(hostPrefix) || markerIndex <= hostPrefix.length) {
                continue;
            }
            const host = id.substring(hostPrefix.length, markerIndex);

            let isRunning = hostIsRunning.get(host);
            if (isRunning === undefined) {
                try {
                    const aliveState = await this.states.getState(`${hostPrefix}${host}.alive`);
                    isRunning = aliveState?.val === true;
                } catch (e) {
                    // if it cannot be determined, assume the host is running: leaving an entry behind is
                    // harmless (its controller drops it on the next start) while fighting a live controller
                    // over the same state is not
                    console.warn(`Cannot check whether host "${host}" is running: ${e.message}`);
                    isRunning = true;
                }
                hostIsRunning.set(host, isRunning);
            }

            if (isRunning) {
                continue;
            }

            try {
                const state = await this.states.getState(id);
                if (!state || typeof state.val !== 'string' || !state.val) {
                    continue;
                }
                const parsed: unknown = JSON.parse(state.val);
                if (!Array.isArray(parsed)) {
                    continue;
                }
                const original = parsed as { instance?: unknown }[];
                // keep anything that is malformed: it cannot be attributed to the deleted instance, and one
                // broken entry must not stop the cleanup of the sound ones in the same state
                const filtered = original.filter(
                    entry => typeof entry?.instance !== 'string' || !matches(entry.instance),
                );
                if (filtered.length !== original.length) {
                    await this.states.setStateAsync(id, { val: JSON.stringify(filtered), ack: true });
                }
            } catch (e) {
                console.warn(`Cannot free the used resources in "${id}": ${e.message}`);
            }
        }
    }

    /**
     * Remove all node modules that has been installed by this instance
     *
     * @param adapter adapter name like hm-rpc
     * @param instance e.g. 1, if undefined deletes all instances
     */
    private async _removeInstancesInstalledNodeModules(adapter: string, instance?: number): Promise<void> {
        const packJson = fs.readJSONSync(path.join(tools.getRootDir(), 'package.json'));
        const regex = new RegExp(
            `^@${tools.appNameLowerCase}-${adapter}.${instance !== undefined ? instance : '\\d+'}\\/.*`,
            'g',
        );

        for (const packageName of Object.keys(packJson.dependencies)) {
            if (regex.test(packageName)) {
                console.log(`host.${hostname} Removing package ${packageName}`);
                await this._npmUninstall(packageName, true);
            }
        }
    }

    /**
     * Removes the custom attribute of the provided adapter/instance
     *
     * @param ids - id of the adapter/instance to check for
     */
    private async _removeCustomFromObjects(ids: string[]): Promise<void> {
        // get all objects that have a custom attribute
        const res = await this.objects.getObjectViewAsync('system', 'custom', {
            startkey: '',
            endkey: '\u9999',
        });

        if (res && res.rows) {
            for (const row of res.rows) {
                let obj;
                for (const id of ids) {
                    if (Object.prototype.hasOwnProperty.call(row.value, id)) {
                        if (!obj) {
                            obj = await this.objects.getObjectAsync(row.id);
                        }

                        if (obj?.common?.custom) {
                            // setObject restores a missing custom entry from the stored object, only null deletes it
                            obj.common.custom[id] = null;
                        }
                    }
                }

                if (obj) {
                    // if we have removed a custom attribute, set it to db
                    await this.objects.setObjectAsync(row.id, obj);
                }
            }
        }
    }

    /**
     * Read a JSON file of a GitHub repository at the given commit
     *
     * @param user GitHub user or organization
     * @param repo repository name
     * @param commit commit hash, branch or tag
     * @param fileName file in the root of the repository
     * @returns the parsed file, or `null` if it cannot be read
     */
    private async _readGitHubJson<T>(user: string, repo: string, commit: string, fileName: string): Promise<T | null> {
        try {
            const result = await axios(
                `https://raw.githubusercontent.com/${user}/${repo}/${encodeURIComponent(commit)}/${fileName}`,
                {
                    headers: { 'User-Agent': 'ioBroker Adapter install' },
                    timeout: 10_000,
                    validateStatus: status => status === 200,
                    responseType: 'json',
                },
            );
            return result.data && typeof result.data === 'object' ? (result.data as T) : null;
        } catch {
            return null;
        }
    }

    /**
     * Check an adapter on GitHub before it is installed from there: `common.nogit`, the operating system and the
     * Node.js version, from its `io-package.json` and `package.json` at the commit to be installed
     *
     * Without these checks the adapter would be installed first and fail later, e.g. because files that only the
     * npm package contains are missing.
     *
     * @param user GitHub user or organization
     * @param repo repository name
     * @param commit commit hash, branch or tag; without it the default branch, which npm installs then as well
     * @returns the problem that prevents the installation, or `null`
     */
    private async _checkGitHubAdapter(
        user: string,
        repo: string,
        commit: string | undefined,
    ): Promise<AdapterCompatibilityProblem | null> {
        const ref = commit || 'HEAD';
        const [ioPackage, packageJson] = await Promise.all([
            this._readGitHubJson<ioBroker.AdapterObject>(user, repo, ref, 'io-package.json'),
            this._readGitHubJson<{ engines?: { node?: string } }>(user, repo, ref, 'package.json'),
        ]);
        if (!ioPackage?.common) {
            console.warn(
                `host.${hostname} Cannot read io-package.json of ${user}/${repo} from GitHub: whether the adapter can be installed from GitHub is not checked`,
            );
            return null;
        }
        return checkAdapterCompatibility({ ioPackage, packageJson, fromGitHub: true });
    }

    /**
     * Installs an adapter from given url
     *
     * @param url url to install adapter from
     * @param name package name
     */
    async installAdapterFromUrl(url: string, name: string): Promise<void> {
        // If the user provided a URL, try to parse it into known ways to represent a GitHub URL
        let parsedUrl;
        try {
            parsedUrl = new URL(url);
        } catch {
            /* ignore, not a valid URL */
        }

        const debug = process.argv.includes('--debug');

        // the GitHub repository and commit to install, to check the adapter before it is installed
        let github: { user: string; repo: string; commit?: string } | null = null;

        if (parsedUrl && parsedUrl.hostname === 'github.com') {
            if (!tools.isGithubPathname(parsedUrl.pathname)) {
                return console.error(`Cannot install from GitHub. Invalid URL ${url}`);
            }

            // This is a URL we can parse
            // @ts-expect-error check if type check above is enough
            const { repo, user, commit } = tools.parseGithubPathname(parsedUrl.pathname);

            github = { user, repo, commit };

            if (!commit) {
                // No commit given, try to get it from the API
                try {
                    const result = await axios(`http://api.github.com/repos/${user}/${repo}/commits`, {
                        headers: {
                            'User-Agent': 'ioBroker Adapter install',
                            // @ts-expect-error should be okay...
                            validateStatus: status => status === 200,
                        },
                    });
                    if (result.data && Array.isArray(result.data) && result.data.length >= 1 && result.data[0].sha) {
                        github.commit = result.data[0].sha;
                        url = `${user}/${repo}#${github.commit}`;
                    } else {
                        console.log(
                            `Info: Can not get current GitHub commit, only remember that we installed from GitHub.`,
                        );
                        url = `${user}/${repo}`;
                    }
                } catch (err) {
                    console.log(
                        `Info: Can not get current GitHub commit, only remember that we installed from GitHub: ${err.message}`,
                    );
                    // Install using the npm GitHub URL syntax `npm i user/repo_name`:
                    url = `${user}/${repo}`;
                }
            } else {
                // We've extracted all we need from the URL
                url = `${user}/${repo}#${commit}`;
            }
        } else if (!parsedUrl && !/^[@.]/.test(url)) {
            // the short form `user/repo[#commit]`, as npm understands it - not a URL of a tarball, a scoped
            // package (`@scope/name`) or a relative path, which the pattern would match as well
            github = tools.parseShortGithubUrl(url);
        }

        if (github) {
            const problem = await this._checkGitHubAdapter(github.user, github.repo, github.commit);
            if (problem) {
                console.error(`host.${hostname} Cannot install ${github.user}/${github.repo}: ${problem.message}`);
                return this.processExit(problem.exitCode);
            }
        }

        console.log(`install ${url}`);

        // Try to extract name from URL
        if (!name) {
            const reNpmPacket = new RegExp(`^${tools.appName}\\.([-_\\w\\d]+)(@.*)?$`, 'i');
            const match = reNpmPacket.exec(url); // we have iobroker.adaptername@1.2.3
            if (match) {
                name = match[1];
            } else if (url.match(/\.(tgz|gz|zip|tar\.gz)$/)) {
                const parts = url.split('/');
                const last = parts.pop()!;
                const mm = last.match(/\.([-_\w]+)-[.\d]+/);
                if (mm) {
                    name = mm[1];
                }
            } else {
                const githubUrlParts = tools.parseShortGithubUrl(url);
                // Try to extract the adapter name from the GitHub url if possible
                // Otherwise fall back to the complete URL
                if (githubUrlParts) {
                    name = githubUrlParts.repo;
                } else {
                    name = url;
                }
                // Remove the leading `iobroker.` from the name
                const reG = new RegExp(`${tools.appName}\\.([-_\\w\\d]+)$`, 'i');
                const match = reG.exec(name);
                if (match) {
                    name = match[1];
                }
            }
        }

        if (name === 'js-controller') {
            console.error(`Cannot install "js-controller" from url, use "${tools.appName.toLowerCase()} upgrade self"`);
            return;
        }

        const stoppedList = await this._stopBeforeUpdate(name);
        const options: CLIDownloadPacketOptions = { packetName: name, stoppedList };

        const res = await this._npmInstallWithCheck(url, options, debug);
        // if we have no installDir, the installation failed and the method has normally called processExit itself
        if (!res || !res.installDir) {
            await this.enableInstances(stoppedList, true);
            return;
        }

        await this.upload.uploadAdapter(name, true, true);
        await this.upload.uploadAdapter(name, false, true);
        await this.upload.upgradeAdapterObjects(name);

        // re-enable stopped instances
        await this.enableInstances(stoppedList, true);
    }

    /**
     * Checks if other adapters depend on this adapter
     *
     * @param adapter adapter name
     * @param instance instance, like 1
     * @returns if dependent exists, returns adapter name
     */
    private async _hasDependentInstances(adapter: string, instance?: number): Promise<void | string> {
        try {
            // lets get all instances
            const doc = await this.objects.getObjectViewAsync('system', 'instance', {
                startkey: 'system.adapter.',
                endkey: 'system.adapter.\u9999',
            });

            let scopedHostname: string | undefined;

            if (instance) {
                // we need to respect host relative to the instance
                [scopedHostname] = doc.rows
                    .filter(row => row.id === `system.adapter.${adapter}.${instance}`)
                    .map(row => row.value.common.host);
            }

            // fallback is this host
            scopedHostname = scopedHostname || hostname;

            for (const row of doc.rows) {
                if (!row.value?.common) {
                    // this object seems to be corrupted, so it will not need our adapter
                    continue;
                }

                const localDeps = tools.parseDependencies(row.value.common.dependencies);

                for (const localDep of Object.keys(localDeps)) {
                    if (tools.isInstanceAssignedToHost(row.value, scopedHostname) && localDep === adapter) {
                        if (instance === undefined) {
                            // this adapter needs us locally and all instances should be deleted
                            return `${row.value.common.name}.${row.id.split('.').pop()}`;
                        }
                        // check if another instance of us exists on this host
                        if (this._checkDependencyFulfilledThisHost(adapter, instance, doc.rows, scopedHostname)) {
                            // there are other instances of our adapter - ok
                            break;
                        } else {
                            return `${row.value.common.name}.${row.id.split('.').pop()}`;
                        }
                    }
                }

                const globalDeps = tools.parseDependencies(row.value.common.globalDependencies);

                for (const globalDep of Object.keys(globalDeps)) {
                    if (globalDep === adapter) {
                        if (instance === undefined) {
                            // all instances on this host should be removed, so check if there are some on other hosts
                            if (this._checkDependencyFulfilledForeignHosts(adapter, doc.rows, scopedHostname)) {
                                break;
                            } else {
                                return row.value.common.name;
                            }
                        } else if (
                            this._checkDependencyFulfilledForeignHosts(adapter, doc.rows, scopedHostname) ||
                            this._checkDependencyFulfilledThisHost(adapter, instance, doc.rows, scopedHostname)
                        ) {
                            // another instance of our adapter is on another host or on ours, no need to search further
                            break;
                        } else {
                            return row.value.common.name;
                        }
                    }
                }
            }
        } catch (e) {
            console.error(`Could not check dependent instances for "${adapter}": ${e.message}`);
        }
    }

    /**
     * Checks if adapter can also be found on another host than this
     *
     * @param adapter adapter name
     * @param instancesRows all instances objects view rows
     * @param scopedHostname hostname which should be assumed as local
     * @returns true if an instance is present on another host
     */
    private _checkDependencyFulfilledForeignHosts(
        adapter: string,
        instancesRows: ioBroker.GetObjectViewItem<ioBroker.InstanceObject>[],
        scopedHostname: string,
    ): boolean {
        for (const row of instancesRows) {
            if (
                row.value &&
                row.value.common.name === adapter &&
                !tools.isInstanceAssignedToHost(row.value, scopedHostname)
            ) {
                return true;
            }
        }

        return false;
    }

    /**
     * Checks if another instance then the given is present on this host
     *
     * @param adapter adapter name
     * @param instance instance number like 1
     * @param instancesRows all instances objects view rows
     * @param scopedHostname hostname which should be assumed as local
     * @returns true if another instance is present on this host
     */
    private _checkDependencyFulfilledThisHost(
        adapter: string,
        instance: number,
        instancesRows: ioBroker.GetObjectViewItem<ioBroker.InstanceObject>[],
        scopedHostname: string,
    ): boolean {
        for (const row of instancesRows) {
            if (
                row.value &&
                row.value.common.name === adapter &&
                tools.isInstanceAssignedToHost(row.value, scopedHostname) &&
                parseInt(row.value._id.split('.').pop()!) !== instance
            ) {
                return true;
            }
        }

        return false;
    }

    /**
     * Get all instances of an adapter which are on the current host
     *
     * @param adapter adapter name
     */
    private async _getInstancesOfAdapter(adapter: string): Promise<ioBroker.InstanceObject[]> {
        const instances = [];
        const doc = await this.objects.getObjectListAsync({
            startkey: `system.adapter.${adapter}.`,
            endkey: `system.adapter.${adapter}.\u9999`,
        });

        if (doc) {
            for (const row of doc.rows) {
                // stop only started instances on this host
                if (
                    row.value.common.enabled &&
                    tools.isInstanceAssignedToHost(row.value as ioBroker.InstanceObject, hostname)
                ) {
                    instances.push(row.value);
                }
            }
        }

        return instances as ioBroker.InstanceObject[];
    }
}

/**
 * @param options options provided by the processCommand dispatcher
 */
export function processCommandUrl(options: ProcessCommandOptions): void {
    const { args, params, callback } = options;

    let url = args[0];
    const name = args[1];

    if (!url) {
        console.log('Please provide a URL to install from and optionally a name of the adapter to install');
        return void callback(EXIT_CODES.INVALID_ARGUMENTS);
    }

    if (url[0] === '"' && url[url.length - 1] === '"') {
        url = url.substring(1, url.length - 1);
    }
    url = url.trim();

    dbConnect(params, async ({ objects, states }) => {
        const install = new Install({
            objects,
            states,
            processExit: callback,
            params,
        });

        try {
            await install.installAdapterFromUrl(url, name);
            return void callback(EXIT_CODES.NO_ERROR);
        } catch (e) {
            console.error(`Could not install adapter from url: ${e.message}`);
            return void callback(EXIT_CODES.CANNOT_INSTALL_NPM_PACKET);
        }
    });
}

/**
 * @param options options provided by the processCommand dispatcher
 */
export function processCommandInstall(options: ProcessCommandOptions): void {
    const { command, args, params, callback } = options;
    const { showHelp } = options.commandOptions;

    let name = args[0];
    let instance: string | undefined = args[1];
    let repoUrl: string | undefined = args[2];

    if (parseInt(instance, 10).toString() !== (instance || '').toString()) {
        repoUrl = instance;
        instance = undefined;
    }
    if (parseInt(repoUrl, 10).toString() === (repoUrl || '').toString()) {
        const temp = instance;
        instance = repoUrl;
        repoUrl = temp;
    }
    if (instance && parseInt(instance, 10).toString() === (instance || '').toString()) {
        params.instance = parseInt(instance, 10);
    }

    // If user accidentally wrote tools.appName.adapter => remove adapter
    name = CLITools.normalizeAdapterName(name);

    const parsedName = CLITools.splitAdapterOrInstanceIdentifierWithVersion(name);
    if (!parsedName) {
        console.log('Invalid adapter name for install');
        showHelp();
        return void callback(EXIT_CODES.INVALID_ADAPTER_ID);
    }

    // split the adapter into its parts if necessary
    if (parsedName.instance !== null) {
        params.instance = parsedName.instance;
    }
    name = parsedName.name;
    const installName = parsedName.nameWithVersion;

    const adapterDir = tools.getAdapterDir(name);

    dbConnect(params, async ({ objects, states }) => {
        const install = new Install({
            objects,
            states,
            processExit: callback,
            params,
        });

        if (params.host && params.host !== tools.getHostName()) {
            // if host argument provided we should check, that host actually exists in mh environment
            let obj;
            try {
                obj = await objects.getObjectAsync(`system.host.${params.host}`);
            } catch (err) {
                console.warn(`Could not check existence of host "${params.host}": ${err.message}`);
            }

            if (!obj) {
                console.error(`Cannot add instance to non-existing host "${params.host}"`);
                return void callback(EXIT_CODES.NON_EXISTING_HOST);
            }
        }

        if (!adapterDir || !fs.existsSync(adapterDir)) {
            try {
                const { stoppedList } = await install.downloadPacket(repoUrl, installName);
                await install.installAdapter(installName, repoUrl);
                await install.enableInstances(stoppedList, true); // even if unlikely make sure to re-enable disabled instances
                if (command !== 'install' && command !== 'i') {
                    await install.createInstance(name, params);
                }
                return void callback();
            } catch (e) {
                console.error(`adapter "${name}" cannot be installed: ${e.message}`);
                return void callback(e instanceof IoBrokerError ? e.code : EXIT_CODES.UNKNOWN_ERROR);
            }
        } else if (command !== 'install' && command !== 'i') {
            try {
                await install.createInstance(name, params);
                return void callback();
            } catch (err) {
                console.error(`adapter "${name}" cannot be installed: ${err.message}`);
                return void callback(EXIT_CODES.UNKNOWN_ERROR);
            }
        } else {
            console.log(`adapter "${name}" already installed. Use "upgrade" to upgrade to a newer version.`);
            return void callback(EXIT_CODES.ADAPTER_ALREADY_INSTALLED);
        }
    });
}

/**
 * @param options options provided by the processCommand dispatcher
 */
export function processCommandDelete(options: ProcessCommandOptions): void {
    const { args, params, callback } = options;
    const { showHelp } = options.commandOptions;

    let adapter = args[0];
    let instance = args[1];

    // The adapter argument is required
    if (!adapter) {
        showHelp();
        return void callback(EXIT_CODES.INVALID_ADAPTER_ID);
    }
    // If the user accidentally wrote <tools.appName>.adapter,
    // remove <tools.appName> from the adapter name
    adapter = CLITools.normalizeAdapterName(adapter);

    // Avoid deleting stuff we don't want to delete
    // e.g. `system.adapter.*`
    if (!instance) {
        // Ensure that adapter contains a valid adapter (without instance nr)
        // or instance (with instance nr) identifier
        if (!CLITools.validateAdapterOrInstanceIdentifier(adapter)) {
            showHelp();
            return void callback(EXIT_CODES.INVALID_ADAPTER_ID);
        }
        // split the adapter into adapter + instance if necessary
        if (adapter.indexOf('.') > -1) {
            [adapter, instance] = adapter.split('.', 2);
        }
    } else {
        // ensure that adapter contains a valid adapter identifier
        // and the instance is a number
        if (!CLITools.validateAdapterIdentifier(adapter) || !/^\d+$/.test(instance)) {
            showHelp();
            return void callback(EXIT_CODES.INVALID_ADAPTER_ID);
        }
    }

    if (instance) {
        dbConnect(params, async ({ objects, states }) => {
            const install = new Install({
                objects,
                states,
                processExit: callback,
                params,
            });

            console.log(`Delete instance "${adapter}.${instance}"`);
            await install.deleteInstance(adapter, parseInt(instance));
            callback();
        });
    } else {
        dbConnect(params, async ({ objects, states }) => {
            const install = new Install({
                objects,
                states,
                processExit: callback,
                params,
            });
            console.log(`Delete adapter "${adapter}"`);
            const resultCode = await install.deleteAdapter(adapter);
            callback(resultCode);
        });
    }
}
