import path from 'node:path';
import { statfs } from 'node:fs/promises';
import semver from 'semver';
import os from 'node:os';
import crypto from 'node:crypto';
import { createInterface } from 'node:readline';
import { PassThrough } from 'node:stream';
import zlib from 'node:zlib';
import { exec, execFile, spawnSync, type ExecOptions } from 'node:child_process';
import { URLSearchParams } from 'node:url';
import events from 'node:events';
import { setDefaultResultOrder } from 'node:dns';
import * as url from 'node:url';
import { createRequire } from 'node:module';

import forge from 'node-forge';
import fs from 'fs-extra';
import deepClone from 'deep-clone';

// Only the types: pak itself is loaded in `detectPackageManagerWithFallback`, see there
import type { CommandResult, InstallOptions, PackageManager } from '@alcalzone/pak';
import jwt from 'jsonwebtoken';
import axios, { type AxiosResponse } from 'axios';
// @ts-expect-error has no types
import extend from 'node.extend';

import { EXIT_CODES } from '@/lib/common/exitCodes.js';
import { password } from '@/lib/common/password.js';
import {
    applyAliasAutoScaling,
    applyAliasConvenienceConversion,
    applyAliasTransformer,
} from '@/lib/common/aliasProcessing.js';
import type { WithRequired } from '@iobroker/types-dev';
import { DEFAULT_OBJECTS_WARN_LIMIT, REDUNDANCY_LEASE_FILE } from '@/lib/common/constants.js';
// Cannot use import here because of cyclical dependency
// import type { Client as ObjectsRedisClient } from '@iobroker/db-objects-redis';
type ObjectsRedisClient = any;
type StatesRedisClient = any;

const HASH_TEXT = 'hash';

// eslint-disable-next-line unicorn/prefer-module
const thisDir = url.fileURLToPath(new URL('.', import.meta.url || `file://${__filename}`));
// eslint-disable-next-line unicorn/prefer-module
const require = createRequire(import.meta.url || `file://${__filename}`);

type DockerInformation =
    | {
          /** If it is a Docker installation */
          isDocker: boolean;
          /** If it is the official Docker image */
          isOfficial: true;
          /** Semver string for official Docker image */
          officialVersion: string;
      }
    | {
          /** If it is a Docker installation */
          isDocker: boolean;
          /** If it is the official Docker image */
          isOfficial: false;
      };

/** Detailed information about the host system ioBroker runs on */
export interface HostInfo {
    /** Converted OS for human readability */
    Platform: NodeJS.Platform | 'docker' | 'Windows' | 'OSX';
    /** The underlying OS */
    os: NodeJS.Platform;
    /** Information about the docker installation */
    dockerInformation?: DockerInformation;
    /** Host architecture */
    Architecture: string;
    /** Number of CPUs */
    CPUs: number | null;
    /** CPU speed */
    Speed: number | null;
    /** CPU model */
    Model: string | null;
    /** Total RAM of host */
    RAM: number;
    /** System uptime in seconds */
    'System uptime': number;
    /** Node.JS version */
    'Node.js': string;
    /** Current time to compare to local time */
    time: number;
    /** Timezone offset to compare to local time */
    timeOffset: number;
    /** Number of available adapters */
    'adapters count': number;
    /** NPM version */
    NPM: string;
}

interface FormatAliasValueOptions {
    /** Common attribute of a source object */
    sourceCommon?: Partial<ioBroker.StateCommon>;
    /** Common attribute of a target object */
    targetCommon?: Partial<ioBroker.StateCommon>;
    /** State to format */
    state: ioBroker.State | null | undefined;
    /** Logger used for logging */
    logger: InternalLogger;
    /** Prefix for log messages */
    logNamespace: string;
    /** ID of the source object, used for logging */
    sourceId?: string;
    /** ID of the target object, used for logging */
    targetId?: string;
}

/**
 * Response from DOCKER_INFO_URL
 */
interface DockerHubResponse {
    /** Results, filtered to one entry */
    results: [
        {
            /** Contains the version like v1.5.3 */
            name: string;
            /** Timestamp of the last update of this image, like 2024-08-29T01:26:32.378554Z */
            last_updated: string;
            [other: string]: unknown;
        },
    ];
    [other: string]: unknown;
}

/** Information about the available ioBroker Docker image */
export interface DockerImageInformation {
    /** The official version like v10.0.0 */
    version: string;
    /** Time of last image update */
    lastUpdated: string;
    /** If the version is newer than the one currently running */
    isNew: boolean;
}

export enum ERRORS {
    ERROR_NOT_FOUND = 'Not exists',
    ERROR_EMPTY_OBJECT = 'null object',
    ERROR_NO_OBJECT = 'no object',
    ERROR_DB_CLOSED = 'DB closed',
}

events.EventEmitter.prototype.setMaxListeners(100);
let npmVersion: string;

const randomID = Math.round(Math.random() * 10_000_000_000_000); // Used for creation of User-Agent
const VENDOR_FILE = '/etc/iob-vendor.json';
/** This file contains the version string in an official docker image */
const OFFICIAL_DOCKER_FILE = '/opt/scripts/.docker_config/.thisisdocker';
/** URL to fetch information of the latest docker image */
const DOCKER_INFO_URL = 'https://hub.docker.com/v2/namespaces/iobroker/repositories/iobroker/tags?page_size=1';
/** Time the image approx. needs to be built and published to DockerHub */
const DOCKER_HUB_BUILD_TIME_MS = 6 * 60 * 60 * 1_000;
/** Version of the official Docker image that started to support UI upgrade */
const DOCKER_VERSION_UI_UPGRADE = '8.1.0';

let lastCalculationOfIps: number;
let ownIpArr: string[] = [];
// Here we define all characters that are forbidden in IDs. Since we want to allow multiple
// Unicode character classes, we do that by OR-ing the character classes and negating the result.
// Also, we can easily whitelist characters this way.
//
// We allow:
// · Ll = lowercase letters
// · Lu = uppercase letters
// · Nd = numbers
// · ".", "_", "-" (common in IDs)
// · "/" (required for designs)
// · " :!#$%&()+=@^{}|~" (for legacy reasons)
//
/** All characters that may not appear in an object ID. */
export const FORBIDDEN_CHARS = /[^._\-/ :!#$%&()+=@^{}|~\p{Ll}\p{Lu}\p{Nd}]+/gu;

/**
 * recursively copy values from an old object to new one
 *
 * @param oldObj source object
 * @param newObj destination object
 * @param originalObj optional object for read __no_change__ values
 * @param isNonEdit optional indicator if copy is in nonEdit part
 */
export function copyAttributes(
    oldObj: Record<string, any>,
    newObj: Record<string, any>,
    originalObj?: Record<string, any>,
    isNonEdit?: boolean,
): void {
    for (const attr of Object.keys(oldObj)) {
        if (
            oldObj[attr] === undefined ||
            oldObj[attr] === null ||
            typeof oldObj[attr] !== 'object' ||
            oldObj[attr] instanceof Array
        ) {
            if (oldObj[attr] === '__no_change__' && originalObj && !isNonEdit) {
                if (originalObj[attr] !== undefined) {
                    newObj[attr] = deepClone(originalObj[attr]);
                } else {
                    console.log(`Attribute ${attr} ignored by copying`);
                }
            } else if (oldObj[attr] === '__delete__' && !isNonEdit) {
                if (newObj[attr] !== undefined) {
                    delete newObj[attr];
                }
            } else {
                newObj[attr] = oldObj[attr];
            }
        } else {
            newObj[attr] = newObj[attr] || {};
            copyAttributes(
                oldObj[attr],
                newObj[attr],
                originalObj && originalObj[attr],
                isNonEdit || attr === 'nonEdit',
            );
        }
    }
}

/**
 * Checks the flag nonEdit and restores non-changeable values if required
 *
 * @param oldObject source object
 * @param newObject destination object
 */
export function checkNonEditable(
    oldObject: ioBroker.SettableObject | null,
    newObject: ioBroker.SettableObject,
): boolean {
    if (!oldObject) {
        return true;
    }
    if (!oldObject.nonEdit && !newObject.nonEdit) {
        return true;
    }

    // if nonEdit is protected with password
    if (oldObject.nonEdit?.passHash) {
        // If new Object wants to update the nonEdit information
        if (newObject.nonEdit?.password) {
            const hash = crypto.createHash('sha256').update(newObject.nonEdit.password.toString()).digest('base64');
            if (oldObject.nonEdit.passHash !== hash) {
                delete newObject.nonEdit;
                return false;
            }
            oldObject.nonEdit = deepClone(newObject.nonEdit);
            delete oldObject.nonEdit.password;
            delete newObject.nonEdit.password;
            oldObject.nonEdit.passHash = hash;
            newObject.nonEdit.passHash = hash;

            copyAttributes(newObject.nonEdit, newObject, newObject);

            if (newObject.nonEdit.passHash) {
                delete newObject.nonEdit.passHash;
            }
            if (newObject.nonEdit?.password) {
                delete newObject.nonEdit.password;
            }

            return true;
        }
        newObject.nonEdit = oldObject.nonEdit;
    } else if (newObject.nonEdit) {
        oldObject.nonEdit = deepClone(newObject.nonEdit);
        if (newObject.nonEdit.password) {
            const hash = crypto.createHash('sha256').update(newObject.nonEdit.password.toString()).digest('base64');
            delete oldObject.nonEdit.password;
            delete newObject.nonEdit.password;
            oldObject.nonEdit.passHash = hash;
            newObject.nonEdit.passHash = hash;
        }
    }

    // restore settings
    copyAttributes(oldObject.nonEdit!, newObject, oldObject);

    if (newObject.nonEdit?.passHash) {
        delete newObject.nonEdit.passHash;
    }
    if (newObject.nonEdit?.password) {
        delete newObject.nonEdit.password;
    }
    return true;
}

/**
 * Checks if a version is up to date, throws error on invalid version strings
 *
 * @param repoVersion version in repository
 * @param installedVersion the current installed version
 */
export function upToDate(repoVersion: string, installedVersion: string): boolean {
    // Check if the installed version is at least the repo version
    return semver.gte(installedVersion, repoVersion);
}

/**
 * Derive the key and IV from a password exactly as the legacy `crypto.createCipher`/`createDecipher`
 * functions did: OpenSSL's `EVP_BytesToKey` with MD5, a single iteration and no salt. Needed to stay
 * compatible with data that was encrypted before `createDecipheriv` was used.
 *
 * @param password The password to derive the key material from (interpreted as UTF-8, like legacy Node)
 * @param keyLen Required key length in bytes
 * @param ivLen Required IV length in bytes
 * @returns The derived key and IV
 */
function evpBytesToKeyMD5(password: string, keyLen: number, ivLen: number): { key: Buffer; iv: Buffer } {
    const passwordBuffer = Buffer.from(password, 'utf8');
    let material = Buffer.alloc(0);
    let block = Buffer.alloc(0);
    while (material.length < keyLen + ivLen) {
        block = crypto
            .createHash('md5')
            .update(Buffer.concat([block, passwordBuffer]))
            .digest();
        material = Buffer.concat([material, block]);
    }
    return {
        key: material.subarray(0, keyLen),
        iv: material.subarray(keyLen, keyLen + ivLen),
    };
}

// TODO: this is only here for backward compatibility, if MULTIHOST password was still setup with old decryption
/**
 * Decrypt a phrase that was encrypted with the legacy aes192 algorithm
 *
 * @param password The password used to derive the decryption key
 * @param data The encrypted data to decrypt
 */
export function decryptPhrase(password: string, data: string | Buffer): Promise<null | string> {
    const { key, iv } = evpBytesToKeyMD5(password, 24, 16);
    const decipher = crypto.createDecipheriv('aes-192-cbc', key, iv);

    return new Promise<string | null>(resolve => {
        try {
            let decrypted = '';
            decipher.on('readable', () => {
                const data = decipher.read();
                if (data) {
                    decrypted += data.toString('utf8');
                }
            });
            decipher.on('error', error => {
                console.error(`Cannot decode secret: ${error.message}`);
                resolve(null);
            });

            decipher.on('end', () => resolve(decrypted));

            decipher.write(data, 'hex');
            decipher.end();
        } catch (e) {
            console.error(`Cannot decode secret: ${e.message}`);
            resolve(null);
        }
    });
}

/**
 * Checks if multiple host objects exists, without using object views
 *
 * @param objects the objects db
 * @returns true if only one host object exists
 */
export async function isSingleHost(objects: ObjectsRedisClient): Promise<boolean> {
    const res: { rows: ioBroker.GetObjectListItem<ioBroker.HostObject>[] } = (await objects.getObjectList({
        startkey: 'system.host.',
        endkey: 'system.host.\u9999',
    })) as { rows: ioBroker.GetObjectListItem<ioBroker.HostObject>[] };
    const hostObjs = res.rows.filter(obj => obj.value && obj.value.type === 'host');
    return hostObjs.length <= 1; // on setup no host object is there yet
}

/**
 * Checks if at least one host is running in a Multihost environment
 *
 * @param objects the objects db
 * @param states the states db
 * @returns true if one or more hosts running else false
 */
export async function isHostRunning(objects: ObjectsRedisClient, states: StatesRedisClient): Promise<boolean> {
    // do it without an object view for now, TODO: can be reverted if no one downgrades to < 4 (redis-sets)
    // const res = await objects.getObjectViewAsync('system', 'host', { startkey: '', endkey: '\u9999' });
    const res: GetObjectViewResult = await objects.getObjectList({
        startkey: 'system.host.',
        endkey: 'system.host.\u9999',
    });

    // TODO: this check should be redundant as soon as we go back to the object view approach
    res.rows = res.rows.filter(obj => obj.value?.type === 'host');

    for (const hostObj of res.rows) {
        const state: ioBroker.State | null | undefined = await states.getState(`${hostObj.id}.alive`);
        if (state?.val) {
            return true;
        }
    }
    return false;
}

/**
 * Checks if ioBroker is installed in a dev environment
 */
export function isDevInstallation(): boolean {
    return fs.pathExistsSync(`${getControllerDir()}/../../packages/controller`);
}

/** In dev installations with uppercase B to match GitHub repo name - try to get rid of it in the long run */
type AppName = 'iobroker' | 'ioBroker';

/**
 * Get the app name either for prod or for dev installation
 */
function getAppName(): AppName {
    if (isDevInstallation()) {
        // dev install - GitHub folder is uppercase
        return 'ioBroker';
    }

    return 'iobroker';
}

/** How long npm may take to resolve a dist tag the user asked for, in ms */
const NPM_DIST_TAG_TIMEOUT = 30_000;

export const appNameLowerCase = 'iobroker';
export const appName = getAppName();

/**
 * Find all own IPs (ipv4 and ipv6)
 *
 * The result is cached for 10 seconds.
 */
export function findIPs(): string[] {
    if (!lastCalculationOfIps || Date.now() - lastCalculationOfIps > 10000) {
        lastCalculationOfIps = Date.now();
        ownIpArr = [];
        try {
            const ifaces = os.networkInterfaces();
            for (const iface of Object.values(ifaces)) {
                iface?.forEach(details => !details.internal && ownIpArr.push(details.address));
            }
        } catch (e) {
            console.error(`Can not find local IPs: ${e.message}`);
        }
    }

    return ownIpArr;
}

/**
 * Find the correct path based on the given path and url
 *
 * @param path The base path the url may be relative to
 * @param url The url or relative/absolute path to resolve
 */
function findPath(path: string, url: string): string {
    if (!url) {
        return '';
    }
    if (url.startsWith('http://') || url.startsWith('https://')) {
        return url;
    }
    if (path.startsWith('http://') || path.startsWith('https://')) {
        return (path + url).replace(/\/\//g, '/').replace('http:/', 'http://').replace('https:/', 'https://');
    }
    if (url[0] === '/') {
        return `${thisDir}/..${url}`;
    }
    return `${thisDir}/../${path}${url}`;
}

/**
 * Get the MAC address of this host
 */
async function getMac(): Promise<string> {
    const macRegex = /(?:[a-z0-9]{2}[:-]){5}[a-z0-9]{2}/gi;
    const zeroRegex = /(?:[0]{2}[:-]){5}[0]{2}/;
    const command = process.platform.indexOf('win') === 0 ? 'getmac' : 'ifconfig || ip link';

    const { stdout, stderr } = await execAsync(command);

    if (typeof stderr === 'string') {
        throw new Error(stderr);
    }

    if (typeof stdout !== 'string') {
        throw new Error(`Unexpected stdout: ${typeof stdout}`);
    }

    let macAddress;
    let match;
    let result = null;

    while (true) {
        match = macRegex.exec(stdout);
        if (!match) {
            break;
        }
        macAddress = match[0];
        if (!zeroRegex.test(macAddress) && !result) {
            result = macAddress;
        }
    }

    if (result === null) {
        throw new Error(`Could not determine the mac address from:\n${stdout}`);
    }

    return result.replace(/-/g, ':').toLowerCase();
}

/**
 * Fetch the image information of the newest available (official) ioBroker Docker image from DockerHub
 */
export async function getNewestDockerImageVersion(): Promise<DockerImageInformation> {
    const res = await axios.get<DockerHubResponse>(DOCKER_INFO_URL);

    const dockerResult = res.data.results[0];
    const isNew =
        new Date(dockerResult.last_updated).getTime() >
        new Date(process.env.BUILD).getTime() + DOCKER_HUB_BUILD_TIME_MS;

    return { version: dockerResult.name, lastUpdated: dockerResult.last_updated, isNew };
}

/**
 * Get information of a Docker installation
 */
export function getDockerInformation(): DockerInformation {
    try {
        const versionString = fs.readFileSync(OFFICIAL_DOCKER_FILE, { encoding: 'utf-8' }).trim();
        return { isDocker: true, isOfficial: true, officialVersion: versionString };
    } catch {
        // ignore error
    }

    return { isDocker: isDocker(), isOfficial: false };
}

/** Paths belonging to the WinSW service that runs an ioBroker installation */
export interface WindowsServiceInstallation {
    /** Path to the WinSW executable which hosts the ioBroker service */
    executable: string;
    /** Path to the WinSW configuration of the main ioBroker service */
    config: string;
}

/**
 * Check whether a WinSW service uses the LocalSystem account.
 *
 * LocalSystem is WinSW's default when no serviceaccount element is present. A temporary upgrade
 * helper cannot safely copy custom service credentials, so those installations are not supported.
 *
 * @param config path to the WinSW XML configuration
 */
function isWindowsServiceRunningAsLocalSystem(config: string): boolean {
    try {
        const xml = fs.readFileSync(config, 'utf8');
        const serviceAccount = xml.match(/<serviceaccount\b[^>]*>([\s\S]*?)<\/serviceaccount>/i);
        if (!serviceAccount) {
            return true;
        }

        const username = serviceAccount[1].match(/<username\b[^>]*>([\s\S]*?)<\/username>/i)?.[1].trim();
        return username?.toLowerCase() === 'localsystem';
    } catch {
        return false;
    }
}

/**
 * Find the WinSW executable and configuration of a Windows ioBroker service installation.
 *
 * WinSW exposes its executable path to the service process. The directory scan is a fallback for
 * child processes, such as Admin, and only accepts XML files with a same-named executable.
 *
 * @param rootDir ioBroker installation root
 * @param env environment used to detect WinSW
 */
export function getWindowsServiceInstallation(
    rootDir = getRootDir(),
    env: NodeJS.ProcessEnv = process.env,
): WindowsServiceInstallation | undefined {
    const winswExecutable = env.WINSW_EXECUTABLE;

    if (winswExecutable) {
        const config =
            env.WINSW_CONFIG_FILE ??
            path.join(
                path.dirname(winswExecutable),
                `${path.basename(winswExecutable, path.extname(winswExecutable))}.xml`,
            );

        if (fs.existsSync(winswExecutable) && fs.existsSync(config) && isWindowsServiceRunningAsLocalSystem(config)) {
            return { executable: winswExecutable, config };
        }
    }

    const daemonDir = path.join(rootDir, 'daemon');
    try {
        for (const file of fs.readdirSync(daemonDir)) {
            if (!file.endsWith('.xml')) {
                continue;
            }

            const executable = path.join(daemonDir, `${file.slice(0, -4)}.exe`);
            const config = path.join(daemonDir, file);
            if (fs.existsSync(executable) && isWindowsServiceRunningAsLocalSystem(config)) {
                return { executable, config };
            }
        }
    } catch {
        // Not a Windows service installation
    }

    return undefined;
}

/**
 * Controller UI upgrade is not supported on macOS or Windows installations without a WinSW service.
 */
export function isControllerUiUpgradeSupported(): boolean {
    const dockerInfo = getDockerInformation();

    if (dockerInfo.isDocker) {
        if (!dockerInfo.isOfficial) {
            return false;
        }

        if (
            !semver.valid(dockerInfo.officialVersion) ||
            semver.lt(dockerInfo.officialVersion, DOCKER_VERSION_UI_UPGRADE)
        ) {
            return false;
        }

        return true;
    }

    const platform = os.platform();
    if (platform === 'win32') {
        return getWindowsServiceInstallation() !== undefined;
    }

    return platform !== 'darwin';
}

/**
 * Checks if we are running inside a docker container
 */
export function isDocker(): boolean {
    try {
        // deprecated, works only with docker daemon
        fs.statSync('/.dockerenv');
        return true;
    } catch {
        // ignore error
    }

    try {
        // ioBroker docker image specific, will be created during a build process
        fs.statSync(OFFICIAL_DOCKER_FILE);
        return true;
    } catch {
        // ignore error
    }

    try {
        // check a container environment, works with Podman or CRI-O
        fs.statSync('/run/.containerenv');
        return true;
    } catch {
        // ignore error
    }

    try {
        // check a docker group, works in most cases, but not on arm
        return fs.readFileSync('/proc/self/cgroup', 'utf8').includes('docker');
    } catch {
        return false;
    }
}

/**
 * Build unique uuid based on MAC address if possible
 *
 * @param givenMac the given MAC address
 */
async function uuid(givenMac?: string): Promise<string> {
    givenMac ??= '';
    const _isDocker = isDocker();

    // return constant UUID for all CI environments to keep the statistics clean
    if (require('ci-info').isCI) {
        return '55travis-pipe-line-cior-githubaction';
    }

    let u: string;

    if (!_isDocker && !givenMac) {
        const ifaces = os.networkInterfaces();

        // Find first not empty MAC
        for (const iface of Object.values(ifaces)) {
            if (iface) {
                for (const entry of iface) {
                    if (entry.mac !== '00:00:00:00:00:00') {
                        givenMac = entry.mac;
                        break;
                    }
                }
            }

            if (givenMac) {
                break;
            }
        }
    }

    if (!_isDocker && !givenMac) {
        const mac = await getMac();
        return uuid(mac);
    }

    if (!_isDocker && givenMac) {
        const md5sum = crypto.createHash('md5');
        md5sum.update(givenMac);
        givenMac = md5sum.digest('hex');
        u = `${givenMac.substring(0, 8)}-${givenMac.substring(8, 12)}-${givenMac.substring(12, 16)}-${givenMac.substring(16, 20)}-${givenMac.substring(20)}`;
    } else {
        // Returns a RFC4122 compliant v4 UUID https://gist.github.com/LeverOne/1308368 (DO WTF YOU WANT TO PUBLIC LICENSE)
        let a: any;
        let b;
        b = a = '';
        while (a++ < 36) {
            b += (a * 51) & 52 ? (a ^ 15 ? 8 ^ (Math.random() * (a ^ 20 ? 16 : 4)) : 4).toString(16) : '-';
        }
        u = b;
    }

    return u;
}

/**
 * Update the installation UUID
 *
 * @param newUuid the new UUID to set
 * @param _objects the objects DB instance
 */
async function updateUuid(newUuid: string, _objects: ObjectsRedisClient): Promise<string> {
    let _uuid = await uuid('');
    _uuid = newUuid || _uuid;
    // Add vendor prefix to UUID
    if (fs.existsSync(VENDOR_FILE)) {
        try {
            const vendor = await fs.readJSON(VENDOR_FILE);
            if (vendor.vendor?.uuidPrefix?.length === 2 && !_uuid.startsWith(vendor.vendor.uuidPrefix)) {
                _uuid = vendor.vendor.uuidPrefix + _uuid;
            }
        } catch {
            console.error(`Cannot parse ${VENDOR_FILE}`);
        }
    }

    try {
        await _objects.setObject('system.meta.uuid', {
            type: 'meta',
            common: {
                name: 'uuid',
                type: 'uuid',
            },
            ts: new Date().getTime(),
            from: `system.host.${getHostName()}.tools`,
            native: {
                uuid: _uuid,
            },
        });
    } catch (e) {
        throw new Error(`Object system.meta.uuid cannot be updated: ${e.message}`);
    }

    const obj: ioBroker.Object = await _objects.getObject('system.meta.uuid');

    if (obj.native.uuid !== _uuid) {
        console.error('object system.meta.uuid cannot be updated: write protected');
    } else {
        console.log(`object system.meta.uuid created: ${_uuid}`);
    }

    return _uuid;
}

/**
 * Generates a new uuid if non-existing
 *
 * @param objects - objects DB
 * @returns uuid if successfully created/updated
 */
export async function createUuid(objects: ObjectsRedisClient): Promise<void | string> {
    const userObj: ioBroker.UserObject = await objects.getObject('system.user.admin');
    if (!userObj) {
        await new Promise<void>(resolve => {
            // Default Password for user 'admin' is application name in lower case
            password(appName).hash(null, null, async (err, res) => {
                err && console.error(err);

                // Create user here and not in io-package.js because of hash password
                await objects.setObject('system.user.admin', {
                    type: 'user',
                    common: {
                        name: 'admin',
                        password: res,
                        dontDelete: true,
                        enabled: true,
                    },
                    ts: new Date().getTime(),
                    from: `system.host.${getHostName()}.tools`,
                    native: {},
                });

                console.log('object system.user.admin created');
                resolve();
            });
        });
    }

    const obj: ioBroker.Object = await objects.getObject('system.meta.uuid');
    if (!obj?.native?.uuid) {
        // generate new UUID
        return updateUuid('', objects);
    }

    const PROBLEM_UUIDS = [
        'ab265f4a-67f9-a46a-c0b2-61e4b95cefe5',
        '7abd3182-d399-f7bd-da19-9550d8babede',
        'deb6f2a8-fe69-5491-0a50-a9f9b8f3419c',
        'ec66c85e-fc36-f6f9-f1c9-f5a2882d23c7',
        'e6203b03-f5f4-253a-e4f6-b295fc543ab7',
        'd659fa3d-7ef9-202a-ea23-acd0aff67b24',
    ];

    // check if COMMON invalid docker uuid
    if (!PROBLEM_UUIDS.includes(obj.native.uuid)) {
        return;
    }

    // Read vis license
    const licObj = await objects.getObject('system.adapter.vis.0');
    if (!licObj || !licObj.native || !licObj.native.license) {
        return updateUuid('', objects);
    }
    // decode obj.native.license
    let data;
    try {
        data = jwt.decode(licObj.native.license);
    } catch {
        data = null;
    }

    if (!data || typeof data === 'string' || !data.uuid) {
        // generate new UUID
        return updateUuid('', objects);
    }
    if (data.uuid !== obj.native.uuid) {
        return updateUuid(data.correct ? data.uuid : '', objects);
    }
    // Show error
    console.warn(`Your iobroker.vis license must be updated. Please contact info@iobroker.net to get a new license!`);
    console.warn(`Provide following information in email: ${data.email}, invoice: ${data.invoice}`);
}

/**
 * Download the file to tmp or return the file name directly
 *
 * @param urlOrPath URL to download from, or a local file path
 * @param fileName Target file name used when the source is downloaded to the tmp directory
 * @returns The path to the local file
 */
export async function getFile(urlOrPath: string, fileName: string): Promise<string> {
    // If object was read
    if (
        urlOrPath.substring(0, 'http://'.length) === 'http://' ||
        urlOrPath.substring(0, 'https://'.length) === 'https://'
    ) {
        const tmpFile = `${thisDir}/../tmp/${fileName || `${Math.floor(Math.random() * 0xffffffe)}.zip`}`;

        try {
            // Add some information to user-agent, like chrome, IE and Firefox do
            const res = await axios.get(urlOrPath, {
                responseType: 'stream',
                headers: {
                    'User-Agent': `${appName}, RND: ${randomID}, N: ${process.version}`,
                    'Accept-Encoding': 'gzip',
                },
            });

            await new Promise<void>((resolve, reject) => {
                res.data.pipe(fs.createWriteStream(tmpFile)).on('close', resolve).on('error', reject);
            });
            console.log(`downloaded ${tmpFile}`);
        } catch (e) {
            console.log(`Cannot download "${tmpFile}": ${e.message}`);
        }
        return tmpFile;
    }

    try {
        if (fs.existsSync(urlOrPath)) {
            return urlOrPath;
        }
        if (fs.existsSync(`${thisDir}/../${urlOrPath}`)) {
            return `${thisDir}/../${urlOrPath}`;
        }
        if (fs.existsSync(`${thisDir}/../tmp/${urlOrPath}`)) {
            return `${thisDir}/../tmp/${urlOrPath}`;
        }
        console.log(`File not found: ${urlOrPath}`);
        process.exit(EXIT_CODES.FILE_NOT_FOUND);
    } catch (err) {
        console.log(`File "${urlOrPath}" could no be read: ${err.message}`);
        process.exit(EXIT_CODES.FILE_NOT_FOUND);
    }
}

/**
 * Return the content of a JSON file, downloading it from a URL or reading it directly from disk
 *
 * @param urlOrPath URL to download the JSON from, or a local file path
 * @param agent User agent string used for the download request
 */
export async function getJson<T>(urlOrPath: string, agent?: string): Promise<T | null> {
    agent ||= '';

    let result: T = {} as T;
    // If object was read
    if (!urlOrPath) {
        console.log('Empty url!');
        return null;
    }

    if (
        urlOrPath.substring(0, 'http://'.length) === 'http://' ||
        urlOrPath.substring(0, 'https://'.length) === 'https://'
    ) {
        try {
            const res = await axios.get(urlOrPath, {
                headers: { 'Accept-Encoding': 'gzip', timeout: 10000, 'User-Agent': agent },
            });

            if (res.status !== 200 || !res.data) {
                throw new Error(`Invalid response, body: ${res.data}, status code: ${res.status}`);
            }

            result = res.data;

            return result;
        } catch (e) {
            console.warn(`Cannot download json from ${urlOrPath}. Error: ${e.message}`);
            return null;
        }
    }
    if (fs.existsSync(urlOrPath)) {
        try {
            result = fs.readJSONSync(urlOrPath);
        } catch (e) {
            console.log(`Cannot parse json file from ${urlOrPath}. Error: ${e.message}`);
            return null;
        }
        return result;
    }
    if (fs.existsSync(`${thisDir}/../${urlOrPath}`)) {
        try {
            result = fs.readJSONSync(`${thisDir}/../${urlOrPath}`);
        } catch (e) {
            console.log(`Cannot parse json file from ${thisDir}/../${urlOrPath}. Error: ${e.message}`);
            return null;
        }
        return result;
    }
    if (fs.existsSync(`${thisDir}/../tmp/${urlOrPath}`)) {
        try {
            result = fs.readJSONSync(`${thisDir}/../tmp/${urlOrPath}`);
        } catch (e) {
            console.log(`Cannot parse json file from ${thisDir}/../tmp/${urlOrPath}. Error: ${e.message}`);
            return null;
        }
        return result;
    }
    return null;
}

/**
 * Return the content of the json file. Download it or read directly
 *
 * @param urlOrPath URL where the json file could be found
 * @param agent optional agent identifier like "Windows Chrome 12.56"
 * @returns json object
 */
export async function getJsonAsync(urlOrPath: string, agent?: string): Promise<Record<string, any> | null> {
    agent ||= '';

    let sources = {};
    // If object was read
    if (urlOrPath && typeof urlOrPath === 'object') {
        return urlOrPath;
    }
    if (!urlOrPath) {
        console.log('Empty url!');
        return null;
    }
    if (urlOrPath.startsWith('http://') || urlOrPath.startsWith('https://')) {
        try {
            const result = await axios(urlOrPath, {
                timeout: 10000,
                headers: { 'User-Agent': agent },
                validateStatus: status => status !== 200,
            });
            return result.data;
        } catch (e) {
            console.warn(`Cannot download json from ${urlOrPath}. Error: ${e.message}`);
            return null;
        }
    } else {
        if (fs.existsSync(urlOrPath)) {
            try {
                sources = fs.readJSONSync(urlOrPath);
            } catch (e) {
                console.warn(`Cannot parse json file from ${urlOrPath}. Error: ${e.message}`);
                return null;
            }
            return sources;
        } else if (fs.existsSync(`${thisDir}/../${urlOrPath}`)) {
            try {
                sources = fs.readJSONSync(`${thisDir}/../${urlOrPath}`);
            } catch (e) {
                console.warn(`Cannot parse json file from ${thisDir}/../${urlOrPath}. Error: ${e.message}`);
                return null;
            }
            return sources;
        } else if (fs.existsSync(`${thisDir}/../tmp/${urlOrPath}`)) {
            try {
                sources = fs.readJSONSync(`${thisDir}/../tmp/${urlOrPath}`);
            } catch (e) {
                console.log(`Cannot parse json file from ${thisDir}/../tmp/${urlOrPath}. Error: ${e.message}`);
                return null;
            }
            return sources;
        }
        return null;
    }
}

/**
 * Scans the directory for adapters and adds information to list
 *
 * @param dirName name of the directory to scan
 * @param list prefilled list to extend adapters too
 * @param regExp regexp to check matching files
 */
function scanDirectory(dirName: string, list: Record<string, AdapterInformation>, regExp: RegExp): void {
    if (fs.existsSync(dirName)) {
        let dirs;
        try {
            dirs = fs.readdirSync(dirName);
        } catch (e) {
            console.log(`Cannot read or parse ${dirName}: ${e.message}`);
            return;
        }
        for (let i = 0; i < dirs.length; i++) {
            try {
                const fullPath = path.join(dirName, dirs[i]);
                const fileIoName = path.join(fullPath, 'io-package.json');
                const fileName = path.join(fullPath, 'package.json');
                if (regExp.test(dirs[i]) && fs.existsSync(fileIoName)) {
                    const ioPackage = fs.readJSONSync(fileIoName);
                    const package_ = fs.existsSync(fileName) ? fs.readJSONSync(fileName) : {};
                    const localIcon = ioPackage.common.icon
                        ? `/adapter/${dirs[i].substring(appName.length + 1)}/${ioPackage.common.icon}`
                        : '';

                    list[ioPackage.common.name] = {
                        controller: ioPackage.common.controller || false,
                        version: ioPackage.common.version,
                        icon: ioPackage.common.extIcon || localIcon,
                        localIcon,
                        title: ioPackage.common.title, // deprecated 2021.04.18 BF
                        titleLang: ioPackage.common.titleLang,
                        desc: ioPackage.common.desc,
                        platform: ioPackage.common.platform,
                        keywords: ioPackage.common.keywords,
                        readme: ioPackage.common.readme,
                        type: ioPackage.common.type,
                        license: ioPackage.common.license
                            ? ioPackage.common.license
                            : package_.licenses && package_.licenses.length
                              ? package_.licenses[0].type
                              : '',
                        licenseUrl: package_.licenses && package_.licenses.length ? package_.licenses[0].url : '',
                    };
                }
            } catch (e) {
                console.log(`Cannot read or parse ${thisDir}/../node_modules/${dirs[i]}/io-package.json: ${e.message}`);
            }
        }
    }
}

interface Multilingual {
    en: string;
    de?: string;
    ru?: string;
    pt?: string;
    nl?: string;
    fr?: string;
    it?: string;
    es?: string;
    pl?: string;
    uk?: string;
    'zh-cn'?: string;
}

/** Information about an installed adapter */
export interface AdapterInformation {
    /** this flag is only true for the js-controller */
    controller: boolean;
    /** adapter version */
    version: string;
    /** path to icon of the adapter */
    icon: string;
    /** path to the local icon of the adapter */
    localIcon?: string;
    /** title of the adapter */
    title: string;
    /** title of the adapter in multiple languages */
    titleLang: Multilingual;
    /** description of the adapter in multiple languages */
    desc: Multilingual;
    /** platform of the adapter */
    platform: 'Javascript/Node.js';
    /** keywords of the adapter */
    keywords: string[];
    /** path to the readme file */
    readme: string;
    /** The installed adapter version, not existing on controller */
    runningVersion?: string;
    /** type of the adapter */
    type: string;
    /** license of the adapter */
    license: string;
    /** url to license information */
    licenseUrl?: string;
}

/**
 * Get a list of all installed adapters and controller version on this host
 *
 * @param hostRunningVersion Version of the running js-controller, will be included in the returned information if provided
 * @returns object containing information about installed host
 */
export function getInstalledInfo(hostRunningVersion?: string): Record<string, AdapterInformation> {
    const result: Record<string, AdapterInformation> = {};
    const fullPath = getControllerDir();

    if (!fullPath) {
        console.error('Could not determine controller directory on getInstalledInfo.');
        return result;
    }

    // Get info about host
    let ioPackage;
    try {
        ioPackage = fs.readJSONSync(path.join(fullPath, 'io-package.json'));
    } catch (e) {
        console.error(`Cannot get installed host information: ${e.message}`);
    }
    const package_ = fs.existsSync(path.join(fullPath, 'package.json'))
        ? fs.readJSONSync(path.join(fullPath, 'package.json'))
        : {};
    const regExp = new RegExp(`^${appName}\\.`, 'i');

    if (ioPackage) {
        // Add controller information
        result[ioPackage.common.name] = {
            controller: true,
            type: ioPackage.common.type,
            version: ioPackage.common.version,
            icon: ioPackage.common.extIcon || ioPackage.common.icon,
            title: ioPackage.common.title, // deprecated 2021.04.18 BF
            titleLang: ioPackage.common.titleLang,
            desc: ioPackage.common.desc,
            platform: ioPackage.common.platform,
            keywords: ioPackage.common.keywords,
            readme: ioPackage.common.readme,
            runningVersion: hostRunningVersion,
            license: ioPackage.common.license
                ? ioPackage.common.license
                : package_.licenses && package_.licenses.length
                  ? package_.licenses[0].type
                  : '',
            licenseUrl: package_.licenses && package_.licenses.length ? package_.licenses[0].url : '',
        };
    }

    // collect adapter information
    scanDirectory(path.join(fullPath, 'node_modules'), result, regExp);
    scanDirectory(path.join(fullPath, '..'), result, regExp);

    return result;
}

/**
 * Reads an adapter's npm version
 *
 * @param adapter The adapter to read the npm version from. Null for the root ioBroker packet
 * @param tag The dist tag to read
 * @param timeout How long npm may take in ms
 */
async function getNpmVersion(adapter: string, tag = 'latest', timeout = 2_000): Promise<string> {
    adapter = adapter ? `${appName}.${adapter}` : appName;
    adapter = adapter.toLowerCase();

    const cliCommand = `npm view ${adapter}@${tag} version`;

    const result = await execAsync(cliCommand, { timeout, windowsHide: true });
    let version;
    if (result?.stdout) {
        version = semver.valid(result.stdout.trim());
    }
    return version || '';
}

/**
 * Whether what follows the `@` of `adapter@...` is an npm dist tag such as `latest` or `next`, and no version or range.
 * npm itself refuses a tag that could be read as a range, so this cannot take a version for a tag.
 *
 * @param version what was given as the version
 */
export function isNpmDistTag(version: string): boolean {
    return /^[a-z][a-z0-9._-]*$/i.test(version) && semver.validRange(version) === null;
}

/**
 * Ask npm which version a dist tag of an adapter stands for
 *
 * @param adapter The name of the adapter, e.g. `web`
 * @param tag The dist tag, e.g. `next`
 * @returns the version, an empty string if npm names none
 * @throws {Error} if the names are invalid, or npm fails - also for an unknown tag (E404)
 */
export function resolveNpmDistTag(adapter: string, tag: string): Promise<string> {
    // both go into a command line
    if (!/^[a-z0-9][a-z0-9._-]*$/i.test(adapter) || !isNpmDistTag(tag)) {
        throw new Error(`Invalid npm dist tag: "${adapter}@${tag}"`);
    }
    return getNpmVersion(adapter, tag, NPM_DIST_TAG_TIMEOUT);
}

async function getIoPack(sources: ioBroker.RepositoryJson, name: string, failCounter: string[]): Promise<void> {
    let packSource = sources[name] as ioBroker.RepositoryJsonAdapterContent;
    try {
        const ioPack = await getJson<ioBroker.AdapterObject>(packSource.meta);
        const packUrl = packSource.meta.replace('io-package.json', 'package.json');
        if (!ioPack) {
            failCounter.push(name);
            return;
        }
        const pack = await getJson<ioBroker.RepositoryJsonAdapterContent>(packUrl);
        const version = packSource.version;
        const type = packSource.type;

        // If installed from git or something else,
        // js-controller is exception, because can be installed from npm and from git
        if (packSource.url && name !== 'js-controller') {
            if (ioPack?.common) {
                sources[name] = extend(true, packSource, ioPack.common);
                packSource = sources[name] as ioBroker.RepositoryJsonAdapterContent;

                // overwrite type of adapter from repository
                if (type) {
                    packSource.type = type;
                }
                if (pack?.licenses?.length) {
                    packSource.license ||= pack.licenses[0].type;
                    packSource.licenseUrl ||= pack.licenses[0].url;
                }
            }

            return;
        }

        if (ioPack?.common) {
            sources[name] = extend(true, packSource, ioPack.common);
            packSource = sources[name] as ioBroker.RepositoryJsonAdapterContent;
            if (pack?.licenses?.length) {
                packSource.license ||= pack.licenses[0].type;
                packSource.licenseUrl ||= pack.licenses[0].url;
            }
        }

        // overwrite type of adapter from repository
        if (type) {
            packSource.type = type;
        }

        if (version) {
            packSource.version = version;
            return;
        }
        if (
            packSource.meta.substring(0, 'http://'.length) === 'http://' ||
            packSource.meta.substring(0, 'https://'.length) === 'https://'
        ) {
            // installed from npm
            try {
                const version = await getNpmVersion(name);
                if (version) {
                    packSource.version = version;
                } else {
                    packSource.version = 'npm error';
                }
            } catch {
                packSource.version = 'npm error';
            }
        }
    } catch (e) {
        console.error(`Cannot prepare repository entry for ${name}: ${e.message}`);
    }
}

async function _getRepositoryFile(sources: ioBroker.RepositoryJson, path = ''): Promise<Error | null> {
    const names = Object.keys(sources).filter(name => name !== '_helper');
    const failCounter: string[] = [];
    let aborted = false;

    // Hard time limit: one second per repository entry. Raced against the processing so a hanging
    // network request cannot block forever.
    let timeout: NodeJS.Timeout | undefined;
    const timeoutPromise = new Promise<Error>(resolve => {
        timeout = setTimeout(() => {
            aborted = true;
            resolve(new Error(`Timeout by read all package.json (${names.length}) seconds`));
        }, names.length * 10_000);
    });

    const processPromise = (async (): Promise<Error | null> => {
        for (const name of names) {
            if (aborted) {
                // the timeout already won the race; this result is discarded
                return null;
            }
            const source = sources[name] as ioBroker.RepositoryJsonAdapterContent;

            if (source.url) {
                source.url = findPath(path, source.url);
            }
            if (source.meta) {
                source.meta = findPath(path, source.meta);
            }
            if (source.icon) {
                source.icon = findPath(path, source.icon);
            }

            if (!source.name && source.meta) {
                await getIoPack(sources, name, failCounter);
                if (failCounter.length > 10) {
                    return new Error('Looks like there is no internet.');
                }
            }
        }

        return failCounter.length ? new Error(`Following packages cannot be read: ${failCounter.join(', ')}`) : null;
    })();

    try {
        return await Promise.race([processPromise, timeoutPromise]);
    } finally {
        clearTimeout(timeout);
    }
}

/**
 * Get a list of all adapters and controller in some repository file or in /conf/source-dist.json
 */
export async function getRepositoryFile(): Promise<ioBroker.RepositoryJson> {
    let sources: ioBroker.RepositoryJson = {} as ioBroker.RepositoryJson;
    let controllerDir: string | undefined;
    try {
        controllerDir = getControllerDir();
        if (controllerDir) {
            sources = fs.readJSONSync(path.join(controllerDir, getDefaultDataDir(), 'sources.json'));
        }
    } catch {
        sources = {} as ioBroker.RepositoryJson;
    }
    try {
        if (controllerDir) {
            const sourcesDist = fs.readJSONSync(path.join(controllerDir, 'conf', 'sources-dist.json'));
            sources = extend(true, sourcesDist, sources);
        }
    } catch {
        // continue regardless of error
    }

    const error = await _getRepositoryFile(sources);
    if (error) {
        console.error(`[${new Date().toString()}] ${error.message}`);
    }
    if (!error || Object.keys(sources).length > 0) {
        return sources;
    }
    throw error;
}

/** How often the hash of a repository is requested if the server cannot be reached */
const REPOSITORY_HASH_ATTEMPTS = 3;
/** Pause between these requests in milliseconds */
const REPOSITORY_HASH_RETRY_DELAY = 500;

/** Result of getRepositoryFileAsync */
export interface RepositoryFile {
    /** The repository JSON content, `null` if it was not downloaded because the hash is the given one */
    json: ioBroker.RepositoryJson | null;
    /** Whether the repository has changed compared to the provided hash */
    changed: boolean;
    /** The actual hash of the repository */
    hash: string;
}

/**
 * Read the small file with the hash of a repository
 *
 * Repeated if the server cannot be reached, but not after a timeout, as the caller waits for the answer.
 *
 * @param url URL of the repository
 * @returns the response, or `undefined` if the server has no such file. It throws if the server cannot be reached.
 */
async function readRepositoryHash(url: string): Promise<AxiosResponse<{ hash: string }> | undefined> {
    for (let attempt = 1; ; attempt++) {
        try {
            return await axios<{ hash: string }>({
                url: url.replace(/\.json$/, `-${HASH_TEXT}.json`),
                timeout: 10_000,
            });
        } catch (e) {
            const status: number | undefined = e.response?.status;
            if (status && status < 500 && status !== 429) {
                // the hash file is optional
                return undefined;
            }
            if (attempt >= REPOSITORY_HASH_ATTEMPTS || e.code === 'ECONNABORTED' || e.code === 'ETIMEDOUT') {
                throw e;
            }
        }
        await new Promise<void>(resolve => setTimeout(resolve, REPOSITORY_HASH_RETRY_DELAY));
    }
}

/**
 * Read a repository
 *
 * A repository on a server announces the hash of its content in a small file next to it. If that is the
 * given hash, the content is the one the caller has and is not downloaded again: `json` is `null` then.
 *
 * If the server cannot be asked for the hash, it throws instead of downloading a content that the caller has.
 *
 * @param url URL starting with http:// or https:// or local file link
 * @param hash the hash of the content the caller has, if it has the content
 * @param force download the content even if the hash did not change, e.g. because the caller lost the content
 */
export async function getRepositoryFileAsync(url: string, hash?: string, force?: boolean): Promise<RepositoryFile> {
    let hashResponse: AxiosResponse<{ hash: string }> | undefined;
    let data: ioBroker.RepositoryJson | null = null;

    if (url.startsWith('http://') || url.startsWith('https://')) {
        try {
            hashResponse = await readRepositoryHash(url);
        } catch (e) {
            // The caller has the content, and it is probably still the actual one. Downloading the whole file instead
            // would put load on a server that has problems already
            if (!force && hash) {
                throw new Error(`Cannot check repository "${url}" for changes: ${e.message}`);
            }
        }

        // The caller has this content already
        if (!force && hash && hashResponse?.data?.hash === hash) {
            return { json: null, changed: false, hash };
        }
        const agent = `${appName}, RND: ${randomID}, Node:${process.version}, V:${
            require('@iobroker/js-controller-common/package.json').version
        }`;
        try {
            const response = await axios<ioBroker.RepositoryJson>({
                url,
                timeout: 10_000,
                headers: { 'User-Agent': agent },
            });
            data = response.data;
        } catch (e) {
            throw new Error(`Cannot download repository file from "${url}": ${e.message}`);
        }
    } else {
        if (fs.existsSync(url)) {
            try {
                data = JSON.parse(fs.readFileSync(url).toString('utf8'));
            } catch (e) {
                throw new Error(`Error: Cannot read or parse file "${url}": ${e}`);
            }
        } else {
            throw new Error(`Error: Cannot find file "${url}"`);
        }
    }

    // axios gives invalid JSON back as text and without an error, e.g. if only a part of the file was on the server
    if (!isObject(data)) {
        throw new Error(`Repository file from "${url}" is damaged: it is not a valid JSON object`);
    }

    return {
        json: data,
        changed: hashResponse?.data ? hash !== hashResponse.data.hash : true,
        hash: hashResponse?.data ? hashResponse.data.hash : '',
    };
}

/**
 * Sends the given object to the diagnosis server
 *
 * @param obj - diagnosis object
 */
export async function sendDiagInfo(obj: Record<string, any>): Promise<void> {
    const objStr = JSON.stringify(obj);
    console.log(`Send diag info: ${objStr}`);
    const params = new URLSearchParams();
    params.append('data', objStr);
    const config = {
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        timeout: 4000,
    };

    try {
        await axios.post(`http://download.${appName}.net/diag.php`, params, config);
    } catch (e) {
        console.log(`Cannot send diag info: ${e.message}`);
    }
}

/**
 * Finds the adapter directory of a given adapter
 *
 * @param adapter name of the adapter, e.g., hm-rpc
 * @returns path to adapter directory or null if no directory found
 */
export function getAdapterDir(adapter: string): string | null {
    // snip off 'iobroker.'
    if (adapter.toLowerCase().startsWith(`${appNameLowerCase}.`)) {
        adapter = adapter.substring(appName.length + 1);
    }
    // snip off instance id
    if (/\.\d+$/.test(adapter)) {
        adapter = adapter.slice(0, adapter.lastIndexOf('.'));
    }

    const possibilities = [`${appName.toLowerCase()}.${adapter}/package.json`, `${appName}.${adapter}/package.json`];

    let adapterPath;
    for (const possibility of possibilities) {
        // special case to didn't read adapters from js-controller/node_module/adapter and check first in parent directory
        if (fs.existsSync(path.join(getControllerDir(), '..', possibility))) {
            adapterPath = path.join(getControllerDir(), '..', possibility);
        } else if (fs.existsSync(path.join(getControllerDir(), 'node_modules', possibility))) {
            adapterPath = path.join(getControllerDir(), 'node_modules', possibility);
        } else {
            try {
                adapterPath = require.resolve(possibility);
            } catch {
                // not found
            }
        }
        if (adapterPath) {
            break;
        }
    }

    if (!adapterPath) {
        return null; // inactive
    }
    const parts = path.normalize(adapterPath).split(/[\\/]/g);
    parts.pop();
    return parts.join('/');
}

/**
 * Checks if an instance is assigned to the given host
 *
 * An instance is assigned to a host only by its hostname in `common.host`, an IP address is not accepted.
 * An instance with an empty `common.host` is not assigned to any host, so this returns false for it.
 * The controller claims such an instance on start and writes its hostname into `common.host`.
 *
 * @param instance the instance object
 * @param hostname name of the host, like `tools.getHostName()`
 */
export function isInstanceAssignedToHost(
    instance: Pick<ioBroker.InstanceObject, 'common'> | null | undefined,
    hostname: string,
): boolean {
    return !!hostname && instance?.common?.host === hostname;
}

/**
 * Returns the hostname of this host
 */
export function getHostName(): string {
    if (process.env.IOB_HOSTNAME) {
        return process.env.IOB_HOSTNAME;
    }

    try {
        const configName = getConfigFileName();
        const config = fs.readJSONSync(configName);
        return config.system?.hostname || os.hostname();
    } catch {
        return os.hostname();
    }
}

/**
 * Environment variable with which the host tells a CLI started by `cmdExec` who sent the command, e.g.
 * `system.adapter.admin.0` or `system.adapter.web.0.mcp`. The CLI writes it as `from` of its objects.
 */
export const CLI_FROM_ENV = 'IOB_CLI_FROM';

/** Environment variable with which the host tells a CLI started by `cmdExec` the user who sent the command */
export const CLI_USER_ENV = 'IOB_CLI_USER';

/** What may be given in {@link CLI_FROM_ENV}: an instance, optionally with a part of it, e.g. `system.adapter.web.0.mcp` */
const CLI_FROM_PATTERN = /^system\.adapter\.[^.\s]+\.\d+(\.[^\s]+)?$/;

/** What may be given in {@link CLI_USER_ENV} */
const CLI_USER_PATTERN = /^system\.user\.[^\s]+$/;

/**
 * `from` of the objects the CLI writes: who sent the command to the host with `cmdExec`, see {@link CLI_FROM_ENV},
 * otherwise `system.host.<host>.cli`
 */
export function getCliObjectFrom(): string {
    const from = process.env[CLI_FROM_ENV];
    if (from && CLI_FROM_PATTERN.test(from)) {
        return from;
    }
    return `system.host.${getHostName()}.cli`;
}

/** `user` of the objects the CLI writes, if the host passed it with `cmdExec`, see {@link CLI_USER_ENV} */
export function getCliObjectUser(): `system.user.${string}` | undefined {
    const user = process.env[CLI_USER_ENV];
    if (user && CLI_USER_PATTERN.test(user)) {
        return user as `system.user.${string}`;
    }
    return undefined;
}

/**
 * Who writes an object in the CLI: `from` and, if known, `user` - to be spread into a new object
 */
export function getCliObjectAuthor(): { from: string; user?: `system.user.${string}` } {
    const user = getCliObjectUser();
    return user ? { from: getCliObjectFrom(), user } : { from: getCliObjectFrom() };
}

/**
 * Set `from` and, if known, `user` of an object the CLI writes
 *
 * @param obj the object to be written
 * @returns the same object
 */
export function setCliObjectAuthor<T extends { from?: string; user?: string }>(obj: T): T {
    Object.assign(obj, getCliObjectAuthor());
    return obj;
}

/**
 * The environment for a CLI the host starts for `cmdExec`, which tells it who sent the command: the sending
 * instance, or a part of it it names in the message (`system.adapter.web.0` may send `system.adapter.web.0.mcp`,
 * not another instance), and the user it names. Without an instance as sender the CLI writes as itself.
 *
 * @param sender `from` of the message, e.g. `system.adapter.admin.0`
 * @param message the message, may name `from` and `user`
 * @param message.from a part of the sending instance, e.g. `system.adapter.web.0.mcp`
 * @param message.user the user who asked for the command, e.g. `system.user.admin`
 * @returns the variables to add to the environment of the CLI
 */
export function getCliAuthorEnv(
    sender: string | undefined,
    message: { from?: unknown; user?: unknown } | undefined,
): Record<string, string> {
    if (!sender || !CLI_FROM_PATTERN.test(sender)) {
        return {};
    }
    const from =
        typeof message?.from === 'string' &&
        (message.from === sender || message.from.startsWith(`${sender}.`)) &&
        CLI_FROM_PATTERN.test(message.from)
            ? message.from
            : sender;
    const env: Record<string, string> = { [CLI_FROM_ENV]: from };
    if (typeof message?.user === 'string' && CLI_USER_PATTERN.test(message.user)) {
        env[CLI_USER_ENV] = message.user;
    }
    return env;
}

/**
 * Read version of system NPM
 *
 * @returns NPM version
 */
async function getSystemNpmVersion(): Promise<string | null> {
    // remove local node_modules\.bin dir from a path,
    // or we potentially get a wrong npm version
    const newEnv = Object.assign({}, process.env);

    newEnv.PATH = (newEnv.PATH || newEnv.Path || newEnv.path || '')
        .split(path.delimiter)
        .filter(dir => {
            dir = dir.toLowerCase();
            return !dir.includes('iobroker') || !dir.includes(path.join('node_modules', '.bin'));
        })
        .join(path.delimiter);
    const result = await execAsync('npm -v', { env: newEnv, timeout: 10_000 });
    let version;
    if (result.stdout) {
        version = semver.valid(result.stdout.trim());
    }
    return version || null;
}

/** Options for installing a node module */
export interface InstallNodeModuleOptions {
    /**
     * Ignored: `--unsafe-perm` is no longer passed to npm. npm 7 and later do not know it any more - they run the
     * install scripts as the owner of the directory anyway - and npm 12 refuses it as an unknown flag
     *
     * @deprecated has no effect
     */
    unsafePerm?: boolean;
    /** Whether to include `stderr` in the output and increase the loglevel to include more than errors */
    debug?: boolean;
    /** Which directory to work in. If none is given, this defaults to ioBroker's root directory. */
    cwd?: string;
}

/**
 *
 * Figure out which package manager is in charge, but with a fallback to npm.
 *
 * @param cwd Which directory to work in. If none is given, this defaults to ioBroker's root directory.
 */
export async function detectPackageManagerWithFallback(cwd?: string): Promise<PackageManager> {
    // Loaded with `import()`, which our CommonJS build keeps, so that it is always the ESM build of pak. Its
    // CommonJS build (0.12) cannot run a command: it gets the ESM-only `nano-spawn` with `require()` and takes the
    // whole module for its default export, so every install from a CommonJS process - every adapter, via
    // `adapter.installNodeModule()` - failed with "(0 , import_nano_spawn.default) is not a function"
    const { detectPackageManager, packageManagers } = await import('@alcalzone/pak');

    try {
        // For the first attempt, use pak's default of requiring a lockfile. This makes sure we find ioBroker's root dir
        return await detectPackageManager(
            typeof cwd === 'string'
                ? // If a cwd was provided, use it
                  { cwd }
                : // Otherwise, try to find the ioBroker root dir
                  {
                      cwd: (isDevServerInstallation() && require.main?.path) || thisDir,
                      setCwdToPackageRoot: true,
                  },
        );
    } catch {
        // Lockfile is not found, use default to avoid picking up a wrong package manager
        // like a globally installed yarn
    }

    // Since we have no lockfile to rely on, assume the root dir is 2 levels above js-controller
    const ioBrokerRootDir = getRootDir();
    // And fallback to npm
    const pak = new packageManagers.npm();
    pak.cwd = cwd || ioBrokerRootDir;
    return pak;
}

/**
 * Installs a node module using npm or a similar package manager
 *
 * @param npmUrl Which node module to install
 * @param options Options for the installation
 */
export async function installNodeModule(
    npmUrl: string,
    options: InstallNodeModuleOptions = {},
): Promise<CommandResult> {
    // Figure out which package manager is in charge (probably npm at this point)
    const pak = await detectPackageManagerWithFallback(options.cwd);
    // By default, don't print all the stuff the package manager spits out
    if (!options.debug) {
        pak.loglevel = 'error';
    }

    // And install the module
    const installOpts: WithRequired<InstallOptions, 'additionalArgs'> = {
        additionalArgs: [],
    };

    // Set up streams to pass the command output through
    if (options.debug) {
        const stdall = new PassThrough();
        pak.stdall = stdall;
        pipeLinewise(stdall, process.stdout);
        installOpts.additionalArgs.push('--foreground-scripts');
    } else {
        const stdout = new PassThrough();
        pak.stdout = stdout;
        pipeLinewise(stdout, process.stdout);
    }

    return pak.install([npmUrl], installOpts);
}

/** Options for uninstalling a node module */
export interface UninstallNodeModuleOptions {
    /** Whether to include `stderr` in the output and increase the loglevel to include more than errors */
    debug?: boolean;
    /** Which directory to work in. If none is given, this defaults to ioBroker's root directory. */
    cwd?: string;
}

/**
 * Uninstalls a node module using npm or a similar package manager
 *
 * @param packageName Which node module to uninstall
 * @param options Options for the installation
 */
export async function uninstallNodeModule(
    packageName: string,
    options: UninstallNodeModuleOptions = {},
): Promise<CommandResult> {
    // Figure out which package manager is in charge (probably npm at this point)
    const pak = await detectPackageManagerWithFallback(options.cwd);
    // By default, don't print all the stuff the package manager spits out
    if (!options.debug) {
        pak.loglevel = 'error';
    }

    // Set up streams to pass the command output through
    if (options.debug) {
        const stdall = new PassThrough();
        pak.stdall = stdall;
        pipeLinewise(stdall, process.stdout);
    } else {
        const stdout = new PassThrough();
        pak.stdout = stdout;
        pipeLinewise(stdout, process.stdout);
    }

    return pak.uninstall([packageName]);
}

/** Options for rebuilding native node modules */
export interface RebuildNodeModulesOptions {
    /** Whether to include `stderr` in the output and increase the loglevel to include more than errors */
    debug?: boolean;
    /** Which directory to work in. If none is given, this defaults to ioBroker's root directory. */
    cwd?: string;
    /** module that should be rebuilt */
    module?: string;
}

/**
 * Rebuilds all native node_modules that are dependencies of the project in the current working directory / project root.
 * If `options.cwd` is given, the directory must contain a lockfile.
 *
 * @param options Options for the rebuild
 */
export async function rebuildNodeModules(options: RebuildNodeModulesOptions = {}): Promise<CommandResult> {
    // Figure out which package manager is in charge (probably npm at this point)
    const pak = await detectPackageManagerWithFallback(options.cwd);
    // By default, don't print all the stuff the package manager spits out
    if (!options.debug) {
        pak.loglevel = 'error';
    }

    // Set up streams to pass the command output through
    if (options.debug) {
        const stdall = new PassThrough();
        pak.stdall = stdall;
        pipeLinewise(stdall, process.stdout);
    } else {
        const stdout = new PassThrough();
        pak.stdout = stdout;
        pipeLinewise(stdout, process.stdout);
    }

    return pak.rebuild(options.module ? [options.module] : undefined);
}

/** Information about the disk on which ioBroker is installed */
export interface GetDiskInfoResponse {
    /** Total size of the disk in bytes */
    'Disk size': number;
    /** Free space on the disk in bytes */
    'Disk free': number;
}

/**
 * Read the disk-free space
 */
export async function getDiskInfo(): Promise<GetDiskInfoResponse | null> {
    // `statfs` is supported on all platforms and requires no external tools, like `wmic`,
    // which has been removed from current Windows versions. It can query any existing path
    // on the volume, so no drive letter is parsed and UNC installations work too
    const diskPaths: string[] = [];

    try {
        diskPaths.push(getRootDir());
    } catch {
        // the controller directory could not be determined, only the fallback below is left
    }

    // the directory of this module always exists and is located on the same volume
    diskPaths.push(thisDir);

    for (const diskPath of diskPaths) {
        try {
            const stats = await statfs(diskPath);

            return {
                'Disk size': stats.blocks * stats.bsize,
                'Disk free': stats.bavail * stats.bsize,
            };
        } catch (e) {
            console.log(e.message);
        }
    }

    return null;
}

/** Parsed information about an SSL/TLS certificate */
export interface CertificateInfo {
    /** path to the certificate file, or null if the certificate was passed directly */
    certificateFilename: string | null;
    /** the certificate itself */
    certificate: string;
    /** serial number */
    serialNumber: string;
    /** type of signature as text like "RSA" */
    signature: string;
    /** bits used for an encryption key like 2048 */
    keyLength: number;
    /** issuer of the certificate */
    issuer: Record<string, any>;
    /** subject that is signed */
    subject: Record<string, any>;
    /** server name this certificate belongs to */
    dnsNames: {
        /** Type of the subject alternative name entry */
        type: number;
        /** Value of the subject alternative name entry */
        value: string;
    }[];
    /** this certificate can be used for the following purposes */
    keyUsage: Record<string, any>;
    /** usable or client, server or ... */
    extKeyUsage: Record<string, any>;
    /** certificate validity start datetime */
    validityNotBefore: Date;
    /** certificate validity end datetime */
    validityNotAfter: Date;
}

/**
 * Returns information about a certificate
 *
 * @param cert The certificate as a PEM string, or a path to the certificate file
 * @returns certificate information object
 */
export function getCertificateInfo(cert: string): null | CertificateInfo {
    let info: CertificateInfo | null = null;

    if (!cert) {
        return null;
    }

    const pki = forge.pki;

    let certFile = null;
    try {
        if (typeof cert === 'string' && cert.length < 1024 && fs.existsSync(cert)) {
            certFile = cert;
            cert = fs.readFileSync(cert, 'utf8');
        }

        // cast to any we use some undocumented? the properties below
        const crt: any = pki.certificateFromPem(cert);

        info = {
            certificateFilename: certFile,
            certificate: cert,
            serialNumber: crt.serialNumber,
            signature: pki.oids[crt.signatureOid],
            keyLength: crt.publicKey.n.toString(2).length,
            issuer: crt.issuer,
            subject: crt.subject,
            dnsNames: crt.getExtension('subjectAltName').altNames,
            keyUsage: crt.getExtension('keyUsage'),
            extKeyUsage: crt.getExtension('extKeyUsage'),
            validityNotBefore: crt.validity.notBefore,
            validityNotAfter: crt.validity.notAfter,
        };

        // do not return info about values
        delete info.keyUsage.value;
        delete info.extKeyUsage.value;
        return info;
    } catch {
        return null;
    }
}

/** Default self-signed certificates shipped with the controller */
export interface DefaultCertificates {
    /** PEM encoded a default private key */
    defaultPrivate: string;
    /** PEM encoded default public certificate */
    defaultPublic: string;
}

/** Maximum time after which cert has to expire - 365 days in ms */
export const MAX_CERT_VALIDITY = 365 * 24 * 60 * 60 * 1_000;

/** Organization in the subject and issuer of the default certificates */
const DEFAULT_CERT_ORGANIZATION = 'ioBroker GmbH';

/** Characters a PrintableString may contain (X.680), e.g. no "_" */
const PRINTABLE_STRING = /^[A-Za-z0-9 '()+,\-./:=?]*$/;

/**
 * Check if a default certificate generated by an older js-controller cannot be read by browsers.
 *
 * Older versions wrote the names of subject and issuer as PrintableString, the default of node-forge.
 * If the host name contains a character that a PrintableString does not allow (e.g. `_` in `iobroker_test`),
 * Chrome rejects the certificate with ERR_SSL_SERVER_CERT_BAD_FORMAT, so it has to be generated again.
 * Certificates that were not generated by `generateDefaultCertificates()` are never reported.
 *
 * @param cert the PEM encoded certificate
 */
export function isMalformedDefaultCertificate(cert: string): boolean {
    let crt: forge.pki.Certificate;
    try {
        crt = forge.pki.certificateFromPem(cert);
    } catch {
        return false;
    }

    if (crt.issuer.getField('O')?.value !== DEFAULT_CERT_ORGANIZATION) {
        return false;
    }

    return [...crt.subject.attributes, ...crt.issuer.attributes].some(
        attr =>
            // the typings declare valueTagClass as asn1.Class, but node-forge puts the asn1.Type of the value there
            Number(attr.valueTagClass) === forge.asn1.Type.PRINTABLESTRING &&
            typeof attr.value === 'string' &&
            !PRINTABLE_STRING.test(attr.value),
    );
}

/**
 * Returns default SSL certificates (private and public)
 *
 *
 *  The following info will be returned:
 *     - defaultPrivate: private RSA key
 *     - defaultPublic: public certificate
 *
 *        <pre><code>
 *            const certificates = tools.generateDefaultCertificates();
 *        </code></pre>
 *
 * @param hostname the host name for the subject and the alternative names, the configured host name by default
 */
export function generateDefaultCertificates(hostname: string = getHostName()): DefaultCertificates {
    const pki = forge.pki;
    const keys = pki.rsa.generateKeyPair({ bits: 2048, e: 0x10001 });
    const cert = pki.createCertificate();

    cert.publicKey = keys.publicKey;
    cert.serialNumber = `0${makeid(17)}`;
    cert.validity.notBefore = new Date();

    cert.validity.notAfter = new Date(Date.now() + MAX_CERT_VALIDITY);

    // UTF8String instead of PrintableString, the default of node-forge: a PrintableString must not contain e.g. "_",
    // and Chrome rejects a certificate for the host "iobroker_test" with ERR_SSL_SERVER_CERT_BAD_FORMAT.
    // The typings of node-forge declare valueTagClass as asn1.Class, but it takes the asn1.Type of the value.
    const utf8 = forge.asn1.Type.UTF8 as unknown as forge.asn1.Class;
    const subAttrs = [
        { name: 'commonName', value: hostname, valueTagClass: utf8 },
        { name: 'organizationName', value: DEFAULT_CERT_ORGANIZATION, valueTagClass: utf8 },
        { shortName: 'OU', value: 'iobroker', valueTagClass: utf8 },
    ];

    // the certificate is self-signed, so the issuer is the subject itself
    cert.setSubject(subAttrs);
    cert.setIssuer(subAttrs);

    const altNames: { type: number; value?: string; ip?: string }[] = [];
    for (const name of [os.hostname(), hostname, 'localhost']) {
        // a dNSName is ASCII only (Chrome rejects e.g. an umlaut with ERR_CERT_INVALID), so use punycode;
        // a name that is no valid host name at all (e.g. with a space) gives "" and is left out
        const dns = name ? url.domainToASCII(name) : '';
        if (dns && !altNames.some(altName => altName.value === dns)) {
            altNames.push({ type: 2, value: dns });
        }
    }

    for (const ip of new Set(['127.0.0.1', '::1', ...findIPs()])) {
        // IPv6 addresses with a zone (e.g. fe80::1%eth0) cannot be put into a certificate
        if (!ip || ip.includes('%')) {
            continue;
        }
        try {
            // node-forge throws on an address it cannot encode, which must not prevent the certificate
            pki.createCertificate().setExtensions([{ name: 'subjectAltName', altNames: [{ type: 7, ip }] }]);
            altNames.push({ type: 7, ip });
        } catch {
            // ignore this address
        }
    }

    cert.setExtensions([
        {
            name: 'basicConstraints',
            critical: true,
            cA: false,
        },
        {
            name: 'keyUsage',
            critical: true,
            digitalSignature: true,
            keyEncipherment: true,
        },
        {
            name: 'subjectAltName',
            altNames,
        },
        {
            name: 'subjectKeyIdentifier',
        },
        {
            name: 'extKeyUsage',
            serverAuth: true,
            clientAuth: true,
        },
    ]);

    cert.sign(keys.privateKey, forge.md.sha256.create());

    const pem_pkey = pki.privateKeyToPem(keys.privateKey);
    const pem_cert = pki.certificateToPem(cert);

    return {
        defaultPrivate: pem_pkey,
        defaultPublic: pem_cert,
    };
}

function makeid(length: number): string {
    let result = '';
    const characters = 'abcdef0123456789';
    const charactersLength = characters.length;
    for (let i = 0; i < length; i++) {
        result += characters.charAt(Math.floor(Math.random() * charactersLength));
    }
    return result;
}

/**
 * Collects information about host and available adapters
 *
 *  The following info will be collected:
 *    - available adapters
 *    - node.js --version
 *    - npm --version
 *
 * @param objects db
 */
export async function getHostInfo(objects: ObjectsRedisClient): Promise<HostInfo> {
    const systemConfig: ioBroker.SystemConfigObject = await objects.getObjectAsync('system.config');
    const systemRepos: ioBroker.RepositoryObject = await objects.getObjectAsync('system.repositories');

    // The number of adapters of the largest active repository: the entry counts them, so the content is not read
    // for it. With several active repositories an adapter can be in more than one, and the content would tell
    // how many there are together - for a number that only informs
    let adapterCount = 0;
    if (systemRepos?.native?.repositories && systemConfig) {
        const repos: string[] = Array.isArray(systemConfig.common.activeRepo)
            ? systemConfig.common.activeRepo
            : [systemConfig.common.activeRepo];
        for (const repo of repos) {
            const entry = systemRepos.native.repositories[repo];
            if (!entry || typeof entry === 'string') {
                continue;
            }
            // an object of js-controller 7 that was not migrated yet has the content itself
            const count =
                entry.adapterCount ?? Object.keys(entry.json || {}).filter(name => name !== '_repoInfo').length;
            adapterCount = Math.max(adapterCount, count);
        }
    }

    if (!npmVersion) {
        try {
            npmVersion = (await getSystemNpmVersion()) || '';
        } catch (e) {
            console.error(`Cannot get NPM version: ${e.message}`);
        }
    }

    const cpus = os.cpus();
    const dateObj = new Date();

    const data: HostInfo = {
        Platform: isDocker() ? 'docker' : os.platform(),
        os: process.platform,
        Architecture: os.arch(),
        CPUs: cpus && Array.isArray(cpus) ? cpus.length : null,
        Speed: cpus && Array.isArray(cpus) ? cpus[0].speed : null,
        Model: cpus && Array.isArray(cpus) ? cpus[0].model : null,
        RAM: os.totalmem(),
        'System uptime': Math.round(os.uptime()),
        'Node.js': process.version,
        time: dateObj.getTime(),
        timeOffset: dateObj.getTimezoneOffset(),
        NPM: npmVersion,
        'adapters count': adapterCount,
    };

    if (data.Platform === 'win32') {
        data.Platform = 'Windows';
    } else if (data.Platform === 'darwin') {
        data.Platform = 'OSX';
    }

    if (data.Platform === 'docker') {
        data.dockerInformation = getDockerInformation();
    }

    try {
        const info = await getDiskInfo();
        if (info) {
            Object.assign(data, info);
        }
    } catch (e) {
        console.error(`Cannot get disk information: ${e.message}`);
    }

    return data;
}

/**
 * Finds the controller root directory
 *
 * @returns absolute path to controller dir without ending slash
 */
export function getControllerDir(): string {
    const possibilities = ['iobroker.js-controller', 'ioBroker.js-controller'];
    for (const pkg of possibilities) {
        try {
            // package.json is guaranteed to be in the module root folder,
            // so once that is resolved, take the dirname, and we're done
            const possiblePath = require.resolve(`${pkg}/package.json`);

            if (fs.existsSync(possiblePath)) {
                return path.dirname(possiblePath);
            }
        } catch {
            /* not found */
        }
    }

    // Also check in the current check dir (along with iobroker.js-controller sub-dirs)
    let checkPath = path.join(thisDir, '..', '..');

    possibilities.unshift('');

    while (true) {
        for (const pkg of possibilities) {
            try {
                const possiblePath = path.join(checkPath, pkg);

                if (fs.existsSync(path.join(possiblePath, `${appNameLowerCase}.js`))) {
                    return possiblePath;
                }
            } catch {
                // not found, continue with next possibility
            }
        }

        // Controller isn't found here - go to the parent dir
        const newPath = path.dirname(checkPath);
        if (newPath === checkPath) {
            // We already reached the root dir, abort
            break;
        }
        checkPath = newPath;
    }

    throw new Error('Could not determine controller directory');
}

/**
 * Get the root dir of the ioBroker installation
 */
export function getRootDir(): string {
    return path.join(getControllerDir(), '..', '..');
}

/**
 * Check whether a Node.js version fulfills a range like `engines.node`.
 *
 * A prerelease or nightly build counts by its version, so `27.0.0-alpha.0` fulfills `>=22` but not `>=22 <27`. semver
 * would otherwise refuse every prerelease for such a range, and with it every test system of a new Node.js version.
 *
 * @param range the required range
 * @param nodeVersion the version to check, by default the running one
 * @returns true if the version is in this range
 */
export function nodeVersionSatisfies(range: string, nodeVersion: string = process.version): boolean {
    return semver.satisfies(nodeVersion, range, { includePrerelease: true });
}

/** Returns whether the current process is executed via dev-server */
export function isDevServerInstallation(): boolean {
    return !!require.main?.path.includes(`${path.sep}.dev-server${path.sep}`);
}

/**
 * All paths are returned always relative to /node_modules/' + appName + '.js-controller
 * the result has always "/" as the last symbol
 */
export function getDefaultDataDir(): string {
    // Allow overriding the data directory with an environment variable
    let envDataDir = process.env[`${appName.toUpperCase()}_DATA_DIR`];
    if (envDataDir) {
        if (path.isAbsolute(envDataDir)) {
            envDataDir = path.relative(getControllerDir(), envDataDir);
        }
        return envDataDir;
    }

    if (isDevInstallation()) {
        // dev install
        return './data/';
    }

    return path.join('..', '..', `${appNameLowerCase}-data/`);
}

/**
 * Determine where an adapter's Python virtual environment lives
 *
 * Lives here rather than in the controller because the CLI needs the same path when it removes an
 * adapter: the environment is host-local state like node_modules and has to be cleaned up with it.
 * One environment per adapter rather than per instance -- the isolation exists to keep adapters
 * from fighting over package versions, which is not a problem two instances of the same adapter
 * can have.
 *
 * The result is absolute on purpose. getDefaultDataDir() is relative to the controller directory
 * by design, but the interpreter path derived from this becomes the executable of a spawn() whose
 * cwd is the adapter's package directory -- a relative path would be resolved against that and
 * fail with ENOENT, while every check done from the controller's own cwd would still pass.
 *
 * @param adapterName name of the adapter without the `iobroker.` prefix
 */
export function getPythonEnvDir(adapterName: string): string {
    return path.resolve(getControllerDir(), getDefaultDataDir(), 'py', adapterName);
}

/**
 * Returns the path of the config file
 */
export function getConfigFileName(): string {
    // Allow overriding the config file location with an environment variable
    let envDataDir = process.env[`${appName.toUpperCase()}_DATA_DIR`];
    if (envDataDir) {
        if (!path.isAbsolute(envDataDir)) {
            envDataDir = path.join(getControllerDir(), envDataDir);
        }
        return path.join(envDataDir, `${appNameLowerCase}.json`);
    }

    const controllerDir = getControllerDir();
    const fallbackConfigFile = path.join(controllerDir, 'data', `${appNameLowerCase}.json`);
    const isDevInstall = isDevInstallation();

    if (isDevInstall) {
        const devConfigFile = path.join(controllerDir, 'conf', `${appNameLowerCase}.json`);

        if (fs.existsSync(devConfigFile)) {
            return devConfigFile;
        } else if (fs.existsSync(fallbackConfigFile)) {
            return fallbackConfigFile;
        }
    }

    const prodConfigFile = path.join(getRootDir(), `${appNameLowerCase}-data`, `${appNameLowerCase}.json`);

    if (!fs.existsSync(prodConfigFile) && isDevInstall) {
        return fallbackConfigFile;
    }

    return prodConfigFile;
}

/**
 * Puts all values from an `arguments` object into an array, starting at the given index
 *
 * @param argsObj An `arguments` object as passed to a function
 * @param startIndex The optional index to start taking the arguments from
 */
function sliceArgs(argsObj: IArguments, startIndex = 0): any[] {
    if (startIndex === null || startIndex === undefined) {
        startIndex = 0;
    }
    const ret = [];
    for (let i = startIndex; i < argsObj.length; i++) {
        ret.push(argsObj[i]);
    }
    return ret;
}

/**
 * Promisifies a function which returns an error as the first argument in its callback
 *
 * @param fn The function to promisify
 * @param context (optional) The context (value of `this` to bind the function to)
 * @param returnArgNames (optional) If the callback contains multiple arguments,
 * you can combine them into one object by passing the names as an array.
 * Otherwise, the Promise will resolve with an array
 */
export function promisify(
    fn: (...args: any[]) => void,
    context?: any,
    returnArgNames?: string[],
): (...args: any[]) => Promise<any> {
    return function () {
        // eslint-disable-next-line prefer-rest-params
        const args = sliceArgs(arguments);
        // @ts-expect-error we cannot know the type of `this`
        context = context || this;
        // eslint-disable-next-line no-async-promise-executor
        return new Promise<void | Record<string, any> | any[]>(async (resolve, reject) => {
            try {
                // await this to allow streamlining errors not passed via callback by async methods
                // eslint-disable-next-line @typescript-eslint/await-thenable
                await fn.apply(
                    context,
                    args.concat([
                        function (error: string | Error, result: any) {
                            if (error) {
                                return reject(error instanceof Error ? error : new Error(error));
                            }
                            // decide on how we want to return the callback arguments
                            switch (arguments.length) {
                                case 1: // only an error was given
                                    return resolve(); // Promise<void>
                                case 2: // a single value (result) was returned
                                    return resolve(result);
                                default: {
                                    // multiple values should be returned
                                    let ret: Record<string, any> | any[];
                                    // eslint-disable-next-line prefer-rest-params
                                    const extraArgs = sliceArgs(arguments, 1);
                                    if (returnArgNames && returnArgNames.length === extraArgs.length) {
                                        // we can build an object
                                        ret = {};
                                        for (let i = 0; i < returnArgNames.length; i++) {
                                            ret[returnArgNames[i]] = extraArgs[i];
                                        }
                                    } else {
                                        // we return the raw array
                                        ret = extraArgs;
                                    }
                                    return resolve(ret);
                                }
                            }
                        },
                    ]),
                );
            } catch (e) {
                reject(e as Error);
            }
        });
    };
}

/**
 * Promisifies a function which does not provide an error as the first argument in its callback
 *
 * @param fn The function to promisify
 * @param context (optional) The context (value of `this` to bind the function to)
 * @param returnArgNames (optional) If the callback contains multiple arguments,
 * you can combine them into one object by passing the names as an array.
 * Otherwise, the Promise will resolve with an array
 */
export function promisifyNoError(
    fn: (...args: any[]) => void,
    context?: any,
    returnArgNames?: string[],
): (...args: any[]) => Promise<any> {
    return function () {
        // eslint-disable-next-line prefer-rest-params
        const args = sliceArgs(arguments);
        // @ts-expect-error we cannot know the type of `this`
        context = context || this;
        return new Promise<void | Record<string, any> | any[]>((resolve, _reject) => {
            fn.apply(
                context,
                args.concat([
                    function (result: any) {
                        // decide on how we want to return the callback arguments
                        switch (arguments.length) {
                            case 0: // no arguments were given
                                return resolve(); // Promise<void>
                            case 1: // a single value (result) was returned
                                return resolve(result);
                            default: {
                                // multiple values should be returned
                                let ret: Record<string, any> | any[];
                                // eslint-disable-next-line prefer-rest-params
                                const extraArgs = sliceArgs(arguments, 0);
                                if (returnArgNames && returnArgNames.length === extraArgs.length) {
                                    // we can build an object
                                    ret = {};
                                    for (let i = 0; i < returnArgNames.length; i++) {
                                        ret[returnArgNames[i]] = extraArgs[i];
                                    }
                                } else {
                                    // we return the raw array
                                    ret = extraArgs;
                                }
                                return resolve(ret);
                            }
                        }
                    },
                ]),
            );
        });
    };
}

async function _setQualityForStates(states: StatesRedisClient, keys: string[], quality: number): Promise<void> {
    for (const key of keys) {
        try {
            await states.setState(key, { ack: null, q: quality });
        } catch {
            // ignore
        }
    }
}

/**
 * Set the given quality code on all states belonging to an instance
 *
 * @param objects The objects database client
 * @param states The states database client
 * @param namespace The instance namespace whose states should be updated (e.g. "admin.0")
 * @param q The quality code to assign to each state
 */
export function setQualityForInstance(
    objects: ObjectsRedisClient,
    states: StatesRedisClient,
    namespace: string,
    q: number,
): Promise<void> {
    return new Promise<void>((resolve, reject) => {
        objects.getObjectView(
            'system',
            'state',
            {
                startkey: `${namespace}.`,
                endkey: `${namespace}.\u9999`,
                include_docs: false,
            },
            (err: Error | null, _states?: GetObjectViewResult<ioBroker.StateObject>) => {
                if (err) {
                    reject(err);
                } else {
                    let keys: string[] = [];
                    if (_states?.rows) {
                        for (const row of _states.rows) {
                            const id = row.id;
                            // if instance still active, but a device is offline
                            if (!(q & 0x10) && id.match(/\.info\.connection$/)) {
                                continue;
                            }
                            keys.push(id);
                        }
                    }
                    // read all values for IDs
                    states.getStates(keys, async (_err: Error | null, values: Record<string, ioBroker.State>) => {
                        // Get only states that have ack = true
                        keys = keys.filter((_id, i) => values[i] && values[i].ack);
                        // update quality code of the states to new one
                        await _setQualityForStates(states, keys, q);
                        resolve();
                    });
                }
            },
        );
    });
}

/**
 * Converts ioB pattern into regex.
 *
 * @param pattern - Regex string to use it in new RegExp(pattern)
 */
export function pattern2RegEx(pattern: string): string {
    pattern = (pattern || '').toString();

    if (!isValidPattern(pattern)) {
        throw new Error(`The pattern "${pattern}" is not a valid ID pattern`);
    }

    const startsWithWildcard = pattern[0] === '*';
    const endsWithWildcard = pattern[pattern.length - 1] === '*';

    pattern = pattern.replace(/[-/\\^$+?.()|[\]{}]/g, '\\$&').replace(/\*/g, '.*');

    return (startsWithWildcard ? '' : '^') + pattern + (endsWithWildcard ? '' : '$');
}

/**
 * Checks if a pattern is valid
 *
 * @param pattern The pattern to check for validity
 */
export function isValidPattern(pattern: string): boolean {
    pattern = pattern.replace(/\*/g, '');

    return !FORBIDDEN_CHARS.test(pattern);
}

/**
 * Generates a stack trace that can be added to log outputs to trace their source
 *
 * @param [wrapperName] The wrapper function after which the stack trace should begin
 */
function captureStackTrace(wrapperName: string): string {
    if (typeof wrapperName !== 'string') {
        wrapperName = 'captureStackTrace';
    }

    const ret = new Error();
    if (ret.stack) {
        let foundSelf = false;
        const lines = ret.stack.split('\n').filter(line => {
            // keep all lines after this function's
            if (foundSelf) {
                return true;
            }
            if (line.includes(wrapperName)) {
                foundSelf = true;
            }
            return false;
        });
        return lines.join('\n');
    }
    return '';
}

/**
 * Appends the stack trace generated by `captureStackTrace` to the given string
 *
 * @param str - The string to append the stack trace to
 */
export function appendStackTrace(str: string): string {
    // Convert anything that isn't a string into a string
    if (typeof str !== 'string') {
        str = String(str);
    }
    if (!str.endsWith('\n')) {
        str += '\n';
    }
    return str + captureStackTrace('appendStackTrace');
}

/**
 * Encrypt the password/value with given key
 *
 * @param key - Secret key
 * @param value - value to encrypt
 */
function encryptLegacy(key: string, value: string): string {
    let result = '';
    for (let i = 0; i < value.length; i++) {
        result += String.fromCharCode(key[i % key.length].charCodeAt(0) ^ value.charCodeAt(i));
    }
    return result;
}

/**
 * Decrypt the password/value with given key
 *
 * @param key - Secret key
 * @param value - value to decrypt
 */
function decryptLegacy(key: string, value: string): string {
    let result = '';
    for (let i = 0; i < value.length; i++) {
        result += String.fromCharCode(key[i % key.length].charCodeAt(0) ^ value.charCodeAt(i));
    }
    return result;
}

/**
 * encrypts a value by a given key via AES-192-CBC
 *
 * @param key - Secret key
 * @param value - value to decrypt
 */
export function encrypt(key: string, value: string): string {
    if (!/^[0-9a-f]{48}$/.test(key)) {
        // key length is not matching for AES-192-CBC, or key is no valid hex - fallback to old encryption
        return encryptLegacy(key, value);
    }

    const iv = crypto.randomBytes(16);
    const cipher = crypto.createCipheriv('aes-192-cbc', Buffer.from(key, 'hex'), iv);

    const encrypted = Buffer.concat([cipher.update(value), cipher.final()]);

    return `$/aes-192-cbc:${iv.toString('hex')}:${encrypted.toString('hex')}`;
}

/**
 * encrypts a value by a given key via AES-192-CBC
 *
 * @param key - Secret key
 * @param value - value to decrypt
 */
export function decrypt(key: string, value: string): string {
    // if not encrypted as aes-192 or key not a valid 48-digit hex -> fallback
    if (!value.startsWith(`$/aes-192-cbc:`) || !/^[0-9a-f]{48}$/.test(key)) {
        return decryptLegacy(key, value);
    }

    const textParts = value.split(':', 3) as [algorithm: string, iv: string, encryptedText: string];
    const iv = Buffer.from(textParts[1], 'hex');
    const encryptedText = Buffer.from(textParts[2], 'hex');
    const decipher = crypto.createDecipheriv('aes-192-cbc', Buffer.from(key, 'hex'), iv);

    const decrypted = Buffer.concat([decipher.update(encryptedText), decipher.final()]);

    return decrypted.toString();
}

/** Options of `encryptArray` and `decryptArray` */
export interface EncryptArrayOptions {
    /** The objects whose values should be en/decrypted */
    obj: Record<string, unknown>;
    /** Keys which need to be en/decrypted */
    keys: string[];
    /** Secret to use for en/decryption */
    secret: string;
}

/**
 * Encrypt given keys of given object
 *
 * @param options keys, object and secret information
 */
export function encryptArray(options: EncryptArrayOptions): void {
    const { secret, obj, keys } = options;

    for (const attr of keys) {
        const val = getObjectAttribute(obj, attr);
        if (Array.isArray(val)) {
            const encrypted: string[] = [];
            for (let i = 0; i < val.length; i++) {
                encrypted[i] = typeof val[i] === 'string' ? encrypt(secret, val[i]) : val[i];
            }
            setObjectAttribute(obj, attr, encrypted);
        } else if (typeof val === 'string') {
            setObjectAttribute(obj, attr, encrypt(secret, val));
        }
    }
}

/**
 * Decrypt given keys of given object
 *
 * @param options keys, object and secret information
 */
export function decryptArray(options: EncryptArrayOptions): void {
    const { secret, obj, keys } = options;

    for (const attr of keys) {
        const val = getObjectAttribute(obj, attr);
        if (Array.isArray(val)) {
            const decrypted: string[] = [];
            for (let i = 0; i < val.length; i++) {
                decrypted[i] = typeof val[i] === 'string' ? decrypt(secret, val[i]) : val[i];
            }
            setObjectAttribute(obj, attr, decrypted);
        } else if (typeof val === 'string') {
            setObjectAttribute(obj, attr, decrypt(secret, val));
        }
    }
}

/**
 * Get attribute of an object with complex names
 *
 * @param obj - object to get the attribute from
 * @param attrParts - attribute parts
 * @param index - index of attribute part
 */
function _getObjectAttribute(obj: Record<string, any>, attrParts: string[], index: number): any {
    if (index === attrParts.length - 1) {
        return obj[attrParts[index]];
    }
    if (!obj[attrParts[index]] || typeof obj[attrParts[index]] !== 'object') {
        return;
    }
    if (Array.isArray(obj[attrParts[index]])) {
        const result: any = [];
        for (let i = 0; i < obj[attrParts[index]].length; i++) {
            result.push(_getObjectAttribute(obj[attrParts[index]][i], attrParts, index + 1));
        }
        return result;
    }

    return _getObjectAttribute(obj[attrParts[index]], attrParts, index + 1);
}

/**
 * Get attribute of an object with complex or simple names
 *
 * @param obj - object to get the attribute from
 * @param attr - attribute name, can be complex like `attr1.attr2.attr3`
 * @returns could be a value or an array
 */
export function getObjectAttribute(obj: Record<string, any>, attr: string): any {
    // Optimization for 98% of the cases
    if (!attr.includes('.')) {
        return obj[attr];
    }
    return _getObjectAttribute(obj, attr.split('.'), 0);
}

/**
 * Set attribute in an object with complex names
 *
 * @param obj - object to get the attribute from
 * @param value - value to set (Could be an array)
 * @param attrParts - attribute parts
 * @param index - index of attribute part
 */
function _setObjectAttribute(obj: Record<string, any>, value: any, attrParts: string[], index: number): any {
    if (index === attrParts.length - 1) {
        obj[attrParts[index]] = value;
        return;
    }
    if (!obj[attrParts[index]] || typeof obj[attrParts[index]] !== 'object') {
        return;
    }
    if (Array.isArray(obj[attrParts[index]])) {
        if (!Array.isArray(value)) {
            throw new Error('Value is not an array');
        }
        for (let i = 0; i < obj[attrParts[index]].length; i++) {
            _setObjectAttribute(obj[attrParts[index]][i], value[i], attrParts, index + 1);
        }
        return;
    }

    _setObjectAttribute(obj[attrParts[index]], value, attrParts, index + 1);
}

/**
 * Set attribute in an object with complex or simple names
 *
 * @param obj - object to get the attribute from
 * @param attr - attribute name, can be complex like `attr1.attr2.attr3`
 * @param value - value to set (could be a value or an array)
 */
export function setObjectAttribute(obj: Record<string, any>, attr: string, value: any): void {
    // Optimization for 98% of the cases
    if (!attr.includes('.')) {
        obj[attr] = value;
        return;
    }
    _setObjectAttribute(obj, value, attr.split('.'), 0);
}

/**
 * Delete attribute in an object with complex names
 *
 * @param obj - object to get the attribute from
 * @param attrParts - attribute parts
 * @param index - index of attribute part
 */
function _deleteObjectAttribute(obj: Record<string, any>, attrParts: string[], index: number): any {
    if (index === attrParts.length - 1) {
        delete obj[attrParts[index]];
        return;
    }
    if (!obj[attrParts[index]] || typeof obj[attrParts[index]] !== 'object') {
        return;
    }
    if (Array.isArray(obj[attrParts[index]])) {
        for (let i = 0; i < obj[attrParts[index]].length; i++) {
            _deleteObjectAttribute(obj[attrParts[index]][i], attrParts, index + 1);
        }
        return;
    }

    _deleteObjectAttribute(obj[attrParts[index]], attrParts, index + 1);
}

/**
 * Delete attribute in an object with complex names
 *
 * @param obj - object to get the attribute from
 * @param attr - attribute name, can be complex like `attr1.attr2.attr3`
 */
export function deleteObjectAttribute(obj: Record<string, any>, attr: string): void {
    // Optimization for 98% of the cases
    if (!attr.includes('.')) {
        delete obj[attr];
        return;
    }

    _deleteObjectAttribute(obj, attr.split('.'), 0);
}

/**
 * Tests whether the given variable is a real object and not an Array
 *
 * @param it The variable to test
 * @returns true if it is Record<string, any>
 */
export function isObject(it: unknown): it is Record<string, any> {
    // This is necessary because:
    // typeof null === 'object'
    // typeof [] === 'object'
    // [] instanceof Object === true
    return Object.prototype.toString.call(it) === '[object Object]'; // this code is 25% faster than below one
    // return it && typeof it === 'object' && !(it instanceof Array);
}

/**
 * Tests whether the given variable is really an Array
 *
 * @param it The variable to test
 */
export function isArray(it: unknown): it is any[] {
    return Array.isArray(it);
}

/**
 * Measure the Node.js event loop lag and repeatedly call the provided callback function with the updated results
 *
 * @param ms The number of milliseconds for monitoring
 * @param cb Callback function to call for each new value
 */
export function measureEventLoopLag(ms: number, cb: (eventLoopLag?: number) => void): void {
    let start = hrtime();

    let timeout = setTimeout(check, ms);
    timeout.unref();

    function check(): void {
        // workaround for https://github.com/joyent/node/issues/8364
        clearTimeout(timeout);

        // how much time has actually elapsed in the loop beyond what
        // setTimeout says is supposed to happen. we use setTimeout to
        // cover multiple iterations of the event loop, getting a larger
        // sample of what the process is working on.
        const t = hrtime();

        // we use Math.max to handle a case where timers are running efficiently
        // and our callback executes earlier than `ms` due to how timers are
        // implemented. this is ok. it means we're healthy.
        cb?.(Math.max(0, t - start - ms));
        start = t;

        timeout = setTimeout(check, ms);
        timeout.unref();
    }

    function hrtime(): number {
        const t = process.hrtime();
        return t[0] * 1e3 + t[1] / 1e6;
    }
}

/**
 * This function converts state values by read and write of aliases. Function is synchronous.
 * On errors, null is returned instead
 *
 * @param options Source and target common/id definitions, the state to convert and a logger
 */
export function formatAliasValue(options: FormatAliasValueOptions): ioBroker.State | null {
    const { sourceCommon, sourceId, targetCommon, targetId, state, logger } = options;
    const logNamespace = options.logNamespace ? `${options.logNamespace} ` : '';

    if (!state) {
        return null;
    }
    if (state.val === undefined) {
        state.val = null;
        return state;
    }

    if (targetCommon?.alias?.read) {
        if (!sourceCommon) {
            logger.error(
                `${logNamespace}source in "${targetId}" does not exist for "read" function: "${targetCommon.alias.read}"`,
            );
            return null;
        }
        try {
            state.val = applyAliasTransformer({
                transformer: targetCommon.alias.read,
                firstCommon: targetCommon,
                secondCommon: sourceCommon,
                isRead: true,
                state,
            });
        } catch (e) {
            logger.error(
                `${logNamespace}Invalid read function for "${targetId}": "${targetCommon.alias.read}" => ${e.message}`,
            );
            return null;
        }
    }

    if (sourceCommon?.alias?.write) {
        if (!targetCommon) {
            logger.error(
                `${logNamespace}target for "${sourceId}" does not exist for "write" function: "${sourceCommon.alias.write}"`,
            );
            return null;
        }
        try {
            state.val = applyAliasTransformer({
                transformer: sourceCommon.alias.write,
                firstCommon: sourceCommon,
                secondCommon: targetCommon,
                isRead: false,
                state,
            });
        } catch (e) {
            logger.error(
                `${logNamespace}Invalid write function for "${sourceId}": "${sourceCommon.alias.write}" => ${e.message}`,
            );
            return null;
        }
    }

    state.val = applyAliasConvenienceConversion({ state, targetCommon });
    state.val = applyAliasAutoScaling({ state, sourceCommon, targetCommon });

    return state;
}

/**
 * remove given id from all enums
 *
 * @param objects object to access objects db
 * @param id the object id which will be deleted from enums
 * @param allEnums objects with all enums to use - if not provided all enums will be queried
 * @returns Promise All objects are tried to be updated - reject will happen as soon as one fails with the error of the first fail
 */
export async function removeIdFromAllEnums(
    objects: ObjectsRedisClient,
    id: string,
    allEnums?: Record<string, ioBroker.EnumObject>,
): Promise<void> {
    allEnums ||= await getAllEnums(objects);

    let error = null;
    for (const [enumId, enumObj] of Object.entries(allEnums)) {
        const idx = enumObj.common.members ? enumObj.common.members.indexOf(id) : -1;
        if (idx !== -1) {
            // the id is in the enum now we have to remove it
            enumObj.common.members!.splice(idx, 1);
            try {
                await objects.setObjectAsync(enumId, enumObj);
                // update cache directly to prevent race conditions when sending many delete in a short time
                allEnums[enumId] = enumObj;
            } catch (err) {
                error ||= err;
            }
        }
    }
    if (error) {
        throw error;
    }
}

/**
 * Parses dependencies to a standardized object of form
 *
 * @param dependencies dependencies array or single dependency
 * @returns parsedDeps parsed dependencies
 */
export function parseDependencies(
    dependencies: string[] | Record<string, string>[] | string | Record<string, string> | undefined,
): Record<string, string> {
    let adapters: Record<string, string> = {};
    if (Array.isArray(dependencies)) {
        dependencies.forEach(rule => {
            if (typeof rule === 'string') {
                // No version given, all are okay
                adapters[rule] = '*';
            } else if (isObject(rule)) {
                // can be if an object containing a single adapter or multiple
                Object.keys(rule)
                    .filter(adapter => !adapters[adapter])
                    .forEach(adapter => (adapters[adapter] = rule[adapter]));
            }
        });
    } else if (typeof dependencies === 'string') {
        // it's a single string without version requirement
        adapters[dependencies] = '*';
    } else if (isObject(dependencies)) {
        // if dependencies is already an object, just use it
        adapters = dependencies;
    }
    return adapters;
}

/**
 * Validates types of `obj.common` properties and `object.type`, if invalid types are used, an error is thrown.
 * If attributes of `obj.common` are not provided, no error is thrown. obj.type has to be there and has to be valid.
 *
 * @param obj an object which will be validated
 * @param extend (optional) if true checks allow more optional cases for extendObject calls
 * @throws {Error} if a property has the wrong type or `obj.type` is non-existing
 */
export function validateGeneralObjectProperties(
    obj: ioBroker.SettableObject | null | undefined,
    extend?: boolean,
): void {
    if (!obj || (obj.type === undefined && !extend)) {
        throw new Error(`obj.type has to exist`);
    }

    if (obj.type !== undefined && typeof obj.type !== 'string') {
        throw new Error(`obj.type has an invalid type! Expected "string", received "${typeof (obj as any).type}"`);
    }

    if (obj.native !== undefined && !isObject(obj.native)) {
        throw new Error(`obj.native has an invalid type! Expected a "real object", received "${typeof obj.native}"`);
    }

    const allowedObjectTypes: ioBroker.ObjectType[] = [
        'state',
        'channel',
        'device',
        'enum',
        'host',
        'adapter',
        'instance',
        'meta',
        'config',
        'script',
        'user',
        'group',
        'chart',
        'folder',
        'schedule',
        'design',
    ];

    if (obj.type !== undefined && !allowedObjectTypes.includes(obj.type)) {
        throw new Error(
            `obj.type has an invalid value (${obj.type}) but has to be one of ${allowedObjectTypes.join(', ')}`,
        );
    }

    // obj.common is optional in general check
    if (!obj.common) {
        return;
    }

    if (obj.common.name !== undefined && typeof obj.common.name !== 'string' && typeof obj.common.name !== 'object') {
        throw new Error(
            `obj.common.name has an invalid type! Expected "string" or "object", received "${typeof obj.common.name}"`,
        );
    } else if (['adapter'].includes(obj.type) && typeof obj.common.name !== 'string') {
        // TODO: we need this for group/user too, but have to solve problems described in #1266
        // for some types, name needs to be a unique string
        throw new Error(`obj.common.name has an invalid type! Expected "string", received "${typeof obj.common.name}"`);
    }

    if ((obj.common as ioBroker.StateCommon).type !== undefined) {
        if (typeof (obj.common as ioBroker.StateCommon).type !== 'string') {
            throw new Error(
                `obj.common.type has an invalid type! Expected "string", received "${typeof (obj.common as ioBroker.StateCommon).type}"`,
            );
        }

        if (obj.type === 'state') {
            // if an object type indicates a state, check that `common.type` matches
            const allowedStateTypes = ['number', 'string', 'boolean', 'array', 'object', 'mixed', 'json'];
            if (!allowedStateTypes.includes(obj.common.type)) {
                throw new Error(
                    `obj.common.type has an invalid value (${
                        obj.common.type
                    }) but has to be one of ${allowedStateTypes.join(', ')}`,
                );
            }

            // ensure that min max only exists for common.type number and is number itself
            if (obj.common.min !== undefined) {
                if (typeof obj.common.min !== 'number') {
                    throw new Error(
                        `obj.common.min has an invalid type! Expected "number", received "${typeof obj.common.min}"`,
                    );
                }

                if (obj.common.type !== 'number' && obj.common.type !== 'mixed') {
                    throw new Error(
                        `obj.common.min is only allowed on obj.common.type "number" or "mixed", received "${obj.common.type}"`,
                    );
                }
            }

            if (obj.common.max !== undefined) {
                if (typeof obj.common.max !== 'number') {
                    throw new Error(
                        `obj.common.max has an invalid type! Expected "number", received "${typeof obj.common.max}"`,
                    );
                }

                if (obj.common.type !== 'number' && obj.common.type !== 'mixed') {
                    throw new Error(
                        `obj.common.max is only allowed on obj.common.type "number" or "mixed", received "${obj.common.type}"`,
                    );
                }

                if (obj.common.min !== undefined && obj.common.min > obj.common.max) {
                    throw new Error(
                        `obj.common.min (${obj.common.min}) needs to be less than or equal to obj.common.max (${obj.common.max})`,
                    );
                }
            }

            // ensure that default value has correct type
            if (obj.common.def != null) {
                // else do what strictObjectChecks does for val
                if (!(
                    (obj.common.type === 'mixed' && typeof obj.common.def !== 'object') ||
                    (obj.common.type !== 'object' && obj.common.type === typeof obj.common.def) ||
                    (obj.common.type === 'array' && typeof obj.common.def === 'string') ||
                    // @ts-expect-error deprecated
                    (obj.common.type === 'json' && typeof obj.common.def === 'string') ||
                    (obj.common.type === 'object' && typeof obj.common.def === 'string')
                )) {
                    // types can be 'number', 'string', 'boolean', 'array', 'object', 'mixed', 'json';
                    // 'array', 'object', 'json' need to be string
                    if (['object', 'json', 'array'].includes(obj.common.type)) {
                        throw new Error(
                            `Default value has to be stringified but received type "${typeof obj.common.def}"`,
                        );
                    } else {
                        throw new Error(
                            `Default value has to be ${
                                obj.common.type === 'mixed'
                                    ? `one of type "string", "number", "boolean"`
                                    : `type "${obj.common.type}"`
                            } but received type "${typeof obj.common.def}"`,
                        );
                    }
                }
            }
        }
    }

    if (
        (obj.common as ioBroker.StateCommon).read !== undefined &&
        typeof (obj.common as ioBroker.StateCommon).read !== 'boolean'
    ) {
        throw new Error(
            `obj.common.read has an invalid type! Expected "boolean", received "${typeof (obj.common as ioBroker.StateCommon).read}"`,
        );
    }

    if (
        (obj.common as ioBroker.StateCommon).write !== undefined &&
        typeof (obj.common as ioBroker.StateCommon).write !== 'boolean'
    ) {
        throw new Error(
            `obj.common.write has an invalid type! Expected "boolean", received "${typeof (obj.common as ioBroker.StateCommon).write}"`,
        );
    }

    if (obj.common.role !== undefined && typeof obj.common.role !== 'string') {
        throw new Error(`obj.common.role has an invalid type! Expected "string", received "${typeof obj.common.role}"`);
    }

    if (obj.common.desc !== undefined && typeof obj.common.desc !== 'string' && typeof obj.common.desc !== 'object') {
        throw new Error(
            `obj.common.desc has an invalid type! Expected "string" or "object", received "${typeof obj.common.desc}"`,
        );
    }

    if (obj.type === 'state' && obj.common.custom != null && !isObject(obj.common.custom)) {
        throw new Error(
            `obj.common.custom has an invalid type! Expected "object", received "${typeof obj.common.custom}"`,
        );
    }

    // common.states needs to be a real object or an array
    if (
        (obj.common as ioBroker.StateCommon).states != null && // we allow null for deletion TODO: implement https://github.com/ioBroker/ioBroker.js-controller/issues/1735
        !isObject((obj.common as ioBroker.StateCommon).states) &&
        !Array.isArray((obj.common as ioBroker.StateCommon).states)
    ) {
        throw new Error(
            `obj.common.states has an invalid type! Expected "object", received "${typeof (obj.common as ioBroker.StateCommon).states}"`,
        );
    }
}

/**
 * get all instances of all adapters in the list
 *
 * @param adapters list of adapter names to get instances for
 * @param objects class redis objects
 * @returns array of IDs
 */
export async function getAllInstances(adapters: string[], objects: ObjectsRedisClient): Promise<string[]> {
    const instances: string[] = [];

    for (let i = 0; i < adapters.length; i++) {
        if (!adapters[i]) {
            continue;
        }
        if (!adapters[i].includes('.')) {
            const inst = await getInstances(adapters[i], objects, false);
            for (let j = 0; j < inst.length; j++) {
                if (!instances.includes(inst[j])) {
                    instances.push(inst[j]);
                }
            }
        } else if (!instances.includes(adapters[i])) {
            instances.push(adapters[i]);
        }
    }

    return instances;
}

/** Just a helper, as we have no access to DB package and the specific types here */
type GetObjectViewResult<TObject extends ioBroker.AnyObject = ioBroker.Object> = Awaited<
    ioBroker.GetObjectViewPromise<TObject>
>;

/**
 * Get all existing enums
 *
 * @param objects - objects db
 * @returns Promise
 */
export async function getAllEnums(objects: ObjectsRedisClient): Promise<Record<string, ioBroker.EnumObject>> {
    const allEnums: Record<string, ioBroker.EnumObject> = {};
    const res: GetObjectViewResult<ioBroker.EnumObject> = await objects.getObjectViewAsync('system', 'enum', {
        startkey: 'enum.',
        endkey: 'enum.\u9999',
    });
    if (res?.rows) {
        for (const row of res.rows) {
            allEnums[row.id] = row.value;
        }
    }

    return allEnums;
}

/**
 * get async all instances of one adapter
 *
 * @param adapter name of the adapter
 * @param objects objects DB
 * @param withObjects return objects instead of only ids
 */
export async function getInstances<TWithObjects extends boolean>(
    adapter: string,
    objects: ObjectsRedisClient,
    withObjects: TWithObjects,
): Promise<TWithObjects extends true ? ioBroker.InstanceObject[] : ioBroker.ObjectIDs.Instance[]> {
    const arr = await objects.getObjectListAsync({
        startkey: `system.adapter.${adapter}.`,
        endkey: `system.adapter.${adapter}.\u9999`,
    });

    const instances = [];

    if (arr?.rows) {
        for (const row of arr.rows) {
            if (row.value.type !== 'instance') {
                continue;
            }
            if (withObjects) {
                instances.push(row.value);
            } else {
                instances.push(row.value._id);
            }
        }
    }

    return instances;
}

/** The error `execAsync` and `execFileAsync` reject with */
export interface ExecAsyncError extends Error {
    /** Output of the command on stdout, `''` if there was none */
    stdout: string;
    /** Output of the command on stderr, `''` if there was none */
    stderr: string;
    /** The exit code, or e.g. `ENOENT` if the command does not exist */
    code?: number | string | null;
    /** If the command was killed, e.g. by the `timeout` option */
    killed?: boolean;
    /** The signal that ended the command */
    signal?: NodeJS.Signals | null;
    /** The command line */
    cmd?: string;
}

/**
 * Turn the error of `exec` or `execFile` into the rejection of `execAsync` or `execFileAsync`. It keeps `code`,
 * `killed` and `signal` and carries the output of the command: callers like the PacketManager detect a command that
 * prints its usage with a non-zero exit code by it (#3577). The message is replaced by the output on stderr when there
 * is any, because that usually says more than "Command failed".
 *
 * @param error The error of `exec` or `execFile`
 * @param stdout The output of the command on stdout
 * @param stderr The output of the command on stderr
 * @returns The same error with `stdout` and `stderr`
 */
function execFailure(error: Error, stdout: string | Buffer, stderr: string | Buffer): ExecAsyncError {
    const failure = error as ExecAsyncError;
    failure.stdout = stdout?.toString() ?? '';
    failure.stderr = stderr?.toString() ?? '';
    if (failure.stderr) {
        failure.message = failure.stderr;
    }
    return failure;
}

/**
 * Executes a command asynchronously. On success, the promise resolves with stdout and stderr.
 * On error, the promise rejects with an `ExecAsyncError`: the exit code or signal, as well as stdout and stderr.
 *
 * @param command The command to execute
 * @param execOptions The options for child_process.exec
 * @returns child process promise
 */
export function execAsync(
    command: string,
    execOptions?: ExecOptions,
): Promise<{
    stdout?: string;
    stderr?: string;
}> {
    const defaultOptions = {
        // we do not want to show the node.js window on Windows
        windowsHide: true,
        // And we want to capture stdout/stderr
        encoding: 'utf8',
    };

    return new Promise<{
        stdout: string;
        stderr: string;
    }>((resolve, reject) => {
        exec(command, { ...defaultOptions, ...execOptions }, (error, stdout, stderr) => {
            if (error) {
                reject(execFailure(error, stdout, stderr));
            } else {
                resolve({
                    stderr: stderr?.toString(),
                    stdout: stdout?.toString(),
                });
            }
        });
    });
}

/**
 * Executes a command asynchronously. On success, the promise resolves with stdout and stderr.
 *
 * On error it rejects with the error of `child_process.execFile` as `ExecAsyncError`, whose `code` (the exit code, or
 * `ENOENT` when the command does not exist), `killed` and `signal` say what happened - a command killed by the
 * `timeout` option has to stay distinguishable from one that exited non-zero - and which carries `stdout` and
 * `stderr`. Only the message is replaced by the output on stderr when there is any, because that usually says more
 * than "Command failed".
 *
 * @param file The command to execute
 * @param args The arguments to pass to the command
 * @param execOptions The options for child_process.execFile
 * @returns child process promise
 */
export function execFileAsync(
    file: string,
    args: readonly string[],
    execOptions?: ExecOptions,
): Promise<{
    stdout?: string;
    stderr?: string;
}> {
    const defaultOptions = {
        // we do not want to show the node.js window on Windows
        windowsHide: true,
        // And we want to capture stdout/stderr
        encoding: 'utf8',
    };

    return new Promise<{
        stdout: string;
        stderr: string;
    }>((resolve, reject) => {
        execFile(file, [...args], { ...defaultOptions, ...execOptions }, (error, stdout, stderr) => {
            if (error) {
                // the error of execFile is an Error carrying `code`, `killed` and `signal` - what the caller
                // needs to tell a missing command and a timeout apart from a plain non-zero exit
                reject(execFailure(error, stdout, stderr));
            } else {
                resolve({
                    stderr: stderr?.toString(),
                    stdout: stdout?.toString(),
                });
            }
        });
    });
}

/**
 * Takes input from one stream and writes it to another as soon as a complete line was read.
 *
 * @param input The stream to read from
 * @param output The stream to write into
 */
export function pipeLinewise(input: NodeJS.ReadableStream, output: NodeJS.WritableStream): void {
    const rl = createInterface({
        input,
        crlfDelay: Infinity,
    });
    rl.on('line', line => {
        try {
            output.write(line + os.EOL);
        } catch {
            // ignore
        }
    });
    rl.on('error', () => {
        /** Ignore Errors */
    });
}

/**
 * Checks if an adapter is an ESM module or CJS
 *
 * @param adapter name of the adapter like hm-rpc
 */
export async function isAdapterEsmModule(adapter: string): Promise<boolean> {
    const adapterDir = getAdapterDir(adapter);
    if (!adapterDir) {
        throw new Error(`Could not find adapter dir of ${adapter}`);
    }

    const packJson = await fs.readJSON(path.join(adapterDir, 'package.json'), { encoding: 'utf-8' });

    return packJson.type === 'module';
}

/**
 * Find the adapter main file as full path
 *
 * @param adapter - adapter name of the adapter, e.g., hm-rpc
 * @returns full file name
 */
export async function resolveAdapterMainFile(adapter: string): Promise<string> {
    const adapterDir = getAdapterDir(adapter);
    if (!adapterDir) {
        throw new Error(`Could not find adapter dir of ${adapter}`);
    }

    const possibleMainFiles = ['main.js', `${adapter}.js`];

    // Add package.json -> main as the 2nd choice
    try {
        const pack = JSON.parse(await fs.readFile(path.join(adapterDir, 'package.json'), 'utf8'));
        if (pack && typeof pack.main === 'string') {
            possibleMainFiles.unshift(pack.main);
        }
    } catch {
        // Ignore, we have fallback solutions
    }

    // Add io-package.json -> common.main as the preferred choice
    try {
        const ioPack = JSON.parse(await fs.readFile(path.join(adapterDir, 'io-package.json'), 'utf8'));
        if (ioPack && ioPack.common && typeof ioPack.common.main === 'string') {
            possibleMainFiles.unshift(ioPack.common.main);
        }
    } catch {
        // Ignore, we have fallback solutions
    }

    // Try all possible main files
    for (const mainFile of possibleMainFiles) {
        const fullFileName = path.join(adapterDir, mainFile);
        if (await fs.pathExists(fullFileName)) {
            return fullFileName;
        }
    }

    throw new Error(`Could not find main file of ${adapter}`);
}

/** The module that registers the require hook to run the TypeScript main file of an adapter, a dependency of the js-controller */
export const TS_REQUIRE_HOOK = 'tsx/cjs';

/**
 * Returns the default nodeArgs required to execute the main file, e.g., transpile hooks for TypeScript
 *
 * @param mainFile Path to the adapter main file that will be executed
 * @returns default node args for cli
 */
export function getDefaultNodeArgs(mainFile: string): string[] {
    const ret: string[] = [];
    // Support for executing TypeScript files directly: the require hook of tsx transpiles them, also inside
    // `node_modules`, where every adapter is installed and where Node.js refuses its own type stripping.
    // Resolved from the working directory of the process, the directory of the adapter
    if (mainFile.endsWith('.ts')) {
        ret.push('-r', TS_REQUIRE_HOOK);
    }
    // If JS-controller was started with --preserve-symlinks, do the same for adapters
    if (process.execArgv.includes('--preserve-symlinks')) {
        ret.push('--preserve-symlinks-main', '--preserve-symlinks');
    }
    return ret;
}

/**
 * Returns the default paths used to resolve modules using `require.resolve()`
 *
 * @param callerModule The module that wants to resolve another module
 */
export function getDefaultRequireResolvePaths(callerModule: NodeModule): string[] {
    const ret: string[] = [
        // This is the default for require.resolve
        ...callerModule.paths,
    ];
    // If JS-controller was started with --preserve-symlinks, start looking where the process entry point was
    if (process.execArgv.includes('--preserve-symlinks') && require.main) {
        ret.unshift(...require.main.paths);
    }
    return ret;
}

/** This is used for the short GitHub URL format that NPM accepts (<githubname>/<githubrepo>[#<commit-ish>]) */
const shortGithubUrlRegex = /^(?<user>[^/]+)\/(?<repo>[^#]+)(?:#(?<commit>.+))?$/;

/**
 * Tests if the given URL matches the format <githubname>/<githubrepo>[#<commit-ish>]
 *
 * @param url The URL to parse
 */
export function isShortGithubUrl(url: string): boolean {
    return shortGithubUrlRegex.test(url);
}

/** A short GitHub URL parsed into its separate parts */
export interface ParsedGithubUrl {
    /** GitHub user or organization name */
    user: string;
    /** Repository name */
    repo: string;
    /** Optional commit-ish (branch, tag or commit hash) */
    commit?: string;
}

/**
 * Tries to parse a URL in the format <githubname>/<githubrepo>[#<commit-ish>] into its separate parts
 *
 * @param url The URL to parse
 */
export function parseShortGithubUrl(url: string): ParsedGithubUrl | null {
    const match = shortGithubUrlRegex.exec(url);
    if (!match || !match.groups) {
        return null;
    }
    return {
        user: match.groups.user,
        repo: match.groups.repo,
        commit: match.groups.commit,
    };
}

/** This is used to parse the pathname of a GitHub URL */
const githubPathnameRegex =
    /^\/(?<user>[^/]+)\/(?<repo>[^/]*?)(?:\.git)?(?:\/(?:tree|tarball|archive)\/(?<commit>.*?)(?:\.(?:zip|gz|tar\.gz))?)?$/;

/**
 * Tests if the given pathname matches the format /<githubname>/<githubrepo>[.git][/<tarball|tree|archive>/<commit-ish>[.zip|.gz]]
 *
 * @param pathname The pathname part of a GitHub URL
 */
export function isGithubPathname(pathname: string): boolean {
    return githubPathnameRegex.test(pathname);
}

/**
 * Tries to a GitHub pathname format /<githubname>/<githubrepo>[.git][/<tarball|tree|archive>/<commit-ish>[.zip|.gz|.tar.gz]] into its separate parts
 *
 * @param pathname The pathname part of a GitHub URL
 */
export function parseGithubPathname(pathname: string): ParsedGithubUrl | null {
    const match = githubPathnameRegex.exec(pathname);
    if (!match || !match.groups) {
        return null;
    }
    return {
        user: match.groups.user,
        repo: match.groups.repo,
        commit: match.groups.commit,
    };
}

/**
 * Removes properties which are given by preserve
 *
 * @param preserve - object which has true entries (or array of selected attributes) for all attributes that should be removed from currObj
 * @param oldObj - old object
 * @param newObj - new object
 */
export function removePreservedProperties(
    preserve: Record<string, any>,
    oldObj: Record<string, any>,
    newObj: Record<string, any>,
): void {
    for (const prop of Object.keys(preserve)) {
        if (isObject(preserve[prop]) && isObject(newObj[prop])) {
            // we have to go one step deeper
            removePreservedProperties(preserve[prop], oldObj[prop], newObj[prop]);
        } else if (newObj && newObj[prop] !== undefined && oldObj && oldObj[prop] !== undefined) {
            // we only need to remove something if it's in the old object and in the new one
            if (typeof preserve[prop] === 'boolean') {
                delete newObj[prop];
            } else if (Array.isArray(preserve[prop])) {
                // array, only rm selected subattributes instead of whole attribute
                for (const rmProp of preserve[prop]) {
                    if (oldObj[prop][rmProp] !== undefined && newObj[prop][rmProp] !== undefined) {
                        // only delete it if conflicting
                        delete newObj[prop][rmProp];
                    }
                }
            }
        }
    }
}

/** Value of `common.platform` that marks an adapter as Python. */
export const PYTHON_PLATFORM = 'Python';

/**
 * Whether an adapter runs on Python rather than on Node.js
 *
 * Compared case-insensitively: `common.platform` is hand-written, and wrong casing already exists
 * in the wild. The JSON schema only accepts the exact spelling, so this is about what is installed
 * today, not about what a new adapter may declare.
 *
 * @param common the adapter's `common` section, or an instance object's
 */
export function isPythonAdapter(common?: { platform?: string } | null): boolean {
    // `?.` guards null and undefined, not a wrong type, and `common.platform` comes from an `io-package.json`
    // which is not validated against the schema again once the adapter is installed. A published
    // `"platform": 1` would throw here, on a path every instance start runs through.
    return typeof common?.platform === 'string' && common.platform.toLowerCase() === PYTHON_PLATFORM.toLowerCase();
}

/**
 * Returns the array of system.adapter.<namespace>.* objects which are created for every instance
 *
 * A Python instance gets a slightly shorter list: `memHeapTotal` and `memHeapUsed` are V8's heap,
 * and CPython has no comparable number to put there -- its allocator publishes no total, and the
 * one figure that could be measured costs several times the memory it reports. Created anyway they
 * are two rows in the object tree that stay empty for the life of the installation, which reads as
 * a broken adapter rather than as a number that does not apply.
 *
 * Only for instances created from here on. An installation that already has them keeps them:
 * deleting objects a user may have put in a chart is not this function's business.
 *
 * @param namespace - adapter namespace + id, e.g., hm-rpc.0
 * @param adapterCommon - adapter object from io-package.json
 */
export function getInstanceIndicatorObjects(
    namespace: string,
    adapterCommon: ioBroker.AdapterCommon,
): ioBroker.StateObject[] {
    const id = `system.adapter.${namespace}`;
    const isPython = isPythonAdapter(adapterCommon);

    const objects: ioBroker.StateObject[] = [
        {
            _id: `${id}.alive`,
            type: 'state',
            common: {
                name: `${namespace} alive`,
                type: 'boolean',
                read: true,
                write: true,
                role: 'indicator.state',
            },
            native: {},
        },
        {
            _id: `${id}.connected`,
            type: 'state',
            common: {
                name: `${namespace} is connected`,
                type: 'boolean',
                read: true,
                write: false,
                role: 'indicator.state',
            },
            native: {},
        },
        {
            _id: `${id}.compactMode`,
            type: 'state',
            common: {
                name: `${namespace}.compactMode`,
                type: 'boolean',
                read: true,
                write: false,
                role: 'indicator.state',
            },
            native: {},
        },
        {
            _id: `${id}.cpu`,
            type: 'state',
            common: {
                name: `${namespace}.cpu`,
                type: 'number',
                read: true,
                write: false,
                role: 'indicator.state',
                unit: '% of one core',
            },
            native: {},
        },
        {
            _id: `${id}.cputime`,
            type: 'state',
            common: {
                name: `${namespace}.cputime`,
                type: 'number',
                read: true,
                write: false,
                role: 'indicator.state',
                unit: 'seconds',
            },
            native: {},
        },
        {
            _id: `${id}.memHeapUsed`,
            type: 'state',
            common: {
                name: `${namespace} heap actually Used`,
                type: 'number',
                read: true,
                write: false,
                role: 'indicator.state',
                unit: 'MB',
            },
            native: {},
        },
        {
            _id: `${id}.memHeapTotal`,
            type: 'state',
            common: {
                name: `${namespace} total Size of the Heap`,
                read: true,
                write: false,
                type: 'number',
                role: 'indicator.state',
                unit: 'MB',
            },
            native: {},
        },
        {
            _id: `${id}.memRss`,
            type: 'state',
            common: {
                name: `${namespace} resident Set Size`,
                desc: 'Resident set size',
                read: true,
                write: false,
                type: 'number',
                role: 'indicator.state',
                unit: 'MB',
            },
            native: {},
        },
        {
            _id: `${id}.uptime`,
            type: 'state',
            common: {
                name: `${namespace} uptime`,
                type: 'number',
                read: true,
                write: false,
                role: 'indicator.state',
                unit: 'seconds',
            },
            native: {},
        },
        {
            _id: `${id}.inputCount`,
            type: 'state',
            common: {
                name: `${namespace} events input counter`,
                desc: "State's inputs in 15 seconds",
                type: 'number',
                read: true,
                write: false,
                role: 'state',
                unit: 'events/15 seconds',
            },
            native: {},
        },
        {
            _id: `${id}.outputCount`,
            type: 'state',
            common: {
                name: `${namespace} events output counter`,
                desc: "State's outputs in 15 seconds",
                type: 'number',
                read: true,
                write: false,
                role: 'state',
                unit: 'events/15 seconds',
            },
            native: {},
        },
        {
            _id: `${id}.eventLoopLag`,
            type: 'state',
            common: {
                name: `${namespace} ${isPython ? 'event loop lag' : 'Node.js event loop lag'}`,
                desc: `${isPython ? 'asyncio' : 'Node.js'} event loop lag in ms averaged over 15 seconds`,
                type: 'number',
                read: true,
                write: false,
                role: 'state',
                unit: 'ms',
            },
            native: {},
        },
        {
            _id: `${id}.sigKill`,
            type: 'state',
            common: {
                name: `${namespace} kill signal`,
                type: 'number',
                read: true,
                write: false,
                desc: 'Process id that must survive. All other IDs must terminate itself',
                role: 'state',
            },
            native: {},
        },
        {
            _id: `${id}.logLevel`,
            type: 'state',
            common: {
                name: `${namespace} loglevel`,
                type: 'string',
                read: true,
                write: true,
                desc: 'Loglevel of the adapter. Will be set on start with defined value but can be overridden during runtime',
                role: 'state',
            },
            native: {},
        },
        {
            _id: `${id}.objectsWarnLimit`,
            type: 'state',
            common: {
                name: `${namespace} objects warn limit`,
                type: 'number',
                read: true,
                write: true,
                desc: 'If the number of objects of this adapter instance exceeds this limit, the user will receive a warning',
                role: 'state',
                def: adapterCommon.defaultObjectsWarnLimit ?? DEFAULT_OBJECTS_WARN_LIMIT,
            },
            native: {},
        },
    ];

    if (!isPython) {
        return objects;
    }

    const heap = [`${id}.memHeapTotal`, `${id}.memHeapUsed`];

    return objects.filter(obj => !heap.includes(obj._id));
}

export type InternalLogger = Omit<ioBroker.Logger, 'level'>;

/**
 * Normalize a logger-like object into a complete logger, filling missing log level methods with no-ops
 *
 * @param log A logger or partial logger object; if falsy, a no-op logger is created
 */
export function getLogger(log?: InternalLogger): InternalLogger {
    if (!log) {
        log = {
            silly: function (_msg: string) {
                /*console.log(msg);*/
            },
            debug: function (_msg: string) {
                /*console.log(msg);*/
            },
            info: function (_msg: string) {
                /*console.log(msg);*/
            },
            warn: function (msg: string) {
                console.log(msg);
            },
            error: function (msg: string) {
                console.log(msg);
            },
        };
    } else if (!log.silly) {
        log.silly = log.debug;
    }
    return log;
}

/**
 * Set capabilities of the given executable on Linux systems
 *
 * @param execPath - path to the executable for node you can determine it via process.execPath
 * @param capabilities - capabilities to set, e.g. ['cap_net_admin', 'cap_net_bind_service']
 * @param modeEffective - add effective mode
 * @param modePermitted - add permitted mode
 * @param modeInherited - add inherited mode
 */
export async function setExecutableCapabilities(
    execPath: string,
    capabilities: string[],
    modeEffective?: boolean,
    modePermitted?: boolean,
    modeInherited?: boolean,
): Promise<void> {
    // if not linux do nothing and silent exit
    if (os.platform() !== 'linux') {
        return;
    }

    // if Docker and Admin Capabilities should be set, check if we are allowed to do that
    if (isDocker() && capabilities.includes('cap_net_admin')) {
        try {
            const systemCaps = fs.readFileSync(`/proc/${process.pid}/status`, 'utf-8');
            const capBnd = systemCaps.match(/^CapBnd:\s(.+)$/m);
            // We found a value in CapBnd line
            if (capBnd && capBnd[1]) {
                const { stdout } = await execAsync(`capsh --decode=${capBnd[1]}`);
                // Stdout looks like "0x00000000a80425fb=cap_chown,cap_dac_override,..."
                if (typeof stdout === 'string' && stdout.startsWith(`0x${capBnd[1]}=`)) {
                    const capBndArr = stdout.substring(capBnd[1].length + 3).split(',');
                    // if Admin Capability is not included in System Capabilities, we remove it from an array
                    if (!capBndArr.includes('cap_net_admin')) {
                        capabilities = capabilities.filter(c => c !== 'cap_net_admin');
                    }
                }
            }
        } catch {
            // Ok, we could not find it out, so update Caps but better without Admin Capability
            capabilities = capabilities.filter(c => c !== 'cap_net_admin');
        }
    }

    if (capabilities.length) {
        let modes = '';
        const capabilitiesStr = capabilities.join(',');

        if (modeEffective) {
            modes += 'e';
        }

        if (modePermitted) {
            modes += 'p';
        }

        if (modeInherited) {
            modes += 'i';
        }

        if (modes.length) {
            modes = `+${modes}`;
        }

        // if this throws, it needs to be caught outside
        await execAsync(`sudo setcap ${capabilitiesStr}${modes} ${execPath}`);
    }
}

/**
 * Requests the licenses from ioBroker.net
 *
 * @param login Login for ioBroker.net
 * @param password Decoded password for ioBroker.net
 * @returns array of all licenses stored on iobroker.net
 */
async function _readLicenses(
    login: string,
    password: string,
): Promise<
    {
        json: string;
        id: string;
        email: string;
        product: string;
        version: string;
        invoice: string;
        uuid: string;
        time: string;
        validTill: string;
        usedBy?: string;
    }[]
> {
    const config = {
        headers: { Authorization: `Basic ${Buffer.from(`${login}:${password}`).toString('base64')}` },
        timeout: 4_000,
    };

    try {
        const response = await axios.get(`https://iobroker.net:3001/api/v1/licenses`, config);
        if (response.data?.length) {
            const now = Date.now();
            response.data = response.data.filter(
                (license: { validTill: string | number }) =>
                    !license.validTill ||
                    license.validTill === '0000-00-00 00:00:00' ||
                    new Date(license.validTill).getTime() > now,
            );
        }

        return response.data;
    } catch (err) {
        if (err.response) {
            throw new Error((err.response.data && err.response.data.error) || err.response.data || err.response.status);
        } else if (err.request) {
            throw new Error('no response');
        } else {
            throw err;
        }
    }
}

/**
 * Reads the licenses from iobroker.net
 * Reads the licenses from iobroker.net and if no login/password provided stores it in `system.licenses`
 *
 * @param objects Object store instance
 * @param login Login for ioBroker.net
 * @param password Decoded password for ioBroker.net
 * @returns array of all licenses stored on iobroker.net
 */
export async function updateLicenses(
    objects: ObjectsRedisClient,
    login: string,
    password: string,
): Promise<
    {
        json: string;
        id: string;
        email: string;
        product: string;
        version: string;
        invoice: string;
        uuid: string;
        time: string;
        validTill: string;
        usedBy?: string;
    }[]
> {
    // if login and password provided in the message, just try to read without saving it in system.licenses
    if (login && password) {
        return await _readLicenses(login, password);
    }
    // get actual object
    const systemLicenses: ioBroker.Object = await objects.getObjectAsync('system.licenses');
    // If password and login exist
    if (systemLicenses?.native?.password && systemLicenses.native.login) {
        try {
            // get the secret to decode the password
            const systemConfig: ioBroker.Object = await objects.getObjectAsync('system.config');

            // decode the password
            let password;
            try {
                password = decrypt(systemConfig.native.secret, systemLicenses.native.password);
            } catch (err) {
                throw new Error(`Cannot decode password: ${err.message}`);
            }

            // read licenses from iobroker.net
            const licenses = await _readLicenses(systemLicenses.native.login, password);
            // save licenses to system.licenses and remember the time.
            // merge the information together
            const oldLicenses: {
                json: string;
                id: string;
                email: string;
                product: string;
                version: string;
                invoice: string;
                uuid: string;
                time: string;
                validTill: string;
                usedBy?: string;
            }[] = systemLicenses.native.licenses || [];
            systemLicenses.native.licenses = licenses;
            oldLicenses.forEach(oldLicense => {
                if (oldLicense.usedBy) {
                    const newLicense = licenses.find(item => item.json === oldLicense.json);
                    if (newLicense) {
                        newLicense.usedBy = oldLicense.usedBy;
                    }
                }
            });

            systemLicenses.native.readTime = new Date().toISOString();

            // update read time
            await objects.setObjectAsync('system.licenses', systemLicenses);
            return licenses;
        } catch (err) {
            // if password is invalid
            if (err.message.includes('Authentication required') || err.message.includes('Cannot decode password:')) {
                // clear existing licenses if exist
                if (systemLicenses?.native?.licenses?.length) {
                    systemLicenses.native.licenses = [];
                    systemLicenses.native.readTime = new Date().toISOString();
                    await objects.setObjectAsync('system.licenses', systemLicenses);
                }
            }

            throw err;
        }
    } else {
        // if password or login are empty => clear existing licenses if exist
        if (systemLicenses?.native?.licenses?.length) {
            systemLicenses.native.licenses = [];
            systemLicenses.native.readTime = new Date().toISOString();
            await objects.setObjectAsync('system.licenses', systemLicenses);
        }
        throw new Error('No password or login');
    }
}

/** Options for compressing a file with GZip */
export interface GZipFileOptions {
    /** Delete the input file after compression. Default: false. */
    deleteInput?: boolean;
}
/**
 * Compresses an input file using GZip and writes it somewhere else
 *
 * @param inputFilename The filename of the input file that should be gzipped
 * @param outputFilename The filename of the output file where the gzipped content should be written to
 * @param options Options for the compression
 */
export function compressFileGZip(
    inputFilename: string,
    outputFilename: string,
    options: GZipFileOptions = {},
): Promise<void> {
    const { deleteInput = false } = options;

    return new Promise((resolve, reject) => {
        const input = fs.createReadStream(inputFilename);
        const output = fs.createWriteStream(outputFilename);
        const compress = zlib.createGzip();
        input.on('error', err => {
            reject(err);
        });
        output.on('error', err => {
            reject(err);
        });
        compress.on('error', err => {
            reject(err);
        });
        output.on('close', () => {
            if (deleteInput) {
                try {
                    fs.unlinkSync(inputFilename);
                } catch {
                    // Ignore
                }
            }
            resolve();
        });

        input.pipe(compress).pipe(output);
    });
}

/** Result of validating a configured data directory */
export interface DataDirValidation {
    /** if the data directory is valid */
    valid: boolean;
    /** absolute path it resolves too */
    path: string;
    /** reason of rejection */
    reason: string;
}

/**
 * Validate if the dir is a valid dataDir
 * Data dirs in node_modules are not allowed, note that dataDirs are relative to js-controller dir or absolute
 *
 * @param dataDir dataDir to check
 */
export function validateDataDir(dataDir: string): DataDirValidation {
    if (!path.isAbsolute(dataDir)) {
        dataDir = path.normalize(path.join(getControllerDir(), dataDir));
    }

    const pathParts = dataDir.split(path.sep);

    const isValid = !pathParts.includes('node_modules');

    return {
        valid: isValid,
        path: dataDir,
        reason: isValid ? 'Valid data directory' : 'Data directory is not allowed to point into node_modules folder',
    };
}

/**
 * If an array is passed, it will be stringified, else the parameter is returned
 *
 * @param maybeArr parameter which will be stringified if it is an array
 */
export function maybeArrayToString<T>(maybeArr: T): T extends any[] ? string : T {
    if (Array.isArray(maybeArr)) {
        // @ts-expect-error https://github.com/microsoft/TypeScript/issues/33912
        return JSON.stringify(maybeArr);
    }

    // @ts-expect-error https://github.com/microsoft/TypeScript/issues/33912
    return maybeArr;
}

type DNSOrder = 'ipv4first' | 'verbatim';

/**
 * Get the configured DNS resolution order
 */
function getDNSResolutionOrder(): DNSOrder {
    let dnsOrder: DNSOrder = 'ipv4first';

    try {
        const configName = getConfigFileName();
        const config: ioBroker.IoBrokerJson = fs.readJSONSync(configName);
        dnsOrder = config.dnsResolution || dnsOrder;
    } catch (e) {
        if (e.code !== 'ENOENT') {
            console.warn(`Could not determine dns resolution order, fallback to "ipv4first": ${e.message}`);
        }
    }

    return dnsOrder;
}

/**
 * Checks if the given ip address is matching ipv4 or ipv6 localhost
 *
 * @param ip ipv4 or ipv6 address
 */
export function isLocalAddress(ip: string): boolean {
    const localAddresses = ['::1', '127.0.0.1', 'localhost'];

    return localAddresses.includes(ip);
}

/**
 * Get the settings of an instance with the values of one host of a redundant pair
 *
 * @param native `native` of the instance
 * @param values the values of the host in `common.redundancy.hosts`. A dot leads into an object: `params.comName`
 */
export function applyHostSettings(native: Record<string, any>, values: Record<string, unknown>): Record<string, any> {
    const result = structuredClone(native);
    for (const [name, value] of Object.entries(values)) {
        const names = name in result ? [name] : name.split('.');
        const last = names.pop()!;
        const parent = names.reduce<Record<string, any> | undefined>((object, key) => object?.[key], result);
        if (parent && typeof parent === 'object') {
            parent[last] = value;
        }
    }
    return result;
}

/**
 * Find out why a redundant pair could not work with the databases of this host
 *
 * @param config the content of iobroker.json
 * @returns the problems, empty if there are none
 */
export function findPairDatabaseProblems(config: Pick<ioBroker.IoBrokerJson, 'objects' | 'states'>): string[] {
    const problems: string[] = [];
    const ownIps = Object.values(os.networkInterfaces()).flatMap(list => (list ?? []).map(({ address }) => address));
    for (const [name, { type, host, port, options }] of Object.entries({
        objects: config.objects,
        states: config.states,
    })) {
        const isOwn = (address: string): boolean => isLocalAddress(address) || ownIps.includes(address);
        if (type !== 'redis') {
            // e.g. a former slave of a multihost system
            if (host && [host].flat().some(address => !isOwn(address) && !isListenAllAddress(address))) {
                problems.push(
                    `${name}.host is ${[host].flat().join(', ')}, but every host of a pair needs its own databases. Set it to 127.0.0.1, or to 0.0.0.0 for a multihost system`,
                );
            }
            continue;
        }
        // Sentinel would change the direction of the replication too
        if (Array.isArray(host)) {
            problems.push(`${name} uses Redis Sentinel, a pair does not need it`);
        } else if (port !== 0 && !isOwn(host)) {
            problems.push(`${name}.host is ${host}, but every host of a pair needs its own Redis`);
        }
        if (options?.tls) {
            problems.push(`${name}.options.tls is not supported, the connection of the pair is encrypted anyway`);
        }
    }
    return problems;
}

/**
 * Whether the agent of a redundant pair says right now that this host is the master. This is a file in the memory, so it
 * is also right if this process was hanging and has not read any messages for some time
 *
 * @param file path of the file, only for tests
 */
export function hasRedundancyLease(file = REDUNDANCY_LEASE_FILE): boolean {
    try {
        return fs.readFileSync(file).readBigInt64LE() > process.hrtime.bigint();
    } catch {
        // the agent does not run
        return false;
    }
}

/** What a host of a redundant pair needs besides js-controller, with the text its program shows about itself */
const PAIR_PROGRAMS = { ip: /iproute2/, ping: /ping/, arping: /iputils/ };

/**
 * Get the names of the programs that a host of a redundant pair needs, but does not have
 *
 * @returns the packages to install
 */
export function findMissingPrograms(): string[] {
    return Object.entries(PAIR_PROGRAMS).flatMap(([program, expected]) => {
        const { stdout, stderr } = spawnSync(program, ['-V'], { encoding: 'utf8', timeout: 5_000 });
        // there is another arping with other options
        return expected.test(`${stdout}${stderr}`) ? [] : [program === 'ip' ? 'iproute2' : `iputils-${program}`];
    });
}

/**
 * Ask a network which devices have an address. Every device has to answer to this, also if it ignores a ping
 *
 * @param address the address
 * @param card name of the network card
 * @param source address of this host on this card, if it does not have the asked address itself. Without it the question
 * has no sender, as other devices would believe that the asked address is here now. It ends with the first answer then
 * @returns the hardware addresses of all other devices with this address
 * @throws {Error} if this host cannot ask, e.g. as it is not permitted
 */
export async function findAddressOwners(address: string, card: string, source?: string): Promise<string[]> {
    // `-b`: after the first answer it would only go on with that device. A phone that sleeps may need a second question
    const mode = source ? ['-b', '-s', source] : ['-D'];
    const stdout = await execFileAsync('arping', [...mode, '-c', '3', '-w', '3', '-I', card, address], {
        timeout: 10_000,
    }).then(
        result => `${result.stdout}`,
        (e: Error & { code?: unknown; stdout?: string }) => {
            // depending on the mode, it ends with 1 if someone or if nobody answers
            if (e.code === 1 && e.stdout?.includes('Sent ')) {
                return e.stdout;
            }
            throw e;
        },
    );
    // Linux also answers with a second card in the same network
    const own = Object.values(os.networkInterfaces()).flatMap(list => (list ?? []).map(({ mac }) => mac.toLowerCase()));
    const owners = [...stdout.matchAll(/ reply from .*?\[([0-9a-f:]{17})\]/gi)].map(([, mac]) => mac.toLowerCase());
    return [...new Set(owners)].filter(mac => !own.includes(mac));
}

/**
 * Checks if the given ip address is matching ipv4 or ipv6 "listen all" address
 *
 * @param ip ipv4 or ipv6 address
 */
export function isListenAllAddress(ip: string): boolean {
    return ip === '0.0.0.0' || ip === '::';
}

/**
 * Retrieve the localhost address according to the configured DNS resolution strategy
 */
export function getLocalAddress(): '127.0.0.1' | '::1' {
    const dnsOrder = getDNSResolutionOrder();

    return dnsOrder === 'ipv4first' ? '127.0.0.1' : '::1';
}

/**
 * Get the ip to listen to all addresses according to a configured DNS resolution strategy
 */
export function getListenAllAddress(): '0.0.0.0' | '::' {
    const dnsOrder = getDNSResolutionOrder();

    return dnsOrder === 'ipv4first' ? '0.0.0.0' : '::';
}

/**
 * Ensure that DNS is resolved according to ioBroker config
 */
export function ensureDNSOrder(): void {
    const dnsOrder = getDNSResolutionOrder();
    setDefaultResultOrder(dnsOrder);
}

/**
 * Determine if ioBroker is installed as a systemd service
 */
export async function isIoBrokerInstalledAsSystemd(): Promise<boolean> {
    try {
        const res = await execAsync('systemctl status iobroker');
        return !res.stderr;
    } catch {
        return false;
    }
}

/**
 * Get a new host object
 *
 * `common.installedVersion` is the version from the package.json of the controller, with its pre-release: the
 * io-package.json only has the release a beta or nightly leads to (e.g. 8.0.0 for 8.0.0-beta.1-20261129-410230535),
 * which admin then showed as the installed version, and with which it could not tell one beta from the next.
 *
 * @param oldObj the previous host object
 */
export async function getHostObject(oldObj?: ioBroker.HostObject | null): Promise<ioBroker.HostObject> {
    const hostname = getHostName();
    const controllerDir = getControllerDir();
    const ioPackage = await fs.readJSON(path.join(controllerDir, 'io-package.json'));
    const packageJson = await fs.readJSON(path.join(controllerDir, 'package.json'));

    const newObj: ioBroker.HostObject = {
        _id: `system.host.${hostname}`,
        type: 'host',
        common: {
            name: hostname,
            title: oldObj?.common?.title || ioPackage.common.title,
            installedVersion: packageJson.version || ioPackage.common.version,
            platform: ioPackage.common.platform,
            cmd: `${process.argv[0]} ${`${process.execArgv.join(' ')} `.replace(/--inspect-brk=\d+ /, '')}${process.argv
                .slice(1)
                .join(' ')}`,
            hostname,
            address: findIPs(),
            type: ioPackage.common.name,
        },
        native: {
            process: {
                title: process.title,
                versions: process.versions,
                env: process.env,
            },
            os: {
                hostname: hostname,
                type: os.type(),
                platform: os.platform(),
                arch: os.arch(),
                release: os.release(),
                endianness: os.endianness(),
                tmpdir: os.tmpdir(),
            },
            hardware: {
                cpus: os.cpus(),
                totalmem: os.totalmem(),
                networkInterfaces: {},
            },
        },
    };

    if (oldObj?.common?.icon) {
        newObj.common.icon = oldObj.common.icon;
    }
    if (oldObj?.common?.color) {
        newObj.common.color = oldObj.common.color;
    }
    // remove dynamic information
    if (newObj.native?.hardware?.cpus) {
        for (const cpu of newObj.native.hardware.cpus) {
            if (cpu.times) {
                delete cpu.times;
            }
        }
    }
    if (oldObj?.native.hardware?.networkInterfaces) {
        newObj.native.hardware.networkInterfaces = oldObj.native.hardware.networkInterfaces;
    }

    return newObj;
}

/**
 * Get file name of the pids file
 *
 * @returns file name of the pids file
 */
export function getPidsFileName(): string {
    return path.join(getControllerDir(), 'pids.txt');
}

/**
 * Get all ioBroker process IDs
 *
 * @returns process IDs or empty array if no process running
 */
export async function getPids(): Promise<number[]> {
    let pids: number[] = [];

    try {
        const pidsContent = await fs.readFile(getPidsFileName(), { encoding: 'utf-8' });
        pids = JSON.parse(pidsContent);
    } catch (e) {
        if (e.code !== 'ENOENT') {
            throw e;
        }
    }

    return pids;
}

/**
 * Check if a given string is a valid loglevel
 *
 * @param level level to validate
 */
export function isLogLevel(level: string): level is ioBroker.LogLevel {
    return ['silly', 'debug', 'info', 'warn', 'error'].includes(level);
}

/**
 * Check if a given string is a valid log level of an instance, which is a log level or `off`
 *
 * Kept apart from {@link isLogLevel}, because `off` is no level of a log entry: the filters of the log files
 * (`iobroker logs --level`, `getLogs`, `searchLogs`) must keep refusing it.
 *
 * @param level level to validate
 */
export function isInstanceLogLevel(level: string): level is ioBroker.InstanceLogLevel {
    return level === 'off' || isLogLevel(level);
}

/**
 * Get the controller pid
 *
 * @returns pid if running else undefined
 */
export async function getControllerPid(): Promise<number | undefined> {
    const pids = await getPids();
    return pids.pop();
}

/**
 * Check if a process with the given id currently exists
 *
 * @param pid process id to check
 * @returns true if a process with this id is running
 */
export function isProcessRunning(pid: number): boolean {
    // 0 and negative values address process groups instead of a single process and would not
    // throw below, so a corrupt pids file must not slip through here
    if (!Number.isInteger(pid) || pid <= 0) {
        return false;
    }

    try {
        // Signal 0 sends nothing, it only performs the existence and permission check
        process.kill(pid, 0);
        return true;
    } catch (e) {
        // EPERM means the process does exist, it just belongs to another user
        return e.code === 'EPERM';
    }
}

/**
 * Check if a command line belongs to a js-controller process
 *
 * Only the started script counts, not a mere mention of the controller directory, which also shows
 * up in the command line of the CLI or of tools working on the installation.
 *
 * @param commandLine the full command line of the process
 * @returns true if the command line looks like the controller
 */
function isControllerCommandLine(commandLine: string): boolean {
    const command = commandLine.toLowerCase();
    return (
        // On POSIX the title the running controller gives itself replaces the command line
        command.startsWith(`${appNameLowerCase}.js-controller`) ||
        // "node <path>/controller.js", as started by the CLI, the service or the installer
        /(^|[\s"'/\\])controller\.js(["'\s]|$)/.test(command) ||
        // The entry point started directly
        /[/\\](iobroker\.js-controller|controller)[/\\]build[/\\](esm|cjs)[/\\]main\.js/.test(command)
    );
}

/**
 * Check if a pid is proven to belong to a program which is not the controller
 *
 * After a reboot the operating system may hand a recorded pid to an unrelated program, which
 * Windows in particular does readily, so a live pid alone does not prove the controller is
 * running. Being a Node.js process proves nothing either - Node-RED, zigbee2mqtt or this very CLI
 * are Node.js processes too - so the command line has to identify the controller. This only
 * reports a foreign program when it could actually be identified as one: whenever the process
 * cannot be inspected, the answer is "no", because acting on a wrong guess would start a second
 * controller and both would then fail with EADDRINUSE.
 *
 * @param pid process id to inspect
 * @returns true only if the process was identified as a different program
 */
export async function isForeignProcess(pid: number): Promise<boolean> {
    // Only a plain positive integer may become part of the PowerShell command below
    if (!Number.isInteger(pid) || pid <= 0) {
        return false;
    }

    // The stale pid may even have been handed to the process asking right now
    if (pid === process.pid) {
        return true;
    }

    try {
        if (os.platform() === 'win32') {
            // tasklist only knows the image name, which is node.exe for every Node.js program
            const { stdout } = await execFileAsync(
                'powershell.exe',
                [
                    '-NoProfile',
                    '-NonInteractive',
                    '-Command',
                    `[Console]::OutputEncoding = [Text.Encoding]::UTF8; Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}' | Select-Object Name, CommandLine | ConvertTo-Json -Compress`,
                ],
                // PowerShell needs seconds for its cold start alone, and WMI answers slowly on a
                // busy machine - exactly the situation this runs in, right after a crash or a
                // power loss. A timeout is answered with "cannot inspect", which keeps the
                // controller from starting, so it is better to wait than to give up early.
                { timeout: 30_000 },
            );
            // No output means the process is gone
            const output = (stdout || '').trim();
            if (!output) {
                return false;
            }

            const { Name, CommandLine } = JSON.parse(output) as { Name?: string; CommandLine?: string | null };
            if (!Name) {
                return false;
            }
            if (!Name.toLowerCase().startsWith('node')) {
                return true;
            }

            // Without elevation the command line of another user's process is not readable
            return CommandLine ? !isControllerCommandLine(CommandLine) : false;
        }

        // Unlike comm, args is not truncated and shows the title the controller gives itself
        const { stdout } = await execFileAsync('ps', ['-p', String(pid), '-o', 'args='], { timeout: 10_000 });
        const commandLine = (stdout || '').trim();

        if (!commandLine) {
            return false;
        }

        return !isControllerCommandLine(commandLine);
    } catch (e) {
        // Could not inspect the process - assume it is the controller. Say so, because otherwise a machine
        // where the lookup cannot run at all - no PowerShell, no WMI service, a timeout - keeps answering
        // "Controller is already running with pid ..." without a hint that nothing was ever checked.
        console.warn(`Cannot inspect process ${pid}, assuming it belongs to the controller: ${e.message}`);
        return false;
    }
}

/**
 * Get the working directory of a process
 *
 * @param pid process id
 * @returns the directory, undefined if it cannot be read, e.g. for a process of another user
 */
async function getProcessCwd(pid: number): Promise<string | undefined> {
    try {
        if (os.platform() === 'linux') {
            return await fs.readlink(`/proc/${pid}/cwd`);
        }
        // macOS and the BSDs have no /proc: lsof prints the directory in the line starting with "n"
        const { stdout } = await execFileAsync('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'], {
            timeout: 10_000,
        });
        const line = (stdout || '').split('\n').find(line => line.startsWith('n'));
        return line?.slice(1);
    } catch {
        return undefined;
    }
}

/**
 * Find the running main controllers of an installation by their processes.
 *
 * The pids file does not always tell: `npm install` of a new version replaces the directory of the controller, and
 * with it the pids file, while the controller keeps running. Then `start` would start a second controller next to it,
 * and both write the alive of the same host and start the same instances.
 *
 * A process counts if its command line identifies it as a controller and it belongs to the installation: on Windows
 * its command line names the installation, elsewhere the title of the controller replaces its command line, so its
 * working directory has to lie in the installation. A controller of another installation on the same machine does
 * not count, nor does a compact group controller, which belongs to its main controller. Neither does a process that
 * cannot be inspected: this only adds to what the pids file says.
 *
 * @param rootDir the root directory of the installation, by default the one of this controller
 * @returns the process IDs, empty if none was found or the processes cannot be listed
 */
export async function findRunningControllerPids(rootDir = getRootDir()): Promise<number[]> {
    let root = path.resolve(rootDir);
    if (os.platform() !== 'win32') {
        // The working directory of a process is the real path, e.g. /private/var/... for /var/... on macOS. Not on
        // Windows, where the command line names the installation as it was started, maybe as 8.3 short name.
        root = await fs.realpath(root).catch(() => root);
    }
    const pids: number[] = [];

    /**
     * Check if a directory is the root directory or lies in it
     *
     * @param dir the directory to check
     */
    const isInRoot = (dir: string): boolean => {
        const relative = path.relative(root, path.resolve(dir));
        return !relative.startsWith('..') && !path.isAbsolute(relative);
    };

    /**
     * Check if a command line belongs to a main controller
     *
     * @param pid process id
     * @param commandLine the command line of the process
     */
    const isMainController = (pid: number, commandLine: string): boolean =>
        pid !== process.pid &&
        isControllerCommandLine(commandLine) &&
        !commandLine.toLowerCase().includes('.compactgroup');

    try {
        if (os.platform() === 'win32') {
            const { stdout } = await execFileAsync(
                'powershell.exe',
                [
                    '-NoProfile',
                    '-NonInteractive',
                    '-Command',
                    `[Console]::OutputEncoding = [Text.Encoding]::UTF8; ConvertTo-Json -Compress -InputObject @(Get-CimInstance Win32_Process -Filter "Name like 'node%'" | Select-Object ProcessId, CommandLine)`,
                ],
                // the cold start of PowerShell and a slow WMI, see isForeignProcess
                { timeout: 30_000 },
            );
            const processes = JSON.parse((stdout || '').trim() || '[]') as {
                ProcessId?: number;
                CommandLine?: string | null;
            }[];
            // the command line may name the installation with forward slashes or another case
            const rootInCommandLine = `${root.toLowerCase()}\\`;
            for (const { ProcessId: pid, CommandLine: commandLine } of processes) {
                if (
                    pid &&
                    commandLine &&
                    isMainController(pid, commandLine) &&
                    commandLine.toLowerCase().replace(/\//g, '\\').includes(rootInCommandLine)
                ) {
                    pids.push(pid);
                }
            }
            return pids;
        }

        const { stdout } = await execFileAsync('ps', ['-eo', 'pid=,args='], { timeout: 10_000 });
        for (const line of (stdout || '').split('\n')) {
            const match = line.match(/^\s*(\d+)\s+(.+)$/);
            if (!match) {
                continue;
            }
            const pid = Number(match[1]);
            if (!isMainController(pid, match[2])) {
                continue;
            }
            // A controller started by the CLI runs in the directory of the controller. After `npm install` replaced
            // it, Linux names it ".../iobroker.js-controller (deleted)", which still lies in the installation.
            const cwd = await getProcessCwd(pid);
            if (cwd && isInRoot(cwd)) {
                pids.push(pid);
            }
        }
    } catch (e) {
        console.warn(`Cannot look for running controllers: ${e.message}`);
    }

    return pids;
}

/** A resource type ends up as the last segment of `system.host.<name>.usedResources.<type>`, so it has to be a plain identifier */
const RESOURCE_TYPE_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Check that a value can be used as a resource type of the used-resources registry.
 *
 * `UsedResourceDataMap` is intentionally open for module augmentation, so unknown type names are accepted as
 * long as they are usable as a state id segment. What this rejects is a missing, non-string or otherwise
 * malformed type, which would create a `system.host.<name>.usedResources.undefined` state that the host would
 * read back as a real resource type on its next start.
 *
 * @param type the value to check
 */
export function isValidUsedResourceType(type: unknown): type is ioBroker.UsedResourceType {
    return typeof type === 'string' && RESOURCE_TYPE_PATTERN.test(type);
}

/**
 * Check that a value has the shape of an entry of the used-resources registry.
 *
 * Lives here rather than in the host, because both ends need it: the host when it reads the states back into
 * its registry, and an adapter when it reads them to show what is occupied. The states are declared read-only,
 * but nothing stops anything from writing them, so neither side should hand their content on unchecked.
 *
 * The host additionally validates the payload against the rules of its resource type, which are its own.
 *
 * @param entry the value to check
 */
export function hasRegisteredResourceShape(entry: unknown): entry is ioBroker.RegisteredResource {
    if (typeof entry !== 'object' || entry === null) {
        return false;
    }
    const candidate = entry as Partial<ioBroker.RegisteredResource>;

    return (
        isValidUsedResourceType(candidate.type) &&
        typeof candidate.instance === 'string' &&
        !!candidate.instance &&
        typeof candidate.ts === 'number' &&
        typeof candidate.isBlocked === 'boolean' &&
        typeof candidate.data === 'object' &&
        candidate.data !== null &&
        !Array.isArray(candidate.data)
    );
}

export * from '@/lib/common/maybeCallback.js';
