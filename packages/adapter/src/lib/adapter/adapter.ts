import net from 'node:net';
import os from 'node:os';
import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { Readable } from 'node:stream';
import jwt, { type JwtPayload } from 'jsonwebtoken';
import deepClone from 'deep-clone';
import semver from 'semver';
// @ts-expect-error no ts file
import extend from 'node.extend';
import type Winston from 'winston';
import type NodeSchedule from 'node-schedule';
import yargs from 'yargs/yargs';
import fs from 'fs-extra';
import type { CommandResult } from '@alcalzone/pak';
import * as url from 'node:url';

import {
    EXIT_CODES,
    ProcessCpuMeter,
    describePortInUse,
    getObjectsConstructor,
    getPortInUse,
    getStatesConstructor,
    isInstalledFromNpm,
    logger,
    password,
    reenterWorkingDir,
    tools,
} from '@iobroker/js-controller-common';
import {
    getAdapterScopedPackageIdentifier,
    getSupportedFeatures,
    isMessageboxSupported,
    listInstalledNodeModules,
    requestModuleNameByUrl,
} from '@/lib/adapter/utils.js';

import type { Client as StatesInRedisClient } from '@iobroker/db-states-redis';
import { objectsUtils, type Client as ObjectsInRedisClient } from '@iobroker/db-objects-redis';

// local version is always the same as controller version, since lerna exact: true is used
import packJson from '@iobroker/js-controller-adapter/package.json' with { type: 'json' };
import { Log } from '@/lib/adapter/log.js';
import { Validator } from './validator.js';
import { retryUntil } from './retry.js';
import {
    ACCESS_EVERY_READ,
    ACCESS_EVERY_WRITE,
    ACCESS_GROUP_READ,
    ACCESS_GROUP_WRITE,
    ACCESS_USER_READ,
    ACCESS_USER_WRITE,
    ALIAS_STARTS_WITH,
    DEFAULT_SECRET,
    ERROR_PERMISSION,
    NO_PROTECT_ADAPTERS,
    STATE_QUALITY,
    SYSTEM_ADMIN_GROUP,
    SYSTEM_ADMIN_USER,
} from '@/lib/adapter/constants.js';
import { type PluginHandlerSettings, PluginHandler, type IoPackageFile } from '@iobroker/plugin-base';
import type {
    AdapterOptions,
    AllPropsUnknown,
    CalculatePermissionsCallback,
    CheckGroupCallback,
    CheckPasswordCallback,
    CheckStateCommand,
    CheckStatesResult,
    CommandsPermissions,
    GetCertificatesCallback,
    GetCertificatesPromiseReturnType,
    GetEncryptedConfigCallback,
    GetUserGroupsOptions,
    InstallNodeModuleOptions,
    InternalAddChannelToEnumOptions,
    InternalAddStateToEnumOptions,
    InternalCalculatePermissionsOptions,
    InternalCheckGroupOptions,
    InternalCheckPasswordOptions,
    InternalCreateDeviceOptions,
    InternalCreateStateOptions,
    InternalDeleteChannelFromEnumOptions,
    InternalDeleteChannelOptions,
    InternalDeleteDeviceOptions,
    InternalDeleteStateFromEnumOptions,
    InternalDeleteStateOptions,
    InternalDelObjectOptions,
    InternalDelStateOptions,
    InternalDestroySessionOptions,
    InternalFormatDateOptions,
    InternalGetAdapterObjectsOptions,
    InternalGetChannelsOfOptions,
    InternalGetDevicesOptions,
    InternalGetEncryptedConfigOptions,
    InternalGetEnumOptions,
    InternalGetEnumsOptions,
    InternalGetHistoryOptions,
    InternalGetObjectOptions,
    InternalGetObjectsOptions,
    InternalGetObjectViewOptions,
    InternalGetPortOptions,
    InternalGetSessionOptions,
    InternalGetStateOptions,
    InternalGetStatesOfOptions,
    InternalGetStatesOptions,
    InternalGetUserIDOptions,
    InternalInstallNodeModuleOptions,
    InternalReportDeprecationOption,
    InternalSetObjectOptions,
    InternalSetPasswordOptions,
    InternalSetSessionOptions,
    InternalSetStateChangedOptions,
    InternalSetStateOptions,
    InternalStopParameters,
    InternalUpdateConfigOptions,
    IoPackageInstanceObject,
    MaybePromise,
    AdapterRedundancyInfo,
    NotificationOptions,
    Pattern,
    MayReadOptions,
    FetchAdapterDirOptions,
    FetchAdapterDirResult,
    RedundancyRole,
    SendToOptions,
    SendToUserInterfaceClientOptions,
    SetStateChangedResult,
    StopParameters,
    SuitableLicense,
    TimeoutCallback,
    UserInterfaceClientRemoveMessage,
} from '@/lib/_Types.js';
import { UserInterfaceMessagingController } from '@/lib/adapter/userInterfaceMessagingController.js';
import { AsyncAdapter } from '@/lib/adapter/asyncAdapter.js';
import { CERTIFICATES_OBJECT_ID } from '@/lib/adapter/managers/CertificateManager.js';
import { AliasManager } from '@/lib/adapter/managers/AliasManager.js';
import { SubscriptionManager } from '@/lib/adapter/managers/SubscriptionManager.js';
import type { ChangeMemory } from '@/lib/adapter/managers/ChangeMemory.js';
import { RedundancyRoleManager } from '@/lib/adapter/managers/RedundancyRoleManager.js';
import type { AdapterContext } from '@/lib/adapter/context.js';
import { SYSTEM_ADAPTER_PREFIX, DEFAULT_OBJECTS_WARN_LIMIT } from '@iobroker/js-controller-common-db/constants';
import {
    decryptArray,
    deleteObjectAttribute,
    encryptArray,
    getObjectAttribute,
    isInstanceLogLevel,
} from '@iobroker/js-controller-common-db/tools';

const controllerVersion = packJson.version;

const { FORBIDDEN_CHARS } = tools;

/** The plugin that starts containers, see `@iobroker/plugin-docker` */
const DOCKER_PLUGIN = 'docker';
/** With more states it is faster to get the changes of all of them, and to ignore the others */
const MAX_SINGLE_SUBSCRIPTIONS = 200;
// eslint-disable-next-line unicorn/prefer-module
const thisDir = url.fileURLToPath(new URL('.', import.meta.url || `file://${__filename}`));
tools.ensureDNSOrder();

/**
 * Here we define dynamically created methods
 */
export interface AdapterClass {
    /** Listen for state changes */
    on(event: 'stateChange', listener: ioBroker.StateChangeHandler): this;
    /** Listen for object changes */
    on(event: 'objectChange', listener: ioBroker.ObjectChangeHandler): this;
    /** Listen for file changes */
    on(event: 'fileChange', listener: ioBroker.FileChangeHandler): this;
    /** Listen for changes of the role in a redundant pair. Only for the modes `warm` and `hot` */
    on(event: 'redundancyChange', listener: (role: RedundancyRole) => void): this;
    /** Emitted when the adapter is ready */
    on(event: 'ready', listener: ioBroker.ReadyHandler): this;
    /** Emitted when the adapter is installed */
    on(event: 'install', listener: ioBroker.ReadyHandler): this;
    /** Emitted when the adapter is unloaded */
    on(event: 'unload', listener: ioBroker.UnloadHandler): this;
    /** Emitted when a message is received */
    on(event: 'message', listener: ioBroker.MessageHandler): this;
    /** Only emitted for compact instances */
    on(event: 'exit', listener: (exitCode: number, reason: string) => Promise<void> | void): this;
    /** Emitted on a new log message */
    on(event: 'log', listener: (message: ioBroker.LogMessage) => Promise<void> | void): this;
    /**
     * Extend an object and create it if it might not exist
     *
     * @deprecated use `adapter.extendObject` without a callback instead
     */
    extendObjectAsync(
        id: string,
        objPart: ioBroker.PartialObject,
        options?: ioBroker.ExtendObjectOptions,
    ): ioBroker.SetObjectPromise;
    /** Set the capabilities of the given executable. Only works on Linux systems. */
    setExecutableCapabilities(
        execPath: string,
        capabilities: string[],
        modeEffective?: boolean,
        modePermitted?: boolean,
        modeInherited?: boolean,
    ): Promise<void>;
    /** Extend an object (which might not belong to this adapter) and create it if it might not exist */
    extendForeignObjectAsync<T extends string>(
        id: T,
        objPart: ioBroker.PartialObject<ioBroker.ObjectIdToObjectType<T, 'write'>>,
        options?: ioBroker.ExtendObjectOptions,
    ): ioBroker.SetObjectPromise;
    /** Reads an object from the object db */
    getObjectAsync(id: string, options?: unknown): ioBroker.GetObjectPromise;
    /**
     * Query a predefined object view (similar to SQL stored procedures) and return the results
     * For a detailed description refer to https://github.com/ioBroker/ioBroker/wiki/Adapter-Development-Documentation#object-fields
     * or http://guide.couchdb.org/editions/1/en/views.html
     */
    getObjectViewAsync<Design extends string = string, Search extends string = string>(
        design: Design,
        search: Search,
        params: ioBroker.GetObjectViewParams | null | undefined,
        options?: unknown,
    ): ioBroker.GetObjectViewPromise<ioBroker.InferGetObjectViewItemType<Design, Search>>;
    /** Returns a list of objects with id between params.startkey and params.endkey */
    getObjectListAsync(
        params: ioBroker.GetObjectListParams | null,
        options?: { sorted?: boolean; user?: ioBroker.ObjectIDs.User } | null,
    ): ioBroker.GetObjectListPromise;
    /** Returns the enum tree, filtered by the optional enum name */
    getEnumAsync(
        name: string,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
    ): Promise<{ result: Record<string, ioBroker.EnumObject>; requestEnum: string }>;
    /** Returns the enum tree, filtered by the optional enum name */
    getEnumsAsync(
        enumList?: ioBroker.EnumList,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
    ): ioBroker.GetEnumsPromise;
    /** Deletes an object from the object db */
    delObjectAsync(id: string, options?: ioBroker.DelObjectOptions): Promise<void>;
    /** Deletes an object (which might not belong to this adapter) from the object db */
    delForeignObjectAsync(id: string, options?: ioBroker.DelObjectOptions): Promise<void>;
    /** Subscribe to changes of objects in this instance */
    subscribeObjectsAsync(pattern: string, options?: { user?: ioBroker.ObjectIDs.User } | null): Promise<void>;
    /** Unsubscribe from changes of objects in this instance */
    unsubscribeObjectsAsync(pattern: string, options?: { user?: ioBroker.ObjectIDs.User } | null): Promise<void>;
    /** Read a value from the states DB. */
    getStateAsync(id: string, options?: { user?: ioBroker.ObjectIDs.User } | null): ioBroker.GetStatePromise;
    /** Subscribe to changes of objects (which might not belong to this adapter) */
    subscribeForeignObjectsAsync(
        pattern: string | string[],
        options?: { user?: ioBroker.ObjectIDs.User } | null,
    ): Promise<void>;
    /** Unsubscribe from changes of objects (which might not belong to this adapter) */
    unsubscribeForeignObjectsAsync(
        pattern: string | string[],
        options?: { user?: ioBroker.ObjectIDs.User } | null,
    ): Promise<void>;
    /** Creates an object in the object db. Existing objects are not overwritten. */
    setObjectNotExistsAsync(
        id: string,
        obj: ioBroker.SettableObject,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
    ): ioBroker.SetObjectPromise;
    /** Creates an object (which might not belong to this adapter) in the object db. Existing objects are not overwritten. */
    setForeignObjectNotExistsAsync<T extends string>(
        id: T,
        obj: ioBroker.SettableObject<ioBroker.ObjectIdToObjectType<T, 'write'>>,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
    ): ioBroker.SetObjectPromise;

    /** deletes a device, its channels and states */
    deleteDeviceAsync(deviceName: string, options?: unknown): Promise<void>;
    /** Adds a channel to an enum */
    addChannelToEnumAsync(
        enumName: string,
        addTo: string,
        parentDevice: string,
        channelName: string,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
    ): Promise<void>;
    /** Removes a channel from an enum */
    deleteChannelFromEnumAsync(
        enumName: string,
        parentDevice: string,
        channelName: string,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
    ): Promise<void>;

    /** Returns a list of all devices in this adapter instance */
    getDevicesAsync(options?: { user?: ioBroker.ObjectIDs.User } | null): Promise<ioBroker.DeviceObject[]>;

    /** Adds a state to an enum */
    addStateToEnumAsync(
        enumName: string,
        addTo: string,
        parentDevice: string,
        parentChannel: string,
        stateName: string,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
    ): Promise<void>;
    /** Removes a state from an enum */
    deleteStateFromEnumAsync(
        enumName: string,
        parentDevice: string,
        parentChannel: string,
        stateName: string,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
    ): Promise<void>;
    /** Changes access rights of all files in the adapter directory */
    chmodFileAsync(
        adapter: string | null,
        path: string,
        options: { mode: number | string; user?: ioBroker.ObjectIDs.User },
    ): Promise<{ entries: ioBroker.ChownFileResult[]; id: string }>;
    // TODO: correct types
    /** Changes the owner of all files in the adapter directory */
    chownFileAsync(...args: any[]): Promise<any>;
    /** reads the content of directory from DB for given adapter and path */
    readDirAsync(
        adapterName: string | null,
        path: string,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
    ): ioBroker.ReadDirPromise;
    /** Deletes a given file */
    unlinkAsync(
        adapterName: string | null,
        path: string,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
    ): Promise<void>;
    /** Deletes a given file */
    delFileAsync(
        adapterName: string | null,
        path: string,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
    ): Promise<void>;
    /** Renames a file in the DB */
    renameAsync(
        adapterName: string | null,
        oldName: string,
        newName: string,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
    ): Promise<void>;
    /** Creates a directory in the DB */
    mkdirAsync(
        adapterName: string | null,
        path: string,
        options?: {
            user?: ioBroker.ObjectIDs.User;
            owner?: ioBroker.ObjectIDs.User;
            ownerGroup?: ioBroker.ObjectIDs.Group;
        } | null,
    ): Promise<void>;
    /** reads the content of directory from DB for given adapter and path */
    readFileAsync(
        adapterName: string | null,
        path: string,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
    ): ioBroker.ReadFilePromise;
    /** Writes a file into the DB */
    writeFileAsync(
        adapterName: string | null,
        path: string,
        data: Buffer | string,
        options?: {
            virtualFile?: boolean;
            user?: ioBroker.ObjectIDs.User;
            group?: ioBroker.ObjectIDs.Group;
            mode?: number;
            mimeType?: string;
        } | null,
    ): Promise<void>;
    /** Checks if a file exists in the DB */
    fileExistsAsync(
        adapterName: string | null,
        path: string,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
    ): Promise<boolean>;

    /** Read historian data for states of any instance or system state. */
    getHistoryAsync(
        id: string,
        options?: ioBroker.GetHistoryOptions,
    ): Promise<{
        result?: ioBroker.GetHistoryResult;
        step?: number;
        sessionId?: number;
    }>;
    /** Deletes a state from the states DB, but not the associated object. Consider using deleteState instead */
    delStateAsync(id: string, options?: { user?: ioBroker.ObjectIDs.User } | null): Promise<void>;
    /** Deletes a state from the states DB, but not the associated object */
    delForeignStateAsync(id: string, options?: { user?: ioBroker.ObjectIDs.User } | null): Promise<void>;
    /** Read all states of this adapter that match the given pattern */
    getStatesAsync(pattern: string, options?: { user?: ioBroker.ObjectIDs.User } | null): ioBroker.GetStatesPromise;
    /** Read all states (which might not belong to this adapter) which match the given pattern */
    getForeignStatesAsync(
        pattern: Pattern,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
    ): ioBroker.GetStatesPromise;
    /** Subscribe to changes of states (which might not belong to this adapter) */
    subscribeForeignStatesAsync(
        pattern: string | string[],
        options?: { user?: ioBroker.ObjectIDs.User } | null,
    ): Promise<void>;
    /** Subscribe from changes of states (which might not belong to this adapter) */
    unsubscribeForeignStatesAsync(
        pattern: string | string[],
        options?: { user?: ioBroker.ObjectIDs.User } | null,
    ): Promise<void>;
    /** Subscribe to changes of states in this instance */
    subscribeStatesAsync(pattern: Pattern, options?: { user?: ioBroker.ObjectIDs.User } | null): Promise<void>;
    /** Subscribe from changes of states in this instance */
    unsubscribeStatesAsync(pattern: Pattern, options?: { user?: ioBroker.ObjectIDs.User } | null): Promise<void>;
    /**
     * Helper function that looks for the first free TCP port starting with the given one.
     */
    getPortAsync(port: number): Promise<number>;
    /** Read a value (which might not belong to this adapter) from the state's DB. */
    getForeignStateAsync(id: string, options?: { user?: ioBroker.ObjectIDs.User } | null): ioBroker.GetStatePromise;
    /** Validates username and password */
    checkPasswordAsync(
        user: string,
        password: string,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
    ): Promise<[isPasswordCorrect: boolean, user: `system.user.${string}`]>;
    /** Sets a new password for the given user */
    setPasswordAsync(
        user: string,
        password: string,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
    ): Promise<void>;
    /** <INTERNAL> Checks if a user exists and is in the given group. */
    checkGroupAsync(user: string, group: string, options?: { user?: ioBroker.ObjectIDs.User } | null): Promise<boolean>;
    /** <INTERNAL> Determines the users permissions */
    calculatePermissionsAsync(
        user: string,
        commandsPermissions: CommandsPermissions,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
    ): Promise<ioBroker.PermissionSet>;
    /**
     * Creates or overwrites an object in the object db
     *
     * @deprecated use `adapter.setObject` without a callback instead
     */
    setObjectAsync(
        id: string,
        obj: ioBroker.SettableObject,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
    ): ioBroker.SetObjectPromise;
    /**
     * Creates or overwrites an object (which might not belong to this adapter) in the object db
     *
     * @deprecated use `adapter.setForeignObject` without a callback instead
     */
    setForeignObjectAsync<T extends string>(
        id: T,
        obj: ioBroker.SettableObject<ioBroker.ObjectIdToObjectType<T, 'write'>>,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
    ): ioBroker.SetObjectPromise;
    /**
     * Get the certificates of the system.
     *
     * @param publicName name of the public certificate
     * @param privateName name of the private key
     * @param chainedName name of the chained certificate
     */
    getCertificatesAsync(
        publicName?: string,
        privateName?: string,
        chainedName?: string,
    ): Promise<GetCertificatesPromiseReturnType>;
    /** Get all states, channels, devices and folders of this adapter */
    getAdapterObjectsAsync(): Promise<Record<string, ioBroker.AdapterScopedObject>>;

    /** Reads an object (which might not belong to this adapter) from the object db*/
    getForeignObjectAsync<T extends string>(
        id: T,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
    ): ioBroker.GetObjectPromise<T>;

    /**
     * Writes a value (which might not belong to this adapter) into the states DB only if it has changed.
     */
    setForeignStateChangedAsync(
        id: string,
        state: ioBroker.State | ioBroker.StateValue | ioBroker.SettableState,
        ack?: boolean,
    ): ioBroker.SetStateChangedPromise;
    /**
     * Writes a value (which might not belong to this adapter) into the states DB only if it has changed.
     *
     * @param id object ID of the state
     * @param state simple value or object with attributes
     * @param options optional user context
     */
    setForeignStateChangedAsync(
        id: string,
        state: ioBroker.State | ioBroker.StateValue | ioBroker.SettableState,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
    ): ioBroker.SetStateChangedPromise;
    /**
     * Writes a value (which might not belong to this adapter) into the states DB only if it has changed.
     *
     * @param id object ID of the state
     * @param state simple value or object with attributes
     * @param ack is command(false) or status(true)
     * @param options optional user context
     */
    setForeignStateChangedAsync(
        id: string,
        state: ioBroker.State | ioBroker.StateValue | ioBroker.SettableState,
        ack: boolean,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
    ): ioBroker.SetStateChangedPromise;

    /**
     * Writes a value into the states DB only if it has changed.
     */
    setStateChangedAsync(
        id: string,
        state: ioBroker.State | ioBroker.StateValue | ioBroker.SettableState,
        ack?: boolean,
    ): ioBroker.SetStateChangedPromise;
    /**
     * Writes a value into the states DB only if it has changed.
     *
     * @param id object ID of the state
     * @param state simple value or object with attributes
     * @param options optional user context
     */
    setStateChangedAsync(
        id: string,
        state: ioBroker.State | ioBroker.StateValue | ioBroker.SettableState,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
    ): ioBroker.SetStateChangedPromise;
    /**
     * Writes a value into the states DB only if it has changed.
     *
     * @param id object ID of the state
     * @param state simple value or object with attributes
     * @param ack is command(false) or status(true)
     * @param options optional user context
     */
    setStateChangedAsync(
        id: string,
        state: ioBroker.State | ioBroker.StateValue | ioBroker.SettableState,
        ack: boolean,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
    ): ioBroker.SetStateChangedPromise;

    /**
     * Sends a message to a specific host or all hosts.
     */
    sendToHostAsync(hostName: string, message: ioBroker.MessagePayload): Promise<ioBroker.MessagePayload>;
    /**
     * Sends a message to a specific host or all hosts.
     *
     * @param hostName name of the host
     * @param command command name
     * @param message message to send
     * @param options optional options to control the send behaviour
     */
    sendToHostAsync(
        hostName: string,
        command: string,
        message: ioBroker.MessagePayload,
        options?: SendToOptions,
    ): Promise<ioBroker.MessagePayload>;

    /**
     * Sends a message to a specific instance or all instances of some specific adapter.
     */
    sendToAsync(instanceName: string, message: ioBroker.MessagePayload): Promise<ioBroker.MessagePayload>;
    /**
     * Sends a message to a specific instance or all instances of some specific adapter.
     *
     * @param instanceName name of the instance
     * @param command command name
     * @param message message to send
     * @param options optional options to control the send behaviour
     */
    sendToAsync(
        instanceName: string,
        command: string,
        message: ioBroker.MessagePayload,
        options?: SendToOptions,
    ): Promise<ioBroker.MessagePayload>;

    /**
     * Deletes a given file
     */
    delFile(adapterName: string | null, path: string, callback: ioBroker.ErrnoCallback): void;
    /**
     * Deletes a given file
     *
     * @param adapterName adapter name, or null for the current adapter
     * @param path path to the file
     * @param options optional user context
     * @param callback return result
     */
    delFile(
        adapterName: string | null,
        path: string,
        options: { user?: ioBroker.ObjectIDs.User } | null | undefined,
        callback: ioBroker.ErrnoCallback,
    ): void;

    /**
     * Writes a value into the states DB.
     *
     * @deprecated use `adapter.setState` without callback instead
     */
    setStateAsync(
        id: string,
        state: ioBroker.State | ioBroker.StateValue | ioBroker.SettableState,
        ack?: boolean,
    ): ioBroker.SetStatePromise;
    /** @deprecated use `adapter.setState` without callback instead */
    setStateAsync(
        id: string,
        state: ioBroker.State | ioBroker.StateValue | ioBroker.SettableState,
        options: { user?: ioBroker.ObjectIDs.User } | null | undefined,
    ): ioBroker.SetStatePromise;
    /** @deprecated use `adapter.setState` without callback instead */
    setStateAsync(
        id: string,
        state: ioBroker.State | ioBroker.StateValue | ioBroker.SettableState,
        ack: boolean,
        options: { user?: ioBroker.ObjectIDs.User } | null | undefined,
    ): ioBroker.SetStatePromise;

    /**
     * Writes a value (which might not belong to this adapter) into the states DB.
     */
    setForeignStateAsync(
        id: string,
        state: ioBroker.State | ioBroker.StateValue | ioBroker.SettableState,
        ack?: boolean,
    ): ioBroker.SetStatePromise;
    /**
     * Writes a value (which might not belong to this adapter) into the states DB.
     *
     * @param id object ID of the state
     * @param state simple value or object with attributes
     * @param options optional user context
     */
    setForeignStateAsync(
        id: string,
        state: ioBroker.State | ioBroker.StateValue | ioBroker.SettableState,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
    ): ioBroker.SetStatePromise;
    /**
     * Writes a value (which might not belong to this adapter) into the states DB.
     *
     * @param id object ID of the state
     * @param state simple value or object with attributes
     * @param ack is command(false) or status(true)
     * @param options optional user context
     */
    setForeignStateAsync(
        id: string,
        state: ioBroker.State | ioBroker.StateValue | ioBroker.SettableState,
        ack: boolean,
        options: { user?: ioBroker.ObjectIDs.User } | null | undefined,
    ): ioBroker.SetStatePromise;

    /**
     * Get foreign objects by pattern, by specific type and resolve their enums.
     */
    getForeignObjectsAsync<T extends ioBroker.ObjectType>(
        pattern: Pattern,
        type: T,
        enums?: ioBroker.EnumList | null,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
    ): ioBroker.GetObjectsPromiseTyped<T>;
    /**
     * Get foreign objects by pattern and specific type.
     *
     * @param pattern the pattern to match object ids against
     * @param type restrict the result to objects of this type
     * @param options optional user context
     */
    getForeignObjectsAsync<T extends ioBroker.ObjectType>(
        pattern: Pattern,
        type: T,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
    ): ioBroker.GetObjectsPromiseTyped<T>;
    /**
     * Get foreign objects by pattern.
     *
     * @param pattern the pattern to match object ids against
     * @param options optional user context
     */
    getForeignObjectsAsync(
        pattern: Pattern,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
    ): ioBroker.GetObjectsPromise;

    /**
     * creates an object with type device
     *
     * @deprecated use `extendObject` instead
     */
    createDeviceAsync(deviceName: string, common?: Partial<ioBroker.DeviceCommon>): ioBroker.SetObjectPromise;
    /** @deprecated use `extendObject` instead */
    createDeviceAsync(
        deviceName: string,
        common: Partial<ioBroker.DeviceCommon>,
        native?: Record<string, any>,
    ): ioBroker.SetObjectPromise;
    /** @deprecated use `extendObject` instead */
    createDeviceAsync(
        deviceName: string,
        common: Partial<ioBroker.DeviceCommon>,
        native: Record<string, any>,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
    ): ioBroker.SetObjectPromise;

    /**
     * Creates an object with a type channel. It must be located under a device
     *
     * @deprecated use `extendObject` instead
     */
    createChannelAsync(
        parentDevice: string,
        channelName: string,
        roleOrCommon?: string | Partial<ioBroker.ChannelCommon>,
    ): ioBroker.SetObjectPromise;
    /** @deprecated use `extendObject` instead */
    createChannelAsync(
        parentDevice: string,
        channelName: string,
        roleOrCommon: string | Partial<ioBroker.ChannelCommon>,
        native?: Record<string, any>,
    ): ioBroker.SetObjectPromise;
    /** @deprecated use `extendObject` instead */
    createChannelAsync(
        parentDevice: string,
        channelName: string,
        roleOrCommon: string | Partial<ioBroker.ChannelCommon>,
        native: Record<string, any>,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
    ): ioBroker.SetObjectPromise;

    /**
     * Creates a state and the corresponding object. It must be located in a channel under a device
     *
     * @deprecated use `extendObject` instead
     */
    createStateAsync(
        parentDevice: string,
        parentChannel: string,
        stateName: string,
        roleOrCommon?: string | Partial<ioBroker.StateCommon>,
    ): ioBroker.SetObjectPromise;
    /** @deprecated use `extendObject` instead */
    createStateAsync(
        parentDevice: string,
        parentChannel: string,
        stateName: string,
        roleOrCommon: string | Partial<ioBroker.StateCommon>,
        native?: Record<string, any>,
    ): ioBroker.SetObjectPromise;
    /** @deprecated use `extendObject` instead */
    createStateAsync(
        parentDevice: string,
        parentChannel: string,
        stateName: string,
        roleOrCommon: string | Partial<ioBroker.StateCommon>,
        native: Record<string, any>,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
    ): ioBroker.SetObjectPromise;

    /**
     * Deletes a channel and its states. It must have been created with createChannel
     *
     * @deprecated use `this.delObject` instead
     */
    deleteChannelAsync(channelName: string, options?: { user?: ioBroker.ObjectIDs.User } | null): Promise<void>;
    /** @deprecated use `this.delObject` instead */
    deleteChannelAsync(
        parentDevice: string,
        channelName: string,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
    ): Promise<void>;

    /**
     * Deletes a state. It must have been created with createState
     *
     * @deprecated use `this.delObject` instead
     */
    deleteStateAsync(stateName: string, options?: unknown): Promise<void>;
    /** @deprecated use `this.delObject` instead */
    deleteStateAsync(
        parentChannel: string,
        stateName: string,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
    ): Promise<void>;
    /** @deprecated use `this.delObject` instead */
    deleteStateAsync(
        parentDevice: string,
        parentChannel: string,
        stateName: string,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
    ): Promise<void>;

    /**
     * Returns a list of all channels in this adapter instance
     */
    getChannelsOfAsync(): Promise<ioBroker.ChannelObject[]>;
    /**
     * Returns a list of all channels in this adapter instance, optionally filtered by parent device.
     *
     * @param parentDevice Name of the parent device to filter the channels by
     * @param options Some internal options
     */
    getChannelsOfAsync(
        parentDevice: string,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
    ): Promise<ioBroker.ChannelObject[]>;

    /**
     * Returns a list of all channels in this adapter instance
     */
    getChannels(callback: ioBroker.GetObjectsCallback3<ioBroker.ChannelObject>): void;
    /**
     * Returns a list of all channels in this adapter instance
     *
     * @param parentDevice Name of the parent device to filter the channels by
     * @param callback return result
     */
    getChannels(parentDevice: string, callback: ioBroker.GetObjectsCallback3<ioBroker.ChannelObject>): void;
    /**
     * Returns a list of all channels in this adapter instance
     *
     * @param parentDevice Name of the parent device to filter the channels by
     * @param options optional user context
     * @param callback return result
     */
    getChannels(
        parentDevice: string,
        options: { user?: ioBroker.ObjectIDs.User } | null | undefined,
        callback: ioBroker.GetObjectsCallback3<ioBroker.ChannelObject>,
    ): void;

    /**
     * Returns a list of all channels in this adapter instance {@link parentDevice} (optional)
     * Name of the parent device to filter the channels by {@link options} (optional) Some internal options.
     */
    getChannelsAsync(): Promise<ioBroker.ChannelObject[]>;
    /**
     * Returns a list of all channels in this adapter instance, optionally filtered by parent device.
     *
     * @param parentDevice Name of the parent device to filter the channels by
     * @param options Some internal options
     */
    getChannelsAsync(
        parentDevice: string,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
    ): Promise<ioBroker.ChannelObject[]>;

    /**
     * Returns a list of all states in this adapter instance
     */
    getStatesOfAsync(): Promise<ioBroker.StateObject[]>;
    /**
     * Returns a list of all states in this adapter instance, optionally filtered by parent device/channel.
     *
     * @param parentDevice Name of the parent device to filter the states by
     * @param parentChannel Name of the parent channel to filter the states by
     */
    getStatesOfAsync(parentDevice: string, parentChannel?: string): Promise<ioBroker.StateObject[]>;
    /**
     * Returns a list of all states in this adapter instance, optionally filtered by parent device/channel.
     *
     * @param parentDevice Name of the parent device to filter the states by
     * @param parentChannel Name of the parent channel to filter the states by
     * @param options Some internal options
     */
    getStatesOfAsync(
        parentDevice: string,
        parentChannel: string,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
    ): Promise<ioBroker.StateObject[]>;
}

/**
 * Contents of iobroker.json plus some internal variables
 */
interface InternalAdapterJsonConfig extends ioBroker.IoBrokerJson {
    /** Is instance started with the `--install` flag */
    isInstall?: boolean;
    /** If logs must be printed to stdout */
    consoleOutput?: boolean;
    /** Start instance even if it disabled in config */
    forceIfDisabled?: boolean;
    /** Instance number */
    instance?: number;
}

/**
 * Adapter class
 *
 * How the initialization happens:
 *  _initObjects => _initStates => _prepareInitAdapter => _initAdapter => _initLogging => _createInstancesObjects => ready
 *
 */
export class AdapterClass extends EventEmitter {
    /** Cache of all deprecations which have already been transmitted */
    private reportedDeprecations = new Set<string>();
    /** Instance to access states DB */
    #states?: StatesInRedisClient | null;
    /** Instance to access objects DB */
    #objects?: ObjectsInRedisClient | null;
    /** States DB constructor */
    private States?: typeof StatesInRedisClient;
    /** Objects DB constructor */
    private Objects?: typeof ObjectsInRedisClient;
    /** Contents of iobroker.json */
    private readonly _config: InternalAdapterJsonConfig;
    private readonly _options: AdapterOptions;
    private readonly startedInCompactMode: boolean;
    /** Name of the host this process runs on, only its controller is allowed to terminate us via sigKill */
    private readonly localHostname: string;
    /** List of instances which want our logs */
    private readonly logList = new Set<string>();
    private enums: Record<string, ioBroker.EnumObject> = {};
    private eventLoopLags: number[] = [];
    /** Measures the CPU usage of this process for the status report */
    readonly #cpuMeter = new ProcessCpuMeter();
    private overwriteLogLevel: boolean = false;
    /**
     * The log level of this instance is `off`: the logger is silent, while `_config.log.level` stays a real level
     * (`error`), because adapters read `adapter.log.level` and compare it with the levels they know
     */
    #logLevelOff = false;
    adapterReady: boolean = false;
    /**
     * Contains a live cache of the adapter's states.
     * NOTE: This is only defined if the adapter was initialized with the option states: true.
     */
    oStates?: Record<string, ioBroker.State | undefined>;
    /**
     * Contains a live cache of the adapter's objects.
     * NOTE: This is only defined if the adapter was initialized with the option objects: true.
     */
    oObjects?: Record<string, ioBroker.Object | undefined>;
    private _stopInProgress: boolean = false;
    private _firstConnection: boolean = true;
    private readonly _timers = new Set<NodeJS.Timeout>();
    private readonly _intervals = new Set<NodeJS.Timeout>();
    private readonly _delays = new Set<NodeJS.Timeout>();
    /** For ease of use the log property is always defined, however it is only available after `ready` has been called. */
    log!: Log;
    performStrictObjectChecks: boolean;
    private readonly _logger: Winston.Logger;
    private _restartScheduleJob: NodeSchedule.Job | null = null;
    private _schedule?: typeof NodeSchedule;
    private namespaceLog: string;
    namespace: `${string}.${number}`;
    name: string;
    private _systemSecret?: string;
    /** Attributes of `encryptedNative`: their values in `this.config` are decrypted on start */
    private _decryptedNativeAttributes = new Array<string>();
    /** Whether the adapter has already terminated */
    private terminated: boolean = false;
    /** The cache of usernames */
    private usernames: Record<string, { id: string }> = {};
    /** A RegExp to test for forbidden chars in object IDs */
    readonly FORBIDDEN_CHARS: RegExp = FORBIDDEN_CHARS;
    private inputCount: number = 0;
    private outputCount: number = 0;
    /** The cache of users */
    private users: Record<ioBroker.ObjectIDs.User, { groups: ioBroker.ObjectIDs.Group[]; acl: any }> = {}; // todo
    /** The cache of user groups */
    private groups: Record<string, Partial<ioBroker.GroupObject>> = {};
    private defaultHistory: null | string = null;
    private pluginHandler?: PluginHandler;
    private _reportInterval?: null | NodeJS.Timeout;
    private getPortRunning: null | InternalGetPortOptions = null;
    private readonly _namespaceRegExp: RegExp;
    instance?: number;
    // @ts-expect-error decide how to handle it
    private _utils: Validator;
    /** contents of io-package.json */
    adapterConfig?: AdapterOptions | ioBroker.InstanceObject | null;
    connected?: boolean;
    adapterDir: string;
    /** contents of package.json */
    pack?: Record<string, any>;
    /** contents of io-package.json */
    ioPack: ioBroker.InstanceObject;
    private _initializeTimeout?: NodeJS.Timeout | null;
    /** Whether the DB clients fence after a reconnect */
    private _fenceEnabled = false;
    /** `ts` of the last alive write that reached the DB, undefined if the next renewal should not check */
    private _aliveTs: number | undefined;
    /** Set if the fence terminated this instance, its unload must not run any more */
    private _fenced = false;
    private inited?: boolean;
    /** contents of iobroker.json if required via AdapterOptions */
    systemConfig?: InternalAdapterJsonConfig;
    /** the configured date format of system.config, only available if requested via AdapterOptions `useFormatDate` */
    dateFormat?: string;
    /** if float comma instead of dot is used, only available if requested via AdapterOptions `useFormatDate` */
    isFloatComma?: boolean;
    /** configured language of system.config, only available if requested via AdapterOptions `useFormatDate` */
    language?: ioBroker.Languages;
    /** longitude configured in system.config, only available if requested via AdapterOptions `useFormatDate`*/
    longitude?: number;
    /** latitude configured in system.config, only available if requested via AdapterOptions `useFormatDate`*/
    latitude?: number;
    private _defaultObjs?: Record<string, Partial<ioBroker.StateCommon>>;
    config: ioBroker.AdapterConfig = {};
    host?: string;
    common?: ioBroker.InstanceCommon;
    /** Stop the adapter */
    stop?: (params?: StopParameters) => Promise<void>;
    version?: string;
    /** Stop the adapter only defined in compact, not for external usage */
    protected kill?: () => Promise<void>;
    processLog?: (msg: ioBroker.LogMessage) => void;
    /**
     * Start or stop subscribing to log messages
     * The method is only available if logTransporter is active via io-pack or adapter options
     * Note, that stopping will stop after 10 seconds, not immediately
     *
     * @param isActive - if log subscription should be activated or deactivated
     * @param options - options passed to setState e.g. user permissions
     */
    requireLog?: (isActive: boolean, options?: { user?: ioBroker.ObjectIDs.User } | null) => Promise<void> | void;
    private logOffTimer?: NodeJS.Timeout | null;
    private logRequired?: boolean;
    private patterns?: Record<string, { regex: string }>;
    private statesConnectedTime?: number;
    /** Constants for frequent use in adapters */
    readonly constants = {
        STATE_QUALITY,
    } as const;

    /** Features supported by the running instance */
    private readonly SUPPORTED_FEATURES = getSupportedFeatures();
    /** Controller for messaging related functionality */
    private readonly uiMessagingController: UserInterfaceMessagingController;
    /** Shared runtime context handed to managers */
    #context!: AdapterContext;
    #async!: AsyncAdapter;
    readonly #certWatchers = new Map<string, fs.FSWatcher>();
    #aliasInstance?: AliasManager;

    /** Lazily-constructed alias subscription manager. */
    get #alias(): AliasManager {
        return (this.#aliasInstance ??= new AliasManager(this.#context, (id, allowSystem, options) =>
            this._utils.validateId(id, allowSystem, options),
        ));
    }

    #subscriptionsInstance?: SubscriptionManager;

    /** Lazily-constructed object/file/state subscription manager. */
    get #subscriptions(): SubscriptionManager {
        return (this.#subscriptionsInstance ??= new SubscriptionManager(
            this.#context,
            (id, isPattern) => this._utils.fixId(id, isPattern),
            this.#alias,
            {
                getForeignStateObjects: (pattern, options) =>
                    // @ts-expect-error adjust types
                    this.getForeignObjectsAsync(pattern, null, null, options),
            },
        ));
    }

    readonly #redundancy: RedundancyRoleManager;
    /** The kinds of changes on the slave that were already logged */
    readonly #ignoredOnSlave = new Set<string>();

    /**
     * What this instance can know about the redundant pair its host belongs to. An adapter that supports the modes
     * `warm` or `hot` has to check `adapter.redundancy.active` before it sends anything to its devices
     */
    get redundancy(): AdapterRedundancyInfo {
        return this.#redundancy;
    }

    /** True once `system.certificates` is subscribed, i.e. certificates have been requested */
    #certObjectSubscribed = false;
    /** True once a certificate change scheduled a restart, so concurrent changes schedule only one */
    #certRestartScheduled = false;

    /**
     * @param options Adapter options, or the adapter name as a string
     */
    constructor(options: AdapterOptions | string) {
        super();

        // enable "const adapter = require(__dirname + '/../../lib/adapter.js')('adapterName');" call
        if (typeof options === 'string') {
            this._options = { name: options };
        } else {
            this._options = options;
        }

        const configFileName = tools.getConfigFileName();

        if (fs.pathExistsSync(configFileName)) {
            this._config = fs.readJsonSync(configFileName);
            this._config.states = this._config.states || { type: 'jsonl' };
            this._config.objects = this._config.objects || { type: 'jsonl' };
            // Make sure the DB has enough time (5s). JsonL can take a bit longer if the process just crashed before
            // because the lockfile might not have been freed.
            this._config.states.connectTimeout = Math.max(this._config.states.connectTimeout || 0, 5_000);
            this._config.objects.connectTimeout = Math.max(this._config.objects.connectTimeout || 0, 5_000);
        } else {
            throw new Error(`Cannot find ${configFileName}`);
        }

        if (!this._options) {
            throw new Error('Configuration not set!');
        }

        if (this._options.config && !this._options.config.log) {
            this._options.config.log = this._config.log;
        }

        // this used in tests
        if (this._options.config) {
            this._config = this._options.config as ioBroker.IoBrokerJson;
        }
        this.startedInCompactMode = !!this._options.compact;
        this.localHostname = tools.getHostName();

        const parsedArgs = yargs(process.argv.slice(2))
            .options({
                loglevel: {
                    describe: 'Define adapter log level',
                    type: 'string',
                },
                silent: {
                    describe: 'If is install run',
                    type: 'boolean',
                },
                install: {
                    describe: 'If is install run',
                    type: 'boolean',
                },
                logs: {
                    describe: 'If console output desired',
                    type: 'boolean',
                },
                console: {
                    describe: 'If console output desired',
                    type: 'boolean',
                },
                force: {
                    describe: 'If force start even if disabled',
                    type: 'boolean',
                },
                debug: {
                    describe: 'Same as --force combined with --console',
                    type: 'boolean',
                },
                instance: {
                    describe: 'Instance id, e.g. 0',
                    type: 'string',
                },
            })
            .parseSync();

        if (parsedArgs.loglevel && isInstanceLogLevel(parsedArgs.loglevel)) {
            // The logger does not exist yet: it is created with this level below and silenced there for `off`
            this.#logLevelOff = parsedArgs.loglevel === 'off';
            this._config.log.level = parsedArgs.loglevel === 'off' ? 'error' : parsedArgs.loglevel;
            this.overwriteLogLevel = true;
        }

        if (parsedArgs.silent || parsedArgs.install) {
            this._config.isInstall = true;
        }

        if (parsedArgs.logs || parsedArgs.console) {
            this._config.consoleOutput = true;
        }

        if (parsedArgs.force) {
            this._config.forceIfDisabled = true;
        }

        if (parsedArgs.debug) {
            this._config.forceIfDisabled = true;
            this._config.consoleOutput = true;
            if (this._config.log.level !== 'silly') {
                this._config.log.level = 'debug';
                this.overwriteLogLevel = true;
            }
            // --debug is a run to look at the output, so it wins over a log level of `off`
            this.#logLevelOff = false;
        }

        if (parsedArgs.instance && parseInt(parsedArgs.instance, 10).toString() === parsedArgs.instance) {
            this._config.instance = parseInt(parsedArgs.instance, 10);
        }

        this._config.log.level = this._config.log.level || 'info';

        this._config.log.noStdout = !this._config.consoleOutput;

        this.performStrictObjectChecks = this._options.strictObjectChecks !== false;

        this.name = this._options.name;

        if (!this.name) {
            throw new Error('No name of adapter!');
        }

        const instance = parseInt(
            (this._options.compactInstance !== undefined
                ? this._options.compactInstance
                : this._options.instance !== undefined
                  ? this._options.instance
                  : this._config.instance || 0) as unknown as string,
            10,
        );

        this.namespace = `${this.name}.${instance}`;
        this.namespaceLog = this.namespace + (this.startedInCompactMode ? ' (COMPACT)' : ` (${process.pid})`);
        this._namespaceRegExp = new RegExp(`^${`${this.namespace}.`.replace(/\./g, '\\.')}`); // cache the regex object 'adapter.0.'

        this._logger = logger(this._config.log);
        // `--loglevel off`: the transports got `error` above, but the instance must not output even that
        this._logger.silent = this.#logLevelOff;

        // compatibility
        if (!this._logger.silly) {
            this._logger.silly = this._logger.debug;
        }

        // If installed as npm module
        if (this._options.dirname) {
            this.adapterDir = this._options.dirname.replace(/\\/g, '/');
        } else {
            const adapterDir = tools.getAdapterDir(this.name);

            if (!adapterDir) {
                this._logger.error(`${this.namespaceLog} Cannot find directory of adapter ${this.name}`);
                this.terminate(EXIT_CODES.CANNOT_FIND_ADAPTER_DIR);
            }

            this.adapterDir = adapterDir;
        }

        if (fs.existsSync(`${this.adapterDir}/io-package.json`)) {
            this.ioPack = fs.readJSONSync(`${this.adapterDir}/io-package.json`);
        } else {
            this._logger.error(`${this.namespaceLog} Cannot find: ${this.adapterDir}/io-package.json`);
            this.terminate(EXIT_CODES.CANNOT_FIND_ADAPTER_DIR);
        }

        this.uiMessagingController = new UserInterfaceMessagingController({
            adapter: this,
            subscribeCallback: this._options.uiClientSubscribe,
            unsubscribeCallback: this._options.uiClientUnsubscribe,
        });

        const self = this;
        this.#context = {
            logger: this._logger,
            uiMessagingController: this.uiMessagingController,
            countOutput: () => {
                self.outputCount++;
            },
            get namespace() {
                return self.namespace;
            },
            get namespaceLog() {
                return self.namespaceLog;
            },
            get host() {
                return self.host;
            },
            get states() {
                return self.#states;
            },
            get objects() {
                return self.#objects;
            },
            get common() {
                return self.common;
            },
            get config() {
                return self.config;
            },
            get hostReady() {
                return self.#redundancy.hostReady;
            },
            get isSlave() {
                return self.#redundancy.isSlave;
            },
        };

        this.#async = new AsyncAdapter(this.#context);

        this.#redundancy = new RedundancyRoleManager({
            config: this._config,
            isCompact: this.startedInCompactMode,
            onIgnored: (method, id) => this.#logIgnoredChange(method, id),
            onChange: role => this.#handleRedundancyChange(role),
            getNamespace: () => this.namespace,
            onRemember: memory => this.#subscribeToRemember(memory),
            onOrphaned: () => void this._stop(),
            log: (level, message) => this._logger[level](`${this.namespaceLog} ${message}`),
        });

        // Create dynamic methods
        /**
         * Promise-version of `Adapter.getPort`
         */
        this.getPortAsync = tools.promisifyNoError(this.getPort, this);

        /**
         * Promise-version of `Adapter.checkPassword`
         */
        this.checkPasswordAsync = tools.promisifyNoError(this.checkPassword, this);

        /**
         * Promise-version of `Adapter.setPassword`
         */
        this.setPasswordAsync = tools.promisify(this.setPassword, this);

        /**
         * Promise-version of `Adapter.checkGroup`
         */
        this.checkGroupAsync = tools.promisifyNoError(this.checkGroup, this);

        /**
         * Promise-version of `Adapter.calculatePermissions`
         */
        this.calculatePermissionsAsync = tools.promisifyNoError(this.calculatePermissions, this);

        /**
         * Promise-version of `Adapter.setObject`
         */
        this.setObjectAsync = tools.promisify(this.setObject, this);

        /**
         * Promise-version of `Adapter.getAdapterObjects`
         */
        this.getAdapterObjectsAsync = tools.promisifyNoError(this.getAdapterObjects, this);

        /**
         * Promise-version of `Adapter.extendObject`
         */
        this.extendObjectAsync = tools.promisify(this.extendObject, this);

        /**
         * Promise-version of `Adapter.setForeignObject`
         */
        this.setForeignObjectAsync = tools.promisify(this.setForeignObject, this);

        /**
         * Promise-version of `Adapter.extendForeignObject`
         */
        this.extendForeignObjectAsync = tools.promisify(this.extendForeignObject, this);

        /**
         * Promise-version of `Adapter.getObject`
         */
        this.getObjectAsync = tools.promisify(this.getObject, this);

        /**
         * Promise-version of `Adapter.getObjectView`
         */
        this.getObjectViewAsync = tools.promisify(this.getObjectView, this);

        /**
         * Promise-version of `Adapter.getObjectList`
         */
        this.getObjectListAsync = tools.promisify(this.getObjectList, this);

        /**
         * Promise-version of `Adapter.getEnum`
         */
        this.getEnumAsync = tools.promisify(this.getEnum, this, ['result', 'requestEnum']);

        /**
         * Promise-version of `Adapter.getEnums`
         */
        this.getEnumsAsync = tools.promisify(this.getEnums, this);

        /**
         * Promise-version of `Adapter.getForeignObjects`
         */
        this.getForeignObjectsAsync = tools.promisify(this.getForeignObjects, this);

        /**
         * Promise-version of `Adapter.getForeignObject`
         */
        this.getForeignObjectAsync = tools.promisify(this.getForeignObject, this);

        /**
         * Promise-version of `Adapter.delObject`
         */
        this.delObjectAsync = tools.promisify(this.delObject, this);

        /**
         * Promise-version of `Adapter.delForeignObject`
         */
        this.delForeignObjectAsync = tools.promisify(this.delForeignObject, this);

        /**
         * Promise-version of `Adapter.subscribeObjects`
         */
        this.subscribeObjectsAsync = tools.promisify(this.subscribeObjects, this);

        /**
         * Promise-version of `Adapter.unsubscribeObjects`
         */
        this.unsubscribeObjectsAsync = tools.promisify(this.unsubscribeObjects, this);

        /**
         * Promise-version of `Adapter.subscribeForeignObjects`
         */
        this.subscribeForeignObjectsAsync = tools.promisify(this.subscribeForeignObjects, this);

        /**
         * Promise-version of `Adapter.unsubscribeForeignObjects`
         */
        this.unsubscribeForeignObjectsAsync = tools.promisify(this.unsubscribeForeignObjects, this);

        /**
         * Promise-version of `Adapter.setObjectNotExists`
         */
        this.setObjectNotExistsAsync = tools.promisify(this.setObjectNotExists, this);

        /**
         * Promise-version of `Adapter.setForeignObjectNotExists`
         */
        this.setForeignObjectNotExistsAsync = tools.promisify(this.setForeignObjectNotExists, this);

        /**
         * Promise-version of `Adapter.createDevice`
         *
         * @deprecated use `extendObject` instead
         */
        this.createDeviceAsync = tools.promisify(this.createDevice, this);

        /**
         * Promise-version of `Adapter.createChannel`
         *
         * @deprecated use `extendObject` instead
         */
        this.createChannelAsync = tools.promisify(this.createChannel, this);

        /**
         * Promise-version of `Adapter.createState`
         *
         * @deprecated use `extendObject` instead
         */
        this.createStateAsync = tools.promisify(this.createState, this);

        /**
         * Promise-version of `Adapter.deleteDevice`
         *
         * @deprecated use `delObject` instead
         */
        this.deleteDeviceAsync = tools.promisify(this.deleteDevice, this);

        /**
         * Promise-version of `Adapter.addChannelToEnum`
         */
        this.addChannelToEnumAsync = tools.promisify(this.addChannelToEnum, this);

        /**
         * Promise-version of `Adapter.deleteChannelFromEnum`
         */
        this.deleteChannelFromEnumAsync = tools.promisify(this.deleteChannelFromEnum, this);

        /**
         * Promise-version of `Adapter.deleteChannel`
         *
         * @deprecated use `delObject` instead
         */
        this.deleteChannelAsync = tools.promisify(this.deleteChannel, this);

        /**
         * Promise-version of `Adapter.deleteState`
         *
         * @deprecated use `delObject` instead
         */
        this.deleteStateAsync = tools.promisify(this.deleteState, this);

        /**
         * Promise-version of `Adapter.getDevices`
         */
        this.getDevicesAsync = tools.promisify(this.getDevices, this);

        /**
         * Promise-version of `Adapter.getChannelsOf`
         */
        this.getChannelsOfAsync = tools.promisify(this.getChannelsOf, this);

        this.getChannels = this.getChannelsOf;
        this.getChannelsAsync = this.getChannelsOfAsync;

        /**
         * Promise-version of `Adapter.getStatesOf`
         */
        this.getStatesOfAsync = tools.promisify(this.getStatesOf, this);

        /**
         * Promise-version of `Adapter.addStateToEnum`
         */
        this.addStateToEnumAsync = tools.promisify(this.addStateToEnum, this);

        /**
         * Promise-version of `Adapter.deleteStateFromEnum`
         */
        this.deleteStateFromEnumAsync = tools.promisify(this.deleteStateFromEnum, this);

        /**
         * Promise-version of `Adapter.chmodFile`
         */
        this.chmodFileAsync = tools.promisify(this.chmodFile, this);

        /**
         * Promise-version of `Adapter.chownFile`
         */
        this.chownFileAsync = tools.promisify(this.chownFile, this);

        /**
         * Promise-version of `Adapter.readDir`
         */
        this.readDirAsync = tools.promisify(this.readDir, this);

        /**
         * Promise-version of `Adapter.unlink`
         */
        this.unlinkAsync = tools.promisify(this.unlink, this);

        this.delFile = this.unlink;
        this.delFileAsync = this.unlinkAsync;

        /**
         * Promise-version of `Adapter.rename`
         */
        this.renameAsync = tools.promisify(this.rename, this);

        /**
         * Promise-version of `Adapter.mkdir`
         */
        this.mkdirAsync = tools.promisify(this.mkdir, this);

        /**
         * Promise-version of `Adapter.readFile`
         */
        this.readFileAsync = tools.promisify(this.readFile, this, ['file', 'mimeType']);

        /**
         * Promise-version of `Adapter.writeFile`
         */
        this.writeFileAsync = tools.promisify(this.writeFile, this);

        /**
         * Promise-version of `Adapter.fileExists`
         */
        this.fileExistsAsync = tools.promisify(this.fileExists, this);

        /**
         * Promise-version of `Adapter.setState`
         */
        this.setStateAsync = tools.promisify(this.setState, this);

        /**
         * Promise-version of `Adapter.setStateChanged`
         */
        this.setStateChangedAsync = tools.promisify(this.setStateChanged, this, ['id', 'notChanged']);

        /**
         * Promise-version of `Adapter.setForeignState`
         */
        this.setForeignStateAsync = tools.promisify(this.setForeignState, this);

        /**
         * Promise-version of `Adapter.setForeignStateChanged`
         */
        this.setForeignStateChangedAsync = tools.promisify(this.setForeignStateChanged, this);

        /**
         * Promise-version of `Adapter.getState`
         */
        this.getStateAsync = tools.promisify(this.getState, this);

        /**
         * Promise-version of `Adapter.getForeignState`
         */
        this.getForeignStateAsync = tools.promisify(this.getForeignState, this);

        /**
         * Promise-version of `Adapter.getHistory`
         */
        this.getHistoryAsync = tools.promisify(this.getHistory, this, ['result', 'step', 'sessionId']);

        /**
         * Promise-version of `Adapter.delState`
         */
        this.delStateAsync = tools.promisify(this.delState, this);

        /**
         * Promise-version of `Adapter.delForeignState`
         */
        this.delForeignStateAsync = tools.promisify(this.delForeignState, this);

        /**
         * Promise-version of `Adapter.getStates`
         */
        this.getStatesAsync = tools.promisify(this.getStates, this);

        /**
         * Promise-version of `Adapter.getForeignStates`
         */
        this.getForeignStatesAsync = tools.promisify(this.getForeignStates, this);

        /**
         * Promise-version of `Adapter.subscribeForeignStates`
         */
        this.subscribeForeignStatesAsync = tools.promisify(this.subscribeForeignStates, this);

        /**
         * Promise-version of `Adapter.unsubscribeForeignStates`
         */
        this.unsubscribeForeignStatesAsync = tools.promisify(this.unsubscribeForeignStates, this);

        /**
         * Promise-version of `Adapter.subscribeStates`
         */
        this.subscribeStatesAsync = tools.promisify(this.subscribeStates, this);

        /**
         * Promise-version of `Adapter.unsubscribeStates`
         */
        this.unsubscribeStatesAsync = tools.promisify(this.unsubscribeStates, this);

        this.setExecutableCapabilities = tools.setExecutableCapabilities;
        this._init().catch(e => this._logger.error(`${this.namespaceLog} Cannot initialize adapter: ${e.message}`));
    }

    /**
     * Get the adapter scoped package identifier of a node module
     *
     * @param moduleName name of the node module
     */
    getAdapterScopedPackageIdentifier(moduleName: string): string {
        return getAdapterScopedPackageIdentifier({ moduleName, namespace: this.namespace });
    }

    /**
     * Install specified npm module
     *
     * @param moduleName name of the node module
     * @param options install options including the version
     */
    installNodeModule(moduleName: string, options: InstallNodeModuleOptions): Promise<CommandResult>;

    /**
     * Install specified npm module
     *
     * @param moduleNameOrUrl name of the node module or GitHub url which can be passed to `npm install`
     * @param options version information
     */
    installNodeModule(moduleNameOrUrl: unknown, options: unknown): Promise<CommandResult> {
        Validator.assertString(moduleNameOrUrl, 'moduleNameOrUrl');
        Validator.assertObject<InstallNodeModuleOptions>(options, 'options');

        return this._installNodeModule({ ...options, moduleNameOrUrl });
    }

    private async _installNodeModule(options: InternalInstallNodeModuleOptions): Promise<CommandResult> {
        const { moduleNameOrUrl, version } = options;

        let moduleName = moduleNameOrUrl;
        const isUrl = URL.canParse(moduleNameOrUrl);

        if (isUrl) {
            moduleName = await requestModuleNameByUrl(moduleNameOrUrl);
        }

        const internalModuleName = getAdapterScopedPackageIdentifier({ moduleName, namespace: this.namespace });
        const packageIdentifier = isUrl ? moduleNameOrUrl : `npm:${moduleName}@${version}`;

        return tools.installNodeModule(`${internalModuleName}@${packageIdentifier}`);
    }

    /**
     * List all additional installed node modules from this adapter
     */
    listInstalledNodeModules(): Promise<string[]> {
        return listInstalledNodeModules(this.namespace);
    }

    /**
     * Uninstall specified npm module
     *
     * @param moduleName name of the node module
     */
    uninstallNodeModule(moduleName: string): Promise<CommandResult>;

    /**
     * Uninstall specified npm module
     *
     * @param moduleName name of the node module
     */
    uninstallNodeModule(moduleName: unknown): Promise<CommandResult> {
        Validator.assertString(moduleName, 'moduleName');

        const internalModuleName = getAdapterScopedPackageIdentifier({ moduleName, namespace: this.namespace });
        return tools.uninstallNodeModule(internalModuleName);
    }

    /**
     * Import a node module which has been installed via `installNodeModule`
     *
     * @param moduleName name of the node module
     * @returns the required node module
     */
    importNodeModule(moduleName: string): Promise<unknown>;

    /**
     * Import a node module which has been installed via `installNodeModule`
     *
     * @param moduleName name of the node module
     * @returns the required node module
     */
    importNodeModule(moduleName: unknown): Promise<unknown> {
        Validator.assertString(moduleName, 'moduleName');

        const internalModuleName = getAdapterScopedPackageIdentifier({ moduleName, namespace: this.namespace });
        // TODO: if https://github.com/microsoft/TypeScript/issues/54022 ever gets resolved, we should improve the return type
        return import(internalModuleName);
    }

    // overload with real types
    /**
     * Decrypt the password/value with given key
     *
     * @param secretVal to use for decrypt (or value if only one parameter is given)
     * @param value value to decrypt (if secret is provided)
     */
    decrypt(secretVal: string, value?: string): string;
    /**
     * Decrypt the password/value with the system secret
     *
     * @param value value to decrypt
     */
    decrypt(value: string): string;
    /**
     * Decrypt the password/value with given key
     *
     * @param secretVal to use for decrypt (or value if only one parameter is given)
     * @param value value to decrypt (if secret is provided)
     */
    decrypt(secretVal: unknown, value?: unknown): string {
        if (value === undefined) {
            value = secretVal;
            secretVal = this._systemSecret;
        }

        Validator.assertString(secretVal, 'secretVal');
        Validator.assertString(value, 'value');

        return tools.decrypt(secretVal, value);
    }

    // overload with real types
    /**
     * Encrypt the password/value with given key
     *
     * @param secretVal to use for encrypting (or value if only one parameter is given)
     * @param value value to encrypt (if secret is provided)
     */
    encrypt(secretVal: string, value?: string): string;
    /**
     * Encrypt the password/value with the system secret
     *
     * @param value value to encrypt
     */
    encrypt(value: string): string;

    /**
     * Encrypt the password/value with given key
     *
     * @param secretVal to use for encrypting (or value if only one parameter is given)
     * @param [value] value to encrypt (if secret is provided)
     */
    encrypt(secretVal: unknown, value?: unknown): string {
        if (value === undefined) {
            value = secretVal;
            secretVal = this._systemSecret;
        }

        Validator.assertString(secretVal, 'secretVal');
        Validator.assertString(value, 'value');

        return tools.encrypt(secretVal, value);
    }

    // real types overload
    /**
     * Read a session from the states DB
     *
     * @param id the session id
     * @param callback return result
     */
    getSession(id: string, callback: ioBroker.GetSessionCallback): MaybePromise;
    // unknown guard implementation
    /**
     * Read a session from the states DB
     *
     * @param id the session id
     * @param callback return result
     */
    getSession(id: unknown, callback: unknown): MaybePromise {
        Validator.assertString(id, 'id');
        Validator.assertCallback(callback, 'callback');

        return this._getSession({ id, callback });
    }

    // actual implementation
    private _getSession(options: InternalGetSessionOptions): MaybePromise {
        if (!this.#states) {
            // if states is no longer existing, we do not need to unsubscribe
            this._logger.info(`${this.namespaceLog} getSession not processed because States database not connected`);
            return tools.maybeCallback(options.callback, null);
        }

        this.#states.getSession(options.id, (err, session) => {
            if (err) {
                this._logger.error(`${this.namespaceLog} Cannot read session "${options.id}": ${err.message}`);
            }

            return tools.maybeCallback(options.callback, session || null);
        });
    }

    // overload for docs
    /**
     * Store a session in the states DB
     *
     * @param id the session id
     * @param ttl time to live in seconds
     * @param data the session data to store
     * @param callback return result
     */
    setSession(id: string, ttl: number, data: ioBroker.Session, callback?: ioBroker.ErrorCallback): MaybePromise;

    // unknown implementation guards
    /**
     * Store a session in the states DB
     *
     * @param id the session id
     * @param ttl time to live in seconds
     * @param data the session data to store
     * @param callback return result
     */
    setSession(id: unknown, ttl: unknown, data: unknown, callback: unknown): MaybePromise {
        Validator.assertString(id, 'id');
        Validator.assertOptionalCallback(callback, 'callback');
        Validator.assertNumber(ttl, 'ttl');
        Validator.assertObject(data, 'data');

        return this._setSession({ id, ttl, data, callback });
    }

    // actual implementation
    private _setSession(options: InternalSetSessionOptions): MaybePromise {
        if (!this.#states) {
            // if states is no longer existing, we do not need to unsubscribe
            this._logger.info(`${this.namespaceLog} setSession not processed because States database not connected`);
            return tools.maybeCallbackWithError(options.callback, tools.ERRORS.ERROR_DB_CLOSED);
        }
        return options.callback
            ? this.#states.setSession(options.id, options.ttl, options.data, options.callback)
            : this.#states.setSession(options.id, options.ttl, options.data);
    }

    // real types overload
    /**
     * Destroy a session in the states DB
     *
     * @param id the session id
     * @param callback return result
     */
    destroySession(id: string, callback?: ioBroker.ErrorCallback): MaybePromise;
    /**
     * Destroy a session in the states DB
     *
     * @param id the session id
     * @param callback return result
     */
    destroySession(id: unknown, callback: unknown): MaybePromise {
        Validator.assertString(id, 'id');
        Validator.assertOptionalCallback(callback, 'callback');

        return this._destroySession({ id, callback });
    }

    private _destroySession(options: InternalDestroySessionOptions): void | Promise<void> {
        if (!this.#states) {
            // if states is no longer existing, we do not need to unsubscribe
            this._logger.info(
                `${this.namespaceLog} destroySession not processed because States database not connected`,
            );
            return tools.maybeCallbackWithError(options.callback, tools.ERRORS.ERROR_DB_CLOSED);
        }

        return options.callback
            ? this.#states.destroySession(options.id, options.callback)
            : this.#states.destroySession(options.id);
    }

    private async _getObjectsByArray(
        keys: string[],
        options?: { user?: ioBroker.ObjectIDs.User } | null,
    ): Promise<(ioBroker.AnyObject | null)[]> {
        try {
            return await this.#objects!.getObjects(keys, options);
        } catch (e) {
            this._logger.error(`Could not get objects by array: ${e.message}`);
            return [];
        }
    }

    // external signature
    /**
     * Stops the execution of adapter, but does not disable it.
     *
     * @param exitCode optional exit code
     */
    terminate(exitCode?: number): never;
    /**
     * Stops the execution of adapter, but does not disable it.
     *
     * @param reason optional reason for termination
     * @param exitCode optional exit code
     */
    terminate(reason?: string, exitCode?: number): never;

    /**
     * stops the execution of adapter, but not disables it.
     *
     * Sometimes, the adapter must be stopped if some libraries are missing.
     *
     * @param reason optional termination description
     * @param exitCode optional exit code
     */
    terminate(reason: unknown, exitCode?: unknown): void {
        // This function must be defined very first, because in the next lines will be yet used.
        if (this.terminated) {
            return;
        }
        this.terminated = true;

        let shutdownStarted = false;
        const shutdownLogic: () => void = () => {
            if (shutdownStarted) {
                return;
            }
            shutdownStarted = true;

            if (this._reportInterval) {
                clearInterval(this._reportInterval);
                this._reportInterval = null;
            }
            if (this._restartScheduleJob) {
                this._restartScheduleJob.cancel();
                this._restartScheduleJob = null;
            }

            let _reason = 'Without reason';
            let _exitCode: number;

            if (typeof reason === 'number') {
                // Only the exit code was passed
                exitCode = reason;
                _reason = 'Without reason';
            } else if (reason && typeof reason === 'string') {
                _reason = reason;
            }

            if (typeof exitCode !== 'number') {
                _exitCode = !this._config.isInstall ? EXIT_CODES.ADAPTER_REQUESTED_TERMINATION : EXIT_CODES.NO_ERROR;
            } else {
                _exitCode = exitCode;
            }

            const isNotCritical =
                _exitCode === EXIT_CODES.ADAPTER_REQUESTED_TERMINATION ||
                _exitCode === EXIT_CODES.START_IMMEDIATELY_AFTER_STOP ||
                _exitCode === EXIT_CODES.NO_ERROR;
            const text = `${this.namespaceLog} Terminated (${Validator.getErrorText(_exitCode)}): ${_reason}`;
            if (isNotCritical) {
                this._logger.info(text);
            } else {
                this._logger.warn(text);
            }
            setTimeout(async () => {
                // give last states some time to get handled
                if (this.#states) {
                    try {
                        await this.#states.destroy();
                    } catch {
                        // ignore
                    }
                }
                if (this.#objects) {
                    try {
                        await this.#objects.destroy();
                    } catch {
                        //ignore
                    }
                }
                if (this.startedInCompactMode) {
                    this.emit('exit', _exitCode, reason);
                    this.#states = null;
                    this.#objects = null;
                } else {
                    process.exit(_exitCode);
                }
            }, 500);
        };

        if (this.pluginHandler) {
            this.pluginHandler
                .destroyAll()
                .then(() => shutdownLogic())
                .catch(() => shutdownLogic());
        } else {
            shutdownLogic();
        }
    }

    // external signature
    /**
     * Helper function to find next free port
     *
     * @param port port to start searching from
     * @param host host to bind to
     * @param callback return result
     */
    getPort(port: number, host?: string, callback?: (port: number) => void): void;
    /**
     * Helper function to find next free port
     *
     * @param port port to start searching from
     * @param callback return result
     */
    getPort(port: number, callback?: (port: number) => void): void;

    /**
     * Helper function to find next free port
     *
     * Looks for first free TCP port starting with given one:
     * ```js
     *     adapter.getPort(8081, function (port) {
     *         adapter.log.debug('Following port is free: ' + port);
     *     });
     * ```
     *
     * @param port port number to start the search for free port
     * @param host optional hostname for the port search
     * @param callback return result
     *        ```js
     *        function (port) {}
     *        ```
     */
    getPort(port: unknown, host: unknown, callback?: unknown): void {
        if (!port) {
            throw new Error('adapterGetPort: no port');
        }

        if (typeof host === 'function') {
            callback = host;
            host = null;
        }

        if (typeof port === 'string') {
            port = parseInt(port, 10);
        }

        let _host: string | undefined;
        if (!host) {
            _host = undefined;
        } else {
            Validator.assertString(host, 'host');
            _host = host;
        }

        Validator.assertNumber(port, 'port');
        Validator.assertOptionalCallback(callback, 'callback');

        return this._getPort({ port, host: _host, callback });
    }

    private _getPort(options: InternalGetPortOptions): void {
        this.getPortRunning = options;
        const server = net.createServer();
        try {
            server.listen({ port: options.port, host: options.host }, () => {
                server.once('close', () => {
                    return tools.maybeCallback(options.callback, options.port);
                });
                server.close();
            });
            server.on('error', () => {
                setTimeout(() => this.getPort(options.port + 1, options.host, options.callback), 100);
            });
        } catch {
            setImmediate(() => this.getPort(options.port + 1, options.host, options.callback));
        }
    }

    /**
     * Method to check for available Features for adapter development
     *
     * @param featureName the name of the feature to check
     * @returns true/false if the feature is in the list of supported features
     */
    supportsFeature(featureName: ioBroker.SupportedFeature): boolean;

    /**
     * Method to check for available Features for adapter development
     *
     * Use it like ...
     * ```js
     * if (adapter.supportsFeature && adapter.supportsFeature('ALIAS')) {
     * ...
     * }
     * ```
     *
     * @param featureName the name of the feature to check
     * @returns true/false if the feature is in the list of supported features
     */
    supportsFeature(featureName: unknown): boolean {
        if (typeof featureName === 'string') {
            return this.SUPPORTED_FEATURES.includes(featureName as ioBroker.SupportedFeature);
        }
        return false;
    }

    // external signature
    /**
     * Validates user and password
     *
     * @param user user name as text
     * @param pw password as text
     * @param options optional user context
     * @param callback return result
     */
    checkPassword(
        user: string,
        pw: string,
        options: { user?: ioBroker.ObjectIDs.User } | null | undefined,
        callback: CheckPasswordCallback,
    ): Promise<void>;
    /**
     * Validates user and password
     *
     * @param user user name as text
     * @param pw password as text
     * @param callback return result
     */
    checkPassword(user: string, pw: string, callback: CheckPasswordCallback): Promise<void>;

    /**
     * validates user and password
     *
     * @param user user name as text
     * @param pw password as text
     * @param [options] optional user context
     * @param callback return result
     *        ```js
     *            function (result) {
     *              if (result) adapter.log.debug('User is valid');
     *            }
     *        ```
     */
    checkPassword(user: unknown, pw: unknown, options: unknown, callback?: unknown): Promise<void> {
        if (typeof options === 'function') {
            callback = options;
            options = {};
        }

        if (!callback) {
            throw new Error('checkPassword: no callback');
        }

        Validator.assertCallback(callback, 'callback');
        Validator.assertString(user, 'user');
        Validator.assertString(pw, 'pw');

        if (options !== undefined && options !== null) {
            Validator.assertObject(options, 'options');
        }

        return this._checkPassword({ user, pw, options, callback });
    }

    private async _checkPassword(options: InternalCheckPasswordOptions): Promise<void> {
        let { user } = options;
        const { callback, pw } = options;

        if (user && !user.startsWith('system.user.')) {
            // it's not yet a `system.user.xy` id, thus we assume it's a username
            if (!this.usernames[user]) {
                // we did not find the id of the username in our cache -> update cache
                try {
                    await this._updateUsernameCache();
                } catch (e) {
                    this._logger.error(`${this.namespaceLog} ${e.message}`);
                }
                if (!this.usernames[user]) {
                    // user still not there, it's no valid user -> fallback to legacy check
                    user = `system.user.${user
                        .toString()
                        .replace(this.FORBIDDEN_CHARS, '_')
                        .replace(/\s/g, '_')
                        .replace(/\./g, '_')
                        .toLowerCase()}`;
                } else {
                    user = this.usernames[user].id;
                }
            } else {
                user = this.usernames[user].id;
            }
        }

        this.getForeignObject(user, options.options, (err, obj) => {
            if (err || !obj?.common || (!obj.common.enabled && user !== SYSTEM_ADMIN_USER)) {
                return tools.maybeCallback(callback, false, user);
            }
            const check = (hash: string): void =>
                password(pw).check(hash, (err, res) => tools.maybeCallback(callback, !!res, user));

            if (!options.options?.user) {
                return check(obj.common.password);
            }
            // the user may read the object, but only administrators get the hash with it
            this.getForeignObject(user, (err, obj) =>
                err || !obj?.common ? tools.maybeCallback(callback, false, user) : check(obj.common.password),
            );
        });
    }

    /**
     * This method updates the cached values in `this.usernames`
     */
    private async _updateUsernameCache(): Promise<void> {
        try {
            // get all users
            const obj = await this.getObjectListAsync({ startkey: 'system.user.', endkey: 'system.user.\u9999' });
            // make sure the cache is cleared
            this.usernames = {};
            for (const row of obj.rows) {
                const username = row.value.common?.name;

                if (typeof username !== 'string' && !tools.isObject(username)) {
                    this._logger.warn(`${this.namespaceLog} Invalid username for id "${row.id}"`);
                    continue;
                }

                if (typeof username === 'string') {
                    this.usernames[username] = { id: row.id.replace(FORBIDDEN_CHARS, '_') };
                    continue;
                }

                // If the name is translated, extract the string in the current language or fallback to english
                const name = this.language ? username[this.language] || username.en : username.en;
                this.usernames[name] = { id: row.id.replace(FORBIDDEN_CHARS, '_') };
                // if the user is the admin, we also store it under the name 'admin'
                if (row.id === SYSTEM_ADMIN_USER && name !== 'admin') {
                    this.usernames.admin = { id: row.id.replace(FORBIDDEN_CHARS, '_') };
                }
            }
        } catch (e) {
            throw new Error(`Could not update user cache: ${e.message}`);
        }
    }

    // external signature
    /**
     * Return ID of given username
     *
     * @param username name of the user
     */
    getUserID(username: string): Promise<string | undefined>;
    /**
     * Return ID of given username
     *
     * @param username - name of the user
     */
    getUserID(username: unknown): Promise<string | undefined> {
        Validator.assertString(username, 'username');

        return this._getUserID({ username });
    }

    private async _getUserID(options: InternalGetUserIDOptions): Promise<string | undefined> {
        if (!this.usernames[options.username]) {
            try {
                // did not find username, we should have a look in the cache
                await this._updateUsernameCache();

                if (!this.usernames[options.username]) {
                    return;
                }
            } catch (e) {
                this._logger.error(`${this.namespaceLog} ${e.message}`);
                return;
            }
        }

        return this.usernames[options.username].id;
    }

    // external signature
    /**
     * Sets the user's password
     *
     * @param user user name as text
     * @param pw password as text
     * @param options optional user context
     * @param callback return result
     */
    setPassword(
        user: string,
        pw: string,
        options: { user?: ioBroker.ObjectIDs.User } | null | undefined,
        callback?: ioBroker.ErrorCallback,
    ): Promise<void>;

    /**
     * Sets the user's password
     *
     * @param user user name as text
     * @param pw password as text
     * @param callback return result
     */
    setPassword(user: string, pw: string, callback?: ioBroker.ErrorCallback): Promise<void>;

    /**
     * sets the user's password
     *
     * @param user user name as text
     * @param pw password as text
     * @param [options] optional user context
     * @param [callback] return result
     *        ```js
     *            function (err) {
     *              if (err) adapter.log.error('Cannot set password: ' + err);
     *            }
     *        ```
     */
    setPassword(user: unknown, pw: unknown, options: unknown, callback?: unknown): Promise<void> {
        if (typeof options === 'function') {
            callback = options;
            options = null;
        }

        Validator.assertString(user, 'user');
        Validator.assertString(pw, 'pw');
        Validator.assertOptionalCallback(callback, 'callback');
        if (options !== undefined && options !== null) {
            Validator.assertObject(options, 'options');
        }

        return this._setPassword({ user, pw, options, callback });
    }

    private async _setPassword(options: InternalSetPasswordOptions): Promise<void> {
        if (options.user && !options.user.startsWith('system.user.')) {
            // it's not yet a `system.user.xy` id, thus we assume it's a username
            if (!this.usernames[options.user]) {
                // we did not find the id of the username in our cache -> update cache
                try {
                    await this._updateUsernameCache();
                } catch (e) {
                    this._logger.error(`${this.namespaceLog} ${e}`);
                }
                if (!this.usernames[options.user]) {
                    // user still not there, fallback to legacy check
                    options.user = `system.user.${options.user
                        .toString()
                        .replace(this.FORBIDDEN_CHARS, '_')
                        .replace(/\s/g, '_')
                        .replace(/\./g, '_')
                        .toLowerCase()}`;
                } else {
                    options.user = this.usernames[options.user].id;
                }
            } else {
                options.user = this.usernames[options.user].id;
            }
        }

        let obj: ioBroker.Object | null | undefined;
        try {
            obj = await this.getForeignObjectAsync(options.user, options.options);
        } catch {
            // the same answer as for a missing user
        }
        if (!obj) {
            return tools.maybeCallbackWithError(options.callback, 'User does not exist');
        }

        try {
            // BF: (2020.05.22) are the empty passwords allowed??
            const hash = options.pw ? await promisify(password(options.pw).hash)(null, null) : '';
            await this.extendForeignObjectAsync(options.user, { common: { password: hash } }, options.options || {});
        } catch (e) {
            return tools.maybeCallbackWithError(options.callback, e);
        }
        return tools.maybeCallbackWithError(options.callback, null);
    }

    // external signature
    /**
     * Returns if user exists and is in the group
     *
     * @param user user name as text
     * @param group group name
     * @param options optional user context
     * @param callback return result
     */
    checkGroup(
        user: string,
        group: string,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
        callback?: CheckGroupCallback,
    ): Promise<void>;
    /**
     * Returns if user exists and is in the group
     *
     * @param user user name as text
     * @param group group name
     * @param callback return result
     */
    checkGroup(user: string, group: string, callback?: CheckGroupCallback): Promise<void>;

    /**
     * returns if user exists and is in the group
     *
     * This function used mostly internally and the adapter developer do not require it.
     *
     * @param user user name as text
     * @param group group name
     * @param [options] optional user context
     * @param callback return result
     *        ```js
     *            function (result) {
     *              if (result) adapter.log.debug('User exists and in the group');
     *            }
     *        ```
     */
    checkGroup(user: unknown, group: unknown, options: unknown, callback?: unknown): Promise<void> {
        user = user || '';

        if (typeof options === 'function') {
            callback = options;
            options = null;
        }

        Validator.assertString(user, 'user');
        Validator.assertString(group, 'group');
        if (options !== undefined && options !== null) {
            Validator.assertObject(options, 'options');
        }
        Validator.assertOptionalCallback(callback, 'callback');

        return this._checkGroup({ user, group, options, callback });
    }

    private async _checkGroup(options: InternalCheckGroupOptions): Promise<void> {
        if (options.user && !options.user.startsWith('system.user.')) {
            // it's not yet a `system.user.xy` id, thus we assume it's a username
            if (!this.usernames[options.user]) {
                // we did not find the id of the username in our cache -> update cache
                try {
                    await this._updateUsernameCache();
                } catch (e) {
                    this._logger.error(`${this.namespaceLog} ${e}`);
                }

                if (!this.usernames[options.user]) {
                    // user still not there, it's no valid user -> fallback
                    options.user = `system.user.${options.user
                        .toString()
                        .replace(this.FORBIDDEN_CHARS, '_')
                        .replace(/\s/g, '_')
                        .replace(/\./g, '_')
                        .toLowerCase()}`;
                } else {
                    options.user = this.usernames[options.user].id;
                }
            } else {
                options.user = this.usernames[options.user].id;
            }
        }

        if (options.group && !options.group.startsWith('system.group.')) {
            options.group = `system.group.${options.group}`;
        }
        this.getForeignObject(options.user, options.options, (err, obj) => {
            if (err || !obj) {
                return tools.maybeCallback(options.callback, false);
            }
            return this.getForeignObject(options.group, options.options, (err, obj) => {
                if (err || !obj) {
                    return tools.maybeCallback(options.callback, false);
                }
                if (obj.common.members.includes(options.user)) {
                    return tools.maybeCallback(options.callback, true);
                }
                return tools.maybeCallback(options.callback, false);
            });
        });
    }

    // external signature
    /**
     * Calculate the effective permissions of a user for the given commands
     *
     * @param user user name as text
     * @param commandsPermissions the permission requirements of the commands
     * @param options optional user context
     * @param callback return result
     */
    calculatePermissions(
        user: string,
        commandsPermissions: CommandsPermissions,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
        callback?: CalculatePermissionsCallback,
    ): Promise<void | ioBroker.PermissionSet>;
    /**
     * Calculate the effective permissions of a user for the given commands
     *
     * @param user user name as text
     * @param commandsPermissions the permission requirements of the commands
     * @param callback return result
     */
    calculatePermissions(
        user: string,
        commandsPermissions: CommandsPermissions,
        callback?: CalculatePermissionsCallback,
    ): Promise<void | ioBroker.PermissionSet>;

    /**
     * get the user permissions
     *
     * This function used mostly internally and the adapter developer do not require it.
     * The function reads permissions of user's groups (it can be more than one) and merge permissions together
     *
     * @param  user user name as text
     * @param  commandsPermissions object that describes the access rights like
     *     ```js
     *         // static information
     *         var commandsPermissions = {
     *            getObject:          {type: 'object',    operation: 'read'},
     *            getObjects:         {type: 'object',    operation: 'list'},
     *            getObjectView:      {type: 'object',    operation: 'list'},
     *            setObject:          {type: 'object',    operation: 'write'},
     *            subscribeObjects:   {type: 'object',    operation: 'read'},
     *            unsubscribeObjects: {type: 'object',    operation: 'read'},
     *            subscribeFiles:     {type: 'object',    operation: 'read'},
     *            unsubscribeFiles:   {type: 'object',    operation: 'read'},
     *
     *            getStates:          {type: 'state',     operation: 'list'},
     *            getState:           {type: 'state',     operation: 'read'},
     *            setState:           {type: 'state',     operation: 'write'},
     *            getStateHistory:    {type: 'state',     operation: 'read'},
     *            subscribe:          {type: 'state',     operation: 'read'},
     *            unsubscribe:        {type: 'state',     operation: 'read'},
     *            getVersion:         {type: '',          operation: ''},
     *
     *            httpGet:            {type: 'other',     operation: 'http'},
     *            sendTo:             {type: 'other',     operation: 'sendto'},
     *            sendToHost:         {type: 'other',     operation: 'sendto'},
     *
     *            readFile:           {type: 'file',      operation: 'read'},
     *            readFile64:         {type: 'file',      operation: 'read'},
     *            writeFile:          {type: 'file',      operation: 'write'},
     *            writeFile64:        {type: 'file',      operation: 'write'},
     *            unlink:             {type: 'file',      operation: 'delete'},
     *            rename:             {type: 'file',      operation: 'write'},
     *            mkdir:              {type: 'file',      operation: 'write'},
     *            readDir:            {type: 'file',      operation: 'list'},
     *            chmodFile:          {type: 'file',      operation: 'write'},
     *            chownFile:          {type: 'file',      operation: 'write'},
     *
     *            authEnabled:        {type: '',          operation: ''},
     *            disconnect:         {type: '',          operation: ''},
     *            listPermissions:    {type: '',          operation: ''},
     *            getUserPermissions: {type: 'object',    operation: 'read'}
     *         };
     *        ```
     * @param [options] optional user context
     * @param [callback] return result
     *        ```js
     *            function (acl) {
     *              // Access control object for admin looks like:
     *              // {
     *              //    file: {
     *              //         read:       true,
     *              //         write:      true,
     *              //         'delete':   true,
     *              //         create:     true,
     *              //         list:       true
     *              //     },
     *              //     object: {
     *              //         read:       true,
     *              //         write:      true,
     *              //         'delete':   true,
     *              //         list:       true
     *              //     },
     *              //     state: {
     *              //         read:       true,
     *              //         write:      true,
     *              //         'delete':   true,
     *              //         create:     true,
     *              //         list:       true
     *              //     },
     *              //     user: 'admin',
     *              //     users:  {
     *              //         read:       true,
     *              //         write:      true,
     *              //         create:     true,
     *              //         'delete':   true,
     *              //         list:       true
     *              //     },
     *              //     other: {
     *              //         execute:    true,
     *              //         http:       true,
     *              //         sendto:     true
     *              //     },
     *              //     groups: ['administrator'] // can be more than one
     *              // }
     *            }
     *        ```
     */
    calculatePermissions(
        user: unknown,
        commandsPermissions: unknown,
        options: unknown,
        callback?: unknown,
    ): Promise<void | ioBroker.PermissionSet> {
        user ||= '';

        if (typeof options === 'function') {
            callback = options;
            options = null;
        }

        Validator.assertString(user, 'user');
        if (!Array.isArray(commandsPermissions)) {
            Validator.assertObject(commandsPermissions, 'commandsPermissions');
        }
        if (options !== undefined && options !== null) {
            Validator.assertObject(options, 'options');
        }
        Validator.assertOptionalCallback(callback, 'callback');

        return this._calculatePermissions({
            user: user as ioBroker.ObjectIDs.User,
            commandsPermissions,
            options,
            callback,
        });
    }

    private async _calculatePermissions(
        options: InternalCalculatePermissionsOptions,
    ): Promise<void | ioBroker.PermissionSet> {
        const { user } = options;
        let userId: ioBroker.ObjectIDs.User;

        if (user && !user.startsWith('system.user.')) {
            // it's not yet a `system.user.xy` id, thus we assume it's a username
            if (!this.usernames[options.user]) {
                // we did not find the id of the username in our cache -> update cache
                try {
                    await this._updateUsernameCache();
                } catch (e) {
                    this._logger.error(`${this.namespaceLog} ${e.message}`);
                }
                // user still not there, fallback
                if (!this.usernames[user]) {
                    userId = `system.user.${user
                        .toString()
                        .replace(this.FORBIDDEN_CHARS, '_')
                        .replace(/\s/g, '_')
                        .replace(/\./g, '_')
                        .toLowerCase()}`;
                } else {
                    userId = this.usernames[user].id as ioBroker.ObjectIDs.User;
                }
            } else {
                userId = this.usernames[user].id as ioBroker.ObjectIDs.User;
            }
        } else {
            userId = user;
        }

        // read all groups
        let acl: Partial<ioBroker.PermissionSet> = { user: userId };
        if (userId === SYSTEM_ADMIN_USER) {
            acl.groups = [SYSTEM_ADMIN_GROUP];
            for (const commandPermission of Object.values(options.commandsPermissions)) {
                if (!commandPermission.type) {
                    continue;
                }
                // @ts-expect-error we fix this later
                acl[commandPermission.type] = acl[commandPermission.type] || {};
                // @ts-expect-error we fix this later
                acl[commandPermission.type][commandPermission.operation] = true;
            }

            return tools.maybeCallback(options.callback, acl as ioBroker.PermissionSet);
        }
        this.getForeignObjects('*', 'group', null, options, (err, groups) => {
            acl.groups = [];
            // aggregate all groups permissions, where this user is
            if (groups) {
                for (const g of Object.keys(groups)) {
                    if (groups[g]?.common?.members && groups[g].common.members.includes(userId)) {
                        acl.groups.push(groups[g]._id);
                        if (groups[g]._id === SYSTEM_ADMIN_GROUP) {
                            acl = {
                                file: {
                                    read: true,
                                    write: true,
                                    delete: true,
                                    create: true,
                                    list: true,
                                },
                                // @ts-expect-error create is missing
                                object: {
                                    read: true,
                                    write: true,
                                    delete: true,
                                    list: true,
                                },
                                state: {
                                    read: true,
                                    write: true,
                                    delete: true,
                                    create: true,
                                    list: true,
                                },
                                user: userId,
                                users: {
                                    read: true,
                                    write: true,
                                    create: true,
                                    delete: true,
                                    list: true,
                                },
                                other: {
                                    execute: true,
                                    http: true,
                                    sendto: true,
                                },
                                groups: acl.groups,
                            };
                            break;
                        }

                        const gAcl = groups[g].common.acl;
                        try {
                            for (const type of Object.keys(gAcl)) {
                                // fix bug. Some version have user instead of users.
                                if (type === 'user') {
                                    acl.users ||= {} as ioBroker.PermissionSet['users'];
                                } else {
                                    // @ts-expect-error fix later
                                    acl[type] ||= {};
                                }
                                // @ts-expect-error fix it
                                for (const op of Object.keys(gAcl[type])) {
                                    // fix error
                                    if (type === 'user') {
                                        // @ts-expect-error fix later
                                        acl.users[op] ||= gAcl.user[op];
                                    } else {
                                        // @ts-expect-error fix later
                                        acl[type][op] ||= gAcl[type][op];
                                    }
                                }
                            }
                        } catch (e) {
                            this._logger.error(`${this.namespaceLog} Cannot set acl: ${e.message}`);
                            this._logger.error(`${this.namespaceLog} Cannot set acl: ${JSON.stringify(gAcl)}`);
                            this._logger.error(`${this.namespaceLog} Cannot set acl: ${JSON.stringify(acl)}`);
                        }
                    }
                }
            }

            return tools.maybeCallback(options.callback, acl as ioBroker.PermissionSet);
        });
    }

    /**
     * Stop an instance gracefully
     *
     * @param options information about the stoppage
     */
    private async _stop(options: InternalStopParameters = {}): Promise<void> {
        // e.g. the SIGTERM of the controller after a move: the unload would drive the devices of the copy on the new host
        if (this._fenced) {
            return;
        }
        const { isPause, isScheduled, reason } = options;
        let { exitCode, updateAliveState } = options;

        exitCode = exitCode || (isScheduled ? EXIT_CODES.START_IMMEDIATELY_AFTER_STOP : 0);
        if (updateAliveState === undefined) {
            updateAliveState = true;
        }
        if (this.#redundancy.isSlave) {
            // it belongs to the instance on the master
            updateAliveState = false;
        }

        if (!this._stopInProgress || this._config.isInstall) {
            // when interval is deleted we already had a stop call before
            this._stopInProgress = true;
            this.#redundancy.close();
            this._reportInterval && clearInterval(this._reportInterval);
            this._reportInterval = null;
            const id = `system.adapter.${this.namespace}`;

            const finishUnload = async (): Promise<void> => {
                if (this._timers.size) {
                    this._timers.forEach(timer => clearTimeout(timer));
                    this._timers.clear();
                }

                if (this._intervals.size) {
                    this._intervals.forEach(interval => clearInterval(interval));
                    this._intervals.clear();
                }

                if (this._delays.size) {
                    this._delays.forEach(timer => clearTimeout(timer));
                    this._delays.clear();
                }

                this.#async.clearPending();

                await this.stopWatchingCertificates();

                if (this.#states && updateAliveState) {
                    this.outputCount++;
                    try {
                        await this.#states.setState(`${id}.alive`, { val: false, ack: true, from: id });
                    } catch (e) {
                        this._logger.error(`${this.namespaceLog} Cannot set alive state to false: ${e.message}`);
                    }
                }
                if (!isPause) {
                    this._logger.info(`${this.namespaceLog} terminating`);
                }
                this.terminate(reason, exitCode);
            };

            // if we were never ready, we don't trigger the unload procedure
            if (this.adapterReady) {
                if (typeof this._options.unload === 'function') {
                    if (this._options.unload.length >= 1) {
                        // The method takes (at least) a callback
                        try {
                            const unloadResult = this._options.unload(finishUnload);
                            if (unloadResult instanceof Promise) {
                                unloadResult.catch(e =>
                                    this._logger.error(`${this.namespaceLog} Error in unload: ${e.message}`),
                                );
                            }
                        } catch {
                            // Can only throw in unload logic, in this case the finishUnload() was not called
                            finishUnload().catch(e =>
                                this._logger.error(`${this.namespaceLog} Error in finishUnload: ${e.message}`),
                            );
                        }
                    } else {
                        // The method takes no arguments, so it must return a Promise
                        // @ts-expect-error already fixed in the latest types
                        const unloadPromise = this._options.unload();
                        if (unloadPromise instanceof Promise) {
                            // Call finishUnload in the case of success and failure
                            try {
                                await unloadPromise;
                            } finally {
                                finishUnload().catch(e =>
                                    this._logger.error(`${this.namespaceLog} Error in finishUnload: ${e.message}`),
                                );
                            }
                        } else {
                            // No callback accepted and no Promise returned - force unload
                            this._logger.error(
                                `${this.namespaceLog} Error in ${id}: The unload method must return a Promise if it does not accept a callback!`,
                            );
                        }
                    }
                } else {
                    this.emit('unload', finishUnload);
                }
            }

            // Even if the developer forgets to call the unload callback, we need to stop the process.
            // Therefore, wait a short while and then force the unload procedure
            setTimeout(() => {
                if (!this.#states) {
                    updateAliveState = false;
                }

                const terminate = (): void => {
                    if (!isPause) {
                        this._logger.info(`${this.namespaceLog} terminating`);
                    }
                    this.terminate(exitCode);
                };

                finishUnload().then(terminate, terminate);
            }, this.common?.stopTimeout || 500);
        }
    }

    /**
     * Installs a restart-on-change watcher for each file-backed certificate path, deduped by path.
     * A change schedules a graceful restart so the adapter reloads the new certificate.
     *
     * @param paths file-backed certificate paths returned by the certificate manager
     */
    #watchCertFiles(paths: string[]): void {
        for (const certFile of paths) {
            if (this.#certWatchers.has(certFile)) {
                continue;
            }
            try {
                const watcher = fs.watch(certFile, (_eventType, filename) => {
                    this.#scheduleCertificateRestart(`New certificate "${filename}" detected`);
                });
                this.#certWatchers.set(certFile, watcher);
            } catch (e: any) {
                this._logger.error(`${this.namespaceLog} Cannot watch certificate file ${certFile}: ${e.message}`);
            }
        }
    }

    /**
     * Schedules a graceful restart, so the adapter reloads its certificates. Called by both the
     * file watchers and the `system.certificates` subscription; the first caller wins, so a change
     * seen through both channels restarts the adapter only once.
     *
     * @param reason human-readable cause, logged as a warning
     */
    #scheduleCertificateRestart(reason: string): void {
        if (this.#certRestartScheduled) {
            return;
        }
        this.#certRestartScheduled = true;
        this._logger.warn(`${this.namespaceLog} ${reason}. Restart adapter`);
        setTimeout(() => this._stop({ isPause: false, isScheduled: true }), 2_000);
    }

    /**
     * Subscribes to the `system.certificates` object, so inline (text) certificates are watched the
     * same way file-backed ones are watched on disk. Subscribing on the system level channel keeps
     * these events out of the adapter's own `objectChange` handler.
     *
     * Called after certificates have been requested, so only adapters actually using certificates
     * pay for the subscription.
     */
    async #subscribeCertObject(): Promise<void> {
        if (this.#certObjectSubscribed || !this.#objects) {
            return;
        }
        // set before awaiting, so concurrent getCertificates calls subscribe only once
        this.#certObjectSubscribed = true;
        try {
            await this.#objects.subscribeAsync(CERTIFICATES_OBJECT_ID);
            // stopWatchingCertificates() may have run while we were awaiting; it cleared the flag but could
            // not unsubscribe a subscription that did not exist yet, so undo it now to avoid a leak.
            if (!this.#certObjectSubscribed && this.#objects) {
                await this.#objects.unsubscribeAsync(CERTIFICATES_OBJECT_ID);
            }
        } catch (e: any) {
            this.#certObjectSubscribed = false;
            this._logger.error(
                `${this.namespaceLog} Cannot watch certificate object ${CERTIFICATES_OBJECT_ID}: ${e.message}`,
            );
        }
    }

    /**
     * Tears down the certificate watching installed by {@link getCertificatesAsync}: closes the file
     * watchers, unsubscribes from `system.certificates`, and forgets the certificates handed out by the
     * last call, so a later change no longer schedules a restart. Called on adapter stop.
     */
    private async stopWatchingCertificates(): Promise<void> {
        for (const watcher of this.#certWatchers.values()) {
            watcher.close();
        }
        this.#certWatchers.clear();
        this.#certRestartScheduled = false;
        this.#async.stopWatchingCertificates();

        if (this.#certObjectSubscribed && this.#objects) {
            this.#certObjectSubscribed = false;
            try {
                await this.#objects.unsubscribeAsync(CERTIFICATES_OBJECT_ID);
            } catch {
                // ignore, e.g. when the objects DB is already gone
            }
        }
    }

    /**
     * Loads SSL certificates by name and installs restart-on-change watchers: file watchers for
     * file-backed certificate values, and a subscription to `system.certificates` covering inline
     * ones and repointed paths.
     *
     * @param publicName public certificate name (defaults to `config.certPublic`)
     * @param privateName private key name (defaults to `config.certPrivate`)
     * @param chainedName chained certificate name (defaults to `config.certChained`)
     */
    async getCertificatesAsync(
        publicName?: unknown,
        privateName?: unknown,
        chainedName?: unknown,
    ): Promise<GetCertificatesPromiseReturnType> {
        const { certs, useLetsEncrypt, certFilePaths } = await this.#async.getCertificates(
            publicName,
            privateName,
            chainedName,
        );
        this.#watchCertFiles(certFilePaths);
        await this.#subscribeCertObject();
        return [certs, useLetsEncrypt];
    }

    // public signature
    /**
     * Get the certificates of the system.
     *
     * @param publicName name of the public certificate
     * @param privateName name of the private key
     * @param chainedName name of the chained certificate
     * @param callback return result
     */
    getCertificates(
        publicName?: string,
        privateName?: string,
        chainedName?: string,
        callback?: GetCertificatesCallback,
    ): void;

    /**
     * returns SSL certificates by name
     *
     * This function returns SSL certificates (private key, public cert and chained certificate).
     * Names are defined in the system's configuration in admin, e.g. "defaultPrivate", "defaultPublic".
     * The result can be directly used for creation of https server.
     *
     * @param [publicName] public certificate name
     * @param [privateName] private certificate name
     * @param [chainedName] optional chained certificate name
     * @param callback return result
     *        ```js
     *            function (err, certs, letsEncrypt) {
     *              adapter.log.debug('private key: ' + certs.key);
     *              adapter.log.debug('public cert: ' + certs.cert);
     *              adapter.log.debug('chained cert: ' + certs.ca);
     *            }
     *        ```
     */
    getCertificates(
        publicName: unknown,
        privateName: unknown,
        chainedName: unknown,
        callback: unknown,
    ): Promise<GetCertificatesPromiseReturnType | void> {
        if (typeof publicName === 'function') {
            callback = publicName;
            publicName = undefined;
        }
        if (typeof privateName === 'function') {
            callback = privateName;
            privateName = undefined;
        }
        if (typeof chainedName === 'function') {
            callback = chainedName;
            chainedName = undefined;
        }

        Validator.assertOptionalCallback(callback, 'callback');
        const cb = callback as GetCertificatesCallback | undefined;

        if (typeof cb === 'function') {
            return this.getCertificatesAsync(publicName, privateName, chainedName).then(
                ([certs, useLetsEncrypt]) => {
                    cb(null, certs, useLetsEncrypt);
                },
                (err: Error) => {
                    cb(err);
                },
            );
        }

        return this.getCertificatesAsync(publicName, privateName, chainedName);
    }

    /**
     * Restarts an instance of the adapter.
     *
     */
    restart(): void {
        if (this.stop) {
            this._logger.warn(`${this.namespaceLog} Restart initiated`);
            this.stop().catch(e => this._logger.error(`${this.namespaceLog} Cannot stop adapter: ${e.message}`));
        } else {
            this._logger.warn(`${this.namespaceLog} Cannot initiate restart, because this.stop is not defined`);
        }
    }

    /**
     * Updates the adapter config with new values, merged with the existing config.
     *
     * @param newConfig the new configuration values to merge into the existing config
     */
    updateConfig(newConfig: Record<string, any>): ioBroker.SetObjectPromise;
    /**
     * Updates the adapter config with new values. Only a subset of the configuration has to be provided,
     * since merging with the existing config is done automatically, e.g., like this:
     *
     * `adapter.updateConfig({prop1: "newValue1"})`
     *
     * After updating the configuration, the adapter is automatically restarted.
     *
     * @param newConfig The new config values to be stored
     */
    updateConfig(newConfig: unknown): ioBroker.SetObjectPromise {
        Validator.assertObject(newConfig, 'newConfig');

        return this._updateConfig({ newConfig });
    }

    private async _updateConfig(options: InternalUpdateConfigOptions): ioBroker.SetObjectPromise {
        const { newConfig } = options;

        // update the adapter config object
        const configObjId = `system.adapter.${this.namespace}`;
        let obj: ioBroker.InstanceObject | undefined | null;
        try {
            obj = (await this.getForeignObjectAsync(configObjId)) as ioBroker.InstanceObject | undefined | null;
        } catch (e) {
            this._logger.error(`${this.namespaceLog} Updating the adapter config failed: ${e.message}`);
        }

        if (!obj) {
            throw new Error(tools.ERRORS.ERROR_DB_CLOSED);
        }

        const oldConfig = obj.native;
        let mergedConfig: Record<string, unknown>;

        // merge the old and new configuration
        if ('encryptedNative' in obj && Array.isArray(obj.encryptedNative)) {
            const secret = await this.getSystemSecret();
            decryptArray({ obj: oldConfig, secret, keys: obj.encryptedNative });
            mergedConfig = { ...oldConfig, ...newConfig };
            encryptArray({ obj: mergedConfig, secret, keys: obj.encryptedNative });
        } else {
            mergedConfig = { ...oldConfig, ...newConfig };
        }

        obj.native = mergedConfig;

        return this.setForeignObject(configObjId, obj);
    }

    /**
     * Disables and stops the adapter instance.
     *
     */
    async disable(): ioBroker.SetObjectPromise {
        // update the adapter config object
        const configObjId = `system.adapter.${this.namespace}`;
        let obj;
        try {
            obj = await this.getForeignObjectAsync(configObjId);
        } catch (e) {
            this._logger.error(`${this.namespaceLog} Disabling the adapter instance failed: ${e.message}`);
        }

        if (!obj) {
            throw new Error(tools.ERRORS.ERROR_DB_CLOSED);
        }
        obj.common.enabled = false;
        return this.setForeignObjectAsync(configObjId, obj);
    }

    /**
     * Reads a parameter which is stored encrypted and returns its decrypted value.
     *
     * An attribute listed in `encryptedNative` is already decrypted in `this.config` when the adapter
     * starts, and is returned as it is.
     *
     * @param attribute the config attribute to decrypt
     * @param callback return result
     */
    async getEncryptedConfig(
        attribute: string,
        callback?: GetEncryptedConfigCallback,
    ): Promise<string | string[] | void>;

    /**
     * Reads a parameter which is stored encrypted and returns its decrypted value.
     *
     * It returns promise if no callback is provided.
     *
     * @param attribute - attribute name in native configuration part
     * @param [callback] - optional callback
     */
    getEncryptedConfig(attribute: unknown, callback: unknown): Promise<string | string[] | void> {
        Validator.assertString(attribute, 'attribute');
        Validator.assertOptionalCallback(callback, 'callback');

        return this._getEncryptedConfig({ attribute, callback });
    }

    private async _getEncryptedConfig(options: InternalGetEncryptedConfigOptions): Promise<string | string[] | void> {
        const { attribute, callback } = options;

        const value = getObjectAttribute(this.config, attribute);

        // `encryptedNative` says which attributes are stored encrypted, and the start decrypted exactly
        // those in place - decrypting again cannot be detected, because a value carries no mark saying so
        if (
            (Array.isArray(value) || typeof value === 'string') &&
            this._decryptedNativeAttributes.includes(attribute)
        ) {
            return tools.maybeCallbackWithError(callback, null, value);
        }

        if (Array.isArray(value)) {
            const secret = await this.getSystemSecret();
            // entries that are not a string (e.g. an element without this attribute) are returned as they are
            const result: string[] = value.map(item => (typeof item === 'string' ? tools.decrypt(secret, item) : item));
            return tools.maybeCallbackWithError(callback, null, result);
        } else if (typeof value === 'string') {
            const secret = await this.getSystemSecret();
            return tools.maybeCallbackWithError(callback, null, tools.decrypt(secret, value));
        }

        return tools.maybeCallbackWithError(callback, `Attribute "${attribute}" not found`);
    }

    /**
     * Get the system secret, after retrieved once it will be read from the cache
     */
    private async getSystemSecret(): Promise<string> {
        if (this._systemSecret !== undefined) {
            return this._systemSecret;
        }

        try {
            const data = await this.getForeignObjectAsync('system.config');
            if (data?.native) {
                this._systemSecret = data.native.secret;
            }
        } catch {
            // do nothing - we initialize default secret below
        }

        this._systemSecret = this._systemSecret || DEFAULT_SECRET;
        return this._systemSecret;
    }

    // external signature
    /**
     * Same as setTimeout, but it clears the running timers during the unloading process
     *
     * @param cb timer callback
     * @param timeout timeout in milliseconds
     * @param args as many arguments as needed, which will be passed to setTimeout
     * @returns timer id
     */
    setTimeout<TCallback extends TimeoutCallback>(
        cb: TCallback,
        timeout: number,
        ...args: Parameters<TCallback>
    ): ioBroker.Timeout | undefined;
    /**
     * Same as setTimeout,
     * but it clears the running timers during the unloading process
     * does not work after unload has been called
     *
     * @param cb - timer callback
     * @param timeout - timeout in milliseconds
     * @param args - as many arguments as needed, which will be passed to setTimeout
     * @returns timer id
     */
    setTimeout(cb: unknown, timeout: unknown, ...args: unknown[]): ioBroker.Timeout | undefined {
        if (typeof cb !== 'function') {
            this._logger.warn(
                `${this.namespaceLog} setTimeout expected callback to be of type "function", but got "${typeof cb}"`,
            );
            return;
        }

        if (this._stopInProgress) {
            this._logger.warn(`${this.namespaceLog} setTimeout called, but adapter is shutting down`);
            return;
        }

        Validator.assertNumber(timeout, 'timeout');
        Validator.assertTimeout(timeout);

        const timer = setTimeout.call(
            null,
            () => {
                this._timers.delete(timer);
                cb(...args);
            },
            timeout,
        );
        this._timers.add(timer);

        return timer as unknown as ioBroker.Timeout;
    }

    /**
     * Same as clearTimeout but it checks the running timers on unload
     *
     * @param timer the timer object
     */
    clearTimeout(timer: ioBroker.Timeout | undefined): void;

    /**
     * Same as clearTimeout
     * but it checks the running timers on unload
     *
     * @param timer - the timer object
     */
    clearTimeout(timer: unknown): void {
        if (timer === undefined) {
            return;
        }

        // should we further validate this?
        clearTimeout(timer as NodeJS.Timeout);
        this._timers.delete(timer as NodeJS.Timeout);
    }

    // external signature
    /**
     * Delays the fulfillment of the promise the amount of time.
     *
     * @param timeout timeout in milliseconds
     * @returns promise when timeout is over
     */
    delay(timeout: number): Promise<void>;

    /**
     * delays the fulfillment of the promise the amount of time.
     * It will directly fulfill without any delay during and after adapter shutdown
     * (e.g. in an unload method)
     *
     * @param timeout - timeout in milliseconds
     * @returns promise when timeout is over
     */
    delay(timeout: unknown): Promise<void> {
        if (this._stopInProgress) {
            this._logger.warn(`${this.namespaceLog} delay called, but adapter is shutting down`);
        }

        Validator.assertNumber(timeout, 'timeout');

        return new Promise(resolve => {
            const timer = setTimeout(() => {
                this._delays.delete(timer);
                if (!this._stopInProgress) {
                    resolve();
                }
            }, timeout);
            this._delays.add(timer);
        });
    }

    // external signature
    /**
     * Same as setInterval, but it clears the running intervals during the unloading process
     *
     * @param cb interval callback
     * @param timeout interval in milliseconds
     * @param args as many arguments as needed, which will be passed to setInterval
     * @returns interval id
     */
    setInterval<TCallback extends TimeoutCallback>(
        cb: TCallback,
        timeout: number,
        ...args: Parameters<TCallback>
    ): ioBroker.Interval | undefined;

    /**
     * Same as setInterval
     * but it clears the running intervals during the unload process
     * does not work after unload has been called
     *
     * @param cb - interval callback
     * @param timeout - interval in milliseconds
     * @param args - as many arguments as needed, which will be passed to setTimeout
     * @returns interval interval object
     */
    setInterval(cb: unknown, timeout: unknown, ...args: unknown[]): ioBroker.Interval | undefined {
        if (typeof cb !== 'function') {
            this._logger.error(
                `${this.namespaceLog} setInterval expected callback to be of type "function", but got "${typeof cb}"`,
            );
            return;
        }

        if (this._stopInProgress) {
            this._logger.warn(`${this.namespaceLog} setInterval called, but adapter is shutting down`);
            return;
        }

        Validator.assertNumber(timeout, 'timeout');
        Validator.assertTimeout(timeout);

        const id = setInterval(() => cb(...args), timeout);
        this._intervals.add(id);

        return id as unknown as ioBroker.Interval;
    }

    // external signature
    /**
     * Same as clearInterval but it checks the running intervals on unload
     *
     * @param interval interval object
     */
    clearInterval(interval: ioBroker.Interval | undefined): void;

    /**
     * Same as clearInterval
     * but it checks the running intervals on unload
     *
     * @param interval - interval object
     */
    clearInterval(interval: unknown): void {
        if (interval === undefined) {
            return;
        }

        // should we further validate it is a valid interval?
        clearInterval(interval as NodeJS.Timeout);
        this._intervals.delete(interval as NodeJS.Timeout);
    }

    /**
     * Creates or overwrites an object in objectDB.
     *
     * @param id object ID (without namespace)
     * @param obj the object to write
     */
    setObject(
        id: string,
        obj: ioBroker.SettableObject,
    ): Promise<ioBroker.NonNullCallbackReturnTypeOf<ioBroker.SetObjectCallback>>;
    /**
     * Creates or overwrites an object in objectDB.
     *
     * @param id object ID (without namespace)
     * @param obj the object to write
     * @param callback return result
     */
    setObject(id: string, obj: ioBroker.SettableObject, callback: ioBroker.SetObjectCallback): void;
    /**
     * Creates or overwrites an object in objectDB.
     *
     * @param id object ID (without namespace)
     * @param obj the object to write
     * @param options optional user context
     * @param callback return result
     */
    setObject(
        id: string,
        obj: ioBroker.SettableObject,
        options: { user?: ioBroker.ObjectIDs.User } | null | undefined,
        callback: ioBroker.SetObjectCallback,
    ): void;
    /**
     * Creates or overwrites an object in objectDB.
     *
     * @param id object ID (without namespace)
     * @param obj the object to write
     * @param options optional user context
     */
    setObject(
        id: string,
        obj: ioBroker.SettableObject,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
    ): Promise<ioBroker.NonNullCallbackReturnTypeOf<ioBroker.SetObjectCallback>>;
    /**
     * Creates or overwrites an object in objectDB.
     *
     * This function can create or overwrite objects in objectDB for this adapter.
     * Only Ids that belong to this adapter can be modified. So the function automatically adds "adapter.X." to ID.
     * <b>common</b>, <b>native</b> and <b>type</b> attributes are mandatory, and it will be checked.
     * Additionally, type "state" requires <b>role</b>, <b>type</b> and <b>name</b>, e.g.:
     * ```js
     * {
     *     common: {
     *          name: 'object name',
     *          type: 'number', // string, boolean, object, mixed, array
     *          role: 'value'   // see https://github.com/ioBroker/ioBroker/blob/master/doc/SCHEMA.md#state-commonrole
     *     },
     *     native: {},
     *     type: 'state' // channel, device
     * }
     * ```
     *
     * @param id object ID, that must be overwritten or created.
     * @param obj new object
     * @param [options] optional user context
     * @param [callback] return result
     *        ```js
     *            function (err, obj) {
     *              // obj is {id: id}
     *              if (err) adapter.log.error('Cannot write object: ' + err);
     *            }
     *        ```
     */
    setObject(
        id: unknown,
        obj: unknown,
        options?: unknown,
        callback?: unknown,
    ): Promise<ioBroker.NonNullCallbackReturnTypeOf<ioBroker.SetObjectCallback> | void> {
        if (typeof options === 'function') {
            callback = options;
            options = null;
        }

        Validator.assertString(id, 'id');
        Validator.assertObject(obj, 'obj');
        if (options !== null && options !== undefined) {
            Validator.assertObject(options, 'options');
        }
        Validator.assertOptionalCallback(callback, 'callback');

        return this._setObject({ id, obj: obj as ioBroker.SettableObject, options, callback });
    }

    private async _setObject(
        options: InternalSetObjectOptions,
    ): Promise<ioBroker.NonNullCallbackReturnTypeOf<ioBroker.SetObjectCallback> | void> {
        if (!this._defaultObjs) {
            this._defaultObjs = (await import('./defaultObjs.js')).createDefaults();
        }

        if (!options.obj) {
            this._logger.error(`${this.namespaceLog} setObject: try to set null object for ${options.id}`);
            return tools.maybeCallbackWithError(options.callback, tools.ERRORS.ERROR_EMPTY_OBJECT);
        }

        // TODO: refactor the following checks in a separate validation method
        if (!tools.isObject(options.obj)) {
            this._logger.error(
                `${
                    this.namespaceLog
                } setForeignObject: type of object parameter expected to be an object, but "${typeof options.obj}" provided`,
            );
            return tools.maybeCallbackWithError(options.callback, tools.ERRORS.ERROR_NO_OBJECT);
        }

        if (options.obj.type !== 'meta') {
            try {
                this._utils.validateId(options.id, false, null);
            } catch (e) {
                this._logger.error(tools.appendStackTrace(`${this.namespaceLog} ${e.message}`));
                // Error is logged and silently ignored to not break older adapters
                return;
            }
        }

        if (options.obj.type) {
            if (!options.obj.native) {
                this._logger.warn(
                    `${this.namespaceLog} setObject ${options.id} (type=${options.obj.type}) property native missing!`,
                );
                options.obj.native = {};
            }
            // Check property 'common'
            if (!options.obj.common) {
                this._logger.warn(
                    `${this.namespaceLog} setObject ${options.id} (type=${options.obj.type}) property common missing!`,
                );
                // @ts-expect-error fix later on
                options.obj.common = {};
            } else if (options.obj.type === 'state') {
                // Try to extend the model for type='state'
                // Check property 'role' by 'state'
                if (options.obj.common.role && this._defaultObjs[options.obj.common.role]) {
                    options.obj.common = extend(
                        true,
                        {},
                        this._defaultObjs[options.obj.common.role],
                        options.obj.common,
                    );
                } else if (!options.obj.common.role) {
                    this._logger.warn(
                        `${this.namespaceLog} setObject ${options.id} (type=${options.obj.type}) property common.role missing!`,
                    );
                }
                if (!options.obj.common.type) {
                    this._logger.warn(
                        `${this.namespaceLog} setObject ${options.id} (type=${options.obj.type}) property common.type missing!`,
                    );
                }
                if (
                    'custom' in options.obj.common &&
                    options.obj.common.custom !== null &&
                    !tools.isObject(options.obj.common.custom)
                ) {
                    this._logger.error(
                        `${this.namespaceLog} setObject ${options.id} (type=${
                            options.obj.type
                        }) property common.custom is of type ${typeof options.obj.common.custom}, expected object.`,
                    );
                    return tools.maybeCallbackWithError(options.callback, 'common.custom needs to be an object');
                }
            } else if (options.obj.common) {
                if ('custom' in options.obj.common && options.obj.common.custom !== null) {
                    this._logger.warn(
                        `${this.namespaceLog} setObject ${options.id} (type=${options.obj.type}) property common.custom must not exist.`,
                    );
                    delete options.obj.common.custom;
                }
            }

            if (options.obj.common && !Object.prototype.hasOwnProperty.call(options.obj.common, 'name')) {
                options.obj.common.name = options.id;
                // it is a more unimportant warning as debug
                this._logger.debug(
                    `${this.namespaceLog} setObject ${options.id} (type=${options.obj.type}) property common.name missing, using id as name`,
                );
            }

            options.id = this._utils.fixId(options.id, false);

            if ('children' in options.obj || 'parent' in options.obj) {
                this._logger.warn(`${this.namespaceLog} Do not use parent or children for ${options.id}`);
            }

            options.obj.from = options.obj.from || `system.adapter.${this.namespace}`;
            options.obj.user = options.obj.user || (options.options ? options.options.user : '') || SYSTEM_ADMIN_USER;
            options.obj.ts = options.obj.ts || Date.now();

            return this._setObjectWithDefaultValue(options.id, options.obj, options.options, options.callback);
        }

        this._logger.error(`${this.namespaceLog} setObject ${options.id} mandatory property type missing!`);
        return tools.maybeCallbackWithError(options.callback, 'mandatory property type missing!');
    }

    /**
     * Helper method for `set[Foreign]Object[NotExists]` that also sets the default value if one is configured
     *
     * @param id of the object
     * @param obj The object to set
     * @param options optional user context
     * @param callback optional callback
     */
    private async _setObjectWithDefaultValue(
        id: string,
        obj: ioBroker.SettableObject,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
        callback?: ioBroker.SetObjectCallback,
    ): Promise<ioBroker.CallbackReturnTypeOf<ioBroker.SetObjectCallback> | void> {
        if (!this.#objects) {
            this._logger.info(`${this.namespaceLog} setObject not processed because Objects database not connected`);
            return tools.maybeCallbackWithError(callback, tools.ERRORS.ERROR_DB_CLOSED);
        }

        try {
            tools.validateGeneralObjectProperties(obj, false);
        } catch (e) {
            await this.reportDeprecation({
                deprecationMessage: `Object ${id} is invalid: ${e.message}`,
                version: '7.0.0',
            });
        }

        try {
            this._utils.validateId(id, true, options);
        } catch (e) {
            return tools.maybeCallbackWithError(callback, e);
        }

        try {
            const result = await this.#objects.setObjectAsync(id, obj, options);
            if (obj.type === 'state' && obj.common && obj.common.def !== undefined && obj.common.def !== null) {
                const state = await this.getForeignStateAsync(id);
                // only set the def state, if state is non-existent
                if (!state || state.val === undefined) {
                    await this.setForeignStateAsync(id, {
                        val: obj.common.def,
                        q: this.constants.STATE_QUALITY.SUBSTITUTE_INITIAL_VALUE,
                        ack: true,
                    });
                }
            }
            return tools.maybeCallbackWithError(callback, null, result);
        } catch (e) {
            return tools.maybeCallbackWithError(callback, e);
        }
    }

    // external signature
    /**
     * Get all states, channels and devices of this adapter.
     *
     * @param callback return result
     */
    getAdapterObjects(
        callback: (objects: Record<string, ioBroker.AdapterScopedObject>) => void,
    ): Promise<Record<string, ioBroker.AdapterScopedObject> | void>;

    /**
     * Get all states, channels and devices of this adapter.
     *
     * @param callback return result
     *        ```js
     *            function (objects) {
     *                for (var id in objects) {
     *                    adapter.log.debug(id);
     *                }
     *            }
     *        ```
     */
    getAdapterObjects(callback: unknown): Promise<Record<string, ioBroker.AdapterScopedObject> | void> {
        Validator.assertOptionalCallback(callback, 'callback');

        return this._getAdapterObjects({ callback });
    }

    private async _getAdapterObjects(
        options: InternalGetAdapterObjectsOptions,
    ): Promise<Record<string, ioBroker.AdapterScopedObject> | void> {
        const ret: Record<string, ioBroker.AdapterScopedObject> = {};
        // Adds result rows to the return object
        const addRows = (rows: { id: string; value: ioBroker.AdapterScopedObject }[] | undefined): void => {
            if (rows) {
                for (const { id, value } of rows) {
                    ret[id] = value;
                }
            }
        };

        if (!this.#objects) {
            return tools.maybeCallback(options.callback, ret);
        }

        const params = {
            startkey: `${this.namespace}.`,
            endkey: `${this.namespace}.\u9999`,
            include_docs: true,
        };

        try {
            const folders = await this.#objects.getObjectViewAsync('system', 'folder', params);
            if (folders) {
                addRows(folders.rows);
            }
        } catch {
            /* ignore, we'll return what we get till now */
        }
        try {
            const devices = await this.#objects.getObjectViewAsync('system', 'device', params);
            if (devices) {
                addRows(devices.rows);
            }
        } catch {
            /* ignore, we'll return what we get till now */
        }
        try {
            const channels = await this.#objects.getObjectViewAsync('system', 'channel', params);
            if (channels) {
                addRows(channels.rows);
            }
        } catch {
            /* ignore, we'll return what we get till now */
        }
        try {
            const states = await this.#objects.getObjectViewAsync('system', 'state', params);
            if (states) {
                addRows(states.rows);
            }
        } catch {
            /* ignore, we'll return what we get till now */
        }

        return tools.maybeCallback(options.callback, ret);
    }

    // public signatures
    /**
     * Extend some object and create it if it does not exist
     *
     * @param id object ID (without namespace)
     * @param objPart the partial object to merge into the existing object
     */
    extendObject(id: string, objPart: ioBroker.PartialObject): ioBroker.SetObjectPromise;
    /**
     * Extend some object and create it if it does not exist
     *
     * @param id object ID (without namespace)
     * @param objPart the partial object to merge into the existing object
     * @param callback return result
     */
    extendObject(id: string, objPart: ioBroker.PartialObject, callback?: ioBroker.SetObjectCallback): void;
    /**
     * Extend some object and create it if it does not exist
     *
     * @param id object ID (without namespace)
     * @param objPart the partial object to merge into the existing object
     * @param options optional user context
     */
    extendObject(
        id: string,
        objPart: ioBroker.PartialObject,
        options: ioBroker.ExtendObjectOptions,
    ): ioBroker.SetObjectPromise;
    /**
     * Extend some object and create it if it does not exist
     *
     * @param id object ID (without namespace)
     * @param objPart the partial object to merge into the existing object
     * @param options optional user context
     * @param callback return result
     */
    extendObject(
        id: string,
        objPart: ioBroker.PartialObject,
        options: ioBroker.ExtendObjectOptions,
        callback?: ioBroker.SetObjectCallback,
    ): void;

    /**
     * Extend some object and create it if it does not exist
     *
     * You can change or extend some object. E.g. existing object is:
     * ```js
     * {
     *   common: {
     *     name: 'Adapter name',
     *     desc: 'Description'
     *   },
     *   type: 'state',
     *   native: {
     *     unused: 'text'
     *  }
     * }
     * ```
     *
     * If the following object will be passed as an argument
     *
     * ```js
     * {
     *   common: {
     *     desc: 'New description',
     *     min: 0,
     *     max: 100
     *   },
     *   native: {
     *     unused: null
     *   }
     * }
     * ```
     *
     * We will get as output:
     * ```js
     * {
     *   common: {
     *     desc: 'New description',
     *     min: 0,
     *     max: 100
     *   },
     *   type: 'state',
     *   native: {}
     * }
     * ```
     *
     * If the merged object equals the existing one (apart from `ts`, `from` and `user`), nothing is written:
     * the object keeps its `ts` and no objectChange is sent. So it is fine to call extendObject on every poll.
     * The default value (`common.def`) is still set if the state does not exist.
     *
     * @param id object ID, that must be extended
     * @param obj part that must be extended
     * @param options optional user context
     * @param callback return result
     *        ```js
     *            function (err, obj) {
     *                if (err) adapter.log.error(err);
     *                // obj is {"id": id}
     *            }
     *        ```
     */
    extendObject(id: unknown, obj: unknown, options?: unknown, callback?: unknown): Promise<any> | void {
        if (typeof options === 'function') {
            callback = options;
            options = null;
        }

        Validator.assertOptionalCallback(callback, 'callback');
        Validator.assertString(id, 'id');

        if (!obj) {
            this._logger.error(`${this.namespaceLog} extendObject: try to extend null object for ${id}`);
            return tools.maybeCallbackWithError(callback, tools.ERRORS.ERROR_EMPTY_OBJECT);
        }

        if (!tools.isObject(obj)) {
            this._logger.error(
                `${
                    this.namespaceLog
                } extendObject: type of object parameter expected to be an object, but ${typeof obj} provided`,
            );
            return tools.maybeCallbackWithError(callback, tools.ERRORS.ERROR_NO_OBJECT);
        }

        if (options !== null && options !== undefined) {
            Validator.assertObject(options, 'options');
        }

        return this._extendObject({ id, obj: obj as ioBroker.SettableObject, options, callback });
    }

    // TODO: the public return type needs to be defined correctly, probably needs to be discussed
    private async _extendObject(options: InternalSetObjectOptions): Promise<any> {
        if (!this.#objects) {
            this._logger.info(`${this.namespaceLog} extendObject not processed because Objects database not connected`);
            return tools.maybeCallbackWithError(options.callback, tools.ERRORS.ERROR_DB_CLOSED);
        }

        try {
            tools.validateGeneralObjectProperties(options.obj, true);
        } catch (e) {
            await this.reportDeprecation({
                deprecationMessage: `Object ${options.id} is invalid: ${e.message}`,
                version: '7.0.0',
            });
        }

        try {
            this._utils.validateId(options.id, false, null);
        } catch (e) {
            return tools.maybeCallbackWithError(options.callback, e);
        }

        options.id = this._utils.fixId(options.id, false);
        options.id = this.fixForbiddenCharsInId(options.id);

        if ('children' in options.obj || 'parent' in options.obj) {
            this._logger.warn(`${this.namespaceLog} Do not use parent or children for ${options.id}`);
        }

        // Read whole object
        let oldObj;
        try {
            oldObj = await this.#objects.getObjectAsync(options.id, options.options);
        } catch (e) {
            return tools.maybeCallbackWithError(options.callback, e);
        }

        if (!this.#objects) {
            this._logger.info(`${this.namespaceLog} extendObject not processed because Objects database not connected`);
            return tools.maybeCallbackWithError(options.callback, tools.ERRORS.ERROR_DB_CLOSED);
        }

        // remove the preserve attributes
        if (oldObj && options.options && tools.isObject(options.options.preserve)) {
            tools.removePreservedProperties(options.options.preserve, oldObj, options.obj);
        }

        // delete arrays if they should be changed
        if (
            options.obj &&
            ((options.obj.common && 'members' in options.obj.common) ||
                (options.obj.native && 'repositories' in options.obj.native) ||
                (options.obj.native && 'certificates' in options.obj.native) ||
                (options.obj.native && 'devices' in options.obj.native))
        ) {
            if (!oldObj) {
                this._logger.error(`${this.namespaceLog} Object ${options.id} not exist!`);
                oldObj = {};
            }
            if (options.obj.native && 'repositories' in options.obj.native && oldObj.native?.repositories) {
                oldObj.native.repositories = {};
            }
            if (options.obj.common && 'members' in options.obj.common && oldObj.common?.members) {
                oldObj.common.members = [];
            }
            if (options.obj.native && 'certificates' in options.obj.native && oldObj.native?.certificates) {
                oldObj.native.certificates = {};
            }
            if (options.obj.native && 'devices' in options.obj.native && oldObj.native?.devices) {
                oldObj.native.devices = [];
            }

            options.obj.from ||= `system.adapter.${this.namespace}`;
            options.obj.user ||= (options.options ? options.options.user : '') || SYSTEM_ADMIN_USER;
            options.obj.ts ||= Date.now();

            options.obj = extend(true, oldObj, options.obj);

            // @ts-expect-error TODO we are returning type Object for ease of use to devs, but formally these are AnyObjects, e.g. not guaranteed to have common
            return this.#objects.setObject(options.id, options.obj, options.options, options.callback);
        }
        options.obj.from ||= `system.adapter.${this.namespace}`;
        options.obj.user ||= (options.options ? options.options.user : '') || SYSTEM_ADMIN_USER;
        options.obj.ts ||= Date.now();

        if (options.obj?.type === 'state' || (!options.obj.type && oldObj?.type === 'state')) {
            if (
                options.obj.common &&
                'custom' in options.obj.common &&
                options.obj.common.custom !== null &&
                !tools.isObject(options.obj.common.custom)
            ) {
                this._logger.error(
                    `${this.namespaceLog} extendObject ${options.id} (type=${
                        options.obj.type
                    }) property common.custom is of type ${typeof options.obj.common.custom}, expected object.`,
                );
                return tools.maybeCallbackWithError(options.callback, 'common.custom needs to be an object');
            }
        } else {
            if (options.obj.common && 'custom' in options.obj.common && options.obj.common.custom !== null) {
                this._logger.warn(
                    `${this.namespaceLog} setObject ${options.id} (type=${options.obj.type}) property common.custom must not exist.`,
                );
                delete options.obj.common.custom;
            }
        }

        if (!oldObj) {
            // if old object is not existing, we behave like setObject
            return this.setForeignObject(options.id, options.obj, options.options, options.callback);
        }

        try {
            // Adapters extend their own objects on every poll, so an object that does not change is not written again.
            // extendForeignObject keeps writing: extending system.adapter.<name>.<instance> with `common.enabled: true`
            // is used to restart a running instance, and that needs the objectChange even if nothing changed.
            const cbObj = await this.#objects.extendObject(options.id, options.obj, options.options, true);
            let defState;
            if (options.obj.type === 'state' || oldObj.type === 'state') {
                if (options.obj.common && 'def' in options.obj.common && options.obj.common.def !== undefined) {
                    defState = options.obj.common.def;
                } else if (oldObj.common?.def !== undefined) {
                    defState = oldObj.common.def;
                }
            }

            if (defState !== undefined) {
                let currentStateObj;
                try {
                    currentStateObj = await this.getForeignStateAsync(options.id);
                } catch {
                    // do nothing
                }
                if (!currentStateObj) {
                    try {
                        await this.setForeignStateAsync(options.id, {
                            val: defState,
                            q: this.constants.STATE_QUALITY.SUBSTITUTE_INITIAL_VALUE,
                            ack: true,
                        });
                    } catch (e) {
                        this._logger.info(
                            `${this.namespaceLog} Default value for state "${options.id}" could not be set: ${e.message}`,
                        );
                    }
                }
            }
            return tools.maybeCallbackWithError(options.callback, null, cbObj);
        } catch (e) {
            return tools.maybeCallbackWithError(options.callback, e);
        }
    }

    // external signatures
    /**
     * Same as {@link AdapterClass.setObject}, but for any object.
     *
     * @param id object ID with namespace
     * @param obj new object
     */
    setForeignObject<T extends string>(
        id: T,
        obj: ioBroker.SettableObject<ioBroker.ObjectIdToObjectType<T, 'write'>>,
    ): Promise<ioBroker.NonNullCallbackReturnTypeOf<ioBroker.SetObjectCallback>>;
    /**
     * Same as {@link AdapterClass.setObject}, but for any object.
     *
     * @param id object ID with namespace
     * @param obj new object
     * @param callback return result
     */
    setForeignObject<T extends string>(
        id: T,
        obj: ioBroker.SettableObject<ioBroker.ObjectIdToObjectType<T, 'write'>>,
        callback: ioBroker.SetObjectCallback,
    ): void;
    /**
     * Same as {@link AdapterClass.setObject}, but for any object.
     *
     * @param id object ID with namespace
     * @param obj new object
     * @param options optional user context
     */
    setForeignObject<T extends string>(
        id: T,
        obj: ioBroker.SettableObject<ioBroker.ObjectIdToObjectType<T, 'write'>>,
        options: { user?: ioBroker.ObjectIDs.User } | null | undefined,
    ): Promise<ioBroker.NonNullCallbackReturnTypeOf<ioBroker.SetObjectCallback>>;
    /**
     * Same as {@link AdapterClass.setObject}, but for any object.
     *
     * @param id object ID with namespace
     * @param obj new object
     * @param options optional user context
     * @param callback return result
     */
    setForeignObject<T extends string>(
        id: T,
        obj: ioBroker.SettableObject<ioBroker.ObjectIdToObjectType<T, 'write'>>,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
        callback?: ioBroker.SetObjectCallback,
    ): void | Promise<ioBroker.NonNullCallbackReturnTypeOf<ioBroker.SetObjectCallback>>;

    /**
     * Same as {@link AdapterClass.setObject}, but for any object.
     *
     * ID must be specified as a full name with adapter namespace. E.g "hm-rpc.0.ABC98989.1.STATE"
     *
     * @param id object ID, that must be overwritten or created.
     * @param obj new object
     * @param options optional user context
     * @param callback return result
     *        ```js
     *            function (err, obj) {
     *              // obj is {id: id}
     *              if (err) adapter.log.error('Cannot write object: ' + err);
     *            }
     *        ```
     */
    setForeignObject(
        id: unknown,
        obj: unknown,
        options?: unknown,
        callback?: unknown,
    ): Promise<ioBroker.NonNullCallbackReturnTypeOf<ioBroker.SetObjectCallback> | void> | void {
        if (typeof options === 'function') {
            callback = options;
            options = null;
        }

        Validator.assertOptionalCallback(callback, 'callback');
        Validator.assertString(id, 'id');
        if (options !== null && options !== undefined) {
            Validator.assertObject(options, 'options');
        }

        if (!obj) {
            this._logger.error(`${this.namespaceLog} setForeignObject: try to set null object for ${id}`);
            return tools.maybeCallbackWithError(callback, tools.ERRORS.ERROR_EMPTY_OBJECT);
        }

        if (!tools.isObject(obj)) {
            this._logger.error(
                `${
                    this.namespaceLog
                } setForeignObject: type of object parameter expected to be an object, but ${typeof obj} provided`,
            );
            return tools.maybeCallbackWithError(callback, tools.ERRORS.ERROR_NO_OBJECT);
        }

        return this._setForeignObject({ id, obj: obj as ioBroker.SettableObject, options, callback });
    }

    private _setForeignObject(
        _options: InternalSetObjectOptions,
    ): Promise<ioBroker.NonNullCallbackReturnTypeOf<ioBroker.SetObjectCallback> | void> | void {
        const { options, callback, obj } = _options;
        let { id } = _options;

        obj.from = obj.from || `system.adapter.${this.namespace}`;
        obj.user = obj.user || options?.user || SYSTEM_ADMIN_USER;
        obj.ts = obj.ts || Date.now();

        id = this.fixForbiddenCharsInId(id);

        // check that alias is valid if given
        if (obj.common && 'alias' in obj.common && obj.common.alias.id) {
            // if alias is object, validate read and write
            if (typeof obj.common.alias.id === 'object') {
                try {
                    this._utils.validateId(obj.common.alias.id.write, true, null);
                    this._utils.validateId(obj.common.alias.id.read, true, null);
                } catch (e) {
                    return tools.maybeCallbackWithError(callback, `Alias id is invalid: ${e.message}`);
                }

                if (
                    obj.common.alias.id.write.startsWith(ALIAS_STARTS_WITH) ||
                    obj.common.alias.id.read.startsWith(ALIAS_STARTS_WITH)
                ) {
                    return tools.maybeCallbackWithError(callback, 'Aliases cannot be used as target for aliases');
                }
            } else {
                try {
                    this._utils.validateId(obj.common.alias.id, true, null);
                } catch (e) {
                    return tools.maybeCallbackWithError(callback, `Alias id is invalid: ${e.message}`);
                }

                if (obj.common.alias.id.startsWith(ALIAS_STARTS_WITH)) {
                    return tools.maybeCallbackWithError(callback, 'Aliases cannot be used as target for aliases');
                }
            }
        }

        return this._setObjectWithDefaultValue(id, obj, options, callback);
    }

    // external signatures
    /**
     * Extend any object and create it if it might not exist.
     *
     * @param id object ID with namespace
     * @param objPart the partial object to merge into the existing object
     */
    extendForeignObject<T extends string>(
        id: T,
        objPart: ioBroker.PartialObject<ioBroker.ObjectIdToObjectType<T, 'write'>>,
    ): Promise<ioBroker.CallbackReturnTypeOf<ioBroker.SetObjectCallback>>;
    /**
     * Extend any object and create it if it might not exist.
     *
     * @param id object ID with namespace
     * @param objPart the partial object to merge into the existing object
     * @param callback return result
     */
    extendForeignObject<T extends string>(
        id: T,
        objPart: ioBroker.PartialObject<ioBroker.ObjectIdToObjectType<T, 'write'>>,
        callback: ioBroker.SetObjectCallback,
    ): void;
    /**
     * Extend any object and create it if it might not exist.
     *
     * @param id object ID with namespace
     * @param objPart the partial object to merge into the existing object
     * @param options optional user context
     * @param callback return result
     */
    extendForeignObject<T extends string>(
        id: T,
        objPart: ioBroker.PartialObject<ioBroker.ObjectIdToObjectType<T, 'write'>>,
        options: ioBroker.ExtendObjectOptions,
        callback: ioBroker.SetObjectCallback,
    ): void;
    /**
     * Extend any object and create it if it might not exist.
     *
     * @param id object ID with namespace
     * @param objPart the partial object to merge into the existing object
     * @param options optional user context
     */
    extendForeignObject<T extends string>(
        id: T,
        objPart: ioBroker.PartialObject<ioBroker.ObjectIdToObjectType<T, 'write'>>,
        options: ioBroker.ExtendObjectOptions,
    ): Promise<ioBroker.CallbackReturnTypeOf<ioBroker.SetObjectCallback>>;

    /**
     * Same as {@link AdapterClass.extendObject}, but for any object.
     *
     * ID must be specified as a full name with adapter namespace. E.g "hm-rpc.0.ABC98989.1.STATE"
     *
     * @param id object ID, that must be extended
     * @param obj part that must be extended
     * @param options optional user context, or use attribute preserve e.g. `{preserve: {common: ['name']}}` to preserve common.name
     * @param callback return result
     *        ```js
     *            function (err, obj) {
     *                // obj is {"id": id}
     *                if (err) adapter.log.error(err);
     *            }
     *        ```
     */
    extendForeignObject(
        id: unknown,
        obj: unknown,
        options?: unknown,
        callback?: unknown,
    ): Promise<ioBroker.CallbackReturnTypeOf<ioBroker.SetObjectCallback> | void> | void {
        if (typeof options === 'function') {
            callback = options;
            options = null;
        }

        Validator.assertOptionalCallback(callback, 'callback');

        try {
            this._utils.validateId(id as string, true, null);
        } catch (e) {
            return tools.maybeCallbackWithError(callback, e);
        }

        Validator.assertString(id, 'id');

        if (!obj) {
            this._logger.error(`${this.namespaceLog} extendForeignObject: try to set null object for ${id}`);
            return tools.maybeCallbackWithError(callback, tools.ERRORS.ERROR_EMPTY_OBJECT);
        }

        Validator.assertObject(obj, 'obj');
        if (options !== null && options !== undefined) {
            Validator.assertObject(options, 'options');
        }
        Validator.assertOptionalCallback(callback, 'callback');

        return this._extendForeignObjectAsync({
            id: this.fixForbiddenCharsInId(id),
            obj: obj as ioBroker.SettableObject,
            callback,
            options,
        });
    }

    private async _extendForeignObjectAsync(
        _options: InternalSetObjectOptions,
    ): Promise<ioBroker.CallbackReturnTypeOf<ioBroker.SetObjectCallback> | void> {
        const { id, callback, options } = _options;
        let { obj } = _options;

        if (!this.#objects) {
            this._logger.info(
                `${this.namespaceLog} extendForeignObject not processed because Objects database not connected`,
            );
            return tools.maybeCallbackWithError(callback, tools.ERRORS.ERROR_DB_CLOSED);
        }

        // Read whole object
        let oldObj: ioBroker.AnyObject | null | undefined;
        try {
            oldObj = await this.#objects.getObjectAsync(id, options);
        } catch (e) {
            return tools.maybeCallbackWithError(callback, e);
        }

        // remove the preserve attributes
        if (oldObj && options && tools.isObject(options.preserve)) {
            tools.removePreservedProperties(options.preserve, oldObj, obj);
        }

        // delete arrays if they should be changed
        if (
            obj &&
            ((obj.common && 'members' in obj.common) ||
                (obj.native && 'repositories' in obj.native) ||
                (obj.native && 'certificates' in obj.native) ||
                (obj.native && 'devices' in obj.native))
        ) {
            if (!oldObj) {
                this._logger.error(`${this.namespaceLog} Object ${id} not exist!`);
                oldObj = {} as ioBroker.AnyObject;
            }
            if (
                obj.native &&
                'repositories' in obj.native &&
                (oldObj as ioBroker.RepositoryObject).native?.repositories
            ) {
                (oldObj.native as Record<string, any>).repositories = {};
            }
            if (obj.common && 'members' in obj.common && (oldObj as ioBroker.EnumObject).common?.members) {
                (oldObj as ioBroker.EnumObject).common.members = [];
            }
            if (obj.native && 'certificates' in obj.native && (oldObj.native as Record<string, any>)?.certificates) {
                (oldObj.native as Record<string, any>).certificates = {};
            }
            if (obj.native && 'devices' in obj.native && (oldObj.native as Record<string, any>)?.devices) {
                (oldObj.native as Record<string, any>).devices = [];
            }

            obj.from ||= `system.adapter.${this.namespace}`;
            obj.user ||= options?.user || SYSTEM_ADMIN_USER;
            obj.ts ||= Date.now();

            obj = extend(true, oldObj, obj);

            return callback
                ? this.#objects.setObject(id, obj as any, options, callback)
                : this.#objects.setObject(id, obj as any, options);
        }
        obj.from ||= `system.adapter.${this.namespace}`;
        obj.user ||= options?.user || SYSTEM_ADMIN_USER;
        obj.ts ||= Date.now();

        if ((obj.type && obj.type === 'state') || (!obj.type && oldObj?.type === 'state')) {
            if (
                obj.common &&
                'custom' in obj.common &&
                obj.common.custom !== null &&
                !tools.isObject(obj.common.custom)
            ) {
                this._logger.error(
                    `${this.namespaceLog} extendObject ${id} (type=${
                        obj.type
                    }) property common.custom is of type ${typeof obj.common.custom}, expected object.`,
                );
                return tools.maybeCallbackWithError(callback, 'common.custom needs to be an object');
            }
        } else {
            if (obj.common && 'custom' in obj.common && obj.common.custom !== null) {
                this._logger.warn(
                    `${this.namespaceLog} setObject ${id} (type=${obj.type}) property common.custom must not exist.`,
                );
                delete obj.common.custom;
            }
        }

        if (!oldObj) {
            // if old object is not existing we behave like setObject
            return this.setForeignObject(id, obj, options, callback);
        }

        try {
            const cbObj = await this.#objects.extendObject(id, obj, options);
            if (cbObj?.value.type === 'state') {
                let defState;
                if (obj.common && 'def' in obj.common && (obj.common as ioBroker.StateCommon)?.def !== undefined) {
                    defState = (obj.common as ioBroker.StateCommon).def;
                } else if ((oldObj.common as ioBroker.StateCommon)?.def !== undefined) {
                    defState = (oldObj.common as ioBroker.StateCommon).def;
                }
                if (defState !== undefined) {
                    let currentStateObj;
                    try {
                        currentStateObj = await this.getForeignStateAsync(id);
                    } catch {
                        // do nothing
                    }
                    if (!currentStateObj) {
                        try {
                            await this.setForeignStateAsync(id, {
                                val: defState,
                                q: this.constants.STATE_QUALITY.SUBSTITUTE_INITIAL_VALUE,
                                ack: true,
                            });
                        } catch (e) {
                            this._logger.info(
                                `${this.namespaceLog} Default value for state "${id}" could not be set: ${e.message}`,
                            );
                        }
                    }
                }
            }

            return tools.maybeCallbackWithError(callback, null, cbObj);
        } catch (e) {
            return tools.maybeCallbackWithError(callback, e);
        }
    }

    // external signature
    /**
     * Checks if an object exists to the given id, id will be fixed first
     *
     * @param id id of the object
     * @param options optional user context
     */
    objectExists(id: string, options?: { user?: ioBroker.ObjectIDs.User } | null): Promise<boolean | void>;

    /**
     * Checks if an object exists to the given id, id will be fixed first
     *
     * @param id id of the object
     * @param options optional user context
     */
    objectExists(id: unknown, options: unknown): Promise<boolean | void> {
        if (!this.#objects) {
            this._logger.info(`${this.namespaceLog} objectExists not processed because Objects database not connected`);
            return Promise.resolve();
        }

        Validator.assertString(id, 'id');
        if (options !== undefined && options !== null) {
            Validator.assertObject(options, 'options');
        }

        id = this._utils.fixId(id);

        this._utils.validateId(id as string, false, null);

        return this.#objects.objectExists(id as string, options);
    }

    // external signature
    /**
     * Checks if an object exists to the given id
     *
     * @param id id of the object
     * @param options optional user context
     */
    foreignObjectExists(id: string, options?: Record<string, any> | null): Promise<boolean | void>;

    /**
     * Checks if an object exists to the given id
     *
     * @param id id of the object
     * @param options optional user context
     */
    foreignObjectExists(id: unknown, options: unknown): Promise<boolean | void> {
        if (!this.#objects) {
            this._logger.info(
                `${this.namespaceLog} foreignObjectExists not processed because Objects database not connected`,
            );
            return Promise.resolve();
        }

        Validator.assertString(id, 'id');
        if (options !== undefined && options !== null) {
            Validator.assertObject(options, 'options');
        }

        this._utils.validateId(id, true, null);

        return this.#objects.objectExists(id, options);
    }

    // external signature
    /**
     * Get object of this instance.
     *
     * @param id exactly object ID (without namespace)
     * @param callback return result
     */
    getObject(id: string, callback: ioBroker.GetObjectCallback): void;
    /**
     * Get object of this instance.
     *
     * @param id exactly object ID (without namespace)
     * @param options optional user context
     * @param callback return result
     */
    getObject(
        id: string,
        options: { user?: ioBroker.ObjectIDs.User } | null | undefined,
        callback: ioBroker.GetObjectCallback,
    ): void;

    /**
     * Get object of this instance.
     *
     * It is not required, that ID consists namespace. E.g. to get object of "adapterName.X.myObject", only "myObject" is required as ID.
     *
     * @param id exactly object ID (without namespace)
     * @param options optional user context
     * @param callback return result
     *        ```js
     *            function (err, obj) {
     *              if (err) adapter.log.error('Cannot get object: ' + err);
     *            }
     *        ```
     */
    getObject(id: unknown, options: unknown, callback?: unknown): any {
        if (typeof options === 'function') {
            callback = options;
            options = null;
        }

        Validator.assertCallback(callback, 'callback');
        Validator.assertString(id, 'id');
        if (options !== null && options !== undefined) {
            Validator.assertObject(options, 'options');
        }

        if (!this.#objects) {
            this._logger.info(`${this.namespaceLog} getObject not processed because Objects database not connected`);
            return tools.maybeCallbackWithError(callback, tools.ERRORS.ERROR_DB_CLOSED);
        }

        try {
            this._utils.validateId(id, false, null);
        } catch (e) {
            return tools.maybeCallbackWithError(callback, e);
        }

        this.#objects.getObject(this._utils.fixId(id), options, callback);
    }

    /**
     * Read object view from DB.
     *
     * @param design name of the design
     * @param search name of the view
     * @param params object containing startkey: first id to include in result; endkey: last id to include in result
     * @param callback return result
     */
    getObjectView<Design extends string = string, Search extends string = string>(
        design: Design,
        search: Search,
        params: ioBroker.GetObjectViewParams | null | undefined,
        callback: ioBroker.GetObjectViewCallback<ioBroker.InferGetObjectViewItemType<Design, Search>>,
    ): void;
    /**
     * Read object view from DB.
     *
     * @param design name of the design
     * @param search name of the view
     * @param params object containing startkey: first id to include in result; endkey: last id to include in result
     * @param options additional options, e.g. for permissions
     * @param callback return result
     */
    getObjectView<Design extends string = string, Search extends string = string>(
        design: Design,
        search: Search,
        params: ioBroker.GetObjectViewParams | null | undefined,
        options: { user?: ioBroker.ObjectIDs.User } | null | undefined,
        callback: ioBroker.GetObjectViewCallback<ioBroker.InferGetObjectViewItemType<Design, Search>>,
    ): void;

    /**
     * Read object view from DB.
     *
     * It is required, that ID consists namespace in startkey and endkey. E.g. `{startkey: 'hm-rpc.' + adapter.instance + '.', endkey: 'hm-rpc.' + adapter.instance + '.\u9999'}`
     * to get all objects of the instance.
     *
     * @param design name of the design
     * @param search name of the view
     * @param params object containing startkey: first id to include in result; endkey: last id to include in result
     * @param options additional objects, e.g. for permissions
     * @param callback return result
     *      ```js
     *          function (err, doc) {
     *              if (doc && doc.rows) {
     *                   for (var i = 0; i < doc.rows.length; i++) {
     *                       var id  = doc.rows[i].id;
     *                        var obj = doc.rows[i].value;
     *                        adapter.log.info('Found ' + id + ': ' + JSON.stringify(obj));
     *                   }
     *                           if (!doc.rows.length) adapter.log.info('No objects found.');
     *               } else {
     *                   adapter.log.info('No objects found: ' + err);
     *               }
     *           }
     *           ```
     */
    getObjectView(
        design: unknown,
        search: unknown,
        params: unknown,
        options: unknown,
        callback?: unknown,
    ): void | ioBroker.GetObjectViewPromise<any> {
        if (typeof options === 'function') {
            callback = options;
            options = undefined;
        }

        Validator.assertString(design, 'design');
        Validator.assertString(search, 'search');
        Validator.assertOptionalCallback(callback, 'callback');
        params ||= {};
        Validator.assertObject(params, 'params');
        if (options !== null && options !== undefined) {
            Validator.assertObject(options, 'options');
        }

        return this._getObjectView({ design, search, params, options, callback });
    }

    private _getObjectView(_options: InternalGetObjectViewOptions): void | ioBroker.GetObjectViewPromise<any> {
        const { design, search, params, options, callback } = _options;

        if (!this.#objects) {
            this._logger.info(
                `${this.namespaceLog} getObjectView not processed because Objects database not connected`,
            );
            return tools.maybeCallbackWithError(callback, tools.ERRORS.ERROR_DB_CLOSED);
        }

        // Limit search ranges for system views to the relevant namespaces
        // to prevent too wide searches where the objects never will be
        if (design === 'system' && !params.startkey && (!params.endkey || params.endkey === '\u9999')) {
            switch (search) {
                case 'host':
                    params.startkey = 'system.host.';
                    params.endkey = 'system.host.\u9999';
                    break;
                case 'adapter':
                case 'instance':
                case 'instanceStats':
                    params.startkey = 'system.adapter.';
                    params.endkey = 'system.adapter.\u9999';
                    break;
                case 'enum':
                    params.startkey = 'enum.';
                    params.endkey = 'enum.\u9999';
                    break;
                case 'script':
                    params.startkey = 'script.';
                    params.endkey = 'script.\u9999';
                    break;
                case 'group':
                    params.startkey = 'system.group.';
                    params.endkey = 'system.group.\u9999';
                    break;
                case 'user':
                    params.startkey = 'system.user.';
                    params.endkey = 'system.user.\u9999';
                    break;
                case 'config':
                    params.startkey = 'system.';
                    params.endkey = 'system.\u9999';
                    break;
            }
        }

        // @ts-expect-error fix it
        return this.#objects.getObjectView(design, search, params, options, callback);
    }

    // external signatures
    /**
     * Read object list from DB.
     *
     * @param params startkey and endkey information
     * @param callback optional callback
     */
    getObjectList(
        params: ioBroker.GetObjectListParams | null,
        callback: ioBroker.GetObjectListCallback<ioBroker.Object>,
    ): void;
    /**
     * Read object list from DB.
     *
     * @param params startkey and endkey information
     * @param options additional options, e.g. for permissions
     * @param callback optional callback
     */
    getObjectList(
        params: ioBroker.GetObjectListParams | null,
        options: { sorted?: boolean; user?: ioBroker.ObjectIDs.User },
        callback: ioBroker.GetObjectListCallback<ioBroker.Object>,
    ): void;

    /**
     * Read object list from DB.
     *
     * It is required, that ID consists namespace in startkey and endkey. E.g. `{startkey: 'hm-rpc.' + adapter.instance + '.', endkey: 'hm-rpc.' + adapter.instance + '.\u9999'}`
     * to get all objects of the instance.
     *
     * @param params startkey and endkey information
     * @param options additional options, e.g. for permissions
     * @param callback optional callback
     *      ```js
     *          function (err, res) {
     *              if (res && res.rows) {
     *                   for (var i = 0; i < res.rows.length; i++) {
     *                       var id  = res.rows[i].id;
     *                       var obj = res.rows[i].value;
     *                       adapter.log.info('Found ' + id + ': ' + JSON.stringify(obj));
     *                   }
     *                   if (!res.rows.length) adapter.log.info('No objects found.');
     *              } else {
     *                  adapter.log.info('No objects found: ' + err);
     *              }
     *          }
     *       ```
     */
    getObjectList(params: unknown, options: unknown, callback?: unknown): any {
        if (typeof options === 'function') {
            callback = options;
            options = null;
        }

        if (options !== null && options !== undefined) {
            Validator.assertObject(options, 'options');
        }

        Validator.assertObject(params, 'params');
        Validator.assertOptionalCallback(callback, 'callback');

        if (!this.#objects) {
            this._logger.info(
                `${this.namespaceLog} getObjectList not processed because Objects database not connected`,
            );
            return tools.maybeCallbackWithError(callback, tools.ERRORS.ERROR_DB_CLOSED);
        }

        this.#objects.getObjectList(params, options, callback);
    }

    // external signatures
    /**
     * Get the enum tree.
     *
     * @param callback return result
     */
    getEnum(callback: ioBroker.GetEnumCallback): void;
    /**
     * Get the enum tree.
     *
     * @param name the enum name to read
     * @param callback return result
     */
    getEnum(name: string, callback: ioBroker.GetEnumCallback): void;
    /**
     * Get the enum tree.
     *
     * @param name the enum name to read
     * @param options optional user context
     * @param callback return result
     */
    getEnum(
        name: string,
        options: { user?: ioBroker.ObjectIDs.User } | null | undefined,
        callback: ioBroker.GetEnumCallback,
    ): void;

    /**
     * Get the enum tree.
     *
     * Get enums of specified tree or all enums if nothing specified as object with values.
     * If getEnum called with no enum specified, all enums will be returned:
     * ```js
     *      adapter.getEnums(function (err, enums, requestEnum) {
     *        // All enums
     *        if (err) adapter.log.error('Cannot get object: ' + err);
     *        for (var e in enums) {
     *           adapter.log.debug('Enum "' + e + '" has following members: ' + enums[e].common.members.join(', '));
     *        }
     *      });
     * ```
     *
     * @param _enum enum name, e.g. 'rooms', 'function' or '' (all enums)
     * @param options optional user context
     * @param callback return result
     *        ```js
     *            function (err, enums, requestEnum) {
     *              // requestEnum is _enum
     *              if (err) adapter.log.error('Cannot get object: ' + err);
     *              for (var e in enums) {
     *                 adapter.log.debug('Enum "' + e + '" has following members: ' + enums[e].common.members.join(', '));
     *              }
     *            }
     *        ```
     */
    getEnum(_enum: unknown, options?: unknown, callback?: unknown): any {
        if (typeof _enum === 'function') {
            callback = _enum;
            options = null;
            _enum = '';
        }
        if (typeof options === 'function') {
            callback = options;
            options = null;
        }

        Validator.assertString(_enum, '_enum');
        Validator.assertOptionalCallback(callback, 'callback');
        if (options !== null && options !== undefined) {
            Validator.assertObject(options, 'options');
        }

        return this._getEnum({ _enum, options, callback });
    }

    private _getEnum(_options: InternalGetEnumOptions): Promise<void> | void {
        const { options, callback } = _options;
        let { _enum } = _options;

        if (!this.#objects) {
            this._logger.info(`${this.namespaceLog} getEnum not processed because Objects database not connected`);
            return tools.maybeCallbackWithError(callback, tools.ERRORS.ERROR_DB_CLOSED);
        }

        if (!_enum.startsWith('enum.')) {
            _enum = `enum.${_enum}`;
        }
        const result: Record<string, ioBroker.EnumObject> = {};

        this.#objects.getObjectView(
            'system',
            'enum',
            {
                startkey: `${_enum}.`,
                endkey: `${_enum}.\u9999`,
            },
            options,
            (err, res) => {
                if (err) {
                    return tools.maybeCallbackWithError(callback, err);
                }
                if (res?.rows) {
                    for (const row of res.rows) {
                        result[row.id] = row.value;
                    }
                }
                return tools.maybeCallbackWithError(callback, err, result, _enum);
            },
        );
    }

    // public signatures
    /**
     * Read the members of given enums.
     *
     * @param callback return result
     */
    getEnums(callback: ioBroker.GetEnumsCallback): void;
    /**
     * Read the members of given enums.
     *
     * @param enumList the enum(s) to read
     * @param callback return result
     */
    getEnums(enumList: ioBroker.EnumList, callback: ioBroker.GetEnumsCallback): void;
    /**
     * Read the members of given enums.
     *
     * @param enumList the enum(s) to read
     * @param options optional user context
     * @param callback return result
     */
    getEnums(
        enumList: ioBroker.EnumList,
        options: { user?: ioBroker.ObjectIDs.User } | null | undefined,
        callback: ioBroker.GetEnumsCallback,
    ): void;

    /**
     * Read the members of given enums.
     *
     * Get enums of specified tree or all enums if nothing specified as object with values.
     *
     * @param _enumList enum name or names, e.g. ['rooms', 'function']
     * @param options optional user context
     * @param callback return result
     *        ```js
     *            function (err, enums) {
     *              // requestEnum is _enum
     *              if (err) adapter.log.error('Cannot get object: ' + err);
     *              // Result is like
     *              // {
     *              //    "enum.rooms": {
     *              //       "enum.rooms.livingroom": {
     *              //           common: {
     *              //              members: ['ID1', 'ID2']
     *              //           }
     *              //       },
     *              //       "enum.rooms.sleepingroom": {
     *              //           common: {
     *              //              members: ['ID3', 'ID4']
     *              //           }
     *              //       }
     *              //    },
     *              //    "enum.functions": {
     *              //       "enum.rooms.light": {
     *              //           common: {
     *              //              members: ['ID1', 'ID6']
     *              //           }
     *              //       },
     *              //       "enum.rooms.weather": {
     *              //           common: {
     *              //              members: ['ID4', 'ID7']
     *              //           }
     *              //       }
     *              //    }
     *              // }
     *            }
     *        ```
     */
    getEnums(
        _enumList: unknown,
        options?: unknown,
        callback?: unknown,
    ): Promise<{ [groupName: string]: Record<string, ioBroker.EnumObject> } | void> {
        if (typeof _enumList === 'function') {
            callback = _enumList;
            _enumList = undefined;
        }
        if (typeof options === 'function') {
            callback = options;
            options = null;
        }

        Validator.assertOptionalCallback(callback, 'callback');
        if (options !== null && options !== undefined) {
            Validator.assertObject(options, 'options');
        }

        return this._getEnums({ _enumList: _enumList as ioBroker.EnumList | undefined, options, callback });
    }

    private async _getEnums(
        _options: InternalGetEnumsOptions,
    ): Promise<{ [groupName: string]: Record<string, ioBroker.EnumObject> } | void> {
        const { options, callback } = _options;
        let { _enumList } = _options;

        if (!this.#objects) {
            this._logger.info(`${this.namespaceLog} getEnums not processed because Objects database not connected`);
            return tools.maybeCallbackWithError(callback, tools.ERRORS.ERROR_DB_CLOSED);
        }

        const _enums: {
            [groupName: string]: Record<string, ioBroker.EnumObject>;
        } = {};
        if (_enumList) {
            if (typeof _enumList === 'string') {
                _enumList = [_enumList];
            }
            const promises = [];

            for (const currEnum of _enumList) {
                promises.push(
                    new Promise<void>((resolve, reject) =>
                        this.getEnum(currEnum, options, (err, list, _enum) => {
                            if (err) {
                                return reject(err);
                            } else if (list && _enum) {
                                _enums[_enum] = list;
                            }
                            resolve();
                        }),
                    ),
                );
            }

            try {
                await Promise.all(promises);
                return tools.maybeCallbackWithError(callback, null, _enums);
            } catch (e) {
                return tools.maybeCallbackWithError(callback, e);
            }
        } else {
            // Read all enums
            this.#objects.getObjectView(
                'system',
                'enum',
                {
                    startkey: 'enum.',
                    endkey: 'enum.\u9999',
                },
                options,
                (err, res) => {
                    // be aware, that res.rows[x].id is the name of enum!
                    if (err) {
                        return tools.maybeCallbackWithError(callback, err);
                    }
                    const result: {
                        [groupName: string]: Record<string, ioBroker.EnumObject>;
                    } = {};
                    if (res?.rows) {
                        for (const row of res.rows) {
                            const parts: string[] = row.id.split('.', 3);
                            if (!parts[2]) {
                                continue;
                            }
                            result[`${parts[0]}.${parts[1]}`] ||= {};
                            result[`${parts[0]}.${parts[1]}`][row.id] = row.value;
                        }
                    }

                    return tools.maybeCallbackWithError(callback, err, result);
                },
            );
        }
    }

    // external signatures
    /**
     * Get all objects matching the given pattern.
     *
     * @param patter the pattern to match object ids against
     */
    getForeignObjects(patter: Pattern): Promise<ioBroker.NonNullCallbackReturnTypeOf<ioBroker.GetObjectsCallback>>;
    /**
     * Get all objects matching the given pattern.
     *
     * @param pattern the pattern to match object ids against
     * @param callback return result
     */
    getForeignObjects(pattern: Pattern, callback: ioBroker.GetObjectsCallback): void;
    /**
     * Get all objects matching the given pattern.
     *
     * @param pattern the pattern to match object ids against
     * @param options optional user context
     * @param callback return result
     */
    getForeignObjects(
        pattern: Pattern,
        options: { user?: ioBroker.ObjectIDs.User } | null | undefined,
        callback: ioBroker.GetObjectsCallback,
    ): void;
    /**
     * Get all objects of the given type matching the given pattern.
     *
     * @param pattern the pattern to match object ids against
     * @param type restrict the result to objects of this type
     * @param callback return result
     */
    getForeignObjects<T extends ioBroker.ObjectType>(
        pattern: Pattern,
        type: T,
        callback: ioBroker.GetObjectsCallbackTyped<T>,
    ): void;
    /**
     * Get all objects of the given type matching the given pattern.
     *
     * @param pattern the pattern to match object ids against
     * @param type restrict the result to objects of this type
     * @param enums restrict the result to objects within these enums
     * @param callback return result
     */
    getForeignObjects<T extends ioBroker.ObjectType>(
        pattern: Pattern,
        type: T,
        enums: ioBroker.EnumList,
        callback: ioBroker.GetObjectsCallbackTyped<T>,
    ): void;
    /**
     * Get all objects of the given type matching the given pattern.
     *
     * @param pattern the pattern to match object ids against
     * @param type restrict the result to objects of this type
     * @param options optional user context
     * @param callback return result
     */
    getForeignObjects<T extends ioBroker.ObjectType>(
        pattern: Pattern,
        type: T,
        options: { user?: ioBroker.ObjectIDs.User } | null | undefined,
        callback: ioBroker.GetObjectsCallbackTyped<T>,
    ): void;
    /**
     * Get all objects of the given type matching the given pattern.
     *
     * @param pattern the pattern to match object ids against
     * @param type restrict the result to objects of this type
     * @param enums restrict the result to objects within these enums
     * @param options optional user context
     * @param callback return result
     */
    getForeignObjects<T extends ioBroker.ObjectType>(
        pattern: Pattern,
        type: T,
        enums: ioBroker.EnumList | null,
        options: { user?: ioBroker.ObjectIDs.User } | null | undefined,
        callback: ioBroker.GetObjectsCallbackTyped<T>,
    ): void;
    /**
     * Get objects by pattern, by specific type and resolve their enums.
     *
     * Get all objects in the system of specified type. E.g.:
     *
     * ```js
     * adapter.getForeignObjects('hm-rega.0.*', 'state', ['rooms', 'functions'], function (err, objs) {
     *   if (err) adapter.log.error('Cannot get object: ' + err);
     *   // objs look like:
     *   // {
     *   //    "hm-rega.0.ABC0000.1.STATE": {
     *   //        common: {...},
     *   //        native: {},
     *   //        type: 'state',
     *   //        enums: {
     *   //           'enums.rooms.livingroom': 'Living room',
     *   //           'enums.functions.light': 'Light'
     *   //       }
     *   //    },
     *   //    "hm-rega.0.ABC0000.2.STATE": {
     *   //        common: {...},
     *   //        native: {},
     *   //        type: 'state',
     *   //        enums: {
     *   //           'enums.rooms.sleepingroom': 'Sleeping room',
     *   //           'enums.functions.window': 'Windows'
     *   //       }
     *   //    }
     * }
     * ```
     *
     * @param pattern object ID/wildcards
     * @param type type of object: 'state', 'channel' or 'device'. Default - 'state'
     * @param enums object ID, that must be overwritten or created.
     * @param options optional user context
     * @param callback return result
     *        ```js
     *            function (err, obj) {
     *              if (err) adapter.log.error('Cannot get object: ' + err);
     *            }
     *        ```
     */
    getForeignObjects(
        pattern: unknown,
        type?: unknown,
        enums?: unknown,
        options?: unknown,
        callback?: unknown,
    ): Promise<ioBroker.NonNullCallbackReturnTypeOf<ioBroker.GetObjectsCallback> | void> {
        if (typeof options === 'function') {
            callback = options;
            options = null;
        }

        if (typeof enums === 'function') {
            callback = enums;
            enums = undefined;
        }
        if (typeof type === 'function') {
            callback = type;
            type = undefined;
        }
        if (typeof type === 'object') {
            options = type;
            type = undefined;
        }
        if (typeof enums === 'object' && !Array.isArray(enums)) {
            options = enums;
            enums = undefined;
        }

        Validator.assertOptionalCallback(callback, 'callback');

        Validator.assertPattern(pattern, 'pattern');

        if (type !== undefined) {
            Validator.assertString(type, 'type');
        }

        if (options !== null && options !== undefined) {
            Validator.assertObject(options, 'options');
        }

        return this._getForeignObjects({
            pattern,
            type,
            enums: enums as ioBroker.EnumList | undefined,
            options,
            callback,
        });
    }

    private async _getForeignObjects(
        _options: InternalGetObjectsOptions,
    ): Promise<ioBroker.NonNullCallbackReturnTypeOf<ioBroker.GetObjectsCallback> | void> {
        const { options, callback, type, pattern, enums } = _options;

        if (!this.#objects) {
            this._logger.info(
                `${this.namespaceLog} getForeignObjects not processed because Objects database not connected`,
            );
            return tools.maybeCallbackWithError(callback, tools.ERRORS.ERROR_DB_CLOSED);
        }

        let objs: (ioBroker.AnyObject | null)[];

        if (Array.isArray(pattern)) {
            try {
                objs = await this.#objects.getObjects(pattern, options);
            } catch (e) {
                return tools.maybeCallbackWithError(callback, e);
            }
        } else {
            let params: ioBroker.GetObjectViewParams = {};

            if (pattern && pattern !== '*') {
                params = {
                    startkey: pattern.replace(/\*/g, ''),
                    endkey: pattern.replace(/\*/g, '\u9999'),
                };
            }

            try {
                const res = await this.#objects.getObjectView('system', type || 'state', params, options);
                objs = res.rows.map(row => row.value);
            } catch (e) {
                return tools.maybeCallbackWithError(callback, e);
            }
        }

        // don't forget that enums returns names in row[x].id and not IDs, you can find id in rows[x].value._id
        let _enums;
        try {
            _enums = await this.getEnumsAsync(enums);
        } catch (e) {
            this._logger.warn(`Cannot get enums on getForeignObjects: ${e.message}`);
        }

        const list: Record<string, ioBroker.AnyObject> = {};

        for (let i = 0; i < objs.length; i++) {
            const obj = objs[i];
            if (!obj) {
                // It is not so important warning, so print it as debug
                this._logger.debug(
                    `${this.namespaceLog} getEnums(${JSON.stringify(
                        enums,
                    )}) returned an enum without a value at index ${i}, obj - ${JSON.stringify(obj)}`,
                );
                continue;
            }

            const id: string = obj._id;
            list[id] = obj;
            if (_enums && id) {
                // get device or channel of this state and check it too
                const parts = id.split('.');
                parts.splice(parts.length - 1, 1);
                const channel = parts.join('.');
                parts.splice(parts.length - 1, 1);
                const device = parts.join('.');

                list[id].enums = {};
                for (const _enum of Object.values(_enums)) {
                    for (const [enumID, enumObj] of Object.entries(_enum)) {
                        if (!enumObj?.common?.members) {
                            continue;
                        }

                        if (
                            enumObj.common.members.includes(id) ||
                            enumObj.common.members.includes(channel) ||
                            enumObj.common.members.includes(device)
                        ) {
                            list[id].enums[enumID] = enumObj.common.name;
                        }
                    }
                }
            }
            // remove protectedNative if not admin, not cloud or not own adapter
            if (
                obj &&
                'protectedNative' in obj &&
                Array.isArray(obj.protectedNative) &&
                obj.native &&
                id &&
                id.startsWith('system.adapter.') &&
                !NO_PROTECT_ADAPTERS.includes(this.name) &&
                this.name !== id.split('.')[2]
            ) {
                for (const attr of obj.protectedNative) {
                    deleteObjectAttribute(obj.native, attr);
                }
            }
        }
        return tools.maybeCallbackWithError(callback, null, list);
    }

    // external signature
    /**
     * Find any object by name or ID.
     *
     * @param idOrName exactly object ID or name (without namespace)
     * @param type optional `common.type` of state: 'number', 'string', 'boolean', 'file', ...
     * @param callback return result
     */
    findForeignObject(idOrName: string, type: ioBroker.CommonType | null, callback: ioBroker.FindObjectCallback): void;
    /**
     * Find any object by name or ID.
     *
     * @param idOrName exactly object ID or name (without namespace)
     * @param type optional `common.type` of state: 'number', 'string', 'boolean', 'file', ...
     * @param options optional user context
     * @param callback return result
     */
    findForeignObject(
        idOrName: string,
        type: ioBroker.CommonType | null,
        options: {
            user?: `system.user.${string}`;
            language?: ioBroker.Languages;
            /** This can be set to true to disable permission checks if they were already checked otherwise. Use it with caution! */
            checked?: boolean;
            /** Search only within the states, that belongs to this user */
            limitToOwnerRights?: boolean;
        },
        callback: ioBroker.FindObjectCallback,
    ): void;

    /**
     * Find any object by name or ID.
     *
     * Find an object by the exact name or ID.
     *
     * @param id exactly object ID (without namespace)
     * @param type optional `common.type` of state: 'number', 'string', 'boolean', 'file', ...
     * @param options optional user context
     * @param callback return result
     *        ```js
     *            adapter.findForeignObject('Some name', function (err, id, name) {
     *              if (err) adapter.log.error('Cannot get object: ' + err);
     *              adapter.log.debug('ID of object with name "' + name + '" is "' + id + '"');
     *            }
     *        ```
     */
    findForeignObject(id: unknown, type: unknown, options: unknown, callback?: unknown): any {
        if (typeof options === 'function') {
            callback = options;
            options = null;
        }
        if (typeof type === 'function') {
            callback = type;
            type = null;
        }

        Validator.assertCallback(callback, 'callback');
        if (type !== null) {
            Validator.assertString(type, 'type');
        }
        if (options !== null && options !== undefined) {
            Validator.assertObject(options, 'options');
        }

        if (!this.#objects) {
            this._logger.info(
                `${this.namespaceLog} findForeignObject not processed because Objects database not connected`,
            );
            return tools.maybeCallbackWithError(callback, tools.ERRORS.ERROR_DB_CLOSED);
        }

        try {
            this._utils.validateId(id as string, true, null);
        } catch (e) {
            return tools.maybeCallbackWithError(callback, e);
        }

        this.#objects.findObject(id as string, type as ioBroker.CommonType | null, options || {}, callback);
    }

    /**
     * Find an object by the exact name or ID.
     *
     * @param id exactly object ID (without a namespace)
     * @param type optional `common.type` of the state: 'number', 'string', 'boolean', 'file', ...
     * @param options optional user context with language
     * @param options.user current user
     * @param options.language language in which the search must be done for multi-language names
     * @returns if the object was found by ID it will return id and may be the multi-language name it exists. If the object was found by name it will return id and the multi-language name. If the object was not found, it will return only name that was searched for.
     */
    findForeignObjectAsync(
        id: string,
        type: ioBroker.CommonType | null,
        options?: { user?: `system.user.${string}`; language?: ioBroker.Languages },
    ): Promise<{ id?: string; name: ioBroker.StringOrTranslated }> {
        return new Promise<{ id?: string; name: ioBroker.StringOrTranslated }>((resolve, reject) =>
            this.findForeignObject(
                id,
                type,
                options || {},
                (err, id?: string, name?: ioBroker.StringOrTranslated): void => {
                    if (err) {
                        reject(err);
                    } else {
                        // if not error, name cannot be undefined
                        resolve(id ? { id, name: name! } : { name: name! });
                    }
                },
            ),
        );
    }

    // external signatures
    /**
     * Get any object.
     *
     * @param id exactly object ID (with namespace)
     * @param callback return result
     */
    getForeignObject<T extends string>(id: T, callback: ioBroker.GetObjectCallback<T>): void;
    /**
     * Get any object.
     *
     * @param id exactly object ID (with namespace)
     * @param options optional user context
     * @param callback return result
     */
    getForeignObject<T extends string>(
        id: T,
        options: { user?: ioBroker.ObjectIDs.User } | null | undefined,
        callback: ioBroker.GetObjectCallback<T>,
    ): void;

    /**
     * Get any object.
     *
     * ID must be specified with namespace.
     *
     * @param id exactly object ID (with namespace)
     * @param options optional user context
     * @param callback return result
     *        ```js
     *            function (err, obj) {
     *              if (err) adapter.log.error('Cannot get object: ' + err);
     *            }
     *        ```
     */
    getForeignObject(
        id: unknown,
        options: unknown,
        callback?: unknown,
    ): void | Promise<void | ioBroker.AnyObject | null> {
        if (typeof options === 'function') {
            callback = options;
            options = null;
        }

        Validator.assertOptionalCallback(callback, 'callback');
        if (options !== undefined && options !== null) {
            Validator.assertObject(options, 'options');
        }

        try {
            this._utils.validateId(id as string, true, options);
        } catch (e) {
            return tools.maybeCallbackWithError(callback, e);
        }

        return this._getForeignObject({ id: id as string, options, callback });
    }

    private async _getForeignObject(options: InternalGetObjectOptions): Promise<void | ioBroker.AnyObject | null> {
        if (!this.#objects) {
            this._logger.info(
                `${this.namespaceLog} getForeignObject not processed because Objects database not connected`,
            );
            return tools.maybeCallbackWithError(options.callback, tools.ERRORS.ERROR_DB_CLOSED);
        }

        try {
            const obj = await this.#objects.getObjectAsync(options.id, options.options);
            // remove protectedNative if not admin, not cloud or not own adapter
            if (
                obj?.native &&
                'protectedNative' in obj &&
                Array.isArray(obj.protectedNative) &&
                obj._id?.startsWith('system.adapter.') &&
                !NO_PROTECT_ADAPTERS.includes(this.name) &&
                this.name !== obj._id.split('.')[2]
            ) {
                for (const attr of obj.protectedNative) {
                    deleteObjectAttribute(obj.native, attr);
                }
            }

            return tools.maybeCallbackWithError(options.callback, null, obj);
        } catch (e) {
            return tools.maybeCallbackWithError(options.callback, e);
        }
    }

    /**
     * Delete an object of this instance.
     *
     * @param id exactly object ID (without namespace)
     * @param callback return result
     */
    delObject(id: string, callback?: ioBroker.ErrorCallback): void;
    /**
     * Delete an object of this instance.
     *
     * @param id exactly object ID (without namespace)
     * @param options optional user context. E.g. recursive option could be true
     * @param callback return result
     */
    delObject(id: string, options?: ioBroker.DelObjectOptions | null, callback?: ioBroker.ErrorCallback): void;

    /**
     * Delete an object of this instance.
     *
     * It is not required to provide the adapter namespace, because it will automatically be added.
     * E.g. to delete "adapterName.X.myObject", only "myObject" is required as ID.
     *
     * The corresponding state will be deleted too if the object has type "state".
     *
     * @param id exactly object ID (without namespace)
     * @param options optional user context. E.g. recursive option could be true
     * @param callback return result
     *        ```js
     *            function (err) {
     *              if (err) adapter.log.error('Cannot delete object: ' + err);
     *            }
     *        ```
     */
    delObject(id: unknown, options: unknown, callback?: unknown): any {
        Validator.assertString(id, 'id');

        // delObject does the same as delForeignObject, but fixes the ID first
        id = this._utils.fixId(id);

        // @ts-expect-error we have ensured that it is string for the rest the method will validate again
        this.delForeignObject(id, options, callback);
    }

    private async _deleteObjects(
        tasks: { id: string; state?: boolean }[],
        options?: { user?: ioBroker.ObjectIDs.User } | null,
        cb?: () => void,
    ): Promise<void> {
        if (!tasks?.length) {
            return tools.maybeCallback(cb);
        }
        try {
            for (const task of tasks) {
                await new Promise<void>((resolve, reject) =>
                    this.#objects!.delObject(task.id, options, err => {
                        err ? reject(err) : resolve();
                    }),
                );
                if (task.state) {
                    try {
                        await this.delForeignStateAsync(task.id, options);
                    } catch (e) {
                        this._logger.warn(`${this.namespaceLog} Could not remove state of ${task.id}: ${e.message}`);
                    }
                }
                try {
                    await tools.removeIdFromAllEnums(this.#objects, task.id, this.enums);
                } catch (e) {
                    this._logger.warn(`${this.namespaceLog} Could not remove ${task.id} from enums: ${e.message}`);
                }
            }
        } catch (err) {
            return tools.maybeCallbackWithError(cb, err);
        }
        return tools.maybeCallback(cb);
    }

    /**
     * Delete any object.
     *
     * @param id exactly object ID (with namespace)
     * @param callback return result
     */
    delForeignObject(id: string, callback?: ioBroker.ErrorCallback): void;
    /**
     * Delete any object.
     *
     * @param id exactly object ID (with namespace)
     * @param options optional user context or `{ recursive: true }` to delete all underlying objects
     * @param callback return result
     */
    delForeignObject(id: string, options: ioBroker.DelObjectOptions, callback?: ioBroker.ErrorCallback): void;

    /**
     * Delete any object.
     *
     * The full ID with namespace must be specified. The corresponding state will be deleted too if the object has type "state".
     *
     * @param id exactly object ID (with namespace)
     * @param options optional user context or `{ recursive: true }` to delete all underlying objects
     * @param callback return result
     *        ```js
     *            function (err) {
     *              if (err) adapter.log.error('Cannot delete object: ' + err);
     *            }
     *        ```
     */
    delForeignObject(id: unknown, options: unknown, callback?: unknown): any {
        if (typeof options === 'function') {
            callback = options;
            options = null;
        }

        Validator.assertString(id, 'id');
        Validator.assertOptionalCallback(callback, 'callback');
        if (options !== undefined && options !== null) {
            Validator.assertObject(options, 'options');
        }

        if (!this.#objects) {
            this._logger.info(
                `${this.namespaceLog} delForeignObject not processed because Objects database not connected`,
            );
            return tools.maybeCallbackWithError(callback, tools.ERRORS.ERROR_DB_CLOSED);
        }

        try {
            this._utils.validateId(id, true, options);
        } catch (e) {
            return tools.maybeCallbackWithError(callback, e);
        }

        if (options !== null && options !== undefined) {
            Validator.assertObject(options, 'options');
        }

        Validator.assertOptionalCallback(callback, 'callback');

        return this._delForeignObject({ id, options, callback });
    }

    private _delForeignObject(_options: InternalDelObjectOptions): void {
        const { id, options, callback } = _options;

        // If recursive deletion of all underlying objects, including id
        if (options?.recursive) {
            // read object itself
            this.#objects!.getObject(id, options, (err, obj) => {
                const tasks =
                    obj && (!obj.common || !obj.common.dontDelete) ? [{ id, state: obj.type === 'state' }] : [];

                const selector = { startkey: `${id}.`, endkey: `${id}.\u9999` };
                // read all underlying states
                this.#objects!.getObjectList(selector, options, (err, res) => {
                    res?.rows.forEach(
                        (item: ioBroker.GetObjectListItem<ioBroker.Object>) =>
                            !tasks.find(task => task.id === item.id) &&
                            !item.value?.common?.dontDelete && // exclude objects with dontDelete flag
                            tasks.push({ id: item.id, state: item.value?.type === 'state' }),
                    );
                    return this._deleteObjects(tasks, options, callback);
                });
            });
        } else {
            this.#objects!.getObject(id, options, async (err, obj) => {
                if (err) {
                    return tools.maybeCallbackWithError(callback, err);
                }
                if (obj) {
                    // do not allow deletion of objects with dontDelete flag
                    if (obj.common?.dontDelete) {
                        return tools.maybeCallbackWithError(callback, new Error('not deletable'));
                    }

                    try {
                        await this.#objects!.delObject(obj._id, options);
                    } catch (e) {
                        return tools.maybeCallbackWithError(callback, e);
                    }
                    if (obj.type === 'state') {
                        try {
                            await this.delForeignStateAsync(id, options);
                        } catch {
                            // Ignore
                        }
                    }
                    try {
                        await tools.removeIdFromAllEnums(this.#objects, id, this.enums);
                    } catch (e) {
                        return tools.maybeCallbackWithError(callback, e);
                    }
                }
                return tools.maybeCallback(callback);
            });
        }
    }

    // external signatures
    /**
     * Subscribe for the changes of objects in this instance.
     *
     * @param pattern pattern like 'channel.*' or '*' (all objects of this adapter) - without namespaces
     * @param callback optional returns result
     */
    subscribeObjects(pattern: Pattern, callback?: ioBroker.ErrorCallback): void;
    /**
     * Subscribe for the changes of objects in this instance.
     *
     * @param pattern pattern like 'channel.*' or '*' (all objects of this adapter) - without namespaces
     * @param options optional user context
     * @param callback optional returns result
     */
    subscribeObjects(
        pattern: Pattern,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
        callback?: ioBroker.ErrorCallback,
    ): void;

    /**
     * Subscribe for the changes of objects in this instance.
     *
     * @param pattern pattern like 'channel.*' or '*' (all objects of this adapter) - without namespaces
     * @param options optional user context
     * @param callback optional returns result
     *        ```js
     *            function (err) {
     *              if (err) adapter.log.error('Cannot subscribe object: ' + err);
     *            }
     *        ```
     */
    subscribeObjects(pattern: unknown, options: unknown, callback?: unknown): any {
        if (typeof options === 'function') {
            callback = options;
            options = undefined;
        }

        Validator.assertOptionalCallback(callback, 'callback');
        Validator.assertPattern(pattern, 'pattern');
        if (options !== null && options !== undefined) {
            Validator.assertObject(options, 'options');
        }

        const cb = callback as ioBroker.ErrorCallback | undefined;
        this.#subscriptions
            .subscribeObjects(pattern, options as { user?: ioBroker.ObjectIDs.User } | null | undefined)
            .then(
                () => cb?.(),
                (err: Error) => cb?.(err),
            );
    }

    /**
     * Unsubscribe on the changes of objects in this instance.
     *
     * @param pattern pattern like 'channel.*' or '*' (all objects) - without namespaces
     * @param callback optional returns result
     */
    unsubscribeObjects(pattern: Pattern, callback?: ioBroker.ErrorCallback): void;
    /**
     * Unsubscribe on the changes of objects in this instance.
     *
     * @param pattern pattern like 'channel.*' or '*' (all objects) - without namespaces
     * @param options optional user context
     * @param callback optional returns result
     */
    unsubscribeObjects(
        pattern: Pattern,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
        callback?: ioBroker.ErrorCallback,
    ): void;

    /**
     * Unsubscribe on the changes of objects in this instance.
     *
     * @param pattern pattern like 'channel.*' or '*' (all objects) - without namespaces
     * @param options optional user context
     * @param callback optional returns result
     *        ```js
     *            function (err) {
     *              if (err) adapter.log.error('Cannot unsubscribe object: ' + err);
     *            }
     *        ```
     */
    unsubscribeObjects(pattern: unknown, options: unknown, callback?: unknown): any {
        if (typeof options === 'function') {
            callback = options;
            options = undefined;
        }

        Validator.assertOptionalCallback(callback, 'callback');
        Validator.assertPattern(pattern, 'pattern');
        if (options !== null && options !== undefined) {
            Validator.assertObject(options, 'options');
        }

        const cb = callback as ioBroker.ErrorCallback | undefined;
        this.#subscriptions
            .unsubscribeObjects(pattern, options as { user?: ioBroker.ObjectIDs.User } | null | undefined)
            .then(
                () => cb?.(),
                (err: Error) => cb?.(err),
            );
    }

    // external signatures
    /**
     * Subscribe for the changes of objects in any instance.
     *
     * @param pattern pattern like 'channel.*' or '*' (all objects) - without namespaces. You can use array of patterns
     * @param callback optional returns result
     */
    subscribeForeignObjects(pattern: string | string[], callback?: ioBroker.ErrorCallback): void;
    /**
     * Subscribe for the changes of objects in any instance.
     *
     * @param pattern pattern like 'channel.*' or '*' (all objects) - without namespaces. You can use array of patterns
     * @param options optional user context
     * @param callback optional returns result
     */
    subscribeForeignObjects(
        pattern: string | string[],
        options?: { user?: ioBroker.ObjectIDs.User } | null,
        callback?: ioBroker.ErrorCallback,
    ): void;

    /**
     * Subscribe for the changes of objects in any instance.
     *
     * @param pattern pattern like 'channel.*' or '*' (all objects) - without namespaces. You can use array of patterns
     * @param options optional user context
     * @param callback optional returns result
     *        ```js
     *            function (err) {
     *              if (err) adapter.log.error('Cannot subscribe object: ' + err);
     *            }
     *        ```
     */
    subscribeForeignObjects(pattern: unknown, options: unknown, callback?: unknown): any {
        if (typeof options === 'function') {
            callback = options;
            options = undefined;
        }

        Validator.assertOptionalCallback(callback, 'callback');
        Validator.assertPattern(pattern, 'pattern');
        if (options !== null && options !== undefined) {
            Validator.assertObject(options, 'options');
        }

        const cb = callback as ioBroker.ErrorCallback | undefined;
        this.#subscriptions
            .subscribeForeignObjects(pattern, options as { user?: ioBroker.ObjectIDs.User } | null | undefined)
            .then(
                () => cb?.(),
                (err: Error) => cb?.(err),
            );
    }

    // external signatures
    /**
     * Unsubscribe for the patterns on all objects.
     *
     * @param pattern pattern like 'channel.*' or '*' (all objects) - without namespaces
     * @param callback optional returns result
     */
    unsubscribeForeignObjects(pattern: string | string[], callback?: ioBroker.ErrorCallback): void;
    /**
     * Unsubscribe for the patterns on all objects.
     *
     * @param pattern pattern like 'channel.*' or '*' (all objects) - without namespaces
     * @param options optional user context
     * @param callback optional returns result
     */
    unsubscribeForeignObjects(
        pattern: string | string[],
        options?: { user?: ioBroker.ObjectIDs.User } | null,
        callback?: ioBroker.ErrorCallback,
    ): void;

    /**
     * Unsubscribe for the patterns on all objects.
     *
     * @param pattern pattern like 'channel.*' or '*' (all objects) - without namespaces
     * @param options optional user context
     * @param callback optional returns result
     *        ```js
     *            function (err) {
     *              if (err) adapter.log.error('Cannot unsubscribe object: ' + err);
     *            }
     *        ```
     */
    unsubscribeForeignObjects(pattern: unknown, options: unknown, callback?: unknown): any {
        if (typeof options === 'function') {
            callback = options;
            options = undefined;
        }
        if (!pattern) {
            pattern = '*';
        }

        Validator.assertOptionalCallback(callback, 'callback');
        Validator.assertPattern(pattern, 'pattern');
        if (options !== null && options !== undefined) {
            Validator.assertObject(options, 'options');
        }

        const cb = callback as ioBroker.ErrorCallback | undefined;
        this.#subscriptions
            .unsubscribeForeignObjects(pattern, options as { user?: ioBroker.ObjectIDs.User } | null | undefined)
            .then(
                () => cb?.(),
                (err: Error) => cb?.(err),
            );
    }

    // external signatures
    /**
     * Subscribe for the changes of files in specific instance.
     *
     * @param id adapter ID like 'vis-2.0' or 'vis-2.admin'
     * @param pattern pattern like 'channel.*' or '*' (all files) - without namespaces. You can use array of patterns
     * @param options optional user context
     */
    subscribeForeignFiles(id: string, pattern: string | string[], options?: unknown): Promise<void>;

    /**
     * Subscribe for the changes of files in specific instance.
     *
     * @param id adapter ID like 'vis-2.0' or 'vis-2.admin'
     * @param pattern pattern like 'channel.*' or '*' (all files) - without namespaces. You can use array of patterns
     * @param options optional user context
     */
    subscribeForeignFiles(id: unknown, pattern: unknown, options?: unknown): Promise<void> {
        Validator.assertString(id, 'id');
        Validator.assertPattern(pattern, 'pattern');
        if (options !== null && options !== undefined) {
            Validator.assertObject(options, 'options');
        }

        return this.#subscriptions.subscribeForeignFiles(
            id,
            pattern,
            options as { user?: ioBroker.ObjectIDs.User } | null | undefined,
        );
    }

    // external signatures
    /**
     * Unsubscribe for the changes of files on specific instance.
     *
     * @param id adapter ID like 'vis-2.0' or 'vis-2.admin'
     * @param pattern pattern like 'channel.*' or '*' (all objects) - without namespaces
     * @param options optional user context
     */
    unsubscribeForeignFiles(id: string, pattern: string | string[], options?: unknown): Promise<void>;

    /**
     * Unsubscribe for the changes of files on specific instance.
     *
     * @param id adapter ID like 'vis-2.0' or 'vis-2.admin'
     * @param pattern pattern like 'channel.*' or '*' (all objects) - without namespaces
     * @param options optional user context
     */
    unsubscribeForeignFiles(id: unknown, pattern: unknown, options?: unknown): Promise<void> {
        if (!pattern) {
            pattern = '*';
        }

        Validator.assertString(id, 'id');
        Validator.assertPattern(pattern, 'pattern');
        if (options !== null && options !== undefined) {
            Validator.assertObject(options, 'options');
        }

        return this.#subscriptions.unsubscribeForeignFiles(
            id,
            pattern,
            options as { user?: ioBroker.ObjectIDs.User } | null | undefined,
        );
    }

    // external signatures
    /**
     * Same as {@link AdapterClass.setObject}, but with check if the object exists.
     *
     * @param id object ID, that must be overwritten or created.
     * @param obj new object
     * @param callback return result
     */
    setObjectNotExists(
        id: string,
        obj: ioBroker.SettableObject,
        callback?: ioBroker.SetObjectCallback,
    ): Promise<void | ioBroker.CallbackReturnTypeOf<ioBroker.SetObjectCallback>> | void;
    /**
     * Same as {@link AdapterClass.setObject}, but with check if the object exists.
     *
     * @param id object ID, that must be overwritten or created.
     * @param obj new object
     * @param options optional user context
     * @param callback return result
     */
    setObjectNotExists(
        id: string,
        obj: ioBroker.SettableObject,
        options?: { user?: ioBroker.ObjectIDs.User; preserve?: { [key: string]: boolean } } | null,
        callback?: ioBroker.SetObjectCallback,
    ): Promise<void | ioBroker.CallbackReturnTypeOf<ioBroker.SetObjectCallback>> | void;
    /**
     * Same as {@link AdapterClass.setObject}, but with check if the object exists.
     *
     * Only Ids that belong to this adapter can be modified. So the function automatically adds "adapter.X." to ID.
     * New object will be created only if no object exists with such ID.
     *
     * @param id object ID, that must be overwritten or created.
     * @param obj new object
     * @param options optional user context
     * @param callback return result
     *        ```js
     *            function (err, obj) {
     *              // obj is {id: id}
     *              if (err) adapter.log.error('Cannot write object: ' + err);
     *            }
     *        ```
     */
    setObjectNotExists(
        id: unknown,
        obj: unknown,
        options?: unknown,
        callback?: unknown,
    ): Promise<void | ioBroker.CallbackReturnTypeOf<ioBroker.SetObjectCallback>> | void {
        if (typeof options === 'function') {
            callback = options;
            options = null;
        }

        Validator.assertOptionalCallback(callback, 'callback');
        if (options !== undefined && options !== null) {
            Validator.assertObject(options, 'options');
        }

        Validator.assertObject(obj, 'obj');

        try {
            this._utils.validateId(id as string, false, null);
        } catch (e) {
            return tools.maybeCallbackWithError(callback, e);
        }

        return this._setObjectNotExists({
            id: this.fixForbiddenCharsInId(this._utils.fixId(id as string)),
            obj: obj as any,
            options,
            callback,
        });
    }

    private async _setObjectNotExists(
        options: InternalSetObjectOptions,
    ): Promise<void | ioBroker.CallbackReturnTypeOf<ioBroker.SetObjectCallback>> {
        if (!this.#objects) {
            this._logger.info(
                `${this.namespaceLog} setObjectNotExists not processed because Objects database not connected`,
            );
            return tools.maybeCallbackWithError(options.callback, tools.ERRORS.ERROR_DB_CLOSED);
        }

        if ('children' in options.obj || 'parent' in options.obj) {
            this._logger.warn(`${this.namespaceLog} Do not use parent or children for ${options.id}`);
        }

        // check if object already exists
        let objExists;
        try {
            objExists = await this.#objects.objectExists(options.id, options.options);
        } catch (e) {
            return tools.maybeCallbackWithError(
                options.callback,
                `Could not check object existence of ${options.id}: ${e.message}`,
            );
        }

        if (objExists === false) {
            if (!options.obj.from) {
                options.obj.from = `system.adapter.${this.namespace}`;
            }
            if (!options.obj.user) {
                options.obj.user = (options.options ? options.options.user : '') || SYSTEM_ADMIN_USER;
            }
            if (!options.obj.ts) {
                options.obj.ts = Date.now();
            }

            return this._setObjectWithDefaultValue(options.id, options.obj, null, options.callback);
        }
        return tools.maybeCallbackWithError(options.callback, null);
    }

    // external signatures
    /**
     * Same as {@link AdapterClass.setForeignObject}, but with check if the object exists.
     *
     * @param id object ID, that must be overwritten or created.
     * @param obj new object
     * @param callback return result
     */
    setForeignObjectNotExists<T extends string>(
        id: T,
        obj: ioBroker.SettableObject<ioBroker.ObjectIdToObjectType<T, 'write'>>,
        callback?: ioBroker.SetObjectCallback,
    ): void;
    /**
     * Same as {@link AdapterClass.setForeignObject}, but with check if the object exists.
     *
     * @param id object ID, that must be overwritten or created.
     * @param obj new object
     * @param options optional user context
     * @param callback return result
     */
    setForeignObjectNotExists<T extends string>(
        id: T,
        obj: ioBroker.SettableObject<ioBroker.ObjectIdToObjectType<T, 'write'>>,
        options?: { user?: ioBroker.ObjectIDs.User; preserve?: { [key: string]: boolean } } | null,
        callback?: ioBroker.SetObjectCallback,
    ): void;

    /**
     * Same as {@link AdapterClass.setForeignObject}, but with check if the object exists.
     *
     * ID must be specified as a full name with adapter namespace. E.g "hm-rpc.0.ABC98989.1.STATE".
     * New object will be created only if no object exists with such ID.
     *
     * @param id object ID, that must be overwritten or created.
     * @param obj new object
     * @param options user context
     * @param callback return result
     *        ```js
     *            function (err, obj) {
     *              // obj is {id: id}
     *              if (err) adapter.log.error('Cannot write object: ' + err);
     *            }
     *        ```
     */
    setForeignObjectNotExists(
        id: unknown,
        obj: unknown,
        options?: unknown,
        callback?: unknown,
    ): Promise<ioBroker.CallbackReturnTypeOf<ioBroker.SetObjectCallback> | void> {
        if (typeof options === 'function') {
            callback = options;
            options = null;
        }

        Validator.assertString(id, 'id');
        Validator.assertObject(obj, 'obj');
        if (options !== null && options !== undefined) {
            Validator.assertObject(options, 'options');
        }

        Validator.assertOptionalCallback(callback, 'callback');

        return this._setForeignObjectNotExists({ id, obj: obj as ioBroker.SettableObject, options, callback });
    }

    private async _setForeignObjectNotExists(
        _options: InternalSetObjectOptions,
    ): Promise<ioBroker.CallbackReturnTypeOf<ioBroker.SetObjectCallback> | void> {
        const { id, obj, options, callback } = _options;

        if (!this.#objects) {
            this._logger.info(
                `${this.namespaceLog} setForeignObjectNotExists not processed because Objects database not connected`,
            );
            return tools.maybeCallbackWithError(callback, tools.ERRORS.ERROR_DB_CLOSED);
        }

        try {
            this._utils.validateId(id, true, null);
        } catch (e) {
            return tools.maybeCallbackWithError(callback, e);
        }

        // check if the object exists
        let objExists;
        try {
            objExists = await this.#objects.objectExists(id, options || {});
        } catch (e) {
            return tools.maybeCallbackWithError(callback, `Could not check object existence of ${id}: ${e.message}`);
        }

        if (objExists === false) {
            if (!obj.from) {
                obj.from = `system.adapter.${this.namespace}`;
            }
            if (!obj.user) {
                obj.user = options?.user || SYSTEM_ADMIN_USER;
            }
            if (!obj.ts) {
                obj.ts = Date.now();
            }

            return this._setObjectWithDefaultValue(id, obj, null, callback);
        }
        return tools.maybeCallbackWithError(callback, null);
    }

    private _DCS2ID(device: string, channel: string, stateOrPoint?: boolean | string): string {
        let id = '';
        if (device) {
            id += device;
        }
        if (channel) {
            id += (id ? '.' : '') + channel;
        }

        if (typeof stateOrPoint === 'string') {
            if (stateOrPoint) {
                id += (id ? '.' : '') + stateOrPoint;
            }
        } else if (stateOrPoint === true && id) {
            id += '.';
        }
        return id;
    }

    // external signatures
    /** @deprecated use `this.extendObject` instead */
    createDevice(deviceName: string, callback?: ioBroker.SetObjectCallback): void;
    /** @deprecated use `this.extendObject` instead */
    createDevice(
        deviceName: string,
        common: Partial<ioBroker.DeviceCommon>,
        callback?: ioBroker.SetObjectCallback,
    ): void;
    /** @deprecated use `this.extendObject` instead */
    createDevice(
        deviceName: string,
        common: Partial<ioBroker.DeviceCommon>,
        native: Record<string, any>,
        callback?: ioBroker.SetObjectCallback,
    ): void;
    /** @deprecated use `this.extendObject` instead */
    createDevice(
        deviceName: string,
        common: Partial<ioBroker.DeviceCommon>,
        native: Record<string, any>,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
        callback?: ioBroker.SetObjectCallback,
    ): void;

    /**
     * @param deviceName the name of the device
     * @param common the common section of the device object
     * @param _native the native section of the device object
     * @param options optional user context
     * @param callback return result
     * @deprecated use `this.extendObject` instead
     */
    createDevice(deviceName: unknown, common: unknown, _native?: unknown, options?: unknown, callback?: unknown): any {
        this._logger.info(
            `${this.namespaceLog} Method "createDevice" is deprecated and will be removed in js-controller 8.x, use "extendObject/setObjectNotExists" instead`,
        );

        if (typeof options === 'function') {
            callback = options;
            options = null;
        }
        if (!deviceName) {
            this._logger.error(`${this.namespaceLog} Try to create device with empty name!`);
            return;
        }
        if (typeof _native === 'function') {
            callback = _native;
            _native = {};
        }
        if (typeof common === 'function') {
            callback = common;
            common = {};
        }

        Validator.assertOptionalCallback(callback, 'callback');
        Validator.assertString(deviceName, 'deviceName');
        if (_native !== undefined && _native !== null) {
            Validator.assertObject(_native, '_native');
        }

        return this._createDevice({
            common: common as Partial<ioBroker.DeviceCommon>,
            deviceName,
            _native,
            callback,
            options: options as { user?: ioBroker.ObjectIDs.User } | null | undefined,
        });
    }

    private _createDevice(_options: InternalCreateDeviceOptions): void {
        let { common, deviceName, _native } = _options;
        const { callback, options } = _options;
        common ||= {};
        common.name ||= deviceName;

        deviceName = deviceName.replace(FORBIDDEN_CHARS, '_').replace(/\./g, '_');
        _native = _native || {};

        const createResult = this.setObjectNotExists(
            deviceName,
            {
                type: 'device',
                common: common,
                native: _native,
            } as ioBroker.SettableDeviceObject,
            options,
            callback,
        );
        if (createResult instanceof Promise) {
            createResult.catch(e => this._logger.error(`${this.namespaceLog} Cannot create device: ${e.message}`));
        }
    }

    /** @deprecated use `this.extendObject` instead */
    createChannel(parentDevice: string, channelName: string, callback?: ioBroker.SetObjectCallback): void;
    /** @deprecated use `this.extendObject` instead */
    createChannel(
        parentDevice: string,
        channelName: string,
        roleOrCommon: string | Partial<ioBroker.ChannelCommon>,
        callback?: ioBroker.SetObjectCallback,
    ): void;
    /** @deprecated use `this.extendObject` instead */
    createChannel(
        parentDevice: string,
        channelName: string,
        roleOrCommon: string | Partial<ioBroker.ChannelCommon>,
        native: Record<string, any>,
        callback?: ioBroker.SetObjectCallback,
    ): void;
    /** @deprecated use `this.extendObject` instead */
    createChannel(
        parentDevice: string,
        channelName: string,
        roleOrCommon: string | Partial<ioBroker.ChannelCommon>,
        native: Record<string, any>,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
        callback?: ioBroker.SetObjectCallback,
    ): void;

    /**
     * Name of channel must be in format "channel"
     *
     * @param parentDevice the parent device name
     * @param channelName the name of the channel
     * @param roleOrCommon role string or the common section of the channel object
     * @param _native the native section of the channel object
     * @param options optional user context
     * @param callback return result
     * @deprecated use `this.extendObject` instead
     */
    createChannel(
        parentDevice: unknown,
        channelName: unknown,
        roleOrCommon?: unknown,
        _native?: unknown,
        options?: unknown,
        callback?: unknown,
    ): any {
        this._logger.info(
            `${this.namespaceLog} Method "createChannel" is deprecated and will be removed in js-controller 8.x, use "extendObject/setObjectNotExists" instead`,
        );

        if (typeof options === 'function') {
            callback = options;
            options = null;
        }
        if (!channelName) {
            throw new Error('Cannot create a channel without a name!');
        }

        if (typeof _native === 'function') {
            callback = _native;
            _native = {};
        }

        if (typeof roleOrCommon === 'function') {
            callback = roleOrCommon;
            roleOrCommon = undefined;
        }

        let common: ioBroker.ChannelCommon = {} as ioBroker.ChannelCommon;
        if (typeof roleOrCommon === 'string') {
            common = {
                name: '',
                role: roleOrCommon,
            };
        } else if (tools.isObject(roleOrCommon)) {
            common = roleOrCommon as ioBroker.ChannelCommon;
        }

        Validator.assertObject(common, 'common');
        Validator.assertString(channelName, 'channelName');
        Validator.assertString(parentDevice, 'parentDevice');
        Validator.assertOptionalCallback(callback, 'callback');

        common.name ||= channelName;

        if (parentDevice) {
            parentDevice = parentDevice.replace(FORBIDDEN_CHARS, '_').replace(/\./g, '_');
        }
        channelName = channelName.replace(FORBIDDEN_CHARS, '_').replace(/\./g, '_');
        // @ts-expect-error ts somehow loses types here
        channelName = this._DCS2ID(parentDevice, channelName);

        _native ||= {};

        const obj: ioBroker.ChannelObject = {
            _id: channelName as string,
            type: 'channel',
            common,
            native: _native as Record<string, any>,
        } as const;

        return this.setObjectNotExists(
            channelName as string,
            obj,
            options as { user?: ioBroker.ObjectIDs.User } | null | undefined,
            callback,
        );
    }

    /** @deprecated use `this.extendObject` instead */
    createState(
        parentDevice: string,
        parentChannel: string,
        stateName: string,
        callback?: ioBroker.SetObjectCallback,
    ): void;
    /** @deprecated use `this.extendObject` instead */
    createState(
        parentDevice: string,
        parentChannel: string,
        stateName: string,
        roleOrCommon: string | Partial<ioBroker.StateCommon>,
        callback?: ioBroker.SetObjectCallback,
    ): void;
    /** @deprecated use `this.extendObject` instead */
    createState(
        parentDevice: string,
        parentChannel: string,
        stateName: string,
        roleOrCommon: string | Partial<ioBroker.StateCommon>,
        native: Record<string, any>,
        callback?: ioBroker.SetObjectCallback,
    ): void;
    /** @deprecated use `this.extendObject` instead */
    createState(
        parentDevice: string,
        parentChannel: string,
        stateName: string,
        roleOrCommon: string | Partial<ioBroker.StateCommon>,
        native: Record<string, any>,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
        callback?: ioBroker.SetObjectCallback,
    ): void;

    /**
     * @param parentDevice the parent device name
     * @param parentChannel the parent channel name
     * @param stateName the name of the state
     * @param roleOrCommon role string or the common section of the state object
     * @param _native the native section of the state object
     * @param options optional user context
     * @param callback return result
     * @deprecated use `this.extendObject` instead
     */
    createState(
        parentDevice: unknown,
        parentChannel: unknown,
        stateName: unknown,
        roleOrCommon: unknown,
        _native?: unknown,
        options?: unknown,
        callback?: unknown,
    ): any {
        this._logger.info(
            `${this.namespaceLog} Method "createState" is deprecated and will be removed in js-controller 8.x, use "extendObject/setObjectNotExists" instead`,
        );

        if (typeof options === 'function') {
            callback = options;
            options = null;
        }
        if (!stateName) {
            throw new Error('Cannot create a state without a name!');
        }

        if (typeof _native === 'function') {
            callback = _native;
            _native = {};
        }

        if (typeof roleOrCommon === 'function') {
            callback = roleOrCommon;
            roleOrCommon = undefined;
        }

        let common: ioBroker.StateCommon = {} as ioBroker.StateCommon;
        if (typeof roleOrCommon === 'string') {
            common = {
                read: true,
                write: false,
                name: '',
                role: roleOrCommon,
                type: 'mixed',
            };
        } else if (tools.isObject(roleOrCommon)) {
            common = roleOrCommon as ioBroker.StateCommon;
        }

        _native ||= {};

        Validator.assertObject(common, 'common');
        Validator.assertString(stateName, 'stateName');
        Validator.assertString(parentDevice, 'parentDevice');
        Validator.assertString(parentChannel, 'parentChannel');
        Validator.assertOptionalCallback(callback, 'callback');
        Validator.assertObject(_native, '_native');
        if (options !== null && options !== undefined) {
            Validator.assertObject(options, 'options');
        }

        return this._createState({ parentDevice, parentChannel, callback, stateName, common, _native, options });
    }

    private _createState(_options: InternalCreateStateOptions): Promise<void> | void {
        const { _native, common, callback, options } = _options;
        let { parentChannel, parentDevice, stateName } = _options;

        common.name ||= stateName;

        common.read ??= true;
        common.write ??= false;

        if (!common.role) {
            this._logger.error(
                `${this.namespaceLog} Try to create state ${
                    parentDevice ? `${parentDevice}.` : ''
                }${parentChannel}.${stateName} without role`,
            );
            return;
        }

        if (parentDevice) {
            parentDevice = parentDevice.replace(FORBIDDEN_CHARS, '_').replace(/\./g, '_');
        }
        if (parentChannel) {
            parentChannel = parentChannel.replace(FORBIDDEN_CHARS, '_').replace(/\./g, '_');
        }
        stateName = stateName.replace(FORBIDDEN_CHARS, '_').replace(/\./g, '_');
        const id = this._utils.fixId({
            device: parentDevice,
            channel: parentChannel,
            state: stateName,
        });

        // Check min, max and def values for number
        if (common.type !== undefined && common.type === 'number') {
            let min = 0;
            let max = 0;
            let def = 0;
            let err;
            if (common.min !== undefined) {
                min = common.min;
                if (typeof min !== 'number') {
                    min = parseFloat(min);
                    if (isNaN(min)) {
                        err = `Wrong type of ${id}.common.min`;
                        this._logger.error(`${this.namespaceLog} ${err}`);
                        return tools.maybeCallbackWithError(callback, err);
                    }
                    common.min = min;
                }
            }
            if (common.max !== undefined) {
                max = common.max;
                if (typeof max !== 'number') {
                    max = parseFloat(max);
                    if (isNaN(max)) {
                        err = `Wrong type of ${id}.common.max`;
                        this._logger.error(`${this.namespaceLog} ${err}`);
                        return tools.maybeCallbackWithError(callback, err);
                    }
                    common.max = max;
                }
            }
            if (common.def !== undefined) {
                def = common.def;
                if (typeof def !== 'number') {
                    def = parseFloat(def);
                    if (isNaN(def)) {
                        err = new Error(`Wrong type of ${id}.common.def`);
                        this._logger.error(`${this.namespaceLog} ${err.message}`);
                        return tools.maybeCallbackWithError(callback, err);
                    }
                    common.def = def;
                }
            }
            if (common.min !== undefined && common.max !== undefined && min > max) {
                common.max = min;
                common.min = max;
            }
            if (common.def !== undefined && common.min !== undefined && def < min) {
                common.def = min;
            }
            if (common.def !== undefined && common.max !== undefined && def > max) {
                common.def = max;
            }
        }

        const stateResult = this.setObjectNotExists(
            id,
            {
                type: 'state',
                common: common as ioBroker.StateCommon,
                native: _native,
            },
            options,
            err => {
                if (err) {
                    return tools.maybeCallbackWithError(callback, err);
                }
                if (common.def !== undefined) {
                    this.getState(id, null, (err, state) => {
                        if (!state) {
                            if (common.defAck !== undefined) {
                                return this.setState(
                                    id,
                                    common.def,
                                    common.defAck,
                                    options,
                                    callback as ioBroker.SetStateCallback,
                                );
                            }
                            return this.setState(id, common.def, options, callback as ioBroker.SetStateCallback);
                        }
                        return tools.maybeCallback(callback);
                    });
                } else {
                    this.getState(id, null, (err, state) => {
                        if (!state) {
                            return this.setState(id, null, true, options, callback as ioBroker.SetStateCallback);
                        }
                        return tools.maybeCallback(callback);
                    });
                }
            },
        );
        if (stateResult instanceof Promise) {
            stateResult.catch(e => this._logger.error(`${this.namespaceLog} Cannot create state object: ${e.message}`));
        }
    }

    /** @deprecated use `this.delObject` instead */
    deleteDevice(deviceName: string, callback?: ioBroker.ErrorCallback): void;
    /** @deprecated use `this.delObject` instead */
    deleteDevice(
        deviceName: string,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
        callback?: ioBroker.ErrorCallback,
    ): void;

    /**
     * Delete device with all its channels and states.
     *
     * @deprecated use `this.delObject` instead
     * @param deviceName is the part of ID like: adapter.instance.<deviceName>
     * @param options optional user context
     * @param callback return result
     *        ```js
     *            function (err) {
     *              if (err) adapter.log.error('Cannot delete device: ' + err);
     *            }
     *        ```
     */
    deleteDevice(deviceName: unknown, options: unknown, callback?: unknown): any {
        this._logger.info(
            `${this.namespaceLog} Method "deleteDevice" is deprecated and will be removed in js-controller 8.x, use "delObject" instead`,
        );

        if (typeof options === 'function') {
            callback = options;
            options = null;
        }

        Validator.assertString(deviceName, 'deviceName');
        Validator.assertOptionalCallback(callback, 'callback');

        return this._deleteDevice({ deviceName, callback });
    }

    private async _deleteDevice(_options: InternalDeleteDeviceOptions): Promise<void> {
        const { callback } = _options;
        let { deviceName } = _options;

        if (!this.#objects) {
            this._logger.info(`${this.namespaceLog} deleteDevice not processed because Objects database not connected`);
            return tools.maybeCallbackWithError(callback, tools.ERRORS.ERROR_DB_CLOSED);
        }

        deviceName = deviceName.replace(FORBIDDEN_CHARS, '_').replace(/\./g, '_');
        if (!this._namespaceRegExp.test(deviceName)) {
            // make it an id
            deviceName = `${this.namespace}.${deviceName}`;
        }

        // get object to check if it is a device
        let obj;
        try {
            obj = await this.getForeignObjectAsync(deviceName);
        } catch (e) {
            return tools.maybeCallbackWithError(callback, e);
        }

        if (!obj || obj.type !== 'device') {
            // it's not a device, so return but no error
            return tools.maybeCallback(callback);
        }

        // it's a device now delete it + underlying structure
        try {
            await this.delForeignObjectAsync(deviceName, { recursive: true });
        } catch (e) {
            return tools.maybeCallbackWithError(callback, e);
        }

        return tools.maybeCallback(callback);
    }

    // external signature
    /**
     * Add a channel to an enum.
     *
     * @param enumName the enum category (e.g. rooms, functions)
     * @param addTo the enum id to add the channel to
     * @param parentDevice the parent device name
     * @param channelName the name of the channel
     * @param callback return result
     */
    addChannelToEnum(
        enumName: string,
        addTo: string,
        parentDevice: string,
        channelName: string,
        callback?: ioBroker.ErrorCallback,
    ): void;
    /**
     * Add a channel to an enum.
     *
     * @param enumName the enum category (e.g. rooms, functions)
     * @param addTo the enum id to add the channel to
     * @param parentDevice the parent device name
     * @param channelName the name of the channel
     * @param options optional user context
     * @param callback return result
     */
    addChannelToEnum(
        enumName: string,
        addTo: string,
        parentDevice: string,
        channelName: string,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
        callback?: ioBroker.ErrorCallback,
    ): void;

    /**
     * Add a channel to an enum.
     *
     * @param enumName the enum category (e.g. rooms, functions)
     * @param addTo the enum id to add the channel to
     * @param parentDevice the parent device name
     * @param channelName the name of the channel
     * @param options optional user context
     * @param callback return result
     */
    addChannelToEnum(
        enumName: unknown,
        addTo: unknown,
        parentDevice: unknown,
        channelName: unknown,
        options: unknown,
        callback?: unknown,
    ): MaybePromise {
        if (typeof options === 'function') {
            callback = options;
            options = null;
        }

        Validator.assertString(enumName, 'enumName');
        Validator.assertString(addTo, 'addTo');
        Validator.assertString(parentDevice, 'parentDevice');
        Validator.assertString(channelName, 'channelName');
        if (options !== null && options !== undefined) {
            Validator.assertObject(options, 'options');
        }
        Validator.assertOptionalCallback(callback, 'callback');

        return this._addChannelToEnum({ enumName, addTo, parentDevice, channelName, options, callback });
    }

    private _addChannelToEnum(_options: InternalAddChannelToEnumOptions): Promise<void> | void {
        const { addTo, options, callback } = _options;
        let { enumName, parentDevice, channelName } = _options;

        if (!this.#objects) {
            this._logger.info(
                `${this.namespaceLog} addChannelToEnum not processed because Objects database not connected`,
            );
            return tools.maybeCallbackWithError(callback, tools.ERRORS.ERROR_DB_CLOSED);
        }

        if (parentDevice) {
            if (this._namespaceRegExp.test(parentDevice)) {
                parentDevice = parentDevice.substring(this.namespace.length + 1);
            }
            parentDevice = parentDevice.replace(FORBIDDEN_CHARS, '_').replace(/\./g, '_');
        }

        if (this._namespaceRegExp.test(channelName)) {
            channelName = channelName.substring(this.namespace.length + 1);
        }
        if (parentDevice && channelName.substring(0, parentDevice.length) === parentDevice) {
            channelName = channelName.substring(parentDevice.length + 1);
        }
        channelName = channelName.replace(FORBIDDEN_CHARS, '_').replace(/\./g, '_');

        const objId = `${this.namespace}.${this._DCS2ID(parentDevice, channelName)}`;

        if (addTo.startsWith('enum.')) {
            this.#objects.getObject(addTo, options, (err, obj) => {
                if (err) {
                    return tools.maybeCallbackWithError(callback, err);
                } else if (obj) {
                    if (!obj.common.members.includes(objId)) {
                        obj.common.members.push(objId);
                        obj.from = `system.adapter.${this.namespace}`;
                        obj.user = options?.user || SYSTEM_ADMIN_USER;
                        obj.ts = Date.now();

                        return callback
                            ? this.#objects!.setObject(obj._id, obj, options, callback)
                            : this.#objects!.setObject(obj._id, obj, options);
                    }
                    return tools.maybeCallback(callback);
                }
            });
        } else {
            if (enumName.startsWith('enum.')) {
                enumName = enumName.substring(5);
            }

            this.#objects.getObject(`enum.${enumName}.${addTo}`, options, (err, obj) => {
                if (err) {
                    return tools.maybeCallbackWithError(callback, err);
                }

                if (obj) {
                    // @ts-expect-error
                    if (!obj.common.members.includes(objId)) {
                        // @ts-expect-error
                        obj.common.members.push(objId);

                        obj.from = `system.adapter.${this.namespace}`;
                        obj.user = options?.user || SYSTEM_ADMIN_USER;
                        obj.ts = Date.now();

                        return callback
                            ? this.#objects!.setObject(obj._id, obj, options, callback)
                            : this.#objects!.setObject(obj._id, obj, options);
                    }
                    return tools.maybeCallback(callback);
                }
                // Create enum
                return callback
                    ? this.#objects!.setObject(
                          `enum.${enumName}.${addTo}`,
                          {
                              common: { name: addTo, members: [objId] },
                              from: `system.adapter.${this.namespace}`,
                              ts: Date.now(),
                              type: 'enum',
                              native: {},
                          },
                          options,
                          callback,
                      )
                    : this.#objects!.setObject(
                          `enum.${enumName}.${addTo}`,
                          {
                              common: { name: addTo, members: [objId] },
                              from: `system.adapter.${this.namespace}`,
                              ts: Date.now(),
                              type: 'enum',
                              native: {},
                          },
                          options,
                      );
            });
        }
    }

    // external signature
    /**
     * Remove a channel from an enum.
     *
     * @param enumName the enum category (e.g. rooms, functions)
     * @param parentDevice the parent device name
     * @param channelName the name of the channel
     * @param callback return result
     */
    deleteChannelFromEnum(
        enumName: string,
        parentDevice: string,
        channelName: string,
        callback?: ioBroker.ErrorCallback,
    ): void;
    /**
     * Remove a channel from an enum.
     *
     * @param enumName the enum category (e.g. rooms, functions)
     * @param parentDevice the parent device name
     * @param channelName the name of the channel
     * @param options optional user context
     * @param callback return result
     */
    deleteChannelFromEnum(
        enumName: string,
        parentDevice: string,
        channelName: string,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
        callback?: ioBroker.ErrorCallback,
    ): void;

    /**
     * Remove a channel from an enum.
     *
     * @param enumName the enum category (e.g. rooms, functions)
     * @param parentDevice the parent device name
     * @param channelName the name of the channel
     * @param options optional user context
     * @param callback return result
     */
    deleteChannelFromEnum(
        enumName: unknown,
        parentDevice: unknown,
        channelName: unknown,
        options: unknown,
        callback?: unknown,
    ): any {
        if (typeof options === 'function') {
            callback = options;
            options = null;
        }

        Validator.assertString(enumName, 'enumName');
        Validator.assertString(parentDevice, 'parentDevice');
        Validator.assertString(channelName, 'channelName');
        if (options !== null && options !== undefined) {
            Validator.assertObject(options, 'options');
        }
        Validator.assertOptionalCallback(callback, 'callback');

        return this._deleteChannelFromEnum({ enumName, parentDevice, channelName, options, callback });
    }

    private _deleteChannelFromEnum(_options: InternalDeleteChannelFromEnumOptions): Promise<void> | void {
        const { options, callback } = _options;
        let { enumName, channelName, parentDevice } = _options;

        if (!this.#objects) {
            this._logger.info(
                `${this.namespaceLog} deleteChannelFromEnum not processed because Objects database not connected`,
            );
            return tools.maybeCallbackWithError(callback, tools.ERRORS.ERROR_DB_CLOSED);
        }

        if (parentDevice) {
            if (parentDevice.substring(0, this.namespace.length) === this.namespace) {
                parentDevice = parentDevice.substring(this.namespace.length + 1);
            }
            parentDevice = parentDevice.replace(FORBIDDEN_CHARS, '_').replace(/\./g, '_');
        }

        if (channelName && channelName.substring(0, this.namespace.length) === this.namespace) {
            channelName = channelName.substring(this.namespace.length + 1);
        }
        if (parentDevice && channelName && channelName.substring(0, parentDevice.length) === parentDevice) {
            channelName = channelName.substring(parentDevice.length + 1);
        }
        channelName = channelName || '';
        channelName = channelName.replace(FORBIDDEN_CHARS, '_').replace(/\./g, '_');

        const objId = `${this.namespace}.${this._DCS2ID(parentDevice, channelName)}`;

        if (enumName) {
            enumName = `enum.${enumName}.`;
        } else {
            enumName = 'enum.';
        }

        this.#objects.getObjectView(
            'system',
            'enum',
            {
                startkey: enumName,
                endkey: `${enumName}\u9999`,
            },
            options,
            async (err, res) => {
                if (err) {
                    return tools.maybeCallbackWithError(callback, err);
                }

                if (res) {
                    for (const row of res.rows) {
                        try {
                            const obj = (await this.#objects!.getObject(row.id, options)) as
                                ioBroker.EnumObject | null | undefined;

                            if (obj?.common?.members) {
                                const pos = obj.common.members.indexOf(objId);
                                if (pos !== -1) {
                                    obj.common.members.splice(pos, 1);
                                    obj.from = `system.adapter.${this.namespace}`;
                                    obj.user = options?.user || SYSTEM_ADMIN_USER;
                                    obj.ts = Date.now();

                                    await this.#objects!.setObjectAsync(obj._id, obj, options);
                                }
                            }
                        } catch (e) {
                            return tools.maybeCallbackWithError(callback, e);
                        }
                    }
                }
                return tools.maybeCallback(callback);
            },
        );
    }

    // external signature
    /** @deprecated use `this.delObject` instead */
    deleteChannel(channelName: string, callback?: ioBroker.ErrorCallback): void;
    /** @deprecated use `this.delObject` instead */
    deleteChannel(channelName: string, options?: unknown, callback?: ioBroker.ErrorCallback): void;
    /** @deprecated use `this.delObject` instead */
    deleteChannel(
        parentDevice: string,
        channelName: string,
        options?: unknown,
        callback?: ioBroker.ErrorCallback,
    ): void;

    /**
     * Deletes channel and underlying structure
     *
     * @deprecated use `this.delObject` instead
     * @alias deleteChannel
     * @param parentDevice is the part of ID like: adapter.instance.<deviceName>
     * @param channelName is the part of ID like: adapter.instance.<deviceName>.<channelName>
     * @param options optional user context
     * @param callback return result
     *        ```js
     *            function (err) {
     *              if (err) adapter.log.error('Cannot delete device: ' + err);
     *            }
     *        ```
     */
    deleteChannel(parentDevice: unknown, channelName: unknown, options?: unknown, callback?: unknown): any {
        this._logger.info(
            `${this.namespaceLog} Method "deleteChannel" is deprecated and will be removed in js-controller 8.x, use "delObject" instead`,
        );

        if (typeof options === 'function') {
            callback = options;
            options = null;
        }
        if (typeof channelName === 'function') {
            callback = channelName;
            channelName = parentDevice;
            parentDevice = '';
        }
        if (parentDevice && !channelName) {
            channelName = parentDevice;
            parentDevice = '';
        } else if (parentDevice && typeof channelName === 'function') {
            callback = channelName;
            channelName = parentDevice;
            parentDevice = '';
        }

        Validator.assertString(parentDevice, 'parentDevice');
        Validator.assertString(channelName, 'channelName');
        Validator.assertOptionalCallback(callback, 'callback');

        return this._deleteChannel({ parentDevice, channelName, callback });
    }

    private async _deleteChannel(_options: InternalDeleteChannelOptions): Promise<void> {
        const { callback } = _options;
        let { channelName, parentDevice } = _options;

        if (!this.#objects) {
            this._logger.info(
                `${this.namespaceLog} deleteChannel not processed because Objects database not connected`,
            );
            return tools.maybeCallbackWithError(callback, tools.ERRORS.ERROR_DB_CLOSED);
        }

        if (!parentDevice) {
            parentDevice = '';
        }

        if (parentDevice) {
            if (this._namespaceRegExp.test(parentDevice)) {
                parentDevice = parentDevice.substring(this.namespace.length + 1);
            }
            parentDevice = parentDevice.replace(FORBIDDEN_CHARS, '_').replace(/\./g, '_');
        }

        if (channelName && this._namespaceRegExp.test(channelName)) {
            channelName = channelName.substring(this.namespace.length + 1);
        }
        if (parentDevice && channelName && channelName.substring(0, parentDevice.length) === parentDevice) {
            channelName = channelName.substring(parentDevice.length + 1);
        }
        channelName = channelName || '';
        channelName = channelName.replace(FORBIDDEN_CHARS, '_').replace(/\./g, '_');

        channelName = `${this.namespace}.${this._DCS2ID(parentDevice, channelName)}`;

        // get object to check if it is a channel
        let obj;
        try {
            obj = await this.getForeignObjectAsync(channelName);
        } catch (e) {
            return tools.maybeCallbackWithError(callback, e);
        }

        if (!obj || obj.type !== 'channel') {
            // it's not a channel, so return but no error
            return tools.maybeCallback(callback);
        }

        this._logger.info(`${this.namespaceLog} Delete channel ${channelName}`);

        // it's a channel now delete it + underlying structure
        try {
            await this.delForeignObjectAsync(channelName, { recursive: true });
        } catch (e) {
            return tools.maybeCallbackWithError(callback, e);
        }

        return tools.maybeCallback(callback);
    }

    // external signature
    /** @deprecated use `this.delObject` instead */
    deleteState(parentChannel: string, stateName: string, options?: unknown, callback?: ioBroker.ErrorCallback): void;
    /** @deprecated use `this.delObject` instead */
    deleteState(stateName: string, options?: unknown, callback?: ioBroker.ErrorCallback): void;
    /** @deprecated use `this.delObject` instead */
    deleteState(
        parentDevice: string | null,
        parentChannel: string | null,
        stateName: string,
        options?: unknown,
        callback?: ioBroker.ErrorCallback,
    ): void;

    /**
     * @param parentDevice the parent device name
     * @param parentChannel the parent channel name
     * @param stateName the name of the state
     * @param options optional user context
     * @param callback return result
     * @deprecated use `this.delObject` instead
     */
    deleteState(
        parentDevice: unknown,
        parentChannel: unknown,
        stateName?: unknown,
        options?: unknown,
        callback?: unknown,
    ): any {
        this._logger.info(
            `${this.namespaceLog} Method "deleteState" is deprecated and will be removed in js-controller 8.x, use "delObject" instead`,
        );

        if (typeof parentChannel === 'function' && stateName === undefined) {
            stateName = parentDevice;
            callback = parentChannel;
            parentChannel = '';
            parentDevice = '';
        } else if (parentChannel === undefined && stateName === undefined) {
            stateName = parentDevice;
            parentDevice = '';
            parentChannel = '';
        } else {
            if (typeof options === 'function') {
                callback = options;
                options = null;
            }
            if (typeof stateName === 'function') {
                callback = stateName;
                stateName = parentChannel;
                parentChannel = parentDevice;
                parentDevice = '';
            }
            if (typeof parentChannel === 'function') {
                callback = parentChannel;
                stateName = parentDevice;
                parentChannel = '';
                parentDevice = '';
            }
            if (typeof parentChannel === 'function') {
                callback = parentChannel;
                stateName = parentDevice;
                parentChannel = '';
                parentDevice = '';
            }
        }

        parentDevice = parentDevice ?? '';
        parentChannel = parentChannel ?? '';
        stateName = stateName ?? '';

        Validator.assertString(parentDevice, 'parentDevice');
        Validator.assertString(parentChannel, 'parentChannel');
        Validator.assertString(stateName, 'stateName');
        Validator.assertOptionalCallback(callback, 'callback');
        if (options !== null && options !== undefined) {
            Validator.assertObject(options, 'options');
        }

        return this._deleteState({ parentDevice, parentChannel, stateName, options, callback });
    }

    private _deleteState(_options: InternalDeleteStateOptions): void {
        const { callback, options } = _options;
        let { stateName, parentDevice, parentChannel } = _options;

        if (parentDevice) {
            if (this._namespaceRegExp.test(parentDevice)) {
                parentDevice = parentDevice.substring(this.namespace.length + 1);
            }

            parentDevice = parentDevice.replace(FORBIDDEN_CHARS, '_').replace(/\./g, '_');
        }

        if (parentChannel) {
            if (this._namespaceRegExp.test(parentChannel)) {
                parentChannel = parentChannel.substring(this.namespace.length + 1);
            }
            if (parentDevice && parentChannel.substring(0, parentDevice.length) === parentDevice) {
                parentChannel = parentChannel.substring(parentDevice.length + 1);
            }

            parentChannel = parentChannel.replace(FORBIDDEN_CHARS, '_').replace(/\./g, '_');
        }

        if (this._namespaceRegExp.test(stateName)) {
            stateName = stateName.substring(this.namespace.length + 1);
        }
        if (parentDevice && stateName.substring(0, parentDevice.length) === parentDevice) {
            stateName = stateName.substring(parentDevice.length + 1);
        }
        if (parentChannel && stateName.substring(0, parentChannel.length) === parentChannel) {
            stateName = stateName.substring(parentChannel.length + 1);
        }
        stateName = stateName || '';
        stateName = stateName.replace(FORBIDDEN_CHARS, '_').replace(/\./g, '_');

        const _name = this._DCS2ID(parentDevice, parentChannel, stateName);
        this.delObject(_name, options, callback);
    }

    // external signature
    /**
     * Get all devices of this adapter.
     *
     * @param callback return result
     */
    getDevices(callback: ioBroker.GetObjectsCallback3<ioBroker.DeviceObject>): void;
    /**
     * Get all devices of this adapter.
     *
     * @param options optional user context
     * @param callback return result
     */
    getDevices(
        options: { user?: ioBroker.ObjectIDs.User } | null,
        callback: ioBroker.GetObjectsCallback3<ioBroker.DeviceObject>,
    ): void;

    /**
     * Get all devices of this adapter.
     *
     * @param options optional user context, or the callback
     * @param callback return result
     */
    getDevices(options: unknown, callback?: unknown): any {
        if (typeof options === 'function' && typeof callback === 'object') {
            const tmp = callback;
            callback = options;
            options = tmp;
        }
        if (typeof options === 'function') {
            callback = options;
            options = null;
        }

        Validator.assertCallback(callback, 'callback');
        if (options !== null && options !== undefined) {
            Validator.assertObject(options, 'options');
        }

        return this._getDevices({ options, callback });
    }

    private _getDevices(_options: InternalGetDevicesOptions): Promise<void> | void {
        const { options, callback } = _options;

        if (!this.#objects) {
            this._logger.info(`${this.namespaceLog} getDevices not processed because Objects database not connected`);
            return tools.maybeCallbackWithError(callback, tools.ERRORS.ERROR_DB_CLOSED);
        }

        this.#objects.getObjectView(
            'system',
            'device',
            {
                startkey: `${this.namespace}.`,
                endkey: `${this.namespace}.\u9999`,
            },
            options,
            (err, obj) => {
                if (err || !obj || !obj.rows || !obj.rows.length) {
                    return tools.maybeCallbackWithError(callback, err, err ? undefined : []);
                }
                const res = [];
                for (const row of obj.rows) {
                    if (row.value) {
                        res.push(row.value);
                    }
                }
                return tools.maybeCallbackWithError(callback, null, res);
            },
        );
    }

    // public signature
    /**
     * Get all channels of this adapter or of the given device.
     *
     * @param callback return result
     */
    getChannelsOf(callback: ioBroker.GetObjectsCallback3<ioBroker.ChannelObject>): void;
    /**
     * Get all channels of this adapter or of the given device.
     *
     * @param parentDevice the parent device name
     * @param callback return result
     */
    getChannelsOf(parentDevice: string, callback: ioBroker.GetObjectsCallback3<ioBroker.ChannelObject>): void;
    /**
     * Get all channels of this adapter or of the given device.
     *
     * @param parentDevice the parent device name
     * @param options optional user context
     * @param callback return result
     */
    getChannelsOf(
        parentDevice: string,
        options: { user?: ioBroker.ObjectIDs.User } | null,
        callback: ioBroker.GetObjectsCallback3<ioBroker.ChannelObject>,
    ): void;
    /**
     * Get all channels of this adapter or of the given device.
     *
     * @param parentDevice the parent device name, or the callback
     * @param options optional user context, or the callback
     * @param callback return result
     */
    getChannelsOf(parentDevice: unknown, options?: unknown, callback?: unknown): any {
        if (typeof options === 'function') {
            callback = options;
            options = null;
        }
        if (typeof parentDevice === 'function') {
            callback = parentDevice;
            parentDevice = undefined;
        }

        if (options !== null && options !== undefined) {
            Validator.assertObject(options, 'options');
        }

        Validator.assertOptionalCallback(callback, 'callback');
        if (parentDevice !== undefined) {
            Validator.assertString(parentDevice, 'parentDevice');
        }

        return this._getChannelsOf({ parentDevice, options, callback });
    }

    private _getChannelsOf(options: InternalGetChannelsOfOptions): Promise<void> | void {
        if (!this.#objects) {
            this._logger.info(
                `${this.namespaceLog} getChannelsOf not processed because Objects database not connected`,
            );
            return tools.maybeCallbackWithError(options.callback, tools.ERRORS.ERROR_DB_CLOSED);
        }

        if (!options.parentDevice) {
            options.parentDevice = '';
        }

        if (options.parentDevice && this._namespaceRegExp.test(options.parentDevice)) {
            options.parentDevice = options.parentDevice.substring(this.namespace.length + 1);
        }

        options.parentDevice = options.parentDevice.replace(FORBIDDEN_CHARS, '_').replace(/\./g, '_');
        options.parentDevice = this.namespace + (options.parentDevice ? `.${options.parentDevice}` : '');
        this.#objects.getObjectView(
            'system',
            'channel',
            {
                startkey: `${options.parentDevice}.`,
                endkey: `${options.parentDevice}.\u9999`,
            },
            options.options || {},
            (err, obj) => {
                if (err || !obj || !obj.rows || !obj.rows.length) {
                    return tools.maybeCallbackWithError(options.callback, err, err ? undefined : []);
                }
                const res = [];
                for (const row of obj.rows) {
                    if (row.value) {
                        res.push(row.value);
                    }
                }
                return tools.maybeCallbackWithError(options.callback, null, res);
            },
        );
    }

    // external signature
    /**
     * Get all states of this adapter or of the given device/channel.
     *
     * @param callback return result
     */
    getStatesOf(callback: ioBroker.GetObjectsCallback3<ioBroker.StateObject>): void;
    /**
     * Get all states of this adapter or of the given device/channel.
     *
     * @param parentDevice the parent device name
     * @param callback return result
     */
    getStatesOf(parentDevice: string, callback: ioBroker.GetObjectsCallback3<ioBroker.StateObject>): void;
    /**
     * Get all states of this adapter or of the given device/channel.
     *
     * @param parentDevice the parent device name
     * @param parentChannel the parent channel name
     * @param callback return result
     */
    getStatesOf(
        parentDevice: string | null | undefined,
        parentChannel: string | null | undefined,
        callback: ioBroker.GetObjectsCallback3<ioBroker.StateObject>,
    ): void;
    /**
     * Get all states of this adapter or of the given device/channel.
     *
     * @param parentDevice the parent device name
     * @param parentChannel the parent channel name
     * @param options optional user context
     * @param callback return result
     */
    getStatesOf(
        parentDevice: string | null | undefined,
        parentChannel: string | null | undefined,
        options: { user?: ioBroker.ObjectIDs.User } | null,
        callback: ioBroker.GetObjectsCallback3<ioBroker.StateObject>,
    ): void;
    /**
     * Get all states of this adapter or of the given device/channel.
     *
     * @param parentDevice the parent device name, or the callback
     * @param parentChannel the parent channel name, or the callback
     * @param options optional user context, or the callback
     * @param callback return result
     */
    getStatesOf(parentDevice: unknown, parentChannel?: unknown, options?: unknown, callback?: unknown): any {
        if (typeof options === 'function') {
            callback = options;
            options = null;
        }
        if (typeof parentDevice === 'function') {
            callback = parentDevice;
            parentDevice = null;
            parentChannel = null;
        }
        if (typeof parentChannel === 'function') {
            callback = parentChannel;
            parentChannel = null;
        }
        if (!callback) {
            return;
        }

        Validator.assertCallback(callback, 'callback');

        if (parentDevice !== null && parentDevice !== undefined) {
            Validator.assertString(parentDevice, 'parentDevice');
        }

        if (parentChannel !== null && parentChannel !== undefined) {
            Validator.assertString(parentChannel, 'parentChannel');
        }

        if (options !== null && options !== undefined) {
            Validator.assertObject(options, 'options');
        }

        return this._getStatesOf({ parentDevice, parentChannel, options, callback });
    }

    private _getStatesOf(_options: InternalGetStatesOfOptions): Promise<void> | void {
        const { options, callback } = _options;
        let { parentDevice, parentChannel } = _options;

        if (!this.#objects) {
            this._logger.info(`${this.namespaceLog} getStatesOf not processed because Objects database not connected`);
            return tools.maybeCallbackWithError(callback, tools.ERRORS.ERROR_DB_CLOSED);
        }

        if (!parentDevice) {
            parentDevice = '';
        } else {
            if (this._namespaceRegExp.test(parentDevice)) {
                parentDevice = parentDevice.substring(this.namespace.length + 1);
            }

            parentDevice = parentDevice.replace(FORBIDDEN_CHARS, '_').replace(/\./g, '_');
        }

        if (!parentChannel) {
            parentChannel = '';
        } else if (this._namespaceRegExp.test(parentChannel)) {
            parentChannel = parentChannel.substring(this.namespace.length + 1);
        }

        if (parentDevice && parentChannel && parentChannel.substring(0, parentDevice.length) === parentDevice) {
            parentChannel = parentChannel.substring(parentDevice.length + 1);
        }

        parentChannel = parentChannel.replace(FORBIDDEN_CHARS, '_').replace(/\./g, '_');

        const id = `${this.namespace}.${this._DCS2ID(parentDevice, parentChannel, true)}`;

        this.#objects.getObjectView(
            'system',
            'state',
            {
                startkey: id,
                endkey: `${id}\u9999`,
            },
            options,
            (err, obj) => {
                if (err || !obj || !obj.rows || !obj.rows.length) {
                    return tools.maybeCallbackWithError(callback, err, err ? undefined : []);
                }
                const res: ioBroker.StateObject[] = [];
                let read = 0;
                for (const row of obj.rows) {
                    read++;
                    this.#objects!.getObject(row.id, (err, subObj) => {
                        if (subObj) {
                            res.push(subObj as ioBroker.StateObject);
                        }

                        if (!--read) {
                            return tools.maybeCallbackWithError(callback, null, res);
                        }
                    });
                }
            },
        );
    }

    // external signature
    /**
     * Add a state to an enum.
     *
     * @param enumName the enum category (e.g. rooms, functions)
     * @param addTo the enum id to add the state to
     * @param parentDevice the parent device name
     * @param parentChannel the parent channel name
     * @param stateName the name of the state
     * @param callback return result
     */
    addStateToEnum(
        enumName: string,
        addTo: string,
        parentDevice: string,
        parentChannel: string,
        stateName: string,
        callback?: ioBroker.ErrorCallback,
    ): void;
    /**
     * Add a state to an enum.
     *
     * @param enumName the enum category (e.g. rooms, functions)
     * @param addTo the enum id to add the state to
     * @param parentDevice the parent device name
     * @param parentChannel the parent channel name
     * @param stateName the name of the state
     * @param options optional user context
     * @param callback return result
     */
    addStateToEnum(
        enumName: string,
        addTo: string,
        parentDevice: string,
        parentChannel: string,
        stateName: string,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
        callback?: ioBroker.ErrorCallback,
    ): void;
    /**
     * Add a state to an enum.
     *
     * @param enumName the enum category (e.g. rooms, functions)
     * @param addTo the enum id to add the state to
     * @param parentDevice the parent device name
     * @param parentChannel the parent channel name
     * @param stateName the name of the state
     * @param options optional user context
     * @param callback return result
     */
    addStateToEnum(
        enumName: unknown,
        addTo: unknown,
        parentDevice: unknown,
        parentChannel: unknown,
        stateName: unknown,
        options: unknown,
        callback?: unknown,
    ): any {
        if (typeof options === 'function') {
            callback = options;
            options = null;
        }

        Validator.assertString(enumName, 'enumName');
        Validator.assertString(addTo, 'addTo');
        Validator.assertString(parentDevice, 'parentDevice');
        Validator.assertString(parentChannel, 'parentChannel');
        Validator.assertString(stateName, 'stateName');
        if (options !== null && options !== undefined) {
            Validator.assertObject(options, 'options');
        }
        Validator.assertOptionalCallback(callback, 'callback');

        return this._addStateToEnum({ enumName, addTo, parentDevice, parentChannel, stateName, options, callback });
    }

    private _addStateToEnum(_options: InternalAddStateToEnumOptions): Promise<void> | void {
        const { addTo, options, callback } = _options;
        let { enumName, parentDevice, parentChannel, stateName } = _options;

        if (!this.#objects) {
            this._logger.info(
                `${this.namespaceLog} addStateToEnum not processed because Objects database not connected`,
            );
            return tools.maybeCallbackWithError(callback, tools.ERRORS.ERROR_DB_CLOSED);
        }

        if (parentDevice) {
            if (this._namespaceRegExp.test(parentDevice)) {
                parentDevice = parentDevice.substring(this.namespace.length + 1);
            }

            parentDevice = parentDevice.replace(FORBIDDEN_CHARS, '_').replace(/\./g, '_');
        }

        if (parentChannel) {
            if (this._namespaceRegExp.test(parentChannel)) {
                parentChannel = parentChannel.substring(this.namespace.length + 1);
            }
            if (parentDevice && parentChannel.substring(0, parentDevice.length) === parentDevice) {
                parentChannel = parentChannel.substring(parentDevice.length + 1);
            }

            parentChannel = parentChannel.replace(FORBIDDEN_CHARS, '_').replace(/\./g, '_');
        }

        if (this._namespaceRegExp.test(stateName)) {
            stateName = stateName.substring(this.namespace.length + 1);
        }
        if (parentDevice && stateName.substring(0, parentDevice.length) === parentDevice) {
            stateName = stateName.substring(parentDevice.length + 1);
        }
        if (parentChannel && stateName.substring(0, parentChannel.length) === parentChannel) {
            stateName = stateName.substring(parentChannel.length + 1);
        }
        stateName = stateName.replace(FORBIDDEN_CHARS, '_').replace(/\./g, '_');

        const objId = this._utils.fixId({ device: parentDevice, channel: parentChannel, state: stateName });

        if (addTo.startsWith('enum.')) {
            this.#objects.getObject(addTo, options, (err, obj) => {
                if (err || !obj) {
                    return tools.maybeCallbackWithError(callback, err || tools.ERRORS.ERROR_NOT_FOUND);
                }

                if (!obj.common.members.includes(objId)) {
                    obj.common.members.push(objId);
                    obj.from = `system.adapter.${this.namespace}`;
                    obj.user = options?.user || SYSTEM_ADMIN_USER;
                    obj.ts = Date.now();
                    return callback
                        ? this.#objects!.setObject(obj._id, obj, options, callback)
                        : this.#objects!.setObject(obj._id, obj, options);
                }
                return tools.maybeCallback(callback);
            });
        } else {
            if (enumName.startsWith('enum.')) {
                enumName = enumName.substring(5);
            }

            this.#objects.getObject(`enum.${enumName}.${addTo}`, options, (err, obj) => {
                if (!err && obj) {
                    // @ts-expect-error cast to enum object
                    if (!obj.common.members.includes(objId)) {
                        obj.common.members!.push(objId);
                        obj.from = `system.adapter.${this.namespace}`;
                        obj.user = options?.user || SYSTEM_ADMIN_USER;
                        obj.ts = Date.now();
                        return callback
                            ? this.#objects!.setObject(obj._id, obj, callback)
                            : this.#objects!.setObject(obj._id, obj);
                    }
                    return tools.maybeCallback(callback);
                }
                if (err) {
                    return tools.maybeCallbackWithError(callback, err);
                }

                // Create enum
                return callback
                    ? this.#objects!.setObject(
                          `enum.${enumName}.${addTo}`,
                          {
                              common: { name: addTo, members: [objId] },
                              from: `system.adapter.${this.namespace}`,
                              ts: Date.now(),
                              type: 'enum',
                              native: {},
                          },
                          options,
                          callback,
                      )
                    : this.#objects!.setObject(
                          `enum.${enumName}.${addTo}`,
                          {
                              common: { name: addTo, members: [objId] },
                              from: `system.adapter.${this.namespace}`,
                              ts: Date.now(),
                              type: 'enum',
                              native: {},
                          },
                          options,
                      );
            });
        }
    }

    // external signature
    /**
     * Remove a state from an enum.
     *
     * @param enumName the enum category (e.g. rooms, functions)
     * @param parentDevice the parent device name
     * @param parentChannel the parent channel name
     * @param stateName the name of the state
     * @param callback return result
     */
    deleteStateFromEnum(
        enumName: string,
        parentDevice: string,
        parentChannel: string,
        stateName: string,
        callback?: ioBroker.ErrorCallback,
    ): void;
    /**
     * Remove a state from an enum.
     *
     * @param enumName the enum category (e.g. rooms, functions)
     * @param parentDevice the parent device name
     * @param parentChannel the parent channel name
     * @param stateName the name of the state
     * @param options optional user context
     * @param callback return result
     */
    deleteStateFromEnum(
        enumName: string,
        parentDevice: string,
        parentChannel: string,
        stateName: string,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
        callback?: ioBroker.ErrorCallback,
    ): void;
    /**
     * Remove a state from an enum.
     *
     * @param enumName the enum category (e.g. rooms, functions)
     * @param parentDevice the parent device name
     * @param parentChannel the parent channel name
     * @param stateName the name of the state
     * @param options optional user context
     * @param callback return result
     */
    deleteStateFromEnum(
        enumName: unknown,
        parentDevice: unknown,
        parentChannel: unknown,
        stateName: unknown,
        options: unknown,
        callback?: unknown,
    ): any {
        if (typeof options === 'function') {
            callback = options;
            options = null;
        }

        Validator.assertString(enumName, 'enumName');
        Validator.assertString(parentDevice, 'parentDevice');
        Validator.assertString(parentChannel, 'parentChannel');
        Validator.assertString(stateName, 'stateName');
        if (options !== null && options !== undefined) {
            Validator.assertObject(options, 'options');
        }
        Validator.assertOptionalCallback(callback, 'callback');

        return this._deleteStateFromEnum({ enumName, parentDevice, parentChannel, stateName, options, callback });
    }

    private _deleteStateFromEnum(_options: InternalDeleteStateFromEnumOptions): Promise<void> | void {
        const { options, callback } = _options;
        let { enumName, parentDevice, parentChannel, stateName } = _options;

        if (!this.#objects) {
            this._logger.info(
                `${this.namespaceLog} deleteStateFromEnum not processed because Objects database not connected`,
            );
            return tools.maybeCallbackWithError(callback, tools.ERRORS.ERROR_DB_CLOSED);
        }

        if (parentDevice) {
            if (this._namespaceRegExp.test(parentDevice)) {
                parentDevice = parentDevice.substring(this.namespace.length + 1);
            }

            parentDevice = parentDevice.replace(FORBIDDEN_CHARS, '_').replace(/\./g, '_');
        }

        if (parentChannel) {
            if (this._namespaceRegExp.test(parentChannel)) {
                parentChannel = parentChannel.substring(this.namespace.length + 1);
            }
            if (parentDevice && parentChannel.substring(0, parentDevice.length) === parentDevice) {
                parentChannel = parentChannel.substring(parentDevice.length + 1);
            }

            parentChannel = parentChannel.replace(FORBIDDEN_CHARS, '_').replace(/\./g, '_');
        }

        if (this._namespaceRegExp.test(stateName)) {
            stateName = stateName.substring(this.namespace.length + 1);
        }
        if (parentDevice && stateName.substring(0, parentDevice.length) === parentDevice) {
            stateName = stateName.substring(parentDevice.length + 1);
        }
        if (parentChannel && stateName.substring(0, parentChannel.length) === parentChannel) {
            stateName = stateName.substring(parentChannel.length + 1);
        }
        stateName = stateName.replace(FORBIDDEN_CHARS, '_').replace(/\./g, '_');

        const objId = this._utils.fixId(
            {
                device: parentDevice,
                channel: parentChannel,
                state: stateName,
            },
            false /*, 'state'*/,
        );

        if (enumName) {
            enumName = `enum.${enumName}.`;
        } else {
            enumName = 'enum.';
        }

        this.#objects.getObjectView(
            'system',
            'enum',
            {
                startkey: enumName,
                endkey: `${enumName}\u9999`,
            },
            options,
            async (err, res) => {
                if (err || !res) {
                    return tools.maybeCallbackWithError(callback, err);
                }

                for (const row of res.rows) {
                    try {
                        const obj = await this.#objects!.getObjectAsync(row.id);
                        if (obj && obj.common && obj.common.members) {
                            const pos = obj.common.members.indexOf(objId);
                            if (pos !== -1) {
                                obj.common.members.splice(pos, 1);
                                obj.from = `system.adapter.${this.namespace}`;
                                obj.user = options?.user || SYSTEM_ADMIN_USER;
                                obj.ts = Date.now();
                                await this.#objects!.setObjectAsync(obj._id, obj);
                            }
                        }
                    } catch (e) {
                        return tools.maybeCallbackWithError(callback, e);
                    }
                }
                return tools.maybeCallback(callback);
            },
        );
    }
    // external signature
    /**
     * Change file access rights
     *
     * @param adapter adapter name, or null for the current adapter
     * @param path path to file without adapter name
     * @param options data with mode
     * @param callback return result
     */
    chmodFile(
        adapter: string | null,
        path: string,
        options: { mode: number | string; user?: ioBroker.ObjectIDs.User },
        callback: ioBroker.ChownFileCallback,
    ): void;

    /**
     * Change file access rights
     *
     * @param adapter adapter name, or null for the current adapter
     * @param path path to file without adapter name
     * @param callback return result
     */
    chmodFile(adapter: string | null, path: string, callback: ioBroker.ChownFileCallback): void;

    /**
     * Change file access rights
     *
     * This function updates the file access rights
     * ```js
     *      adapter.chmodFile('vis-2.0', '/main/vis-views.json', {mode: 0x644}, function (err, processed) {
     *        if (err) adapter.log.error('Cannot read file: ' + err);
     *        adapter.log.info('New files: ' + JSON.stringify(processed));
     *      });
     * ```
     *
     * @param _adapter adapter name. If the adapter name is null, so the name (not instance) of the current adapter will be taken.
     * @param path path to file without adapter name. E.g., If you want to update "/vis-2.0/main/*", here must be "/main/*" and _adapter must be equal to "vis-2.0".
     * @param options data with mode
     * @param callback return result
     *        ```js
     *            function (err, processedFiles) {
     *                list of processed files with new groups
     *            }
     *        ```
     */
    chmodFile(_adapter: unknown, path: unknown, options: unknown, callback?: unknown): any {
        if (_adapter === null) {
            _adapter = this.name;
        }

        if (typeof options === 'function') {
            callback = options;
            options = null;
        }
        if (!this.#objects) {
            this._logger.info(`${this.namespaceLog} chmodFile not processed because Objects database not connected`);
            return tools.maybeCallbackWithError(callback as ioBroker.ChownFileCallback, tools.ERRORS.ERROR_DB_CLOSED);
        }

        this.#objects.chmodFile(
            _adapter as string,
            path as string,
            options as { mode: number; user?: ioBroker.ObjectIDs.User },
            callback as ioBroker.ChownFileCallback,
        );
    }

    /**
     * Change a file owner
     *
     * @param _adapter adapter name, or null for the current adapter
     * @param path path to file without adapter name
     * @param options data with owner and ownerGroup
     * @param callback return result
     */
    chownFile(
        _adapter: string,
        path: string,
        options: {
            owner: ioBroker.ObjectIDs.User;
            // fallback option for owner
            user?: ioBroker.ObjectIDs.User;
            ownerGroup?: ioBroker.ObjectIDs.Group;
            // fallback option for ownerGroup
            group?: ioBroker.ObjectIDs.Group;
        },
        callback: (err?: Error | null, processedFiles?: ioBroker.ChownFileResult[]) => void,
    ): void;

    /**
     * Change a file owner
     *
     * @param _adapter adapter name, or null for the current adapter
     * @param path path to file without adapter name
     * @param callback return result
     */
    chownFile(
        _adapter: string,
        path: string,
        callback: (err?: Error | null, processedFiles?: ioBroker.ChownFileResult[]) => void,
    ): void;

    /**
     * Change a file owner
     *
     * This function updates the file owner and ownerGroup
     * ```js
     *      adapter.chownFile('vis-2.0', '/main/vis-views.json', {owner: 'newOwner', ownerGroup: 'newgroup'}, function (err, processed) {
     *        if (err) adapter.log.error('Cannot read file: ' + err);
     *        adapter.log.info('New files: ' + JSON.stringify(processed));
     *      });
     * ```
     *
     * @param _adapter adapter name. If the adapter name is null, so the name (not instance) of the current adapter will be taken.
     * @param path path to file without adapter name. E.g., If you want to update "/vis-2.0/main/*", here must be "/main/*" and _adapter must be equal to "vis-2.0".
     * @param options data with owner and ownerGroup
     * @param callback return result
     *        ```js
     *            function (err, processedFiles) {
     *                list of processed files with new groups
     *            }
     *        ```
     */
    chownFile(_adapter: unknown, path: unknown, options: unknown, callback?: unknown): any {
        if (_adapter === null) {
            _adapter = this.name;
        }

        if (typeof options === 'function') {
            callback = options;
            options = null;
        }
        if (!this.#objects) {
            this._logger.info(`${this.namespaceLog} chownFile not processed because Objects database not connected`);
            return tools.maybeCallbackWithError(callback as ioBroker.ChownFileCallback, tools.ERRORS.ERROR_DB_CLOSED);
        }

        this.#objects.chownFile(
            _adapter as string,
            path as string,
            options as {
                owner: ioBroker.ObjectIDs.User;
                // fallback option for owner
                user?: ioBroker.ObjectIDs.User;
                ownerGroup?: ioBroker.ObjectIDs.Group;
                // fallback option for ownerGroup
                group?: ioBroker.ObjectIDs.Group;
            },
            callback as ioBroker.ChownFileCallback,
        );
    }

    // external signatures
    /**
     * Read directory from DB.
     *
     * @param adapterName adapter name, or null for the current adapter
     * @param path path to the directory
     * @param callback return result
     */
    readDir(adapterName: string | null, path: string, callback: ioBroker.ReadDirCallback): void;
    /**
     * Read directory from DB.
     *
     * @param adapterName adapter name, or null for the current adapter
     * @param path path to the directory
     * @param options optional user context
     * @param callback return result
     */
    readDir(
        adapterName: string | null,
        path: string,
        options: { user?: ioBroker.ObjectIDs.User } | null,
        callback: ioBroker.ReadDirCallback,
    ): void;

    /**
     * Read directory from DB.
     *
     * This function reads the content of directory from DB for given adapter and path.
     * If getEnum called with no enum specified, all enums will be returned:
     * ```js
     *      adapter.readDir('vis-2.0', '/main/', function (err, filesOrDirs) {
     *        // All enums
     *        if (err) adapter.log.error('Cannot read directory: ' + err);
     *        if (filesOrDirs) {
     *           for (var f = 0; f < filesOrDirs.length; f++) {
     *              adapter.log.debug('Directory main has the following files and dirs: ' + filesOrDirs[f].file + '[dir - ' + filesOrDirs[f].isDir + ']');
     *           }
     *       }
     *      });
     * ```
     *
     * @param _adapter adapter name. If the adapter name is null, so the name (not instance) of the current adapter will be taken.
     * @param path path to directory without adapter name. E.g., If you want to read "/vis-2.0/main/views.json", here must be "/main/views.json" and _adapter must be equal to "vis-2.0".
     * @param options optional user context
     * @param callback return result
     *        ```js
     *            function (err, filesOrDirs) {
     *                // filesOrDirs is array with elements like
     *                // {
     *                //      file:       'views.json,
     *                //      stats:      node.js stats object like https://nodejs.org/api/fs.html#fs_class_fs_stats ,
     *                //      isDir:      true/false,
     *                //      acl:        access control list object,
     *                //      modifiedAt: time when modified,
     *                //      createdAt:  time when created
     *                // }
     *            }
     *        ```
     */
    readDir(_adapter: unknown, path: unknown, options: unknown, callback?: unknown): any {
        if (_adapter === null) {
            _adapter = this.name;
        }

        if (typeof options === 'function') {
            callback = options;
            options = null;
        }

        Validator.assertCallback(callback, 'callback');
        Validator.assertString(_adapter, '_adapter');
        Validator.assertString(path, 'path');
        if (options !== null && options !== undefined) {
            Validator.assertObject(options, 'options');
        }

        if (!this.#objects) {
            this._logger.info(`${this.namespaceLog} readDir not processed because Objects database not connected`);
            return tools.maybeCallbackWithError(callback, tools.ERRORS.ERROR_DB_CLOSED);
        }

        this.#objects.readDir(_adapter, path, options, callback);
    }

    // public signature
    /**
     * Deletes a file in the DB.
     *
     * @param adapterName adapter name, or null for the current adapter
     * @param path path to the file
     * @param callback return result
     */
    unlink(adapterName: string | null, path: string, callback: ioBroker.ErrnoCallback): void;
    /**
     * Deletes a file in the DB.
     *
     * @param adapterName adapter name, or null for the current adapter
     * @param path path to the file
     * @param options optional user context
     * @param callback return result
     */
    unlink(
        adapterName: string | null,
        path: string,
        options: { user?: ioBroker.ObjectIDs.User } | null,
        callback: ioBroker.ErrnoCallback,
    ): void;
    /**
     * Deletes a file in the DB.
     *
     * @param _adapter adapter name, or null for the current adapter
     * @param name path to the file
     * @param options optional user context
     * @param callback return result
     */
    unlink(_adapter: unknown, name: unknown, options: unknown, callback?: unknown): any {
        if (_adapter === null) {
            _adapter = this.name;
        }

        if (typeof options === 'function') {
            callback = options;
            options = null;
        }

        Validator.assertOptionalCallback(callback, 'callback');
        Validator.assertString(_adapter, '_adapter');
        Validator.assertString(name, 'name');
        if (options !== undefined && options !== null) {
            Validator.assertObject(options, 'options');
        }

        if (!this.#objects) {
            this._logger.info(`${this.namespaceLog} unlink not processed because Objects database not connected`);
            return tools.maybeCallbackWithError(callback, tools.ERRORS.ERROR_DB_CLOSED);
        }

        this.#objects.unlink(_adapter, name, options, callback);
    }

    // external signatures
    /**
     * Renames a file in the DB.
     *
     * @param adapterName adapter name, or null for the current adapter
     * @param oldName current path to the file
     * @param newName new path to the file
     * @param callback return result
     */
    rename(adapterName: string | null, oldName: string, newName: string, callback: ioBroker.ErrnoCallback): void;
    /**
     * Renames a file in the DB.
     *
     * @param adapterName adapter name, or null for the current adapter
     * @param oldName current path to the file
     * @param newName new path to the file
     * @param options optional user context
     * @param callback return result
     */
    rename(
        adapterName: string | null,
        oldName: string,
        newName: string,
        options: { user?: ioBroker.ObjectIDs.User } | null,
        callback: ioBroker.ErrnoCallback,
    ): void;

    /**
     * Renames a file in the DB.
     *
     * @param _adapter adapter name, or null for the current adapter
     * @param oldName current path to the file
     * @param newName new path to the file
     * @param options optional user context
     * @param callback return result
     */
    rename(_adapter: unknown, oldName: unknown, newName: unknown, options: unknown, callback?: unknown): any {
        if (_adapter === null) {
            _adapter = this.name;
        }
        if (typeof options === 'function') {
            callback = options;
            options = null;
        }

        Validator.assertOptionalCallback(callback, 'callback');
        Validator.assertString(oldName, 'oldName');
        Validator.assertString(newName, 'newName');
        Validator.assertString(_adapter, '_adapter');
        if (options !== null && options !== undefined) {
            Validator.assertObject(options, 'options');
        }

        if (!this.#objects) {
            this._logger.info(`${this.namespaceLog} rename not processed because Objects database not connected`);
            return tools.maybeCallbackWithError(callback, tools.ERRORS.ERROR_DB_CLOSED);
        }

        return this.#objects.rename(_adapter, oldName, newName, options, callback);
    }

    /**
     * Creates a directory in the DB.
     *
     * @param adapterName adapter name, or null for the current adapter
     * @param path path to the directory
     * @param callback return result
     */
    mkdir(adapterName: string | null, path: string, callback: ioBroker.ErrnoCallback): void;
    /**
     * Creates a directory in the DB.
     *
     * @param adapterName adapter name, or null for the current adapter
     * @param path path to the directory
     * @param options optional user context
     * @param callback return result
     */
    mkdir(
        adapterName: string | null,
        path: string,
        options: {
            user?: ioBroker.ObjectIDs.User;
            owner?: ioBroker.ObjectIDs.User;
            ownerGroup?: ioBroker.ObjectIDs.Group;
        },
        callback: ioBroker.ErrnoCallback,
    ): void;
    /**
     * Creates a directory in the DB.
     *
     * @param _adapter adapter name, or null for the current adapter
     * @param dirname path to the directory
     * @param options optional user context
     * @param callback return result
     */
    mkdir(_adapter: unknown, dirname: unknown, options: unknown, callback?: unknown): any {
        if (_adapter === null) {
            _adapter = this.name;
        }
        if (typeof options === 'function') {
            callback = options;
            options = null;
        }

        Validator.assertOptionalCallback(callback, 'callback');
        Validator.assertString(_adapter, '_adapter');
        Validator.assertString(dirname, 'dirname');
        if (options !== undefined && options !== null) {
            Validator.assertObject(options, 'options');
        }

        if (!this.#objects) {
            this._logger.info(`${this.namespaceLog} mkdir not processed because Objects database not connected`);
            return tools.maybeCallbackWithError(callback, tools.ERRORS.ERROR_DB_CLOSED);
        }

        this.#objects.mkdir(_adapter, dirname, options, callback);
    }

    /**
     * Read file from DB.
     *
     * @param adapterName adapter name, or null for the current adapter
     * @param path path to file without adapter name
     * @param callback return result
     */
    readFile(adapterName: string | null, path: string, callback: ioBroker.ReadFileCallback): void;
    /**
     * Read file from DB.
     *
     * @param adapterName adapter name, or null for the current adapter
     * @param path path to file without adapter name
     * @param options optional user context
     * @param callback return result
     */
    readFile(
        adapterName: string | null,
        path: string,
        options: { user?: ioBroker.ObjectIDs.User } | null,
        callback: ioBroker.ReadFileCallback,
    ): void;

    /**
     * Read file from DB.
     *
     * This function reads the content of one file from DB for given adapter and file name.
     * ```js
     *      adapter.readFile('vis-2.0', '/main/vis-views.json', function (err, data) {
     *        // All enums
     *        if (err) adapter.log.error('Cannot read file: ' + err);
     *        adapter.log.info('Content of file is: ' + data);
     *      });
     * ```
     *
     * @param _adapter adapter name. If the adapter name is null, so the name (not instance) of the current adapter will be taken.
     * @param filename path to file without adapter name. E.g., If you want to read "/vis-2.0/main/views.json", here must be "/main/views.json" and _adapter must be equal to "vis-2.0".
     * @param options optional user context
     * @param callback return result
     *        ```js
     *            function (err, data) {
     *                // data is utf8 or binary Buffer depends on the file extension.
     *            }
     *        ```
     */
    readFile(_adapter: unknown, filename: unknown, options: unknown, callback?: unknown): any {
        if (_adapter === null) {
            _adapter = this.name;
        }

        if (typeof options === 'function') {
            callback = options;
            options = null;
        }

        Validator.assertString(_adapter, '_adapter');
        Validator.assertString(filename, 'filename');
        if (options !== null && options !== undefined) {
            Validator.assertObject(options, 'options');
        }
        Validator.assertCallback(callback, 'callback');

        if (!this.#objects) {
            this._logger.info(`${this.namespaceLog} readFile not processed because Objects database not connected`);
            return tools.maybeCallbackWithError(callback, tools.ERRORS.ERROR_DB_CLOSED);
        }

        this.#objects.readFile(_adapter, filename, options, callback);
    }

    // external signatures
    /**
     * Write file to DB.
     *
     * @param adapterName adapter name, or null for the current adapter
     * @param path path to the file
     * @param data data to write
     * @param callback return result
     */
    writeFile(adapterName: string | null, path: string, data: Buffer | string, callback: ioBroker.ErrnoCallback): void;
    /**
     * Write file to DB.
     *
     * @param adapterName adapter name, or null for the current adapter
     * @param path path to the file
     * @param data data to write
     * @param options optional user context
     * @param callback return result
     */
    writeFile(
        adapterName: string | null,
        path: string,
        data: Buffer | string,
        options: {
            virtualFile?: boolean;
            user?: ioBroker.ObjectIDs.User;
            group?: ioBroker.ObjectIDs.Group;
            mode?: number;
            mimeType?: string;
        } | null,
        callback: ioBroker.ErrnoCallback,
    ): void;

    /**
     * Write file to DB.
     *
     * This function writes the content of one file into DB for given adapter and file name.
     * ```js
     *      adapter.writeFile('vis-2.0', '/main/vis-views.json', data, function (err) {
     *        err && adapter.log.error('Cannot write file: ' + err);
     *      });
     * ```
     *
     * @param _adapter adapter name. If the adapter name is null, so the name (not instance) of the current adapter will be taken.
     * @param filename path to file without adapter name. E.g., If you want to read "/vis-2.0/main/views.json", here must be "/main/views.json" and _adapter must be equal to "vis-2.0".
     * @param data data as UTF8 string or buffer depends on the file extension.
     * @param options optional user context
     * @param callback return result
     *        ```js
     *            function (err) {
     *
     *            }
     *        ```
     */
    writeFile(_adapter: unknown, filename: unknown, data: unknown, options: unknown, callback?: unknown): MaybePromise {
        if (_adapter === null) {
            _adapter = this.name;
        }

        if (typeof options === 'function') {
            callback = options;
            options = null;
        }

        Validator.assertString(_adapter, '_adapter');
        Validator.assertString(filename, 'filename');
        if (options !== null && options !== undefined) {
            Validator.assertObject(options, 'options');
        }
        Validator.assertOptionalCallback(callback, 'callback');
        if (typeof data !== 'string') {
            Validator.assertBuffer(data, 'data');
        }

        if (!this.#objects) {
            this._logger.info(`${this.namespaceLog} writeFile not processed because Objects database not connected`);
            return tools.maybeCallbackWithError(callback, tools.ERRORS.ERROR_DB_CLOSED);
        }

        return this.#objects.writeFile(_adapter, filename, data, options, callback);
    }

    /**
     * Checks if file exists in DB.
     *
     * @param adapterName adapter name
     * @param path path to file without adapter name
     */
    fileExists(adapterName: string | null, path: string): Promise<boolean>;
    /**
     * Checks if file exists in DB.
     *
     * @param adapterName adapter name
     * @param path path to file without adapter name
     * @param callback cb function if none provided, a promise is returned
     */
    fileExists(adapterName: string | null, path: string, callback?: ioBroker.GenericCallback<boolean>): void;
    /**
     * Checks if file exists in DB.
     *
     * @param adapterName adapter name
     * @param path path to file without adapter name
     * @param options optional user context
     * @param callback cb function if none provided, a promise is returned
     */
    fileExists(
        adapterName: string | null,
        path: string,
        options: { user?: ioBroker.ObjectIDs.User } | null,
        callback: ioBroker.GenericCallback<boolean>,
    ): void;

    /**
     * Checks if file exists in DB.
     *
     * @param _adapter adapter name
     * @param filename path to file without adapter name. E.g., If you want to check "/vis-2.0/main/views.json", here must be "/main/views.json" and _adapter must be equal to "vis-2.0".
     * @param options optional user context
     * @param callback cb function if none provided, a promise is returned
     */
    async fileExists(
        _adapter: unknown,
        filename: unknown,
        options?: unknown,
        callback?: unknown,
    ): Promise<boolean | void> {
        if (typeof options === 'function') {
            callback = options;
            options = null;
        }

        Validator.assertOptionalCallback(callback, 'callback');
        Validator.assertString(_adapter, '_adapter');
        Validator.assertString(filename, 'filename');
        if (options !== null && options !== undefined) {
            Validator.assertObject(options, 'options');
        }

        if (!this.#objects) {
            this._logger.info(`${this.namespaceLog} fileExists not processed because Objects database not connected`);
            return tools.maybeCallbackWithError(callback, tools.ERRORS.ERROR_DB_CLOSED);
        }

        try {
            const exists = await this.#objects.fileExists(_adapter, filename, options);
            return tools.maybeCallbackWithError(callback, null, exists);
        } catch (e) {
            return tools.maybeCallbackWithError(callback, e);
        }
    }

    // external signatures
    /**
     * Formats a numeric value using the given format string.
     *
     * @param value the value to format
     * @param format optional format string for the decimal and thousands separator
     */
    formatValue(value: number | string, format?: string): string;
    /**
     * Formats a numeric value using the given format string.
     *
     * @param value the value to format
     * @param decimals number of decimals to keep
     * @param format optional format string for the decimal and thousands separator
     */
    formatValue(value: number | string, decimals: number, format?: string): string;
    /**
     * Formats a numeric value using the given format string.
     *
     * @param value the value to format
     * @param decimals number of decimals to keep, or the format string
     * @param _format optional format string for the decimal and thousands separator
     */
    formatValue(value: unknown, decimals: unknown, _format?: unknown): any {
        if (typeof decimals !== 'number') {
            _format = decimals;
            decimals = 2;
        }

        const format =
            // @ts-expect-error fix later
            !_format || _format.length !== 2
                ? this.isFloatComma === undefined
                    ? '.,'
                    : this.isFloatComma
                      ? '.,'
                      : ',.'
                : _format;

        if (typeof value !== 'number') {
            // @ts-expect-error fix later
            value = parseFloat(value);
        }
        // @ts-expect-error fix later
        return isNaN(value)
            ? ''
            : // @ts-expect-error fix later
              value
                  .toFixed(decimals)
                  // @ts-expect-error fix later
                  .replace(format[0], format[1])
                  // @ts-expect-error fix later
                  .replace(/\B(?=(\d{3})+(?!\d))/g, format[0]);
    }

    // external signature
    /**
     * Formats a date according to the given format string.
     *
     * @param dateObj the date to format
     * @param format optional format string
     */
    formatDate(dateObj: string | Date | number, format?: string): string;
    /**
     * Formats a date or duration according to the given format string.
     *
     * @param dateObj the date to format
     * @param isDuration whether the value represents a duration
     * @param format optional format string
     */
    formatDate(dateObj: string | Date | number, isDuration: boolean | string, format?: string): string;

    /**
     * Formats a date or duration according to the given format string.
     *
     * @param dateObj the date to format
     * @param isDuration whether the value represents a duration, or the format string
     * @param _format optional format string
     */
    formatDate(dateObj: unknown, isDuration: unknown, _format?: unknown): any {
        if ((typeof isDuration === 'string' && isDuration.toLowerCase() === 'duration') || isDuration === true) {
            isDuration = true;
        }
        if (typeof isDuration !== 'boolean') {
            _format = isDuration;
            isDuration = false;
        }

        if (!dateObj) {
            return '';
        }

        Validator.assertBoolean(isDuration, 'isDuration');
        if (_format !== undefined) {
            Validator.assertString(_format, 'format');
        }

        return this._formatDate({ dateObj: dateObj as any, isDuration, _format });
    }

    private _formatDate(_options: InternalFormatDateOptions): string {
        const { _format, dateObj: _dateObj } = _options;
        let { isDuration } = _options;

        let dateObj: Date;

        if (typeof _dateObj === 'string') {
            dateObj = new Date(_dateObj);
        }

        if (typeof _dateObj !== 'object') {
            const j = typeof _dateObj === 'number' ? _dateObj : parseInt(_dateObj, 10);
            if (j === _dateObj) {
                // may this is interval
                if (j < 946681200) {
                    isDuration = true;
                    dateObj = new Date(_dateObj);
                } else {
                    // if less 2000.01.01 00:00:00
                    dateObj = j < 946681200000 ? new Date(j * 1_000) : new Date(j);
                }
            } else {
                dateObj = new Date(_dateObj);
            }
        } else {
            dateObj = _dateObj;
        }
        const format = _format || this.dateFormat || 'DD.MM.YYYY';

        if (isDuration) {
            dateObj.setMilliseconds(dateObj.getMilliseconds() + dateObj.getTimezoneOffset() * 60 * 1_000);
        }

        const validFormatChars = 'YJГMМDTДhSчmмsс';
        let s = '';
        let result = '';

        const put = (s: string): string => {
            let v: number | string = '';
            switch (s) {
                case 'YYYY':
                case 'JJJJ':
                case 'ГГГГ':
                case 'YY':
                case 'JJ':
                case 'ГГ':
                    v = dateObj.getFullYear();
                    if (s.length === 2) {
                        v %= 100;
                    }
                    if (v <= 9) {
                        v = `0${v}`;
                    }
                    break;
                case 'MM':
                case 'M':
                case 'ММ':
                case 'М':
                    v = dateObj.getMonth() + 1;
                    if (v < 10 && s.length === 2) {
                        v = `0${v}`;
                    }
                    break;
                case 'DD':
                case 'TT':
                case 'D':
                case 'T':
                case 'ДД':
                case 'Д':
                    v = dateObj.getDate();
                    if (v < 10 && s.length === 2) {
                        v = `0${v}`;
                    }
                    break;
                case 'hh':
                case 'SS':
                case 'h':
                case 'S':
                case 'чч':
                case 'ч':
                    v = dateObj.getHours();
                    if (v < 10 && s.length === 2) {
                        v = `0${v}`;
                    }
                    break;
                case 'mm':
                case 'm':
                case 'мм':
                case 'м':
                    v = dateObj.getMinutes();
                    if (v < 10 && s.length === 2) {
                        v = `0${v}`;
                    }
                    break;
                case 'ss':
                case 's':
                case 'cc':
                case 'c':
                    v = dateObj.getSeconds();
                    if (v < 10 && s.length === 2) {
                        v = `0${v}`;
                    }
                    v = v.toString();
                    break;
                case 'sss':
                case 'ссс':
                    v = dateObj.getMilliseconds();
                    if (v < 10) {
                        v = `00${v}`;
                    } else if (v < 100) {
                        v = `0${v}`;
                    }
                    v = v.toString();
            }
            return (result += v);
        };

        for (let i = 0; i < format.length; i++) {
            if (validFormatChars.includes(format[i])) {
                s += format[i];
            } else {
                put(s);
                s = '';
                result += format[i];
            }
        }
        put(s);
        return result;
    }

    /**
     * Send a message to a specific instance or all instances of some specific adapter.
     *
     * @param instanceName name of the instance to send the message to
     * @param message message to send
     * @param callback optional return result
     */
    sendTo(
        instanceName: string,
        message: any,
        callback?: ioBroker.MessageCallback | ioBroker.MessageCallbackInfo,
    ): void;
    /**
     * Send a message to a specific instance or all instances of some specific adapter.
     *
     * @param instanceName name of the instance to send the message to
     * @param command command name
     * @param message message to send
     * @param callback optional return result
     * @param options optional options to control the send behaviour
     */
    sendTo(
        instanceName: string,
        command: string,
        message: any,
        callback?: ioBroker.MessageCallback | ioBroker.MessageCallbackInfo,
        options?: SendToOptions,
    ): void;

    /**
     * Send message to other adapter instance or all instances of adapter.
     *
     * This function sends a message to specific instance or all instances of some specific adapter.
     * If no instance given (e.g. "pushover"), the callback argument will be ignored. Because normally many responses will come.
     *
     * @param instanceName name of the instance where the message must be sent to. E.g. "pushover.0" or "system.adapter.pushover.0".
     * @param command command name, like "send", "browse", "list". Command is depend on target adapter implementation.
     * @param message object that will be given as argument for request
     * @param callback optional return result
     *        ```js
     *            function (result) {
     *              // result is target adapter specific and can vary from adapter to adapter
     *              if (!result) adapter.log.error('No response received');
     *            }
     *        ```
     * @param options optional options to define a timeout. This allows to get an error callback if no answer received in time (only if target is specific instance)
     */
    sendTo(instanceName: unknown, command: unknown, message: unknown, callback?: unknown, options?: unknown): any {
        if (typeof message === 'function' && typeof callback === 'undefined') {
            callback = message;
            message = undefined;
        }
        if (typeof message === 'undefined') {
            message = command;
            command = 'send';
        }

        // Legacy contract: bad arguments throw synchronously on the callback-style API.
        Validator.assertString(instanceName, 'instanceName');
        Validator.assertString(command, 'command');
        if (!tools.isObject(callback)) {
            Validator.assertOptionalCallback(callback, 'callback');
        }
        if (options !== undefined) {
            Validator.assertObject<SendToOptions>(options, 'options');
        }

        if (tools.isObject(callback)) {
            this.#fireAndForget(
                this.#async.sendTo(
                    instanceName,
                    command,
                    message,
                    this.#withSendFlags(options, { callback: callback as ioBroker.MessageCallbackInfo }),
                ),
                'Error in sendTo',
            );
            return;
        }

        const cb = callback as ioBroker.MessageCallback | undefined;

        if (typeof cb === 'function') {
            this.sendToAsync(instanceName, command, message, options).then(
                (reply: any) => cb(reply),
                (err: Error) => cb(err),
            );
            return;
        }

        this.#fireAndForget(
            this.#async.sendTo(instanceName, command, message, this.#withSendFlags(options, { expectReply: false })),
            'Error in sendTo',
        );
    }

    /**
     * Merges send-control flags into the caller-supplied options for delegation to the async facade.
     * A non-object `options` is forwarded unchanged so the facade's validation surfaces it.
     *
     * @param options caller-supplied send options (unvalidated)
     * @param flags control flags to apply
     * @param flags.expectReply when false, the facade sends fire-and-forget
     * @param flags.callback legacy callback-info header to attach to the message
     */
    #withSendFlags(options: unknown, flags: { expectReply?: boolean; callback?: ioBroker.MessageCallbackInfo }): any {
        if (options !== undefined && !tools.isObject(options)) {
            return options;
        }
        return { ...options, ...flags };
    }

    /**
     * Observes a fire-and-forget promise from the callback-compat layer, logging any rejection without
     * rethrowing. Used only where the legacy callback API had no channel to surface the error; async
     * callers on {@link AsyncAdapter} instead await and catch.
     *
     * @param promise the promise to observe
     * @param errorMessage log prefix describing the failed action
     */
    #fireAndForget(promise: Promise<unknown>, errorMessage: string): void {
        promise.catch((e: unknown) =>
            this._logger.error(`${this.namespaceLog} ${errorMessage}: ${e instanceof Error ? e.message : String(e)}`),
        );
    }

    /**
     * Async version of sendTo
     * As we have a special case (first arg can be error or result, we need to promisify manually)
     *
     * @param instanceName name of the instance where the message must be sent to. E.g. "pushover.0" or "system.adapter.pushover.0".
     * @param command command name, like "send", "browse", "list". Command is depend on target adapter implementation.
     * @param message object that will be given as argument for request
     * @param options optional options to define a timeout. This allows to get an error callback if no answer received in time (only if target is specific instance)
     */
    sendToAsync(instanceName: unknown, command: unknown, message?: unknown, options?: unknown): any {
        if (typeof message === 'function') {
            options = undefined;
            message = command;
            command = 'send';
        } else if (typeof message === 'undefined') {
            message = command;
            command = 'send';
        }
        return this.#async.sendTo(instanceName, command, message, this.#withSendFlags(options, { expectReply: true }));
    }

    /**
     * Send a message to a specific host or all hosts.
     *
     * @param hostName name of the host to send the message to, or null for all hosts
     * @param message message to send
     * @param callback optional return result
     */
    sendToHost(
        hostName: string | null,
        message: any,
        callback?: ioBroker.MessageCallback | ioBroker.MessageCallbackInfo,
    ): void;
    /**
     * Send a message to a specific host or all hosts.
     *
     * @param hostName name of the host to send the message to, or null for all hosts
     * @param command command name
     * @param message message to send
     * @param callback optional return result
     * @param options optional options to control the send behaviour
     */
    sendToHost(
        hostName: string | null,
        command: string,
        message: any,
        callback?: ioBroker.MessageCallback | ioBroker.MessageCallbackInfo,
        options?: SendToOptions,
    ): void;

    /**
     * Send message to specific host or to all hosts.
     *
     * This function sends a message to specific host or all hosts.
     * If no host name given (e.g. null), the callback argument will be ignored. Because normally many responses will come.
     *
     * @param hostName name of the host where the message must be sent to. E.g. "myPC" or "system.host.myPC". If argument is null, the message will be sent to all hosts.
     * @param command command name. One of: "cmdExec", "getRepository", "getRepositoryCompact", "getInstalled", "getVersion", "getDiagData", "getLocationOnDisk", "getDevList", "getLogs", "delLogs", "readDirAsZip", "writeDirAsZip", "readObjectsAsZip", "writeObjectsAsZip", "checkLogging", "checkDocker". Commands can be checked in controller.js (function processMessage)
     * @param message object that will be given as argument for request
     * @param callback optional return result
     *        ```js
     *            function (result) {
     *              // result is target adapter specific and can vary from command to command
     *              if (!result) adapter.log.error('No response received');
     *            }
     *        ```
     * @param options optional send options: a `timeout` for the answer, or the `user` this message is
     * sent on behalf of - the host sees it as `obj.user`
     */
    sendToHost(hostName: unknown, command: unknown, message: unknown, callback?: unknown, options?: unknown): any {
        if (typeof message === 'function' && typeof callback === 'undefined') {
            callback = message;
            message = undefined;
        }
        if (typeof message === 'undefined') {
            message = command;
            command = 'send';
        }

        // Legacy contract: bad arguments throw synchronously on the callback-style API.
        if (hostName !== null) {
            Validator.assertString(hostName, 'hostName');
        }
        Validator.assertString(command, 'command');
        if (!tools.isObject(callback)) {
            Validator.assertOptionalCallback(callback, 'callback');
        }
        if (options !== undefined) {
            Validator.assertObject<SendToOptions>(options, 'options');
        }

        if (tools.isObject(callback)) {
            this.#fireAndForget(
                this.#async.sendToHost(
                    hostName,
                    command,
                    message,
                    this.#withSendFlags(options, { callback: callback as ioBroker.MessageCallbackInfo }),
                ),
                'Error in sendToHost',
            );
            return;
        }

        const cb = callback as ioBroker.MessageCallback | undefined;

        // A broadcast (hostName === null) yields many replies, so the callback is ignored — matching legacy behavior.
        if (typeof cb === 'function' && hostName !== null) {
            this.sendToHostAsync(hostName, command, message, options).then(
                (reply: any) => cb(reply),
                (err: Error) => cb(err),
            );
            return;
        }

        this.#fireAndForget(
            this.#async.sendToHost(hostName, command, message, this.#withSendFlags(options, { expectReply: false })),
            'Error in sendToHost',
        );
    }

    /**
     * Async version of sendToHost
     *
     * @param hostName name of the host where the message must be sent to. E.g. "myPC" or "system.host.myPC". If argument is null, the message will be sent to all hosts.
     * @param command command name. One of: "cmdExec", "getRepository", "getRepositoryCompact", "getInstalled", "getVersion", "getDiagData", "getLocationOnDisk", "getDevList", "getLogs", "delLogs", "readDirAsZip", "writeDirAsZip", "readObjectsAsZip", "writeObjectsAsZip", "checkLogging", "checkDocker". Commands can be checked in controller.js (function processMessage)
     * @param message object that will be given as argument for request
     * @param options optional send options, e.g. a `timeout` or the `user` the message is sent for
     */
    sendToHostAsync(hostName: unknown, command: unknown, message?: unknown, options?: unknown): any {
        if (typeof message === 'undefined') {
            message = command;
            command = 'send';
        }
        // broadcast (null host) yields many responses → never wait for a reply
        return this.#async.sendToHost(
            hostName,
            command,
            message,
            this.#withSendFlags(options, { expectReply: hostName !== null }),
        );
    }

    /**
     * Send a message to an active UI Client
     *
     * @param options clientId and data options
     */
    sendToUI(options: SendToUserInterfaceClientOptions): Promise<void>;

    /**
     * Send a message to an active UI Client
     *
     * @param options clientId and data options
     */
    sendToUI(options: AllPropsUnknown<SendToUserInterfaceClientOptions>): Promise<void> {
        return this.#async.sendToUI(options);
    }

    /**
     * Send notification with given scope and category to host of this adapter
     *
     * @param scope scope to be addressed
     * @param category to be addressed, if a null message will be checked by regex of given scope
     * @param message message to be stored/checked
     * @param options Additional options for the notification, currently `contextData` is supported
     */
    registerNotification<Scope extends keyof ioBroker.NotificationScopes>(
        scope: Scope,
        category: ioBroker.NotificationScopes[Scope] | null,
        message: string,
        options?: NotificationOptions,
    ): Promise<void>;

    /**
     * Send notification with given scope and category to host of this adapter
     *
     * @param scope - scope to be addressed
     * @param category - to be addressed, if a null message will be checked by regex of given scope
     * @param message - message to be stored/checked
     * @param options - Additional options for the notification, currently `contextData` is supported
     */
    async registerNotification(scope: unknown, category: unknown, message: unknown, options?: unknown): Promise<void> {
        return this.#async.registerNotification(scope, category, message, options);
    }

    /**
     * Build an `iobdisk://` URL for a file in the data directory of this instance.
     *
     * A plain file path is only valid on the host where the file is. An `iobdisk://` URL also names the host, so it
     * can be handed to an instance on another host, which reads the file with {@link readDiskFile} or
     * {@link createDiskFileReadStream}. Example: `iobdisk://pi4/telegram.0/video/2026-11-04_10-00-00.mp4`
     *
     * Only files in the data directory of the instance can be addressed: `iobroker-data/<namespace>` as
     * `utils.getAbsoluteInstanceDataDir()` of adapter-core gives it, or the older `iobroker-data/<adapter>_<instance>`.
     *
     * @param filePath absolute path inside the data directory of this instance, or a path relative to `iobroker-data/<namespace>`
     * @throws {Error} if the file is outside the data directory of this instance
     */
    getDiskFileUrl(filePath: string): string {
        return this.#async.getDiskFileUrl(filePath);
    }

    /**
     * Read the whole file an `iobdisk://` URL points to.
     *
     * A file on this host is read from the disk. A file on another host is fetched piece by piece (1 MB each) from the
     * js-controller of that host, which needs js-controller 8.0 or newer (feature `CONTROLLER_DISK_FILES`).
     * For big files prefer {@link createDiskFileReadStream}, which does not hold the whole file in memory.
     *
     * @param url e.g. `iobdisk://pi4/telegram.0/video/2026-11-04_10-00-00.mp4`
     * @throws {Error} if the URL is invalid, the host does not answer or is too old, or the file does not exist or changes while it is read
     */
    async readDiskFile(url: string): Promise<Buffer> {
        return this.#async.readDiskFile(url);
    }

    /**
     * Read the file an `iobdisk://` URL points to as a stream, piece by piece, from this or another host.
     *
     * The errors of {@link readDiskFile} are emitted as `error` event of the stream.
     *
     * @param url e.g. `iobdisk://pi4/telegram.0/video/2026-11-04_10-00-00.mp4`
     * @throws {Error} if the URL is invalid
     */
    createDiskFileReadStream(url: string): Readable {
        return this.#async.createDiskFileReadStream(url);
    }

    /**
     * Delete the file an `iobdisk://` URL points to, e.g. a video of another instance after it was processed.
     *
     * A file on this host is deleted directly, a file on another host by the js-controller of that host (js-controller
     * 8.0 or newer, feature `CONTROLLER_DISK_FILES`). Only a regular file in the data directory of the instance is
     * deleted - never a directory, nothing outside the data directory, and a symbolic link is refused instead of
     * deleting its target.
     *
     * @param url e.g. `iobdisk://pi4/telegram.0/video/2026-11-04_10-00-00.mp4`
     * @returns `true` if the file was deleted, `false` if it did not exist (any more)
     * @throws {Error} if the URL is invalid, the host does not answer or is too old, or the file cannot be deleted
     */
    async deleteDiskFile(url: string): Promise<boolean> {
        return this.#async.deleteDiskFile(url);
    }

    /**
     * Register an exclusive resource (serial port, TCP/UDP port, USB device, ...) as used by this instance.
     *
     * Exclusive resources are the ones that cannot be occupied by more than one instance at the same time.
     * The information is forwarded to the host this instance runs on and stored under
     * `system.host.<hostname>.usedResources.<type>`, so the user gets an overview of the occupied resources
     * and can pick a free one when configuring a new instance.
     *
     * Registering is **additive**: call it once per occupied resource, in any order and from any number of
     * async init paths. The host drops what this instance registered before whenever the instance starts, so
     * a stale registration from a previous configuration cannot survive a restart.
     *
     * @param type the kind of resource, e.g. "serialPort" or "tcpPort"
     * @param data the strictly typed payload describing the resource, e.g. `{ port: '/dev/ttyUSB0' }`
     * @throws {Error} when the host refuses the registration - e.g. because `common.declareUsedResources` is not `true` - or does not answer
     */
    async registerUsedResource<T extends ioBroker.UsedResourceType>(
        type: T,
        data: ioBroker.UsedResourceData<T>,
    ): Promise<void> {
        return this.#async.registerUsedResource(type, data);
    }

    /**
     * Ask whether another instance on this host currently holds an exclusive resource, without
     * registering anything.
     *
     * Call this **before** opening the port or the device - afterwards the operating system has
     * already decided the conflict and this can only improve the error message.
     *
     * The answer is a hint, not a permission: the registry knows what adapters declare, so an empty
     * result does not promise the resource is free.
     *
     * @param type the kind of resource, e.g. "serialPort" or "tcpPort"
     * @param data description of the resource that is about to be used, e.g. `{ port: 1883 }`
     * @returns the entries of other instances that currently hold it, newest registration first
     * @throws {Error} when the host refuses the request or does not answer
     */
    async checkUsedResource<T extends ioBroker.UsedResourceType>(
        type: T,
        data?: Partial<ioBroker.UsedResourceData<T>>,
    ): Promise<ioBroker.RegisteredResource[]> {
        return this.#async.checkUsedResource(type, data);
    }

    /**
     * Free all exclusive resources this instance registered, across all types.
     *
     * This is not needed on start-up (the host already resets the registrations of a starting instance) nor
     * on shutdown (the host marks them as no longer held). Use it when the instance drops everything it
     * occupied while it keeps running, e.g. on a reconfiguration.
     *
     * @throws {Error} when the host refuses the command or does not answer
     */
    async clearUsedResources(): Promise<void> {
        return this.#async.clearUsedResources();
    }

    /**
     * Free previously registered exclusive resources of this instance.
     *
     * `data` is a **filter, not the exact payload**: every field it names must match, fields it does not name
     * are ignored. `freeUsedResource('tcpPort', { port: 8080 })` therefore also frees an entry registered as
     * `{ port: 8080, bind: '0.0.0.0' }`, and if `data` is omitted, all registered resources of the given
     * `type` for this instance are freed. The change is forwarded to the host this instance runs on and
     * reflected in `system.host.<hostname>.usedResources.<type>`; a filter that matches nothing is logged by
     * the host.
     *
     * @param type the kind of resource, e.g. "serialPort" or "tcpPort"
     * @param data the fields identifying the resources to free; if omitted, all resources of `type` are freed
     * @throws {Error} when the host refuses the command or does not answer
     */
    async freeUsedResource<T extends ioBroker.UsedResourceType>(
        type: T,
        data?: Partial<ioBroker.UsedResourceData<T>>,
    ): Promise<void> {
        return this.#async.freeUsedResource(type, data);
    }

    /**
     * Query the exclusive resources currently registered as used on the **host** this instance runs on.
     *
     * Unlike `registerUsedResource`/`freeUsedResource`/`clearUsedResources`, which only ever touch the
     * resources of this instance, this returns the resources of **all** instances of this host, so the user
     * (or an admin UI) can present an overview of what is occupied and pick something free.
     *
     * Reading is done directly from the state's DB (`system.host.<hostname>.usedResources.<type>`), which the
     * host keeps up to date; only the mutating calls go through the host to keep the registry consistent.
     *
     * @param type resource type to read, e.g. "serialPort"
     * @returns the list of registered resources of that type (across all instances of this host)
     */
    async getHostUsedResources<T extends ioBroker.UsedResourceType>(type: T): Promise<ioBroker.RegisteredResource<T>[]>;
    /**
     * Query the exclusive resources of every type currently registered as used on the host this instance runs on.
     *
     * @returns the list of registered resources (across all instances and types of this host)
     */
    async getHostUsedResources(): Promise<ioBroker.RegisteredResource[]>;

    /**
     * @param type resource type to read; if omitted, the resources of every type are returned
     * @returns the list of registered resources (across all instances of this host)
     */
    async getHostUsedResources(type?: ioBroker.UsedResourceType): Promise<ioBroker.RegisteredResource[]> {
        return type === undefined ? this.#async.getHostUsedResources() : this.#async.getHostUsedResources(type);
    }

    /**
     * Copy a directory of an installed adapter into a local directory - also from another host.
     *
     * The files of an adapter only exist on the hosts it is installed on. vis-2 for example collects the
     * `widgets` folder of every adapter with widgets, which fails when the adapter runs on another host. This
     * fetches such a directory: if the adapter is installed on this host, it is copied from its package,
     * otherwise the js-controller of the host hands the files out - small files several in one answer, big files
     * piece by piece, compressed with gzip where it helps (js-controller 8.0 or newer on that host, feature
     * `CONTROLLER_ADAPTER_FILES`).
     *
     * Only the package directory of the adapter can be read, and not all of it: everything below
     * `node_modules`, hidden files and directories (name starting with a dot) and symbolic links are left out.
     *
     * Existing files in `target` are overwritten, other files there are kept. If fetching fails, `target` may
     * hold a part of the files - fetch into an empty directory and move it into place when it is complete.
     *
     * @example
     * ```ts
     * const { host, files } = await adapter.fetchAdapterDir({
     *     adapter: 'wattcycle',
     *     path: 'widgets',
     *     target: '/opt/iobroker/iobroker-data/vis-2.0/remote/wattcycle',
     * });
     * ```
     * @param options which directory of which adapter, where to, and optionally from which host
     * @returns the host the files came from and the written files, relative to `target`
     * @throws {Error} if the adapter or path is invalid, no running host has the adapter, the host is too old or
     * does not answer, or a file changes while it is fetched
     */
    async fetchAdapterDir(options: FetchAdapterDirOptions): Promise<FetchAdapterDirResult> {
        return this.#async.fetchAdapterDir(options);
    }

    // external signatures
    /**
     * Writes value into states DB.
     *
     * @param id object ID of the state.
     * @param state simple value or object with attributes.
     * @param callback return result
     */
    setState<T extends ioBroker.SetStateCallback | undefined>(
        id: string | ioBroker.IdObject,
        state: ioBroker.State | ioBroker.StateValue | ioBroker.SettableState,
        callback?: T,
    ): T extends unknown ? ioBroker.SetStatePromise : void;
    /**
     * Writes value into states DB.
     *
     * @param id object ID of the state.
     * @param state simple value or object with attributes.
     * @param ack optional is command(false) or status(true)
     * @param callback return result
     */
    setState<T extends ioBroker.SetStateCallback | undefined>(
        id: string | ioBroker.IdObject,
        state: ioBroker.State | ioBroker.StateValue | ioBroker.SettableState,
        ack: boolean,
        callback?: T,
    ): T extends unknown ? ioBroker.SetStatePromise : void;
    /**
     * Writes value into states DB.
     *
     * @param id object ID of the state.
     * @param state simple value or object with attributes.
     * @param options optional user context
     * @param callback return result
     */
    setState<T extends ioBroker.SetStateCallback | undefined>(
        id: string | ioBroker.IdObject,
        state: ioBroker.State | ioBroker.StateValue | ioBroker.SettableState,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
        callback?: T,
    ): T extends unknown ? ioBroker.SetStatePromise : void;
    /**
     * Writes value into states DB.
     *
     * @param id object ID of the state.
     * @param state simple value or object with attributes.
     * @param ack optional is command(false) or status(true)
     * @param options optional user context
     * @param callback return result
     */
    setState<T extends ioBroker.SetStateCallback | undefined>(
        id: string | ioBroker.IdObject,
        state: ioBroker.State | ioBroker.StateValue | ioBroker.SettableState,
        ack: boolean,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
        callback?: T,
    ): T extends unknown ? ioBroker.SetStatePromise : void;

    /**
     * Writes value into states DB.
     *
     * This function can write values into states DB for this adapter.
     * Only Ids that belong to this adapter can be modified. So the function automatically adds "adapter.X." to ID.
     * ack, options and callback are optional
     *
     * @param id object ID of the state.
     * @param state simple value or object with attributes.
     *  If state is object and ack exists too as function argument, function argument has priority.
     *  ```js
     *      {
     *          val:    value,
     *          ack:    true|false,       // default - false; is command(false) or status(true)
     *          ts:     timestampMS,      // default - now
     *          q:      qualityAsNumber,  // default - 0 (ok)
     *          from:   origin,           // default - this adapter
     *          c:      comment,          // default - empty
     *          expire: expireInSeconds   // default - 0
     *          lc:     timestampMS       // default - automatic calculation
     *      }
     *  ```
     * @param ack optional is command(false) or status(true)
     * @param options optional user context
     * @param callback optional return error and id
     *        ```js
     *            function (err, id) {
     *              if (err) adapter.log.error('Cannot set value for "' + id + '": ' + err);
     *            }
     *        ```
     */
    setState(
        id: unknown,
        state: unknown,
        ack: unknown,
        options?: unknown,
        callback?: unknown,
    ): Promise<void | string> | void {
        if (typeof state === 'object' && typeof ack !== 'boolean') {
            callback = options;
            options = ack;
            ack = undefined;
        }
        if (typeof options === 'function') {
            callback = options;
            options = {};
        }

        if (typeof ack === 'function') {
            callback = ack;
            ack = undefined;
        }

        if (!tools.isObject(id)) {
            // it can be id object or string
            Validator.assertString(id, 'id');
        }

        if (ack !== undefined) {
            Validator.assertBoolean(ack, 'ack');
        }

        Validator.assertOptionalCallback(callback, 'callback');

        if (options !== undefined && options !== null) {
            Validator.assertObject(options, 'options');
        }

        return this._setState({ id, state: state as ioBroker.SettableState, ack, options, callback });
    }

    private async _setState(_options: InternalSetStateOptions): Promise<void | string> {
        const { state, ack, options, callback } = _options;
        const { id } = _options;

        if (!this.#states) {
            // if states is no longer existing, we do not need to set
            this._logger.info(`${this.namespaceLog} setState not processed because States database not connected`);
            return tools.maybeCallbackWithError(callback, tools.ERRORS.ERROR_DB_CLOSED);
        }
        if (!this.#objects) {
            this._logger.info(`${this.namespaceLog} setState not processed because Objects database not connected`);
            return tools.maybeCallbackWithError(callback, tools.ERRORS.ERROR_DB_CLOSED);
        }

        try {
            this._utils.validateId(id as string, false, null);
        } catch (e) {
            return tools.maybeCallbackWithError(callback, e);
        }

        const fixedId = this._utils.fixId(id, false);
        let stateObj: ioBroker.SettableState;

        if (tools.isObject(state)) {
            // Verify that the passed state object is valid
            try {
                this._utils.validateSetStateObjectArgument(state);
                stateObj = state;
            } catch (e) {
                return tools.maybeCallbackWithError(callback, e);
            }
        } else {
            // wrap non-object values in a state object
            // @ts-expect-error fix later
            stateObj = state !== undefined ? { val: state } : {};
        }

        if (stateObj.val === undefined && !Object.keys(stateObj).length) {
            // undefined is not allowed as state.val -> return
            return tools.maybeCallbackWithError(callback, 'undefined is not a valid state value');
        }

        if (ack !== undefined) {
            stateObj.ack = ack;
        }

        // if state.from provided, we use it else, we set default property
        stateObj.from =
            typeof stateObj.from === 'string' && stateObj.from !== ''
                ? stateObj.from
                : `system.adapter.${this.namespace}`;
        stateObj.user = options?.user || SYSTEM_ADMIN_USER;

        let permCheckRequired = false;
        if (options?.user && options.user !== SYSTEM_ADMIN_USER) {
            permCheckRequired = true;
        }

        let obj: ioBroker.StateObject | null | undefined;
        try {
            if (permCheckRequired) {
                obj = (await this._checkStates(fixedId, options || {}, 'setState')).objs[0];
            } else {
                obj = (await this.#objects.getObject(fixedId, options)) as ioBroker.StateObject | null | undefined;
            }
        } catch (e) {
            return tools.maybeCallbackWithError(callback, e);
        }

        if (!this.#objects) {
            // if objects is no longer existing, we do not need to unsubscribe
            this._logger.info(
                `${this.namespaceLog} setForeignState not processed because Objects database not connected`,
            );
            return tools.maybeCallbackWithError(callback, tools.ERRORS.ERROR_DB_CLOSED);
        }

        if (this.performStrictObjectChecks) {
            // validate that object exists, read-only logic ok, type ok, etc. won't throw now
            await this._utils.performStrictObjectCheck(fixedId, stateObj);
        }

        if (fixedId.startsWith(ALIAS_STARTS_WITH)) {
            // write alias
            if (obj?.common?.alias?.id) {
                // id can be string or can have attribute write
                const aliasId = tools.isObject(obj.common.alias.id) ? obj.common.alias.id.write : obj.common.alias.id;

                // validate here because we use objects/states db directly
                try {
                    this._utils.validateId(aliasId, true, null);
                } catch (e) {
                    this._logger.warn(`${this.namespaceLog} Error validating alias id of ${fixedId}: ${e.message}`);
                    return tools.maybeCallbackWithError(
                        callback,
                        `Error validating alias id of ${fixedId}: ${e.message}`,
                    );
                }

                // check the rights
                let targetObj;
                try {
                    if (permCheckRequired) {
                        targetObj = (await this._checkStates(aliasId, options || {}, 'setState')).objs[0];
                    } else {
                        targetObj = (await this.#objects.getObject(aliasId, options)) as
                            ioBroker.StateObject | null | undefined;
                    }
                } catch (e) {
                    return tools.maybeCallbackWithError(callback, e);
                }

                if (!this.#states) {
                    // if states is no longer existing, we do not need to unsubscribe
                    this._logger.info(
                        `${this.namespaceLog} setForeignState not processed because States database not connected`,
                    );
                    return tools.maybeCallbackWithError(callback, tools.ERRORS.ERROR_DB_CLOSED);
                }

                // write target state
                this.outputCount++;
                try {
                    const res = await this.#states.setState(
                        aliasId,
                        tools.formatAliasValue({
                            sourceCommon: obj?.common,
                            targetCommon: targetObj?.common,
                            state: stateObj as ioBroker.State,
                            logger: this._logger,
                            logNamespace: this.namespaceLog,
                            sourceId: obj?._id,
                            targetId: targetObj?._id,
                        }),
                    );

                    return tools.maybeCallbackWithError(callback, null, res);
                } catch (e) {
                    return tools.maybeCallbackWithError(callback, e);
                }
            } else {
                this._logger.warn(`${this.namespaceLog} Alias ${fixedId} has no target 2`);
                return tools.maybeCallbackWithError(callback, `Alias ${fixedId} has no target`);
            }
        } else {
            if (!this.#states) {
                // if states is no longer existing, we do not need to unsubscribe
                this._logger.info(
                    `${this.namespaceLog} setForeignState not processed because States database not connected`,
                );
                return tools.maybeCallbackWithError(callback, tools.ERRORS.ERROR_DB_CLOSED);
            }

            this.outputCount++;
            try {
                const res = await this.#states.setState(fixedId, stateObj);
                return tools.maybeCallbackWithError(callback, null, res);
            } catch (e) {
                return tools.maybeCallbackWithError(callback, e);
            }
        }
    }

    // Cache will be cleared if user or group changes. Important! only if subscribed.
    private async _getUserGroups(options: GetUserGroupsOptions): Promise<GetUserGroupsOptions> {
        if (this.users[options.user]) {
            options.groups = this.users[options.user].groups;
            options.acl = this.users[options.user].acl;
            return options;
        }
        options.groups = [];
        let userAcl: ioBroker.UserObject | null | undefined;
        try {
            userAcl = await this.getForeignObjectAsync(options.user, null);
        } catch {
            // ignore
        }

        if (!userAcl) {
            // User does not exist
            this._logger.error(`${this.namespaceLog} unknown user "${options.user}"`);
            return options;
        }
        let groups;
        try {
            groups = await this.getForeignObjectsAsync('*', 'group', null, null);
        } catch {
            // ignore
        }

        // aggregate all groups permissions, where this user is
        if (groups) {
            for (const group of Object.values(groups)) {
                if (group.common.members.includes(options.user)) {
                    options.groups.push(group._id);
                }
            }
        }

        // read all groups for this user
        this.users[options.user] = {
            groups: options.groups,
            acl: {},
        };
        await this._getGroups(options.groups);
        // combine all rights
        const user = this.users[options.user];
        for (const gName of options.groups) {
            if (!this.groups[gName].common?.acl) {
                continue;
            }
            const group = this.groups[gName];

            if (group.common?.acl?.file) {
                if (!user.acl?.file) {
                    user.acl ||= {};
                    user.acl.file ||= {};

                    user.acl.file.create = group.common.acl.file.create;
                    user.acl.file.read = group.common.acl.file.read;
                    user.acl.file.write = group.common.acl.file.write;
                    user.acl.file.delete = group.common.acl.file.delete;
                    user.acl.file.list = group.common.acl.file.list;
                } else {
                    user.acl.file.create ||= group.common.acl.file.create;
                    user.acl.file.read ||= group.common.acl.file.read;
                    user.acl.file.write ||= group.common.acl.file.write;
                    user.acl.file.delete ||= group.common.acl.file.delete;
                    user.acl.file.list ||= group.common.acl.file.list;
                }
            }

            if (group.common?.acl?.object) {
                if (!user.acl || !user.acl.object) {
                    user.acl ||= {};
                    user.acl.object ||= {};

                    user.acl.object.create = group.common.acl.object.create;
                    user.acl.object.read = group.common.acl.object.read;
                    user.acl.object.write = group.common.acl.object.write;
                    user.acl.object.delete = group.common.acl.object.delete;
                    user.acl.object.list = group.common.acl.object.list;
                } else {
                    user.acl.object.create ||= group.common.acl.object.create;
                    user.acl.object.read ||= group.common.acl.object.read;
                    user.acl.object.write ||= group.common.acl.object.write;
                    user.acl.object.delete ||= group.common.acl.object.delete;
                    user.acl.object.list ||= group.common.acl.object.list;
                }
            }

            if (group.common?.acl?.users) {
                if (!user.acl || !user.acl.users) {
                    user.acl ||= {};
                    user.acl.users ||= {};

                    user.acl.users.create = group.common.acl.users.create;
                    user.acl.users.read = group.common.acl.users.read;
                    user.acl.users.write = group.common.acl.users.write;
                    user.acl.users.delete = group.common.acl.users.delete;
                    user.acl.users.list = group.common.acl.users.list;
                } else {
                    user.acl.users.create ||= group.common.acl.users.create;
                    user.acl.users.read ||= group.common.acl.users.read;
                    user.acl.users.write ||= group.common.acl.users.write;
                    user.acl.users.delete ||= group.common.acl.users.delete;
                    user.acl.users.list ||= group.common.acl.users.list;
                }
            }
            if (group.common?.acl?.state) {
                if (!user.acl || !user.acl.state) {
                    user.acl ||= {};
                    user.acl.state ||= {};

                    user.acl.state.create = group.common.acl.state.create;
                    user.acl.state.read = group.common.acl.state.read;
                    user.acl.state.write = group.common.acl.state.write;
                    user.acl.state.delete = group.common.acl.state.delete;
                    user.acl.state.list = group.common.acl.state.list;
                } else {
                    user.acl.state.create ||= group.common.acl.state.create;
                    user.acl.state.read ||= group.common.acl.state.read;
                    user.acl.state.write ||= group.common.acl.state.write;
                    user.acl.state.delete ||= group.common.acl.state.delete;
                    user.acl.state.list ||= group.common.acl.state.list;
                }
            }
        }
        options.acl = user.acl;
        return options;
    }

    private _checkState(
        obj: ioBroker.StateObject,
        options: Partial<GetUserGroupsOptions>,
        command: CheckStateCommand,
    ): boolean {
        // Members of the administrator group are not restricted by the ACL of a state, the same as for objects and files
        if (options.groups?.includes(SYSTEM_ADMIN_GROUP)) {
            return true;
        }
        const limitToOwnerRights = options.limitToOwnerRights === true;
        if (obj?.acl) {
            obj.acl.state ||= obj.acl.object;

            if (obj.acl.state) {
                if (!options.acl) {
                    this._logger.warn(
                        `${this.namespaceLog} Permission error for user "${options.user} on "${obj._id}": ${command}`,
                    );
                    return false;
                }
                // If user is owner
                if (options.user === obj.acl.owner) {
                    if (command === 'setState' || command === 'delState') {
                        if (command === 'delState' && !options.acl.state!.delete) {
                            this._logger.warn(
                                `${this.namespaceLog} Permission error for user "${options.user} on "${obj._id}": ${command}`,
                            );
                            return false;
                        } else if (command === 'setState' && !options.acl.state!.write) {
                            this._logger.warn(
                                `${this.namespaceLog} Permission error for user "${options.user} on "${obj._id}": ${command}`,
                            );
                            return false;
                        } else if (!(obj.acl.state & ACCESS_USER_WRITE)) {
                            this._logger.warn(
                                `${this.namespaceLog} Permission error for user "${options.user} on "${obj._id}": ${command}`,
                            );
                            return false;
                        }
                    } else if (command === 'getState') {
                        if (!(obj.acl.state & ACCESS_USER_READ) || !options.acl.state!.read) {
                            this._logger.warn(
                                `${this.namespaceLog} Permission error for user "${options.user} on "${obj._id}": ${command}`,
                            );
                            return false;
                        }
                    } else {
                        this._logger.warn(
                            `${this.namespaceLog} Called unknown command on "${obj._id}": ${command as any}`,
                        );
                    }
                } else if (options.groups?.includes(obj.acl.ownerGroup) && !limitToOwnerRights) {
                    if (command === 'setState' || command === 'delState') {
                        if (command === 'delState' && !options.acl.state!.delete) {
                            this._logger.warn(
                                `${this.namespaceLog} Permission error for user "${options.user} on "${obj._id}": ${command}`,
                            );
                            return false;
                        } else if (command === 'setState' && !options.acl.state!.write) {
                            this._logger.warn(
                                `${this.namespaceLog} Permission error for user "${options.user} on "${obj._id}": ${command}`,
                            );
                            return false;
                        } else if (!(obj.acl.state & ACCESS_GROUP_WRITE)) {
                            this._logger.warn(
                                `${this.namespaceLog} Permission error for user "${options.user} on "${obj._id}": ${command}`,
                            );
                            return false;
                        }
                    } else if (command === 'getState') {
                        if (!(obj.acl.state & ACCESS_GROUP_READ) || !options.acl.state!.read) {
                            this._logger.warn(
                                `${this.namespaceLog} Permission error for user "${options.user} on "${obj._id}": ${command}`,
                            );
                            return false;
                        }
                    } else {
                        this._logger.warn(
                            `${this.namespaceLog} Called unknown command on "${obj._id}": ${command as any}`,
                        );
                    }
                } else if (!limitToOwnerRights) {
                    if (command === 'setState' || command === 'delState') {
                        if (command === 'delState' && !options.acl.state!.delete) {
                            this._logger.warn(
                                `${this.namespaceLog} Permission error for user "${options.user} on "${obj._id}": ${command}`,
                            );
                            return false;
                        } else if (command === 'setState' && !options.acl.state!.write) {
                            this._logger.warn(
                                `${this.namespaceLog} Permission error for user "${options.user} on "${obj._id}": ${command}`,
                            );
                            return false;
                        } else if (!(obj.acl.state & ACCESS_EVERY_WRITE)) {
                            this._logger.warn(
                                `${this.namespaceLog} Permission error for user "${options.user}" on "${obj._id}": ${command}`,
                            );
                            return false;
                        }
                    } else if (command === 'getState') {
                        if (!(obj.acl.state & ACCESS_EVERY_READ) || !options.acl.state!.read) {
                            this._logger.warn(
                                `${this.namespaceLog} Permission error for user "${options.user}"on "${obj._id}" : ${command}`,
                            );
                            return false;
                        }
                    } else {
                        this._logger.warn(
                            `${this.namespaceLog} Called unknown command on "${obj._id}": ${command as any}`,
                        );
                        return false;
                    }
                } else {
                    this._logger.warn(`${this.namespaceLog} Permissions limited to Owner rights on "${obj._id}"`);
                    return false;
                }
            } else if (limitToOwnerRights) {
                this._logger.warn(`${this.namespaceLog} Permissions limited to Owner rights on "${obj._id}"`);
                return false;
            }
        } else if (limitToOwnerRights) {
            this._logger.warn(`${this.namespaceLog} Permissions limited to Owner rights on "${obj._id}"`);
            return false;
        }

        return true;
    }

    /**
     * Whether a user may read something - a state, an object, or a file of an adapter.
     *
     * The answer is the one the database would give: the ACL of the thing, its owner, the groups of
     * the user and the default ACL of the system all go into it, and members of the administrator
     * group are not restricted by any of it. It is the question a socket server has to ask before it
     * hands an event to a connection - a subscription says what a client is interested in, never what
     * it may see - and asking it here keeps a second implementation of the same rules out of the
     * adapters.
     *
     * Two cases are worth knowing, because they follow the database rather than intuition:
     * a state whose object does not exist may be read by anyone, exactly as `getState` reads it, and
     * an object that does not exist is not something that can be kept from anybody either.
     *
     * Only reading is asked about here. Writing and deleting are checked where they happen - the call
     * that writes refuses by itself - and can be added to this the same way if something needs to know
     * beforehand.
     *
     * @param options what is to be read, and by whom
     * @returns whether that user may read it; rejects only where the question itself cannot be
     * answered, e.g. with the databases gone
     */
    async mayRead(options: MayReadOptions): Promise<boolean> {
        Validator.assertObject<MayReadOptions>(options, 'options');
        Validator.assertString(options.user, 'options.user');
        Validator.assertString(options.id, 'options.id');

        const { user, id, type } = options;

        if (type === 'file') {
            if (!this.#objects) {
                throw new Error(tools.ERRORS.ERROR_DB_CLOSED);
            }
            return new Promise((resolve, reject) =>
                this.#objects!.checkFileRights(
                    id,
                    options.fileName ?? null,
                    { user },
                    objectsUtils.CONSTS.ACCESS_READ,
                    error => {
                        if (!error) {
                            return resolve(true);
                        }
                        const message = typeof error === 'string' ? error : error.message;
                        if (message === ERROR_PERMISSION) {
                            return resolve(false);
                        }
                        reject(typeof error === 'string' ? new Error(error) : error);
                    },
                ),
            );
        }

        try {
            if (type === 'state') {
                await this._checkStates(id, { user }, 'getState');
            } else {
                await this.getForeignObjectAsync(id, { user });
            }
            return true;
        } catch (e) {
            if (e.message === ERROR_PERMISSION) {
                return false;
            }
            throw e;
        }
    }

    private async _checkStates(
        ids: string | string[],
        options: Partial<GetUserGroupsOptions>,
        command: CheckStateCommand,
    ): Promise<CheckStatesResult> {
        if (!options.groups) {
            options = await this._getUserGroups(options as GetUserGroupsOptions);
        }

        if (!Array.isArray(ids)) {
            ids = [ids];
        }

        if (options._objects) {
            if (!ids.length) {
                return { ids, objs: [] };
            }

            const objs: ioBroker.StateObject[] = [];
            const allowedIds: string[] = [];

            // the objects belong to the ids by their position, so both have to be filtered together
            ids.forEach((id, i) => {
                const obj = options._objects![i];
                if (obj && this._checkState(obj, options, command)) {
                    objs.push(obj);
                    allowedIds.push(id);
                }
            });

            return { ids: allowedIds, objs };
        }
        const objs: ioBroker.StateObject[] = [];

        for (const id of ids) {
            let originalChecked: boolean | undefined;

            if (options.checked !== undefined) {
                originalChecked = options.checked;
            }

            options.checked = true;

            if (!this.#objects) {
                this._logger.info(
                    `${this.namespaceLog} checkStates not processed because Objects database not connected`,
                );

                throw new Error(tools.ERRORS.ERROR_DB_CLOSED);
            }

            const obj = (await this.#objects.getObject(id, options)) as ioBroker.StateObject;

            objs.push(obj);

            if (originalChecked !== undefined) {
                options.checked = originalChecked;
            } else {
                options.checked = undefined;
            }

            if (!this._checkState(obj, options, command)) {
                throw new Error(ERROR_PERMISSION);
            }
        }

        return { ids, objs };
    }

    private async _getGroups(ids: string[]): Promise<void> {
        for (const id of ids) {
            let obj;
            try {
                obj = (await this.getForeignObjectAsync(id)) as ioBroker.GroupObject;
            } catch {
                // ignore
            }
            if (this.groups[id] === undefined) {
                this.groups[id] = obj || {};
            }
        }
    }

    private async _setStateChangedHelper(id: string, state: ioBroker.SettableState): Promise<SetStateChangedResult> {
        if (!this.#objects) {
            this._logger.info(
                `${this.namespaceLog} setStateChanged not processed because Objects database not connected`,
            );

            throw new Error(tools.ERRORS.ERROR_DB_CLOSED);
        }

        if (id.startsWith(ALIAS_STARTS_WITH)) {
            let obj;
            let err;
            try {
                obj = await this.#objects.getObject(id);
            } catch (e) {
                err = e;
            }
            if (obj?.common?.alias?.id) {
                // id can be string or can have attribute write
                const aliasId = tools.isObject(obj.common.alias.id) ? obj.common.alias.id.write : obj.common.alias.id;
                return this._setStateChangedHelper(aliasId, state);
            }
            this._logger.warn(`${this.namespaceLog} ${err ? err.message : `Alias ${id} has no target 1`}`);
            throw new Error(err ? err.message : `Alias ${id} has no target`);
        } else {
            const oldState = await this.getForeignStateAsync(id, null);

            let differ = false;
            if (!oldState || this.#redundancy.mustWrite(id)) {
                differ = true;
            } else if (state.val !== oldState.val) {
                differ = true;
            } else if (state.ack !== undefined && state.ack !== oldState.ack) {
                differ = true;
            } else if (state.q !== undefined && state.q !== oldState.q) {
                differ = true;
            } else if (state.ts !== undefined && state.ts !== oldState.ts) {
                differ = true;
            } else if (state.c !== undefined && state.c !== oldState.c) {
                // if comment changed
                differ = true;
            } else if (state.expire !== undefined && state.expire !== oldState.expire) {
                differ = true;
            } else if (state.from !== undefined && state.from !== oldState.from) {
                differ = true;
            } else if (state.user !== undefined && state.user !== oldState.user) {
                differ = true;
            }

            if (differ) {
                if (this.performStrictObjectChecks) {
                    // validate that object exists, read-only logic ok, type ok, etc. won't throw now
                    await this._utils.performStrictObjectCheck(id, state);
                }
                this.outputCount++;
                await this.#states!.setState(id, state);
                return { id, notChanged: false };
            }
            return { id, notChanged: true };
        }
    }

    /**
     * Writes value into states DB only if the value really changed.
     *
     * @param id object ID of the state.
     * @param state simple value or object with attributes.
     * @param callback return result
     */
    setStateChanged(
        id: string,
        state: ioBroker.State | ioBroker.StateValue | ioBroker.SettableState,
        callback?: ioBroker.SetStateChangedCallback,
    ): void;
    /**
     * Writes value into states DB only if the value really changed.
     *
     * @param id object ID of the state.
     * @param state simple value or object with attributes.
     * @param ack optional is command(false) or status(true)
     * @param callback return result
     */
    setStateChanged(
        id: string,
        state: ioBroker.State | ioBroker.StateValue | ioBroker.SettableState,
        ack: boolean,
        callback?: ioBroker.SetStateChangedCallback,
    ): void;
    /**
     * Writes value into states DB only if the value really changed.
     *
     * @param id object ID of the state.
     * @param state simple value or object with attributes.
     * @param options optional user context
     * @param callback return result
     */
    setStateChanged(
        id: string,
        state: ioBroker.State | ioBroker.StateValue | ioBroker.SettableState,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
        callback?: ioBroker.SetStateChangedCallback,
    ): void;
    /**
     * Writes value into states DB only if the value really changed.
     *
     * @param id object ID of the state.
     * @param state simple value or object with attributes.
     * @param ack optional is command(false) or status(true)
     * @param options optional user context
     * @param callback return result
     */
    setStateChanged(
        id: string,
        state: ioBroker.State | ioBroker.StateValue | ioBroker.SettableState,
        ack: boolean,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
        callback?: ioBroker.SetStateChangedCallback,
    ): void;

    /**
     * Writes value into states DB only if the value really changed.
     *
     * This function can write values into states DB for this adapter.
     * Only Ids that belong to this adapter can be modified. So the function automatically adds "adapter.X." to ID.
     * ack, options and callback are optional
     *
     * @param id object ID of the state.
     * @param state simple value or object with attribues.
     * @param ack optional is command(false) or status(true)
     * @param options optional user context
     * @param callback optional return error, id and notChanged
     *        ```js
     *            function (err, id, notChanged) {
     *              if (err) adapter.log.error('Cannot set value for "' + id + '": ' + err);
     *              if (!notChanged) adapter.log.debug('Value was changed');
     *            }
     *        ```
     */
    setStateChanged(id: unknown, state: unknown, ack: unknown, options?: unknown, callback?: unknown): any {
        if (typeof state === 'object' && typeof ack !== 'boolean') {
            callback = options;
            options = ack;
            ack = undefined;
        }
        if (typeof options === 'function') {
            callback = options;
            options = {};
        }

        if (typeof ack === 'function') {
            callback = ack;
            ack = undefined;
        }

        if (!tools.isObject(id)) {
            // it can be id object or string
            Validator.assertString(id, 'id');
        }

        if (ack !== undefined) {
            Validator.assertBoolean(ack, 'ack');
        }

        Validator.assertOptionalCallback(callback, 'callback');

        if (options !== undefined && options !== null) {
            Validator.assertObject(options, 'options');
        }

        return this._setStateChanged({ id, state: state as ioBroker.SettableState, ack, options, callback });
    }

    private async _setStateChanged(_options: InternalSetStateChangedOptions): Promise<void> {
        const { id, ack, options, callback, state } = _options;
        if (!this.#states) {
            // if states is no longer existing, we do not need to unsubscribe
            this._logger.info(
                `${this.namespaceLog} setStateChanged not processed because States database not connected`,
            );
            return tools.maybeCallbackWithError(callback, tools.ERRORS.ERROR_DB_CLOSED);
        }

        try {
            this._utils.validateId(id as string, false, null);
        } catch (e) {
            return tools.maybeCallbackWithError(callback, e);
        }

        const fixedId = this._utils.fixId(id, false);

        let stateObj: ioBroker.SettableState;

        if (tools.isObject(state)) {
            // Verify that the passed state object is valid
            try {
                this._utils.validateSetStateObjectArgument(state);
            } catch (e) {
                return tools.maybeCallbackWithError(callback, e);
            }
            stateObj = state;
        } else {
            // wrap non-object values in a state object
            // @ts-expect-error fix later
            stateObj = state !== undefined ? { val: state } : {};
        }

        if (stateObj.val === undefined && !Object.keys(stateObj).length) {
            // undefined is not allowed as state.val -> return
            return tools.maybeCallbackWithError(callback, 'undefined is not a valid state value');
        }

        if (ack !== undefined) {
            stateObj.ack = ack;
        }

        // if state.from provided, we use it else, we set default property
        stateObj.from =
            typeof stateObj.from === 'string' && stateObj.from !== ''
                ? stateObj.from
                : `system.adapter.${this.namespace}`;
        if (options?.user && options.user !== SYSTEM_ADMIN_USER) {
            try {
                await this._checkStates(fixedId, options, 'setState');
            } catch (e) {
                return tools.maybeCallbackWithError(callback, e);
            }

            const res = await this._setStateChangedHelper(fixedId, stateObj);
            // @ts-expect-error todo fix it
            return tools.maybeCallbackWithError(callback, null, res.id, res.notChanged);
        }
        const res = await this._setStateChangedHelper(fixedId, stateObj);
        return tools.maybeCallbackWithError(callback, null, res.id, res.notChanged) as void;
    }

    /**
     * Writes value into states DB for any instance.
     *
     * @param id object ID of the state.
     * @param state simple value or object with attributes.
     * @param callback return result
     */
    setForeignState(
        id: string,
        state: ioBroker.State | ioBroker.StateValue | ioBroker.SettableState,
        callback?: ioBroker.SetStateCallback,
    ): void;
    /**
     * Writes value into states DB for any instance.
     *
     * @param id object ID of the state.
     * @param state simple value or object with attributes.
     * @param ack optional is command(false) or status(true)
     * @param callback return result
     */
    setForeignState(
        id: string,
        state: ioBroker.State | ioBroker.StateValue | ioBroker.SettableState,
        ack: boolean,
        callback?: ioBroker.SetStateCallback,
    ): void;
    /**
     * Writes value into states DB for any instance.
     *
     * @param id object ID of the state.
     * @param state simple value or object with attributes.
     * @param options optional user context
     * @param callback return result
     */
    setForeignState(
        id: string,
        state: ioBroker.State | ioBroker.StateValue | ioBroker.SettableState,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
        callback?: ioBroker.SetStateCallback,
    ): void;
    /**
     * Writes value into states DB for any instance.
     *
     * @param id object ID of the state.
     * @param state simple value or object with attributes.
     * @param ack optional is command(false) or status(true)
     * @param options optional user context
     * @param callback return result
     */
    setForeignState(
        id: string,
        state: ioBroker.State | ioBroker.StateValue | ioBroker.SettableState,
        ack: boolean,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
        callback?: ioBroker.SetStateCallback,
    ): void;

    /**
     * Writes value into states DB for any instance.
     *
     * This function can write values into states DB for all instances and system states too.
     * ack, options and callback are optional
     *
     * @param id object ID of the state.
     * @param state simple value or object with attribues.
     *  If state is object, so the ack will be ignored and must be included into object.
     *  ```js
     *      {
     *          val:    value,
     *          ack:    true|false,       // default - false; is command(false) or status(true)
     *          ts:     timestampMS,      // default - now
     *          q:      qualityAsNumber,  // default - 0 (ok)
     *          from:   origin,           // default - this adapter
     *          c:      comment,          // default - empty
     *          expire: expireInSeconds   // default - 0
     *          lc:     timestampMS       // default - automatic calculation
     *      }
     *  ```
     * @param ack optional is command(false) or status(true)
     * @param options optional user context
     * @param callback optional return error and id
     *        ```js
     *            function (err, id) {
     *              if (err) adapter.log.error('Cannot set value for "' + id + '": ' + err);
     *            }
     *        ```
     */
    async setForeignState(
        id: unknown,
        state: unknown,
        ack: unknown,
        options?: unknown,
        callback?: unknown,
    ): Promise<any> {
        if (typeof state === 'object' && typeof ack !== 'boolean') {
            callback = options;
            options = ack;
            ack = undefined;
        }

        if (typeof options === 'function') {
            callback = options;
            options = {};
        }

        if (typeof ack === 'function') {
            callback = ack;
            ack = undefined;
        }

        if (!this.#states) {
            // if states is no longer existing, we do not need to unsubscribe
            this._logger.info(
                `${this.namespaceLog} setForeignState not processed because States database not connected`,
            );
            return tools.maybeCallbackWithError(callback as ioBroker.SetStateCallback, tools.ERRORS.ERROR_DB_CLOSED);
        }

        if (!this.#objects) {
            this._logger.info(
                `${this.namespaceLog} setForeignState not processed because Objects database not connected`,
            );
            return tools.maybeCallbackWithError(callback as ioBroker.SetStateCallback, tools.ERRORS.ERROR_DB_CLOSED);
        }

        try {
            this._utils.validateId(id as string, true, null);
        } catch (e) {
            return tools.maybeCallbackWithError(callback as ioBroker.SetStateCallback, e);
        }

        if (tools.isObject(state)) {
            // Verify that the passed state object is valid
            try {
                this._utils.validateSetStateObjectArgument(state);
            } catch (e) {
                return tools.maybeCallbackWithError(callback as ioBroker.SetStateCallback, e);
            }
        } else {
            // wrap non-object values in a state object
            state = state !== undefined ? { val: state } : {};
        }

        if ((state as ioBroker.State).val === undefined && !Object.keys(state as ioBroker.State).length) {
            // undefined is not allowed as state.val -> return
            this._logger.info(`${this.namespaceLog} undefined is not a valid state value for id "${id as string}"`);
            // TODO: reactivate line below + test in in next controller version (02.05.2021)
            // return tools.maybeCallbackWithError(callback, 'undefined is not a valid state value');
        }

        if (ack !== undefined) {
            (state as ioBroker.State).ack = ack as boolean;
        }

        // if state.from provided, we use it else, we set default property
        (state as ioBroker.State).from =
            typeof (state as ioBroker.State).from === 'string' && (state as ioBroker.State).from !== ''
                ? (state as ioBroker.State).from
                : `system.adapter.${this.namespace}`;
        (state as ioBroker.State).user = (options as { user?: ioBroker.ObjectIDs.User })?.user || SYSTEM_ADMIN_USER;

        if (!id || typeof id !== 'string') {
            const warn = id ? `ID can be only string and not "${typeof id}"` : `Empty ID: ${JSON.stringify(state)}`;
            this._logger.warn(`${this.namespaceLog} ${warn}`);
            return tools.maybeCallbackWithError(callback as ioBroker.SetStateCallback, warn);
        }

        id = this.fixForbiddenCharsInId(id);

        if (
            (options as { user?: ioBroker.ObjectIDs.User })?.user &&
            (options as { user?: ioBroker.ObjectIDs.User }).user !== SYSTEM_ADMIN_USER
        ) {
            let obj: ioBroker.StateObject;
            try {
                obj = (await this._checkStates(id as string, options as { user?: ioBroker.ObjectIDs.User }, 'setState'))
                    .objs[0];
            } catch (e) {
                return tools.maybeCallbackWithError(callback as ioBroker.SetStateCallback, e);
            }
            if (!this.#states) {
                // if states is no longer existing, we do not need to unsubscribe
                this._logger.info(
                    `${this.namespaceLog} setForeignState not processed because States database not connected`,
                );
                return tools.maybeCallbackWithError(
                    callback as ioBroker.SetStateCallback,
                    tools.ERRORS.ERROR_DB_CLOSED,
                );
            }

            if (this.performStrictObjectChecks) {
                // validate that object exists, read-only logic ok, type ok, etc. won't throw now
                await this._utils.performStrictObjectCheck(id as string, state as ioBroker.State);
            }

            if ((id as string).startsWith(ALIAS_STARTS_WITH)) {
                // write alias
                if (obj?.common?.alias?.id) {
                    // id can be string or can have attribute write
                    const aliasId = tools.isObject(obj.common.alias.id)
                        ? obj.common.alias.id.write
                        : obj.common.alias.id;

                    // validate here because we use objects/states db directly
                    try {
                        this._utils.validateId(aliasId, true, null);
                    } catch (e) {
                        this._logger.warn(
                            `${this.namespaceLog} Error validating alias id of ${id as string}: ${e.message}`,
                        );
                        return tools.maybeCallbackWithError(
                            callback as ioBroker.SetStateCallback,
                            `Error validating alias id of ${id as string}: ${e.message}`,
                        );
                    }

                    let targetObj;
                    // we ignore permissions on the target object and thus get it as admin user
                    try {
                        targetObj = await this.#objects.getObject(aliasId, {
                            ...(options as { user?: ioBroker.ObjectIDs.User }),
                            user: SYSTEM_ADMIN_USER,
                        });
                    } catch (e) {
                        return tools.maybeCallbackWithError(callback as ioBroker.SetStateCallback, e);
                    }
                    if (!this.#states) {
                        // if states is no longer existing, we do not need to unsubscribe
                        this._logger.info(
                            `${this.namespaceLog} setForeignState not processed because States database not connected`,
                        );
                        return tools.maybeCallbackWithError(
                            callback as ioBroker.SetStateCallback,
                            tools.ERRORS.ERROR_DB_CLOSED,
                        );
                    }

                    this.outputCount++;
                    this.#states.setState(
                        aliasId,
                        tools.formatAliasValue({
                            sourceCommon: obj?.common,
                            targetCommon: targetObj?.common as Partial<ioBroker.StateCommon>,
                            state: state as ioBroker.State,
                            logger: this._logger,
                            logNamespace: this.namespaceLog,
                            sourceId: obj?._id,
                            targetId: targetObj?._id,
                        }),
                        callback as ioBroker.SetStateCallback,
                    );
                } else {
                    this._logger.warn(`${this.namespaceLog} Alias ${id as string} has no target 3`);
                    return tools.maybeCallbackWithError(
                        callback as ioBroker.SetStateCallback,
                        `Alias ${id as string} has no target`,
                    );
                }
            } else {
                if (!this.#states) {
                    // if states is no longer existing, we do not need to unsubscribe
                    this._logger.info(
                        `${this.namespaceLog} setForeignState not processed because States database not connected`,
                    );
                    return tools.maybeCallbackWithError(
                        callback as ioBroker.SetStateCallback,
                        tools.ERRORS.ERROR_DB_CLOSED,
                    );
                }

                this.outputCount++;
                this.#states.setState(id as string, state as ioBroker.State, callback as ioBroker.SetStateCallback);
            }
        } else {
            // write alias
            if ((id as string).startsWith(ALIAS_STARTS_WITH)) {
                if (!this.#objects) {
                    this._logger.info(
                        `${this.namespaceLog} setForeignState not processed because Objects database not connected`,
                    );
                    return tools.maybeCallbackWithError(
                        callback as ioBroker.SetStateCallback,
                        tools.ERRORS.ERROR_DB_CLOSED,
                    );
                }

                // read alias id
                const obj = (await this.#objects.getObjectAsync(
                    id as string,
                    options as { user?: ioBroker.ObjectIDs.User },
                )) as ioBroker.StateObject;

                if (obj?.common?.alias?.id) {
                    // alias id can be a string or can have id.write
                    const targetId = tools.isObject(obj.common.alias.id)
                        ? obj.common.alias.id.write
                        : obj.common.alias.id;

                    // validate here because we use objects/states db directly
                    try {
                        this._utils.validateId(targetId, true, null);
                    } catch (e) {
                        this._logger.warn(
                            `${this.namespaceLog} Error validating alias id of ${id as string}: ${e.message}`,
                        );
                        return tools.maybeCallbackWithError(
                            callback as ioBroker.SetStateCallback,
                            `Error validating alias id of ${id as string}: ${e.message}`,
                        );
                    }

                    if (!this.#objects) {
                        // if objects is no longer existing, we do not need to unsubscribe
                        this._logger.info(
                            `${this.namespaceLog} setForeignState not processed because Objects database not connected`,
                        );
                        return tools.maybeCallbackWithError(
                            callback as ioBroker.SetStateCallback,
                            tools.ERRORS.ERROR_DB_CLOSED,
                        );
                    }

                    // read object for formatting - we ignore permissions on the target object and thus get it as admin user
                    const targetObj = await this.#objects.getObject(targetId, {
                        ...(options as { user?: ioBroker.ObjectIDs.User }),
                        user: SYSTEM_ADMIN_USER,
                    });

                    if (!this.#states) {
                        // if states is no longer existing, we do not need to unsubscribe
                        this._logger.info(
                            `${this.namespaceLog} setForeignState not processed because States database not connected`,
                        );
                        return tools.maybeCallbackWithError(
                            callback as ioBroker.SetStateCallback,
                            tools.ERRORS.ERROR_DB_CLOSED,
                        );
                    }

                    this.outputCount++;
                    this.#states.setState(
                        targetId,
                        tools.formatAliasValue({
                            sourceCommon: obj.common,
                            targetCommon: targetObj?.common as ioBroker.StateCommon | undefined,
                            state: state as ioBroker.State,
                            logger: this._logger,
                            logNamespace: this.namespaceLog,
                            sourceId: obj._id,
                            targetId: targetObj?._id,
                        }),
                        callback as ioBroker.SetStateCallback,
                    );
                } else {
                    this._logger.warn(`${this.namespaceLog} Alias ${id as string} has no target 4`);
                    return tools.maybeCallbackWithError(
                        callback as ioBroker.SetStateCallback,
                        `Alias ${id as string} has no target`,
                    );
                }
            } else {
                if (this.performStrictObjectChecks) {
                    if (!this.#objects) {
                        // if objects is no longer existing, we do not need to unsubscribe
                        this._logger.info(
                            `${this.namespaceLog} setForeignState not processed because Objects database not connected`,
                        );
                        return tools.maybeCallbackWithError(
                            callback as ioBroker.SetStateCallback,
                            tools.ERRORS.ERROR_DB_CLOSED,
                        );
                    }

                    // validate that object exists, read-only logic ok, type ok, etc. won't throw now
                    await this._utils.performStrictObjectCheck(id as string, state as ioBroker.State);
                }
                if (!this.#states) {
                    // if states is no longer existing, we do not need to unsubscribe
                    this._logger.info(
                        `${this.namespaceLog} setForeignState not processed because States database not connected`,
                    );
                    return tools.maybeCallbackWithError(
                        callback as ioBroker.SetStateCallback,
                        tools.ERRORS.ERROR_DB_CLOSED,
                    );
                }

                this.outputCount++;
                this.#states.setState(id as string, state as ioBroker.State, callback as ioBroker.SetStateCallback);
            }
        }
    }

    /**
     * Writes value into states DB for any instance only if the value really changed.
     *
     * @param id object ID of the state.
     * @param state simple value or object with attributes.
     * @param callback return result
     */
    setForeignStateChanged(
        id: string,
        state: ioBroker.State | ioBroker.StateValue | ioBroker.SettableState,
        callback?: ioBroker.SetStateChangedCallback,
    ): void;
    /**
     * Writes value into states DB for any instance only if the value really changed.
     *
     * @param id object ID of the state.
     * @param state simple value or object with attributes.
     * @param ack optional is command(false) or status(true)
     * @param callback return result
     */
    setForeignStateChanged(
        id: string,
        state: ioBroker.State | ioBroker.StateValue | ioBroker.SettableState,
        ack: boolean,
        callback?: ioBroker.SetStateChangedCallback,
    ): void;
    /**
     * Writes value into states DB for any instance only if the value really changed.
     *
     * @param id object ID of the state.
     * @param state simple value or object with attributes.
     * @param options optional user context
     * @param callback return result
     */
    setForeignStateChanged(
        id: string,
        state: ioBroker.State | ioBroker.StateValue | ioBroker.SettableState,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
        callback?: ioBroker.SetStateChangedCallback,
    ): void;
    /**
     * Writes value into states DB for any instance only if the value really changed.
     *
     * @param id object ID of the state.
     * @param state simple value or object with attributes.
     * @param ack optional is command(false) or status(true)
     * @param options optional user context
     * @param callback return result
     */
    setForeignStateChanged(
        id: string,
        state: ioBroker.State | ioBroker.StateValue | ioBroker.SettableState,
        ack: boolean,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
        callback?: ioBroker.SetStateChangedCallback,
    ): void;

    /**
     * Writes value into states DB for any instance, but only if state changed.
     *
     * This function can write values into states DB for all instances and system states too.
     * ack, options and callback are optional
     *
     * @param id object ID of the state.
     * @param state simple value or object with attribues.
     *  If state is object and ack exists too as function argument, function argument has priority.
     *  ```js
     *      {
     *          val:    value,
     *          ack:    true|false,       // default - false; is command(false) or status(true)
     *          ts:     timestampMS,      // default - now
     *          q:      qualityAsNumber,  // default - 0 (ok)
     *          from:   origin,           // default - this adapter
     *          c:      comment,          // default - empty
     *          expire: expireInSeconds   // default - 0
     *          lc:     timestampMS       // default - automatic calculation
     *      }
     *  ```
     * @param ack optional is command(false) or status(true)
     * @param options optional user context
     * @param callback optional return error and id
     *        ```js
     *            function (err, id) {
     *              if (err) adapter.log.error('Cannot set value for "' + id + '": ' + err);
     *            }
     *        ```
     */
    async setForeignStateChanged(
        id: unknown,
        state: unknown,
        ack: unknown,
        options?: unknown,
        callback?: unknown,
    ): Promise<void | [id: string, changed: boolean]> {
        if (typeof state === 'object' && typeof ack !== 'boolean') {
            callback = options;
            options = ack;
            ack = undefined;
        }

        if (typeof options === 'function') {
            callback = options;
            options = {};
        }

        if (typeof ack === 'function') {
            callback = ack;
            ack = undefined;
        }

        if (!this.#states) {
            // if states is no longer existing, we do not need to unsubscribe
            this._logger.info(
                `${this.namespaceLog} setForeignStateChanged not processed because States database not connected`,
            );
            return tools.maybeCallbackWithError(
                callback as ioBroker.SetStateChangedCallback,
                tools.ERRORS.ERROR_DB_CLOSED,
            );
        }

        try {
            this._utils.validateId(id as string, true, null);
        } catch (e) {
            return tools.maybeCallbackWithError(callback as ioBroker.SetStateChangedCallback, e);
        }

        if (tools.isObject(state)) {
            // Verify that the passed state object is valid
            try {
                this._utils.validateSetStateObjectArgument(state);
            } catch (e) {
                return tools.maybeCallbackWithError(callback as ioBroker.SetStateChangedCallback, e);
            }
        } else {
            // wrap non-object values in a state object
            state = state !== undefined ? { val: state } : {};
        }

        if (
            (state as ioBroker.SettableState).val === undefined &&
            !Object.keys(state as ioBroker.SettableState).length
        ) {
            // undefined is not allowed as state.val -> return
            this._logger.info(`${this.namespaceLog} undefined is not a valid state value for id "${id as string}"`);
            // TODO: reactivate line below + test in in next controller version (02.05.2021)
            // return tools.maybeCallbackWithError(callback, 'undefined is not a valid state value');
        }

        if (ack !== undefined) {
            (state as ioBroker.SettableState).ack = ack as boolean;
        }

        // if state.from provided, we use it else, we set default property
        (state as ioBroker.SettableState).from =
            typeof (state as ioBroker.SettableState).from === 'string' && (state as ioBroker.SettableState).from !== ''
                ? (state as ioBroker.SettableState).from
                : `system.adapter.${this.namespace}`;
        (state as ioBroker.SettableState).user =
            (options as { user?: ioBroker.ObjectIDs.User })?.user || SYSTEM_ADMIN_USER;

        id = this.fixForbiddenCharsInId(id as string);

        if (
            (options as { user?: ioBroker.ObjectIDs.User })?.user &&
            (options as { user?: ioBroker.ObjectIDs.User }).user !== SYSTEM_ADMIN_USER
        ) {
            try {
                await this._checkStates(id as string, options as { user?: ioBroker.ObjectIDs.User }, 'setState');
            } catch (e) {
                return tools.maybeCallbackWithError(callback as ioBroker.SetStateChangedCallback, e);
            }

            const res = await this._setStateChangedHelper(id as string, state as ioBroker.State);
            return tools.maybeCallbackWithError(
                callback as ioBroker.SetStateChangedCallback,
                null,
                res.id,
                res.notChanged,
            );
        }
        const res = await this._setStateChangedHelper(id as string, state as ioBroker.State);
        return tools.maybeCallbackWithError(callback as ioBroker.SetStateChangedCallback, null, res.id, res.notChanged);
    }

    /**
     * Read value from states DB.
     *
     * @param id object ID of the state.
     * @param callback return result
     */
    getState(id: string, callback: ioBroker.GetStateCallback): void;
    /**
     * Read value from states DB.
     *
     * @param id object ID of the state.
     * @param options optional user context
     * @param callback return result
     */
    getState(
        id: string,
        options: { user?: ioBroker.ObjectIDs.User } | null | undefined,
        callback: ioBroker.GetStateCallback,
    ): void;

    /**
     * Read value from states DB.
     *
     * This function can read values from states DB for this adapter.
     * Only Ids that belong to this adapter can be read. So the function automatically adds "adapter.X." to ID.
     *
     * @param id object ID of the state.
     * @param options optional user context
     * @param callback return result
     *        ```js
     *            function (err, state) {
     *              if (err) adapter.log.error('Cannot read value: ' + err);
     *            }
     *        ```
     *
     *        See possible attributes of the state in `setState` explanation
     */
    getState(id: unknown, options?: unknown, callback?: unknown): ioBroker.GetStatePromise {
        // we use any types here, because validation takes place in foreign method
        // get state does the same as getForeignState but fixes the id first

        if (!tools.isObject(id)) {
            Validator.assertString(id, 'id');
        }
        const fixedId = this._utils.fixId(id, false);
        return this.getForeignState(
            fixedId,
            options as { user?: ioBroker.ObjectIDs.User } | null | undefined,
            callback as ioBroker.GetStateCallback,
        );
    }

    /**
     * Read value from states DB for any instance and system state.
     *
     * @param id object ID of the state.
     * @param callback return result
     */
    getForeignState(id: string, callback: ioBroker.GetStateCallback): ioBroker.GetStatePromise;
    /**
     * Read value from states DB for any instance and system state.
     *
     * @param id object ID of the state.
     * @param options optional user context
     * @param callback return result
     */
    getForeignState(
        id: string,
        options: { user?: ioBroker.ObjectIDs.User } | null | undefined,
        callback: ioBroker.GetStateCallback,
    ): ioBroker.GetStatePromise;

    /**
     * Read value from states DB for any instance and system state.
     *
     * This function can read values from states DB for all instances and adapters. It expects the full path of object ID.
     *
     * @param id object ID of the state.
     * @param options optional user context
     * @param callback return result
     *        ```js
     *            function (err, state) {
     *              if (err) adapter.log.error('Cannot read value: ' + err);
     *            }
     *        ```
     *
     *        See possible attributes of the state in `setState` explanation
     */
    getForeignState(
        id: unknown,
        options: unknown,
        callback?: unknown,
    ): Promise<ioBroker.CallbackReturnTypeOf<ioBroker.GetStateCallback> | void> {
        if (typeof options === 'function') {
            callback = options;
            options = {};
        }

        Validator.assertString(id, 'id');
        if (options !== null && options !== undefined) {
            Validator.assertObject(options, 'options');
        }
        Validator.assertOptionalCallback(callback, 'callback');

        return this._getForeignState({ id, options, callback });
    }

    private async _getForeignState(
        _options: InternalGetStateOptions,
    ): Promise<ioBroker.CallbackReturnTypeOf<ioBroker.GetStateCallback> | void> {
        const { id, options, callback } = _options;

        if (!this.#states) {
            // if states is no longer existing, we do not need to unsubscribe
            this._logger.info(
                `${this.namespaceLog} getForeignState not processed because States database not connected`,
            );
            return tools.maybeCallbackWithError(callback, tools.ERRORS.ERROR_DB_CLOSED);
        }

        if (!this.#objects) {
            this._logger.info(
                `${this.namespaceLog} getForeignState not processed because Objects database not connected`,
            );
            return tools.maybeCallbackWithError(callback, tools.ERRORS.ERROR_DB_CLOSED);
        }

        try {
            this._utils.validateId(id, true, options);
        } catch (e) {
            return tools.maybeCallbackWithError(callback, e);
        }

        let permCheckRequired = false;
        if (options?.user && options.user !== SYSTEM_ADMIN_USER) {
            permCheckRequired = true;
        }

        let obj: ioBroker.StateObject | null | undefined;
        try {
            if (permCheckRequired) {
                obj = (await this._checkStates(id, options || {}, 'getState')).objs[0];
            } else {
                obj = (await this.#objects.getObject(id, options)) as ioBroker.StateObject | null | undefined;
            }
        } catch (e) {
            return tools.maybeCallbackWithError(callback, e);
        }

        if (id.startsWith(ALIAS_STARTS_WITH)) {
            if (obj?.common?.alias?.id) {
                // id can be string or can have attribute id.read
                const aliasId = tools.isObject(obj.common.alias.id) ? obj.common.alias.id.read : obj.common.alias.id;

                // validate here because we use objects/states db directly
                try {
                    this._utils.validateId(aliasId, true, null);
                } catch (e) {
                    this._logger.warn(`${this.namespaceLog} Error validating alias id of ${id}: ${e.message}`);
                    return tools.maybeCallbackWithError(callback, `Error validating alias id of ${id}: ${e.message}`);
                }

                if (aliasId) {
                    let sourceObj;
                    try {
                        // we ignore permissions on the source object and thus get it as admin user
                        sourceObj = (await this.#objects.getObject(aliasId, {
                            ...options,
                            user: SYSTEM_ADMIN_USER,
                        })) as ioBroker.StateObject | null | undefined;
                    } catch (e) {
                        return tools.maybeCallbackWithError(callback, e);
                    }

                    let state: ioBroker.State | undefined | null;
                    if (this.oStates && this.oStates[aliasId]) {
                        state = deepClone(this.oStates[aliasId]);
                    } else {
                        this.inputCount++;
                        try {
                            state = await this.#states.getState(aliasId);
                        } catch (e) {
                            return tools.maybeCallbackWithError(callback, e);
                        }
                    }

                    return tools.maybeCallbackWithError(
                        callback,
                        null,
                        tools.formatAliasValue({
                            sourceCommon: sourceObj?.common,
                            targetCommon: obj.common,
                            state,
                            logger: this._logger,
                            logNamespace: this.namespaceLog,
                            sourceId: sourceObj?._id,
                            targetId: obj._id,
                        }),
                    );
                }
            } else {
                // alias object non-existing or points to nowhere -> handle it like a non-existing state
                return tools.maybeCallbackWithError(callback, null, null);
            }
        } else {
            if (this.oStates && this.oStates[id]) {
                return tools.maybeCallbackWithError(callback, null, this.oStates[id]);
            }
            return callback ? this.#states.getState(id, callback) : this.#states.getState(id);
        }
    }

    // find out default history instance
    private async _getDefaultHistory(): Promise<void> {
        if (!this.defaultHistory) {
            // read default history instance from system.config
            let data;
            try {
                data = await this.getForeignObjectAsync('system.config', null);
            } catch {
                // ignore
            }

            if (data?.common) {
                this.defaultHistory = data.common.defaultHistory;
            }
            if (data?.native) {
                this._systemSecret = data.native.secret;
            }

            // if no default history set
            if (!this.defaultHistory) {
                let _obj;
                // read all adapters
                try {
                    _obj = await this.#objects!.getObjectViewAsync('system', 'instance', {
                        startkey: 'system.adapter.',
                        endkey: 'system.adapter.\u9999',
                    });
                } catch {
                    // ignore
                }

                if (_obj?.rows) {
                    for (const row of _obj.rows) {
                        if (row.value?.common && row.value.common.type === 'storage') {
                            this.defaultHistory = row.id.substring('system.adapter.'.length);
                            break;
                        }
                    }
                }
                if (!this.defaultHistory) {
                    this.defaultHistory = 'history.0';
                }
            }
        }
    }

    /**
     * Read historian data for states of any instance or system state.
     *
     * @param id object ID of the state.
     * @param options the query options for the history
     * @param callback return result
     */
    getHistory(id: string, options: ioBroker.GetHistoryOptions, callback: ioBroker.GetHistoryCallback): void;
    /**
     * Read historian data for states of any instance or system state.
     *
     * @param id object ID of the state.
     * @param callback return result
     */
    getHistory(id: string, callback: ioBroker.GetHistoryCallback): void;

    /**
     * Read historian data for states of any instance or system state.
     *
     * This function can read values from history adapters like: history, sql, influxdb. It expects the full path of object ID.
     * Normally only foreign history has interest, so there is no getHistory and getForeignHistory
     *
     * Possible options:
     *
     *  - instance - (optional) name of instance, where to read the historian data, e.g. 'history.0', 'sql.1'. By default, will be taken from system settings.
     *  - start - (optional) time in ms - Date.now()', by default is (now - 1 week)
     *  - end - (optional) time in ms - Date.now()', by default is (now + 5000 seconds)
     *  - step - (optional) used in aggregate (m4, max, min, average, total) step in ms of intervals
     *  - count - number of values if aggregate is 'onchange' or number of intervals if other aggregate method. Count will be ignored if step is set.
     *  - from - if from field should be included in answer
     *  - ack - if ack field should be included in answer
     *  - q - if q field should be included in answer
     *  - addId - if id field should be included in answer
     *  - limit - do not return more entries than limit
     *  - ignoreNull - if null values should be included (false), replaced by last not null value (true) or replaced with 0 (0)
     *  - sessionId - (optional) identifier of request, will be returned back in the answer
     *  - aggregate - aggregate method:
     *      - minmax - used special algorithm. Splice the whole time range in small intervals and find for every interval max, min, start and end values.
     *      - max - Splice the whole time range in small intervals and find for every interval max value and use it for this interval (nulls will be ignored).
     *      - min - Same as max, but take minimal value.
     *      - average - Same as max, but take average value.
     *      - total - Same as max, but calculate total value.
     *      - count - Same as max, but calculate number of values (nulls will be calculated).
     *      - none - No aggregation at all. Only raw values in the given period.
     *
     * @param id object ID of the state.
     * @param options see function description
     * @param callback return result
     *        ```js
     *            function (error, result, step, sessionId) {
     *              if (error) adapter.log.error('Cannot read value: ' + err);
     *            }
     *        ```
     *
     *        See possible attributes of the state in `setState` explanation
     */
    getHistory(id: unknown, options: unknown, callback?: unknown): any {
        if (typeof options === 'function') {
            callback = options;
            options = {};
        }

        Validator.assertString(id, 'id');
        if (options !== null && options !== undefined) {
            Validator.assertObject(options, 'options');
        }
        Validator.assertCallback(callback, 'callback');

        return this._getHistory({ id, options, callback });
    }

    // Checked implementation
    private async _getHistory(_options: InternalGetHistoryOptions): Promise<void> {
        const { id, callback } = _options;
        let { options } = _options;

        try {
            this._utils.validateId(id, true, null);
        } catch (e) {
            return tools.maybeCallbackWithError(callback, e);
        }

        options ||= {};
        options.end ||= Date.now() + 5000000;
        if (!options.count && !options.start) {
            options.start ||= Date.now() - 604800000; // - 1 week
        }

        if (!options.instance) {
            if (!this.defaultHistory) {
                // read default history instance from system.config
                await this._getDefaultHistory();
                return this.getHistory(id, options, callback);
            }
            options.instance = this.defaultHistory;
        }

        if (options?.user && options.user !== SYSTEM_ADMIN_USER) {
            try {
                await this._checkStates(id, options, 'getState');
            } catch (e) {
                return tools.maybeCallbackWithError(callback, e);
            }
        }

        this.sendTo(
            options.instance || 'history.0',
            'getHistory',
            { id, options },
            (res: {
                error?: Error | null;
                result?: ioBroker.GetHistoryResult;
                step?: number;
                sessionId?: number;
            }): void => {
                tools.maybeCallbackWithError(callback, res.error, res.result, res.step, res.sessionId);
            },
        );
    }

    /**
     * Convert ID into object with device's, channel's and state's name.
     *
     * @param id short or long string of ID like "stateID" or "adapterName.0.stateID".
     * @returns parsed ID as an object
     */
    idToDCS(id: string): {
        device: string;
        channel: string;
        state: string;
    } | null;

    /**
     * Convert ID into object with device's, channel's and state's name.
     *
     * Convert "adapter.instance.D.C.S" in object `{device: D, channel: C, state: S}`
     * Convert ID to `{device: D, channel: C, state: S}`
     *
     * @param id short or long string of ID like "stateID" or "adapterName.0.stateID".
     * @returns parsed ID as an object
     */
    idToDCS(id: unknown): {
        device: string;
        channel: string;
        state: string;
    } | null {
        if (!id) {
            return null;
        }

        Validator.assertString(id, 'id');

        const parts = id.split('.');
        if (`${parts[0]}.${parts[1]}` !== this.namespace) {
            this._logger.warn(`${this.namespaceLog} Try to decode id not from this adapter`);
            return null;
        }
        return { device: parts[2], channel: parts[3], state: parts[4] };
    }

    // external signature
    /**
     * Deletes a state of this instance. The object is NOT deleted.
     *
     * @param id exactly object ID (without namespace)
     * @param callback return result
     */
    delState(id: string, callback?: ioBroker.ErrorCallback): void;
    /**
     * Deletes a state of this instance. The object is NOT deleted.
     *
     * @param id exactly object ID (without namespace)
     * @param options optional user context
     * @param callback return result
     */
    delState(id: string, options?: { user?: ioBroker.ObjectIDs.User } | null, callback?: ioBroker.ErrorCallback): void;

    /**
     * Deletes a state of this instance.
     * The object will NOT be deleted. If you want to delete it too, use `delObject` instead.
     *
     * It is not required to provice the adapter namespace, because it will automatically be added.
     * E.g. to delete "adapterName.X.myObject", only "myObject" is required as ID.
     *
     * No error is returned if state does not exist.
     *
     * @param id exactly object ID (without namespace)
     * @param options optional user context
     * @param callback return result
     *        ```js
     *            function (err) {
     *              if (err) adapter.log.error('Cannot delete object: ' + err);
     *            }
     *        ```
     */
    delState(id: unknown, options: unknown, callback?: unknown): any {
        if (typeof options === 'function') {
            callback = options;
            options = null;
        }

        Validator.assertString(id, 'id');
        if (options !== null && options !== undefined) {
            Validator.assertObject(options, 'options');
        }
        Validator.assertOptionalCallback(callback, 'callback');

        return this._delState({ id, options, callback });
    }

    private _delState(_options: InternalDelStateOptions): Promise<void> | void {
        const { options, callback } = _options;
        let { id } = _options;

        try {
            this._utils.validateId(id, false, null);
        } catch (e) {
            return tools.maybeCallbackWithError(callback, e);
        }

        // delState does the same as delForeignState, but fixes the ID first
        id = this._utils.fixId(id);
        return this.delForeignState(id, options, callback);
    }

    // external signature
    /**
     * Deletes a state of any adapter. The object is NOT deleted.
     *
     * @param id long string for ID like "adapterName.0.stateID".
     * @param callback return result
     */
    delForeignState(id: string, callback?: ioBroker.ErrorCallback): void;
    /**
     * Deletes a state of any adapter. The object is NOT deleted.
     *
     * @param id long string for ID like "adapterName.0.stateID".
     * @param options optional argument to describe the user context
     * @param callback return result
     */
    delForeignState(
        id: string,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
        callback?: ioBroker.ErrorCallback,
    ): void;

    /**
     * Deletes a state of any adapter.
     * The object is NOT deleted. If you want to delete it too, use `delForeignObject` instead.
     *
     * No error is returned if state does not exist.
     *
     * @param id long string for ID like "adapterName.0.stateID".
     * @param options optional argument to describe the user context
     * @param callback return result
     * ```js
     * function (err) {}
     * ```
     */
    delForeignState(id: unknown, options: unknown, callback?: unknown): any {
        if (typeof options === 'function') {
            callback = options;
            options = null;
        }

        Validator.assertString(id, 'id');
        Validator.assertOptionalCallback(callback, 'callback');
        if (options !== null && options !== undefined) {
            Validator.assertObject(options, 'options');
        }

        return this._delForeignState({ id, options, callback });
    }

    private async _delForeignState(_options: InternalDelStateOptions): Promise<void> {
        const { id, options, callback } = _options;

        if (!this.#states) {
            // if states is no longer existing, we do not need to unsubscribe
            this._logger.info(
                `${this.namespaceLog} delForeignState not processed because States database not connected`,
            );
            return tools.maybeCallbackWithError(callback, tools.ERRORS.ERROR_DB_CLOSED);
        }

        try {
            this._utils.validateId(id, true, options);
        } catch (e) {
            return tools.maybeCallbackWithError(callback, e);
        }

        if (options?.user && options.user !== SYSTEM_ADMIN_USER) {
            try {
                await this._checkStates(id, options, 'delState');
            } catch (e) {
                return tools.maybeCallbackWithError(callback, e);
            }
        }
        if (callback) {
            this.#states.delState(id, callback);
        } else {
            await this.#states.delState(id);
        }
    }

    // external signature
    /**
     * Read all states of this adapter, that pass the pattern
     *
     * @param pattern string in form 'adapter.0.*' or like this. It can be an array of IDs too.
     * @param callback return result
     */
    getStates(pattern: Pattern, callback: ioBroker.GetStatesCallback): void;
    /**
     * Read all states of this adapter, that pass the pattern
     *
     * @param pattern string in form 'adapter.0.*' or like this. It can be an array of IDs too.
     * @param options optional argument to describe the user context
     * @param callback return result
     */
    getStates(
        pattern: Pattern,
        options: { user?: ioBroker.ObjectIDs.User } | null | undefined,
        callback: ioBroker.GetStatesCallback,
    ): void;

    /**
     * Read all states of this adapter, that pass the pattern
     *
     * Allows to read all states of current adapter according to pattern. To read all states of current adapter use:
     * ```js
     *     adapter.getStates('*', function (err, states) {
     *         for (var id in states) {
     *              adapter.log.debug('"' + id + '" = "' + states[id].val);
     *         }
     *     });
     * ```
     *
     * @param pattern string in form 'adapter.0.*' or like this. It can be an array of IDs too.
     * @param options optional argument to describe the user context
     * @param callback return result
     * ```js
     * function (err, states) {}, where states is an object like {"ID1": {"val": 1, "ack": true}, "ID2": {"val": 2, "ack": false}, ...}
     * ```
     */
    getStates(pattern: unknown, options: unknown, callback?: unknown): any {
        // we use any types here, because validation takes place in foreign method
        if (typeof options === 'function') {
            callback = options;
            options = {};
        }

        Validator.assertPattern(pattern, 'pattern');

        const fixedPattern = Array.isArray(pattern) ? pattern : this._utils.fixId(pattern, true);

        this.getForeignStates(
            fixedPattern,
            options as { user?: ioBroker.ObjectIDs.User } | null | undefined,
            callback as ioBroker.GetStatesCallback,
        );
    }

    private async _processStatesSecondary(
        keys: string[],
        targetObjs: (ioBroker.StateObject | null)[] | null,
        srcObjs: (ioBroker.StateObject | null)[] | null,
    ): Promise<ioBroker.GetStatesPromise> {
        const arr = await this.#states!.getStates(keys);

        const result: Record<string, Partial<ioBroker.State> | null> = {};

        for (let i = 0; i < keys.length; i++) {
            const obj = targetObjs?.[i];

            if (obj?.common?.alias && srcObjs) {
                const srcObj = srcObjs[i];

                if (srcObj) {
                    result[obj._id] =
                        tools.formatAliasValue({
                            sourceCommon: srcObj.common,
                            targetCommon: obj.common,
                            state: arr[i] || null,
                            logger: this._logger,
                            logNamespace: this.namespaceLog,
                            sourceId: srcObj._id,
                            targetId: obj._id,
                        }) || null;
                } else {
                    result[obj._id || keys[i]] = arr[i] || null;
                }
            } else {
                result[obj?._id || keys[i]] = arr[i] || null;
            }
        }

        // @ts-expect-error adapt the return type?
        return result;
    }

    /**
     * Ensures, that object information is read, and the alias id is mapped to the source id if an alias is contained in the getStates call
     * The adaption of the actual values is then performed in _processStatesSecondary, to apply alias conversion methods
     *
     * @param keys all ids of the getStates call
     * @param targetObjs the target objects (e.g. alias objects or the actual objects)
     */
    private async _processStates(
        keys: string[],
        targetObjs: (ioBroker.StateObject | null)[] | undefined,
    ): ioBroker.GetStatesPromise {
        const aliasIndexes: number[] = [];
        const aliasIds: string[] = [];
        /** Target objects with null placeholders for non-alias keys */
        const fullTargetObjs: (ioBroker.StateObject | null)[] = new Array(keys.length).fill(null);

        keys.forEach((id, idx) => {
            if (id.startsWith(ALIAS_STARTS_WITH)) {
                aliasIndexes.push(idx);
                aliasIds.push(id);
            }
        });

        // if any ID from aliases found
        if (aliasIds.length) {
            // make a copy of original array
            keys = [...keys];

            if (!targetObjs) {
                // read aliases objects to get information of source objects
                targetObjs = (await this._getObjectsByArray(aliasIds)) as ioBroker.StateObject[];
            } else {
                // we are only interested in keeping alias target objects
                targetObjs = targetObjs.filter((_val, idx) => aliasIndexes.includes(idx));
            }

            // replace alias ids with targets
            for (let i = 0; i < aliasIds.length; i++) {
                const obj = targetObjs[i];
                const aliasIdx = aliasIndexes[i];
                fullTargetObjs[aliasIdx] = obj;

                if (obj?.common?.alias) {
                    // alias id can be string or can have attribute read (this is used by getStates -> so read is important)
                    keys[aliasIdx] =
                        tools.isObject(obj.common.alias.id) && 'read' in obj.common.alias.id
                            ? obj.common.alias.id.read
                            : obj.common.alias.id;
                }
            }

            // srcObjs and targetObjs could be merged
            const srcObjs = (await this._getObjectsByArray(keys)) as (ioBroker.StateObject | null)[];

            return this._processStatesSecondary(keys, fullTargetObjs, srcObjs);
        }
        return this._processStatesSecondary(keys, null, null);
    }

    /**
     * Read all states of all adapters (and system states), that pass the pattern
     *
     * @param pattern string in form 'adapter.0.*' or like this. It can be an array of IDs too.
     * @param callback return result
     */
    getForeignStates(pattern: Pattern, callback: ioBroker.GetStatesCallback): void;
    /**
     * Read all states of all adapters (and system states), that pass the pattern
     *
     * @param pattern string in form 'adapter.0.*' or like this. It can be an array of IDs too.
     * @param options optional user context
     * @param callback return result
     */
    getForeignStates(
        pattern: Pattern,
        options: { user?: ioBroker.ObjectIDs.User } | null | undefined,
        callback: ioBroker.GetStatesCallback,
    ): void;

    /**
     * Read all states of all adapters (and system states), that pass the pattern
     *
     * Allows to read all states of current adapter according to pattern. To read all states of current adapter use:
     * ```js
     *     adapter.getStates('*', function (err, states) {
     *         for (var id in states) {
     *              adapter.log.debug('"' + id + '" = "' + states[id].val);
     *         }
     *     });
     * ```
     *
     * @param pattern string in form 'adapter.0.*' or like this. It can be an array of IDs too.
     * @param options optional argument to describe the user context
     * @param callback return result
     * ```js
     * function (err, states) {}, where states is an object like {"ID1": {"val": 1, "ack": true}, "ID2": {"val": 2, "ack": false}, ...}
     * ```
     */
    getForeignStates(pattern: unknown, options: unknown, callback?: unknown): any {
        if (typeof options === 'function') {
            callback = options;
            options = {};
        }
        if (typeof pattern === 'function') {
            callback = pattern;
            pattern = '*';
        }

        Validator.assertPattern(pattern, 'pattern');
        if (options !== null && options !== undefined) {
            Validator.assertObject(options, 'options');
        }
        Validator.assertCallback(callback, 'callback');

        return this._getForeignStates({ pattern, options: options || {}, callback });
    }

    private async _getForeignStates(_options: InternalGetStatesOptions): Promise<void> {
        const { options, pattern, callback } = _options;

        if (!this.#states) {
            // if states are no longer existing, we do not need to unsubscribe
            this._logger.info(
                `${this.namespaceLog} getForeignStates not processed because States database not connected`,
            );

            return tools.maybeCallbackWithError(callback, tools.ERRORS.ERROR_DB_CLOSED);
        }

        if (!this.#objects) {
            // if states are no longer existing, we do not need to unsubscribe
            this._logger.info(
                `${this.namespaceLog} getForeignStates not processed because Objects database not connected`,
            );

            return tools.maybeCallbackWithError(callback, tools.ERRORS.ERROR_DB_CLOSED);
        }

        // if the pattern is an array
        if (Array.isArray(pattern)) {
            if (options.user && options.user !== SYSTEM_ADMIN_USER) {
                try {
                    const { objs, ids } = await this._checkStates(pattern, options, 'getState');
                    const res = await this._processStates(ids, objs);
                    return tools.maybeCallbackWithError(callback, null, res);
                } catch (e) {
                    return tools.maybeCallbackWithError(callback, e);
                }
            } else {
                const res = await this._processStates(pattern, options._objects);
                return tools.maybeCallbackWithError(callback, null, res);
            }
        } else {
            // read first the keys for pattern
            let params: ioBroker.GetObjectViewParams = {};
            if (pattern && pattern !== '*') {
                params = {
                    startkey: pattern.replace(/\*/g, ''),
                    endkey: pattern.replace(/\*/g, '\u9999'),
                };
            }

            let originalChecked: boolean | undefined;
            if (options.checked !== undefined) {
                originalChecked = options.checked;
            }
            options.checked = true;

            // in special maintenance mode, just returns all states. Aliases are not supported in this mode
            if (options.user === SYSTEM_ADMIN_USER && options.maintenance) {
                try {
                    const keys = await this.#states.getKeys(pattern);
                    const res = await this._processStatesSecondary(keys || [], null, null);
                    return tools.maybeCallbackWithError(callback, null, res);
                } catch (e) {
                    return tools.maybeCallbackWithError(callback, e);
                }
            }

            try {
                const res = await this.#objects.getObjectView('system', 'state', params, options);
                if (originalChecked !== undefined) {
                    options.checked = originalChecked;
                } else {
                    options.checked = undefined;
                }

                if (!res) {
                    return tools.maybeCallbackWithError(callback, null, {});
                }
                const keys: string[] = [];
                const objs: ioBroker.StateObject[] = [];

                // filter out
                let regEx;
                // process patterns like "*.someValue". The patterns "someValue.*" will be processed by getObjectView
                try {
                    if (pattern !== '*' && pattern[pattern.length - 1] !== '*') {
                        regEx = new RegExp(tools.pattern2RegEx(pattern));
                    }
                    for (const row of res.rows) {
                        const id = row.id;
                        if (id && (!regEx || regEx.test(id))) {
                            keys.push(id);
                            objs.push(row.value);
                        }
                    }
                } catch (e) {
                    return tools.maybeCallbackWithError(callback, e);
                }

                options._objects = objs;
                this.getForeignStates(keys, options, callback);
            } catch (e) {
                return tools.maybeCallbackWithError(callback, e);
            }
        }
    }

    /**
     * Subscribe for changes on all states of all adapters (and system states), that pass the pattern
     *
     * @param pattern string in form 'adapter.0.*' or like this. It can be an array of IDs too.
     * @param callback optional callback
     */
    subscribeForeignStates(pattern: Pattern, callback?: ioBroker.ErrorCallback): void;
    /**
     * Subscribe for changes on all states of all adapters (and system states), that pass the pattern
     *
     * @param pattern string in form 'adapter.0.*' or like this. It can be an array of IDs too.
     * @param options optional argument to describe the user context
     * @param callback optional callback
     */
    subscribeForeignStates(
        pattern: Pattern,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
        callback?: ioBroker.ErrorCallback,
    ): void;

    /**
     * Subscribe for changes on all states of all adapters (and system states), that pass the pattern
     *
     * Allows to Subscribe on changes all states of all instances according to pattern. E.g. to read all states of 'adapterName.X' instance use:
     * ```js
     *     adapter.subscribeForeignStates('adapterName.X.*');
     * ```
     *
     * @param pattern string in form 'adapter.0.*' or like this. It can be an array of IDs too.
     * @param options optional argument to describe the user context
     * @param callback return result ```function (err) {}```
     */
    subscribeForeignStates(pattern: unknown, options: unknown, callback?: unknown): any {
        pattern = pattern || '*';

        if (typeof options === 'function') {
            callback = options;
            options = null;
        }

        Validator.assertOptionalCallback(callback, 'callback');

        if (pattern instanceof RegExp) {
            return tools.maybeCallbackWithError(
                callback,
                `Regexp is not supported for "subscribeForeignStates", received "${pattern.toString()}"`,
            );
        }

        if (options !== null && options !== undefined) {
            Validator.assertObject(options, 'options');
        }
        Validator.assertPattern(pattern, 'pattern');

        const cb = callback as ioBroker.ErrorCallback | undefined;
        this.#subscriptions
            .subscribeForeignStates(pattern, options as { user?: ioBroker.ObjectIDs.User } | null | undefined)
            .then(
                () => cb?.(),
                (err: Error) => cb?.(err),
            );
    }

    /**
     * Unsubscribe for changes for given pattern
     *
     * @param pattern string in form 'adapter.0.*'. Must be the same as subscribe.
     * @param callback optional callback
     */
    unsubscribeForeignStates(pattern: string | string[], callback?: ioBroker.ErrorCallback): void;
    /**
     * Unsubscribe for changes for given pattern
     *
     * @param pattern string in form 'adapter.0.*'. Must be the same as subscribe.
     * @param options optional argument to describe the user context
     * @param callback optional callback
     */
    unsubscribeForeignStates(
        pattern: string | string[],
        options: { user?: ioBroker.ObjectIDs.User } | null,
        callback?: ioBroker.ErrorCallback,
    ): void;

    /**
     * Unsubscribe for changes for given pattern
     *
     * This function allows to unsubscribe from changes. The pattern must be equal to requested one.
     * ```js
     *     adapter.subscribeForeignStates('adapterName.X.*');
     *     adapter.unsubscribeForeignStates('adapterName.X.abc*'); // This will not work
     *     adapter.unsubscribeForeignStates('adapterName.X.*'); // Valid unsubscribe
     * ```
     *
     * @param pattern string in form 'adapter.0.*'. Must be the same as subscribe.
     * @param options optional argument to describe the user context
     * @param callback return result
     * ```js
     * function (err) {}
     * ```
     */
    unsubscribeForeignStates(pattern: unknown, options: unknown, callback?: unknown): any {
        pattern = pattern || '*';

        // Todo check rights for options
        if (typeof options === 'function') {
            callback = options;
            options = null;
        }

        Validator.assertOptionalCallback(callback, 'callback');

        if (pattern instanceof RegExp) {
            return tools.maybeCallbackWithError(
                callback,
                `Regexp is not supported for "unsubscribeForeignStates", received "${pattern.toString()}"`,
            );
        }

        Validator.assertPattern(pattern, 'pattern');
        if (options !== null && options !== undefined) {
            Validator.assertObject(options, 'options');
        }

        const cb = callback as ioBroker.ErrorCallback | undefined;
        this.#subscriptions
            .unsubscribeForeignStates(pattern, options as { user?: ioBroker.ObjectIDs.User } | null | undefined)
            .then(
                () => cb?.(),
                (err: Error) => cb?.(err),
            );
    }

    /**
     * Subscribe for changes on all states of this instance, that pass the pattern
     *
     * @param pattern string in form 'adapter.0.*' or like this. Only string allowed
     * @param callback optional callback
     */
    subscribeStates(pattern: Pattern, callback?: ioBroker.ErrorCallback): void;
    /**
     * Subscribe for changes on all states of this instance, that pass the pattern
     *
     * @param pattern string in form 'adapter.0.*' or like this. Only string allowed
     * @param options optional argument to describe the user context
     * @param callback optional callback
     */
    subscribeStates(
        pattern: Pattern,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
        callback?: ioBroker.ErrorCallback,
    ): void;

    /**
     * Subscribe for changes on all states of this instance, that pass the pattern
     *
     * Allows to Subscribe on changes all states of current adapter according to pattern. To read all states of current adapter use:
     * ```js
     *     adapter.subscribeStates('*'); // subscribe for all states of this adapter
     * ```
     *
     * @param pattern string in form 'adapter.0.*' or like this. Only string allowed
     * @param options optional argument to describe the user context
     * @param callback optional callback
     */
    subscribeStates(pattern: unknown, options: unknown, callback?: unknown): any {
        if (typeof options === 'function') {
            callback = options;
            options = null;
        }

        Validator.assertPattern(pattern, 'pattern');
        Validator.assertOptionalCallback(callback, 'callback');
        if (options !== null && options !== undefined) {
            Validator.assertObject(options, 'options');
        }

        const cb = callback as ioBroker.ErrorCallback | undefined;
        this.#subscriptions
            .subscribeForeignStates(
                Array.isArray(pattern) ? pattern : this._utils.fixId(pattern, true),
                options as { user?: ioBroker.ObjectIDs.User } | null | undefined,
            )
            .then(
                () => cb?.(),
                (err: Error) => cb?.(err),
            );
    }

    /**
     * Unsubscribe for changes for given pattern for own states.
     *
     * @param pattern string in form 'adapter.0.*'. Must be the same as subscribe.
     * @param callback optional callback
     */
    unsubscribeStates(pattern: Pattern, callback?: ioBroker.ErrorCallback): void;
    /**
     * Unsubscribe for changes for given pattern for own states.
     *
     * @param pattern string in form 'adapter.0.*'. Must be the same as subscribe.
     * @param options optional argument to describe the user context
     * @param callback optional callback
     */
    unsubscribeStates(
        pattern: Pattern,
        options?: { user?: ioBroker.ObjectIDs.User } | null,
        callback?: ioBroker.ErrorCallback,
    ): void;

    /**
     * Unsubscribe for changes for given pattern for own states.
     *
     * This function allows to unsubscribe from changes. The pattern must be equal to requested one.
     *
     * ```js
     *     adapter.unsubscribeStates('abc*'); // This will not work
     *     adapter.unsubscribeStates('*');    // Valid unsubscribe
     * ```
     *
     * @param pattern string in form 'adapter.0.*'. Must be the same as subscribe.
     * @param options optional argument to describe the user context
     * @param callback optional callback
     */
    unsubscribeStates(pattern: unknown, options: unknown, callback?: unknown): any {
        if (typeof options === 'function') {
            callback = options;
            options = null;
        }

        Validator.assertPattern(pattern, 'pattern');
        Validator.assertOptionalCallback(callback, 'callback');
        if (options !== null && options !== undefined) {
            Validator.assertObject(options, 'options');
        }

        const cb = callback as ioBroker.ErrorCallback | undefined;
        this.#subscriptions
            .unsubscribeForeignStates(
                Array.isArray(pattern) ? pattern : this._utils.fixId(pattern, true),
                options as { user?: ioBroker.ObjectIDs.User } | null | undefined,
            )
            .then(
                () => cb?.(),
                (err: Error) => cb?.(err),
            );
    }

    /**
     * Return plugin instance
     *
     * @param name name of the plugin to return
     * @returns plugin instance or null if not existent or not isActive
     */
    getPluginInstance(name: string): ioBroker.Plugin | null;

    /**
     * Return plugin instance
     *
     * @param name name of the plugin to return
     * @returns plugin instance or null if not existent or not isActive
     */
    getPluginInstance(name: unknown): ioBroker.Plugin | null {
        if (!this.pluginHandler) {
            return null;
        }

        Validator.assertString(name, 'name');

        return this.pluginHandler.getPluginInstance(name);
    }

    /**
     * Return plugin configuration
     *
     * @param name name of the plugin to return
     * @returns plugin configuration or null if not existent or not isActive
     */
    getPluginConfig(name: string): Record<string, any> | null;

    /**
     * Return plugin configuration
     *
     * @param name name of the plugin to return
     * @returns plugin configuration or null if not existent or not isActive
     */
    getPluginConfig(name: unknown): Record<string, any> | null {
        if (!this.pluginHandler) {
            return null;
        }

        Validator.assertString(name, 'name');
        return this.pluginHandler.getPluginConfig(name);
    }

    /**
     * This method returns the list of license that can be used by this adapter
     *
     * @param all if return the licenses, that used by other instances (true) or only for this instance (false)
     * @param adapterName Return licenses for specific adapter
     * @returns list of suitable licenses
     */
    async getSuitableLicenses(all?: boolean, adapterName?: string): Promise<SuitableLicense[]> {
        const licenses: SuitableLicense[] = [];
        try {
            const obj = await this.getForeignObjectAsync('system.licenses');
            const uuidObj = await this.getForeignObjectAsync('system.meta.uuid');
            if (!uuidObj?.native?.uuid) {
                this._logger.warn(`${this.namespaceLog} No UUID found!`);
                return licenses;
            }

            const uuid: string = uuidObj.native.uuid;

            if (obj?.native?.licenses?.length) {
                const now = Date.now();
                const cert = fs.readFileSync(join(thisDir, '..', '..', 'cert', 'cloudCert.crt'));
                let adapterObj: ioBroker.AdapterObject | null | undefined;
                if (adapterName) {
                    try {
                        adapterObj = await this.getForeignObjectAsync(`system.adapter.${adapterName}`);
                    } catch {
                        // ignore
                    }
                }

                const version = semver.major(adapterObj?.common?.version || this.pack!.version);

                for (const license of obj.native.licenses as Omit<SuitableLicense, 'decoded'>[]) {
                    try {
                        const decoded: JwtPayload & SuitableLicense['decoded'] = jwt.verify(
                            license.json,
                            cert,
                        ) as JwtPayload & SuitableLicense['decoded'];
                        if (
                            decoded.name &&
                            (!decoded.valid_till ||
                                decoded.valid_till === '0000-00-00 00:00:00' ||
                                new Date(decoded.valid_till).getTime() > now)
                        ) {
                            if (
                                decoded.name.startsWith(`iobroker.${adapterName || this.name}`) &&
                                (all || !license.usedBy || license.usedBy === this.namespace)
                            ) {
                                // Licenses for version ranges 0.x and 1.x are handled identically and are valid for both version ranges.
                                // If license is for adapter with version 0 or 1
                                if (
                                    decoded.version === '&lt;2' ||
                                    decoded.version === '<2' ||
                                    decoded.version === '<1' ||
                                    decoded.version === '<=1'
                                ) {
                                    // check the current adapter major version
                                    if (version !== 0 && version !== 1) {
                                        // exception if vis-1 has UUID, so it is valid for vis-2
                                        const exception =
                                            decoded.name === 'iobroker.vis' && version === 2 && decoded.uuid;

                                        if (!exception) {
                                            continue;
                                        }
                                    }
                                } else if (decoded.version && (decoded.version as number) !== version) {
                                    // Licenses for adapter versions >=2 need to match to the adapter major version,
                                    // which means that a new major version requires new licenses if it would be "included"
                                    //  in the last purchase

                                    // decoded.version could be only '<2' or direct version, like "2", "3" and so on
                                    continue;
                                }
                                if (decoded.uuid && decoded.uuid !== uuid) {
                                    // License is not for this server
                                    continue;
                                }

                                // remove free license if commercial license found
                                if (decoded.invoice !== 'free') {
                                    const pos = licenses.findIndex(item => item.invoice === 'free');
                                    if (pos !== -1) {
                                        licenses.splice(pos, 1);
                                    }
                                }

                                licenses.push({ ...license, decoded });
                            }
                        }
                    } catch (e) {
                        this._logger.error(
                            `${this.namespaceLog} Cannot decode license "${license.product}": ${e.message}`,
                        );
                    }
                }
            }
        } catch {
            // ignore
        }

        licenses.sort((a, b) => {
            const aInvoice = a.decoded.invoice !== 'free';
            const bInvoice = b.decoded.invoice !== 'free';
            if (aInvoice === bInvoice) {
                return 0;
            } else if (aInvoice) {
                return -1;
            } else if (bInvoice) {
                return 1;
            }

            return 0;
        });

        return licenses;
    }

    /**
     * Add given id to log redirect list
     *
     * @param isActive if id should be added or removed
     * @param id the id to add
     */
    private logRedirect(isActive: boolean, id: string): void {
        // ignore itself
        if (id === `system.adapter.${this.namespace}`) {
            return;
        }

        if (isActive) {
            if (!this.logList.has(id)) {
                this.logList.add(id);
            }
        } else {
            this.logList.delete(id);
        }
    }

    /**
     * Renew the alive of this instance. With the fence on, it is read first: if it is not the last write of this
     * process any more, it expired, so this instance may have moved.
     *
     * @param expireSec expiry of the alive in seconds
     */
    private async _renewAlive(expireSec: number): Promise<void> {
        if (!this.#states) {
            return;
        }
        const id = `system.adapter.${this.namespace}`;
        const lastTs = this._aliveTs;
        this._aliveTs = undefined;

        let expired = false;
        if (this._fenceEnabled && lastTs !== undefined) {
            try {
                // not getState, which answers null on a failed read as well
                const [state] = await this.#states.getStates([`${id}.alive`]);
                expired = state?.ts !== lastTs;
            } catch {
                // the write below fails as well and is logged there
            }
        }

        // fence before the renewal, a stale copy must not write the alive of the copy on the new host
        if (expired) {
            this._logger.warn(`${this.namespaceLog} Own alive expired, checking the host of this instance`);
            if (!(await this._fence('its own alive expired'))) {
                return;
            }
        }

        const ts = Date.now();
        this.#states.setState(`${id}.alive`, { val: true, ack: true, ts, expire: expireSec, from: id }).then(
            () => (this._aliveTs = ts),
            e => {
                this._aliveTs = undefined;
                this._statusWriteFailed('alive', e);
            },
        );
    }

    /**
     * Log a failed write of the status report. A lost connection only goes to debug: with the fence on, the writes in
     * flight are not resent but all fail at once, and the next report writes these states again.
     *
     * @param state name of the state below `system.adapter.<namespace>`
     * @param e the error of the write
     */
    private _statusWriteFailed(state: string, e: Error): void {
        if (e.name === 'MaxRetriesPerRequestError' || e.message === tools.ERRORS.ERROR_DB_CLOSED) {
            this._logger.debug(`${this.namespaceLog} Cannot set ${state} state, connection lost: ${e.message}`);
        } else {
            this._logger.error(`${this.namespaceLog} Cannot set ${state} state: ${e.message}`);
        }
    }

    private _reportStatus(): void {
        reenterWorkingDir();

        if (!this.#states || this.#redundancy.isSlave) {
            return;
        }

        /** Time after which states regularly set by the status report expire in seconds */
        const reportStatusExpirySec = Math.floor(this._config.system.statisticsInterval / 1_000) + 10;

        const id = `system.adapter.${this.namespace}`;
        this._renewAlive(reportStatusExpirySec).catch(e =>
            this._logger.error(`${this.namespaceLog} Cannot renew alive state: ${e.message}`),
        );
        this.outputCount++;
        if (this.connected) {
            this.#states
                .setState(`${id}.connected`, {
                    val: true,
                    ack: true,
                    expire: reportStatusExpirySec,
                    from: id,
                })
                .catch(e => this._statusWriteFailed('connected', e));
            this.outputCount++;
        }
        if (!this.startedInCompactMode) {
            try {
                const { cpu, cpuTime } = this.#cpuMeter.measure();
                this.#states
                    .setState(`${id}.cpu`, {
                        ack: true,
                        from: id,
                        val: Math.round(100 * cpu) / 100,
                        expire: reportStatusExpirySec,
                    })
                    .catch(e => this._statusWriteFailed('cpu', e));
                this.#states
                    .setState(`${id}.cputime`, {
                        ack: true,
                        from: id,
                        val: Math.round(1_000 * cpuTime) / 1_000,
                        expire: reportStatusExpirySec,
                    })
                    .catch(e => this._statusWriteFailed('cputime', e));
                this.outputCount += 2;
            } catch (e) {
                this._logger.warn(`${this.namespaceLog} Could not query CPU usage of the process: ${e.message}`);
            }
            try {
                //RSS is the resident set size, the portion of the process's memory held in RAM (as opposed to the swap space or the part held in the filesystem).
                const mem = process.memoryUsage();
                this.#states
                    .setState(`${id}.memRss`, {
                        val: parseFloat(
                            (mem.rss / 1048576) /* 1MB */
                                .toFixed(2),
                        ),
                        ack: true,
                        from: id,
                        expire: reportStatusExpirySec,
                    })
                    .catch(e => this._statusWriteFailed('memRss', e));
                this.#states
                    .setState(`${id}.memHeapTotal`, {
                        val: parseFloat(
                            (mem.heapTotal / 1048576) /* 1MB */
                                .toFixed(2),
                        ),
                        ack: true,
                        from: id,
                        expire: reportStatusExpirySec,
                    })
                    .catch(e => this._statusWriteFailed('memHeapTotal', e));
                this.#states
                    .setState(`${id}.memHeapUsed`, {
                        val: parseFloat(
                            (mem.heapUsed / 1048576) /* 1MB */
                                .toFixed(2),
                        ),
                        ack: true,
                        from: id,
                        expire: reportStatusExpirySec,
                    })
                    .catch(e => this._statusWriteFailed('memHeapUsed', e));
            } catch (e) {
                this._logger.warn(`${this.namespaceLog} Could not query used process memory: ${e.message}`);
            }
            this.outputCount += 3;
            if (this.eventLoopLags.length) {
                const eventLoopLag = Math.ceil(this.eventLoopLags.reduce((a, b) => a + b) / this.eventLoopLags.length);
                this.#states
                    .setState(`${id}.eventLoopLag`, {
                        val: eventLoopLag,
                        ack: true,
                        from: id,
                        expire: reportStatusExpirySec,
                    }) // average of measured values
                    .catch(e => this._statusWriteFailed('eventLoopLag', e));
                this.eventLoopLags = [];
                this.outputCount++;
            }
        }
        this.outputCount += 3;
        this.#states
            .setState(`${id}.uptime`, {
                val: parseInt(process.uptime().toFixed(), 10),
                ack: true,
                from: id,
                expire: reportStatusExpirySec,
            })
            .catch(e => this._statusWriteFailed('uptime', e));
        this.#states
            .setState(`${id}.inputCount`, {
                val: this.inputCount,
                ack: true,
                from: id,
                expire: reportStatusExpirySec,
            })
            .catch(e => this._statusWriteFailed('inputCount', e));
        this.#states
            .setState(`${id}.outputCount`, {
                val: this.outputCount,
                ack: true,
                from: id,
                expire: reportStatusExpirySec,
            })
            .catch(e => this._statusWriteFailed('outputCount', e));
        this.inputCount = 0;
        this.outputCount = 0;
    }

    // debug function to find error with stop logging
    private _checkLogging(): void {
        let logs: null | string[] = [];
        // LogList
        logs.push(`Actual Loglist - ${JSON.stringify(Array.from(this.logList))}`);

        if (!this.#states) {
            // if adapterState was destroyed, we cannot continue
            return;
        }

        // Read the current state of all log subscribers
        this.#states.getKeys(`${SYSTEM_ADAPTER_PREFIX}*.logging`, (err, keys) => {
            if (keys?.length) {
                if (!this.#states) {
                    // if adapterState was destroyed, we cannot continue
                    return;
                }

                this.#states.getStates(keys, (err, obj) => {
                    if (obj) {
                        for (let i = 0; i < keys.length; i++) {
                            const objPart = obj[i];
                            // We can JSON.parse, but index is 16x faster
                            if (objPart) {
                                const id = keys[i].substring(0, keys[i].length - '.logging'.length);
                                if (
                                    (typeof objPart === 'string' &&
                                        // @ts-expect-error recheck code-wise this should not be possible to have a string
                                        (objPart.includes('"val":true') || objPart.includes('"val":"true"'))) ||
                                    (typeof objPart === 'object' && (objPart.val === true || objPart.val === 'true'))
                                ) {
                                    logs!.push(`Subscriber - ${id} ENABLED`);
                                } else {
                                    if (logs) {
                                        logs.push(`Subscriber - ${id} (disabled)`);
                                    } else {
                                        this._logger.error(
                                            `${this.namespaceLog} LOGINFO: Subscriber - ${id} (disabled)`,
                                        );
                                    }
                                }
                            }
                        }
                    }
                    if (logs) {
                        for (let m = 0; m < logs.length; m++) {
                            this._logger.error(`${this.namespaceLog} LOGINFO: ${logs[m]}`);
                        }
                        logs = null;
                    }
                });
            }
        });
    }

    /**
     * Initialize the logging logic
     */
    private async _initLogging(): Promise<void> {
        if (!this.#states) {
            // if adapterState was destroyed, we cannot continue
            return;
        }

        // temporary log buffer
        let messages: null | ioBroker.LogMessage[] = [];

        // If some message from logger
        // find our notifier transport
        // @ts-expect-error name is private
        const ts = this._logger.transports.find(t => t.name === 'NT');
        ts?.on('logged', (info: ioBroker.LogMessage): void => {
            info.from = this.namespace;
            // emit to itself
            if (this._options.logTransporter && this.logRequired && !this._stopInProgress) {
                this.emit('log', info);
            }

            if (!this.logList.size) {
                // if log buffer still active
                if (messages && !this._options.logTransporter) {
                    messages.push(info);

                    // do not let messages grow without a limit
                    if (messages.length > this._config.states.maxQueue) {
                        messages.splice(0, messages.length - this._config.states.maxQueue);
                    }
                }
            } else if (this.#states?.pushLog) {
                // Send it to all adapters, that required logs
                for (const instanceId of this.logList) {
                    this.#states
                        .pushLog(instanceId, info)
                        .catch(e => this._logger.error(`${this.namespaceLog} Cannot push log: ${e.message}`));
                }
            }
        });

        const keys = await this.#states.getKeys(`${SYSTEM_ADAPTER_PREFIX}*.logging`);
        if (keys?.length) {
            if (!this.#states) {
                // if adapterState was destroyed, we cannot continue
                return;
            }

            const obj = await this.#states.getStates(keys);
            if (obj) {
                for (let i = 0; i < keys.length; i++) {
                    const objPart = obj[i];
                    // We can JSON.parse, but the index is 16x faster
                    if (!objPart) {
                        continue;
                    }
                    const id = keys[i].substring(0, keys[i].length - '.logging'.length);

                    if (typeof objPart === 'object' && (objPart.val === true || objPart.val === 'true')) {
                        this.logRedirect(true, id);
                    }
                }
                if (this.logList.size && messages?.length && this.#states) {
                    for (const message of messages) {
                        for (const instanceId of this.logList) {
                            this.#states
                                .pushLog(instanceId, message)
                                .catch(e => this._logger.error(`${this.namespaceLog} Cannot push log: ${e.message}`));
                        }
                    }
                }
            }
            // clear log buffer
            messages = null;
        } else {
            // disable log buffer
            messages = null;
        }

        this._options.logTransporter = this._options.logTransporter || this.ioPack.common.logTransporter;

        if (this._options.logTransporter) {
            this.requireLog = async (isActive: boolean, options?: { user?: ioBroker.ObjectIDs.User } | null) => {
                if (!this.#states) {
                    return;
                }

                if (this.logRequired !== isActive) {
                    this.logRequired = isActive; // remember state
                    if (!isActive) {
                        if (this.logOffTimer) {
                            clearTimeout(this.logOffTimer);
                        }
                        // disable log receiving after 10 seconds
                        this.logOffTimer = setTimeout(async () => {
                            this.logOffTimer = null;
                            this._logger.silly(`${this.namespaceLog} Change log subscriber state: FALSE`);
                            this.outputCount++;
                            if (this.#states) {
                                try {
                                    await this.setForeignStateAsync(
                                        `system.adapter.${this.namespace}.logging`,
                                        {
                                            val: false,
                                            ack: true,
                                            from: `system.adapter.${this.namespace}`,
                                        },
                                        options,
                                    );
                                } catch (e) {
                                    this._logger.warn(
                                        `${this.namespaceLog} Could not change log subscriber state to "false": ${e.message}`,
                                    );
                                }
                            }
                        }, 10_000);
                    } else {
                        if (this.logOffTimer) {
                            clearTimeout(this.logOffTimer);
                            this.logOffTimer = null;
                        } else {
                            this._logger.silly(`${this.namespaceLog} Change log subscriber state: true`);
                            this.outputCount++;
                            try {
                                await this.setForeignStateAsync(
                                    `system.adapter.${this.namespace}.logging`,
                                    {
                                        val: true,
                                        ack: true,
                                        from: `system.adapter.${this.namespace}`,
                                    },
                                    options,
                                );
                            } catch (e) {
                                this._logger.warn(
                                    `${this.namespaceLog} Could not change log subscriber state to "true": ${e.message}`,
                                );
                            }
                        }
                    }
                }
            };

            this.processLog = (msg: ioBroker.LogMessage): void => {
                if (msg && !this._stopInProgress) {
                    this.emit('log', msg);
                }
            };

            this.#states
                .subscribeLog(`system.adapter.${this.namespace}`)
                .catch(e => this._logger.error(`${this.namespaceLog} Cannot subscribe to log: ${e.message}`));
        } else {
            this.requireLog = isActive => {
                if (isActive) {
                    this._logger.warn(
                        `${this.namespaceLog} requireLog is not supported by this adapter! Please set common.logTransporter to true`,
                    );
                }
            };
        }
    }

    // initStates is called from initAdapter
    private _initStates(cb: () => void): void {
        this._logger.silly(`${this.namespaceLog} objectDB connected`);

        this._config.states.maxQueue = this._config.states.maxQueue || 1_000;

        this._initializeTimeout = setTimeout(() => {
            this._initializeTimeout = null;
            if (this._config.isInstall) {
                this._logger.warn(`${this.namespaceLog} no connection to states DB. Terminating.`);
                this.terminate(EXIT_CODES.NO_ERROR);
            } else {
                this._logger.warn(`${this.namespaceLog} slow connection to states DB. Still waiting ...`);
            }
        }, this._config.states.connectTimeout || 2_000);

        if (!this.States) {
            this._logger.warn(`${this.namespaceLog} States DB constructor has not been initialized`);
            this.terminate(EXIT_CODES.NO_ERROR);
        }

        // Internal object, but some special adapters want to access it anyway.
        this.#states = new this.States({
            namespace: this.namespaceLog,
            connection: this._config.states,
            fence: this._fenceEnabled ? () => this._fence('a states reconnect') : undefined,
            connected: async () => {
                if (!this.#states) {
                    return;
                }

                this._logger.silly(`${this.namespaceLog} statesDB connected`);
                this.statesConnectedTime = Date.now();

                if (this._initializeTimeout) {
                    clearTimeout(this._initializeTimeout);
                    this._initializeTimeout = null;
                }

                if (!this._config.isInstall) {
                    // Subscribe for process exit signal
                    this.#states
                        .subscribe(`system.adapter.${this.namespace}.sigKill`)
                        .catch(e =>
                            this._logger.error(`${this.namespaceLog} Cannot subscribe to sigKill: ${e.message}`),
                        );

                    // Subscribe for loglevel
                    this.#states
                        .subscribe(`system.adapter.${this.namespace}.logLevel`)
                        .catch(e =>
                            this._logger.error(`${this.namespaceLog} Cannot subscribe to logLevel: ${e.message}`),
                        );
                }
                if (this._options.subscribable) {
                    // subscribe on if other instance wants to have states of this adapter
                    this.#states
                        .subscribe(`system.adapter.${this.namespace}.subscribes`)
                        .catch(e =>
                            this._logger.error(`${this.namespaceLog} Cannot subscribe to subscribes: ${e.message}`),
                        );

                    // read actual autosubscribe requests
                    let state;
                    try {
                        state = await this.#states.getStateAsync(`system.adapter.${this.namespace}.subscribes`);
                    } catch {
                        // ignore
                    }
                    if (!state?.val) {
                        this.patterns = {};
                    } else {
                        try {
                            this.patterns = JSON.parse(state.val as string);
                            Object.keys(this.patterns!).forEach(
                                p => (this.patterns![p].regex = tools.pattern2RegEx(p)),
                            );
                        } catch {
                            this.patterns = {};
                        }
                    }
                    return tools.maybeCallback(cb);
                }
                return tools.maybeCallback(cb);
            },
            logger: this._logger,
            change: async (id, stateOrMessage) => {
                this.inputCount++;
                // for simplicity reasons we exclude Message for now TODO
                const state = stateOrMessage as ioBroker.State | null;

                if (!id || typeof id !== 'string') {
                    this._logger.warn(`${this.namespaceLog} Invalid id on system state change: ${JSON.stringify(id)}`);
                    return;
                }

                if (
                    id === `system.adapter.${this.namespace}.sigKill` &&
                    state &&
                    state.ts > this.statesConnectedTime! &&
                    // on the slave it is meant for the instance on the master
                    !this.#redundancy.isSlave &&
                    (await this._mayTerminateUs(state.from))
                ) {
                    const sigKillVal = parseInt(state.val as any);
                    if (!isNaN(sigKillVal)) {
                        if (this.startedInCompactMode || sigKillVal === -1) {
                            this._logger.info(
                                `${this.namespaceLog} Got terminate signal ${
                                    sigKillVal === -1 ? 'TERMINATE_YOURSELF' : ` TERMINATE ${sigKillVal}`
                                }`,
                            );
                        } else if (sigKillVal !== process.pid) {
                            this._logger.warn(
                                `${this.namespaceLog} Got terminate signal. Checking desired PID: ${sigKillVal} vs own PID ${process.pid}`,
                            );
                        }
                        // by deletion of state, stop this instance
                        if (sigKillVal !== process.pid && !this._config.forceIfDisabled) {
                            this._stop({
                                isPause: false,
                                isScheduled: false,
                                exitCode: EXIT_CODES.ADAPTER_REQUESTED_TERMINATION,
                                updateAliveState: false,
                            }).catch(e => this._logger.error(`${this.namespaceLog} Cannot stop adapter: ${e.message}`));
                        }
                    }
                }

                if (id === `system.adapter.${this.namespace}.logLevel`) {
                    if (this._config && this._config.log && state && !state.ack) {
                        let currentLevel = this.#getInstanceLogLevel();
                        const newLogLevel = state.val as string;
                        if (state.val && state.val !== currentLevel && isInstanceLogLevel(newLogLevel)) {
                            this.overwriteLogLevel = true;
                            const message = `Loglevel changed from "${currentLevel}" to "${newLogLevel}"`;
                            if (newLogLevel === 'off') {
                                // Logged before the logger is silenced, so the log shows why the instance is quiet
                                this._logger.info(`${this.namespaceLog} ${message}`);
                                this.#applyLogLevel(newLogLevel);
                            } else {
                                // Logged after the logger is active again (and has the new level)
                                this.#applyLogLevel(newLogLevel);
                                this._logger.info(`${this.namespaceLog} ${message}`);
                            }
                            currentLevel = newLogLevel;
                        } else if (state.val && state.val !== currentLevel) {
                            this._logger.info(`${this.namespaceLog} Got invalid loglevel "${state.val}", ignoring`);
                        }
                        this.outputCount++;
                        this.#states &&
                            this.#states
                                .setState(`system.adapter.${this.namespace}.logLevel`, {
                                    val: currentLevel,
                                    ack: true,
                                    from: `system.adapter.${this.namespace}`,
                                })
                                .catch(e =>
                                    this._logger.error(`${this.namespaceLog} Cannot set logLevel state: ${e.message}`),
                                );
                    }
                }

                // todo remove it as an error with log will be found
                if (id === `system.adapter.${this.namespace}.checkLogging`) {
                    this._checkLogging();
                }

                // someone subscribes or unsubscribes from adapter
                if (this._options.subscribable && id === `system.adapter.${this.namespace}.subscribes`) {
                    let subs: Record<string, { regex: string }>;
                    try {
                        subs = JSON.parse((state && (state.val as string)) || '{}');
                        Object.keys(subs).forEach(p => (subs[p].regex = tools.pattern2RegEx(p)));
                    } catch {
                        subs = {};
                    }

                    this.patterns = subs;
                    if (!this._stopInProgress) {
                        if (typeof this._options.subscribesChange === 'function') {
                            this._options.subscribesChange(subs);
                        } else {
                            this.emit('subscribesChange', subs);
                        }
                    }
                }

                // If someone want to have log messages
                if (id.startsWith(SYSTEM_ADAPTER_PREFIX) && id.endsWith('.logging')) {
                    const instance = id.substring(0, id.length - '.logging'.length);

                    this._logger.silly(`${this.namespaceLog} ${instance}: logging ${state ? state.val : false}`);
                    this.logRedirect(state ? !!state.val : false, instance);
                } else if (id === `log.system.adapter.${this.namespace}`) {
                    this._options.logTransporter &&
                        this.processLog &&
                        state &&
                        this.processLog(state as unknown as ioBroker.LogMessage);
                } else if (id === `messagebox.system.adapter.${this.namespace}` && state) {
                    // If this is messagebox
                    const obj = state as unknown as ioBroker.Message;

                    // Redis also passes messages on to the slave, but the instance on the master executes them
                    if (obj && !this.#redundancy.isSlave) {
                        if (!this.#async.resolveReply(obj) && !this._stopInProgress) {
                            if (obj.command === 'clientSubscribe') {
                                const res = await this.uiMessagingController.registerClientSubscribeByMessage(obj);
                                this.sendTo(obj.from, obj.command, res, obj.callback);
                                return;
                            }

                            if (obj.command === 'clientUnsubscribe' || obj.command === 'clientSubscribeError') {
                                return this.uiMessagingController.removeClientSubscribeByMessage(
                                    obj as UserInterfaceClientRemoveMessage,
                                );
                            }

                            if (this._options.message) {
                                // Else inform about a new message the adapter
                                Promise.resolve(this._options.message(obj)).catch(e =>
                                    this._logger.error(`${this.namespaceLog} Error in message handler: ${e.message}`),
                                );
                            }
                            this.emit('message', obj);
                        }
                    }
                } else if (id.startsWith(`system.adapter.${this.namespace}.plugins.`) && id.endsWith('.enabled')) {
                    if (!state || state.ack) {
                        return;
                    }
                    const pluginStatesIndex = `system.adapter.${this.namespace}.plugins.`.length;
                    let nameEndIndex: number | undefined = id.indexOf('.', pluginStatesIndex + 1);
                    if (nameEndIndex === -1) {
                        nameEndIndex = undefined;
                    }
                    const pluginName = id.substring(pluginStatesIndex, nameEndIndex);

                    if (!this.pluginHandler?.pluginExists(pluginName)) {
                        return;
                    }

                    if (this.pluginHandler.isPluginActive(pluginName) !== state.val) {
                        if (state.val) {
                            if (!this.pluginHandler.isPluginInstantiated(pluginName)) {
                                this.pluginHandler.instantiatePlugin(
                                    pluginName,
                                    this.pluginHandler.getPluginConfig(pluginName) || {},
                                    thisDir,
                                );
                                // @ts-expect-error objects and state object version conflicts that are none
                                this.pluginHandler.setDatabaseForPlugin(pluginName, this.#objects, this.#states);

                                await this.pluginHandler.initPlugin(
                                    pluginName,
                                    (this.adapterConfig || {}) as IoPackageFile,
                                );
                            }
                        } else {
                            if (!(await this.pluginHandler.destroy(pluginName))) {
                                this._logger.info(
                                    `${this.namespaceLog} Plugin ${pluginName} could not be disabled. Please restart adapter to disable it.`,
                                );
                            }
                        }
                    }
                } else if (!this._stopInProgress && this.adapterReady && this.#alias.hasSource(id)) {
                    for (const { targetId, state: aState } of this.#alias.resolveSourceChange(id, state)) {
                        if (
                            this.#redundancy.memory?.add(targetId, aState) ||
                            this.#redundancy.isCommandForMaster(aState)
                        ) {
                            continue;
                        }
                        if (typeof this._options.stateChange === 'function') {
                            Promise.resolve(this._options.stateChange(targetId, aState)).catch(e =>
                                this._logger.error(`${this.namespaceLog} Error in stateChange handler: ${e.message}`),
                            );
                        } else {
                            setImmediate(() => this.emit('stateChange', targetId, aState));
                        }
                    }
                }
            },
            changeUser: (id, state) => {
                this.inputCount++;

                if (!id || typeof id !== 'string') {
                    this._logger.warn(`${this.namespaceLog} Invalid id on state change: ${JSON.stringify(id)}`);
                    return;
                }

                if (this.adapterReady) {
                    if (this.oStates) {
                        if (!state) {
                            delete this.oStates[id];
                        } else {
                            this.oStates[id] = state;
                        }
                    }

                    if (this.#redundancy.memory?.add(id, state)) {
                        // the instance gets it later, together with the ones before
                        return;
                    }

                    if (!this._stopInProgress && !this.#redundancy.isCommandForMaster(state)) {
                        if (typeof this._options.stateChange === 'function') {
                            setImmediate(() => this._options.stateChange!(id, state));
                        } else {
                            // emit 'stateChange' event instantly
                            setImmediate(() => this.emit('stateChange', id, state));
                        }
                    }
                }
            },
            disconnected: () => {
                this.connected = false;
                !this.terminated &&
                    setTimeout(() => {
                        if (this.connected) {
                            return;
                        } // If reconnected in the meantime, do not terminate
                        this._logger.warn(
                            `${this.namespaceLog} Cannot connect/reconnect to states DB. Stopping adapter.`,
                        );
                        this._stop({ exitCode: EXIT_CODES.NO_ERROR, updateAliveState: false }).catch(e =>
                            this._logger.error(`${this.namespaceLog} Cannot stop adapter: ${e.message}`),
                        );
                    }, 5000);
            },
        });
        this.#redundancy.guard(this.#states, 'states');
    }

    private _initObjects(cb: () => void): void {
        this._initializeTimeout = setTimeout(() => {
            this._initializeTimeout = null;
            if (this._config.isInstall) {
                this._logger.warn(`${this.namespaceLog} no connection to objects DB. Terminating`);
                this.terminate(EXIT_CODES.NO_ERROR);
            } else {
                this._logger.warn(`${this.namespaceLog} slow connection to objects DB. Still waiting ...`);
            }
        }, this._config.objects.connectTimeout * 2); // Because we do not connect only anymore, give it a bit more time

        if (!this.Objects) {
            this._logger.warn(`${this.namespaceLog} Objects DB constructor has not been initialized`);
            this.terminate(EXIT_CODES.NO_ERROR);
        }

        this.#objects = new this.Objects({
            namespace: this.namespaceLog,
            connection: this._config.objects,
            logger: this._logger,
            connected: async () => {
                this.connected = true;
                if (this._initializeTimeout) {
                    clearTimeout(this._initializeTimeout);
                    this._initializeTimeout = null;
                }

                if (!this.#objects) {
                    return;
                }

                // decided before the states DB is created
                this._fenceEnabled = await this._needsFence();
                if (this._fenceEnabled) {
                    this.#objects.enableFence(() => this._fence('an objects reconnect'));
                }

                // subscribe to user changes
                this.#objects.subscribe('system.user.*');

                // get all enums and register for enum changes
                this.enums = await tools.getAllEnums(this.#objects);
                this.#objects.subscribe('enum.*');

                // Read dateformat if using of formatDate is announced
                if (this._options.useFormatDate) {
                    this.#objects.getObject('system.config', (err, data) => {
                        if (data?.common) {
                            this.dateFormat = data.common.dateFormat;
                            this.isFloatComma = data.common.isFloatComma;
                            this.language = data.common.language;
                            this.longitude = data.common.longitude;
                            this.latitude = data.common.latitude;
                            this.defaultHistory = data.common.defaultHistory;
                        }
                        if (data?.native) {
                            this._systemSecret = data.native.secret;
                        }
                        return tools.maybeCallback(cb);
                    });
                } else {
                    return tools.maybeCallback(cb);
                }
            },
            disconnected: () => {
                this.connected = false;
                !this.terminated &&
                    setTimeout(() => {
                        if (this.connected) {
                            return;
                        } // If reconnected in the meantime, do not terminate

                        this._logger.warn(
                            `${this.namespaceLog} Cannot connect/reconnect to objects DB. Stopping adapter.`,
                        );
                        this._stop({ exitCode: EXIT_CODES.NO_ERROR, updateAliveState: false }).catch(e =>
                            this._logger.error(`${this.namespaceLog} Cannot stop adapter: ${e.message}`),
                        );
                    }, 4000);
            },
            change: async (id, obj) => {
                // System level object changes (and alias objects)
                if (!id) {
                    this._logger.error(`${this.namespaceLog} change ID is empty: ${JSON.stringify(obj)}`);
                    return;
                }

                // If desired, that adapter must be terminated
                if (id === `system.adapter.${this.namespace}` && obj?.common?.enabled === false) {
                    this._logger.info(`${this.namespaceLog} Adapter is disabled => stop`);
                    this._stop().catch(e =>
                        this._logger.error(`${this.namespaceLog} Cannot stop adapter: ${e.message}`),
                    );
                    return;
                }

                // a certificate we are using has been changed => restart to reload it
                if (id === CERTIFICATES_OBJECT_ID) {
                    if (this.#async.hasRelevantCertificateChange(obj as ioBroker.OtherObject | null)) {
                        this.#scheduleCertificateRestart('Changed certificate detected');
                    }
                    return;
                }

                // update language, dateFormat and comma
                if (
                    id === 'system.config' &&
                    obj?.common &&
                    (this._options.useFormatDate || this.defaultHistory !== undefined)
                ) {
                    this.dateFormat = obj.common.dateFormat;
                    this.isFloatComma = obj.common.isFloatComma;
                    this.language = obj.common.language;
                    this.longitude = obj.common.longitude;
                    this.latitude = obj.common.latitude;
                    this.defaultHistory = obj.common.defaultHistory;
                }

                // if alias
                if (id.startsWith(ALIAS_STARTS_WITH)) {
                    await this.#alias.handleAliasObjectChange(id, obj);
                }

                // process auto-subscribe adapters
                if (id.startsWith('system.adapter.')) {
                    if (obj?.common?.subscribable) {
                        const _id = id.substring(15); // 'system.adapter.'.length
                        if (obj.common.enabled) {
                            this.#subscriptions.addSubscribableInstance(_id);
                        } else {
                            this.#subscriptions.removeSubscribableInstance(_id);
                        }
                    }
                }

                // Clear cache if got the message about change (Will work for admin and javascript - TODO: maybe always subscribe?)
                if (id.startsWith('system.user.') || id.startsWith('system.group.')) {
                    this.users = {};
                    this.groups = {};
                    this.usernames = {};
                }

                if (id.startsWith('enum.')) {
                    if (!obj) {
                        delete this.enums[id];
                    } else if (obj.type === 'enum') {
                        this.enums[id] = obj;
                    }
                }
            },
            changeUser: (id, obj) => {
                // User level object changes
                if (!id) {
                    this._logger.error(`${this.namespaceLog} change ID is empty: ${JSON.stringify(obj)}`);
                    return;
                }

                // remove protectedNative if not admin or own adapter
                if (
                    obj &&
                    'protectedNative' in obj &&
                    Array.isArray(obj.protectedNative) &&
                    obj._id &&
                    obj._id.startsWith('system.adapter.') &&
                    obj.native &&
                    !NO_PROTECT_ADAPTERS.includes(this.name) &&
                    this.name !== obj._id.split('.')[2]
                ) {
                    for (const attr of obj.protectedNative) {
                        deleteObjectAttribute(obj.native, attr);
                    }
                }

                if (this.adapterReady) {
                    // update oObjects structure if desired
                    if (this.oObjects) {
                        if (obj) {
                            this.oObjects[id] = obj;
                        } else {
                            delete this.oObjects[id];
                        }
                    }

                    const { memory, isSlave } = this.#redundancy;
                    if (memory && isSlave) {
                        // the adapter has not subscribed to anything yet
                        if (memory.update(id, obj?.common?.custom as any)) {
                            this.subscribeForeignStates(id);
                        }
                        return;
                    }

                    if (!this._stopInProgress) {
                        typeof this._options.objectChange === 'function' &&
                            // @ts-expect-error
                            setImmediate(() => this._options.objectChange(id, obj));
                        // emit 'objectChange' event instantly
                        setImmediate(() => this.emit('objectChange', id, obj));
                    }
                }
            },
            changeFileUser: (id, fileName, size) => {
                if (!id) {
                    this._logger.error(`${this.namespaceLog} change file name is empty`);
                    return;
                }
                if (this.adapterReady && !this._stopInProgress) {
                    typeof this._options.fileChange === 'function' &&
                        setImmediate(() => this._options.fileChange!(id, fileName, size));
                    // emit 'fileChange' event instantly
                    setImmediate(() => this.emit('fileChange', id, fileName, size));
                }
            },
        });
        this.#redundancy.guard(this.#objects, 'objects');
    }

    /**
     * Checks whether a sigKill written by `from` may terminate this process.
     *
     * In multihost the sigKill state is shared by all copies of this instance: a controller stopping its
     * (possibly stale) copy on another host must not terminate us, so a sigKill from another existing host
     * is ignored. A sender that is not a host of this installation, e.g. the test harness of
     * the adapter testing package ("system.host.testing"), is still obeyed, as before.
     *
     * @param from the `from` of the sigKill state
     */
    private async _mayTerminateUs(from: string | undefined): Promise<boolean> {
        if (!from?.startsWith('system.host.')) {
            return false;
        }
        if (from === `system.host.${this.localHostname}`) {
            return true;
        }
        try {
            const obj = await this.#objects?.getObject(from);
            return obj?.type !== 'host';
        } catch (e) {
            this._logger.warn(`${this.namespaceLog} Cannot check the sender "${from}" of sigKill: ${e.message}`);
            return false;
        }
    }

    /**
     * Called if states and objects successfully initialized
     */
    private async _prepareInitAdapter(): Promise<void> {
        if (this.terminated || !this.#objects || !this.#states) {
            return;
        }

        if (this._options.instance !== undefined) {
            return this._initAdapter(this._options);
        }
        if (this.#redundancy.isSlave) {
            // the instance on the master is running, but it is not this one
            const instance = await this.#objects.getObject(`system.adapter.${this.namespace}`);
            return this._initAdapter(instance);
        }
        const resAlive = await this.#states.getState(`system.adapter.${this.namespace}.alive`);
        const killRes = await this.#states.getState(`system.adapter.${this.namespace}.sigKill`);

        if (killRes?.val !== undefined) {
            killRes.val = parseInt(killRes.val as string, 10);
        }
        if (!this._config.isInstall && this.startedInCompactMode && killRes && !killRes.ack && killRes.val === -1) {
            this._logger.error(
                `${this.namespaceLog} ${this.namespace} needs to be stopped because not correctly started in compact mode`,
            );
            this.terminate(EXIT_CODES.ADAPTER_REQUESTED_TERMINATION);
        } else if (
            !this._config.forceIfDisabled &&
            !this._config.isInstall &&
            !this.startedInCompactMode &&
            // a stale value left by the controller of another host (e.g. after a failover) is not meant for us
            killRes?.from === `system.host.${this.localHostname}` &&
            killRes.ack &&
            !isNaN(killRes.val) &&
            killRes.val !== process.pid
        ) {
            this._logger.error(
                `${this.namespaceLog} ${this.namespace} invalid process id scenario ${killRes.val} vs. own ID ${process.pid}. Stopping`,
            );
            this.terminate(EXIT_CODES.ADAPTER_REQUESTED_TERMINATION);
        } else if (!this._config.isInstall && resAlive?.val === true && resAlive.ack && !this._config.forceIfDisabled) {
            this._logger.error(`${this.namespaceLog} ${this.namespace} already running`);
            this.terminate(EXIT_CODES.ADAPTER_ALREADY_RUNNING);
        } else {
            let res: ioBroker.InstanceObject | null | undefined;
            try {
                res = await this.#objects.getObject(`system.adapter.${this.namespace}`);
            } catch (e) {
                this._logger.error(
                    `${this.namespaceLog} ${this.namespace} Could not get instance object: ${e.message}`,
                );
            }

            if (!res && !this._config.isInstall) {
                this._logger.error(`${this.namespaceLog} ${this.namespace} invalid config`);
                this.terminate(EXIT_CODES.INVALID_ADAPTER_CONFIG);
            } else {
                return this._initAdapter(res);
            }
        }
    }

    /**
     * Apply a log level of the instance (from `common.loglevel` or the state `logLevel`) to the logger
     *
     * `off` is no level winston knows. The logger as a whole is silenced instead, which holds back every transport,
     * also one with a level of its own in iobroker.json and the one that forwards the log to other instances like
     * admin - "off" means that the instance outputs nothing at all, not even errors. The silencing is done on the
     * logger and not on the transports, so that a transport which iobroker.json switches off with `silent: true` is
     * not switched on again with the next level. The real level stays `error`, so that `_config.log.level` and
     * `adapter.log.level` keep being a valid `LogLevel` for code that compares it.
     *
     * @param level the new log level of the instance
     */
    #applyLogLevel(level: ioBroker.InstanceLogLevel): void {
        const realLevel: ioBroker.LogLevel = level === 'off' ? 'error' : level;

        this.#logLevelOff = level === 'off';
        this._config.log.level = realLevel;

        for (const transport of this._logger.transports) {
            // set the loglevel on transport only if no loglevel was pinned in log config
            // @ts-expect-error it is our own modification
            if (!transport._defaultConfigLoglevel) {
                transport.level = realLevel;
            }
        }

        this._logger.silent = this.#logLevelOff;
    }

    /**
     * Get the log level of the instance as the user set it, which is `off` while the logger is silenced
     */
    #getInstanceLogLevel(): ioBroker.InstanceLogLevel {
        return this.#logLevelOff ? 'off' : this._config.log.level;
    }

    /**
     * Initialize the plugins of the adapter
     *
     * The plugin `docker` starts containers. On the slave of a redundant pair it has to wait like the adapter, as the
     * container of the master uses the same devices, ports and accounts
     *
     * @param pluginHandler the plugin handler
     * @param parentConfig the AdapterOptions or the InstanceObject
     */
    async #initPlugins(pluginHandler: PluginHandler, parentConfig: IoPackageFile): Promise<void> {
        if (!this.#redundancy.isSlave || !pluginHandler.isPluginInstantiated(DOCKER_PLUGIN)) {
            return pluginHandler.initPlugins(parentConfig);
        }
        this.#redundancy.runBeforeActive(() => pluginHandler.initPlugin(DOCKER_PLUGIN, parentConfig));
        for (const name of Object.keys(this.ioPack.common.plugins || {})) {
            if (name !== DOCKER_PLUGIN && pluginHandler.isPluginInstantiated(name)) {
                await pluginHandler.initPlugin(name, parentConfig);
            }
        }
    }

    /**
     * Initialize the adapter
     *
     * @param adapterConfig the AdapterOptions or the InstanceObject, is null/undefined if it is an installation process
     */
    private async _initAdapter(adapterConfig?: AdapterOptions | ioBroker.InstanceObject | null): Promise<void> {
        await this._initLogging();

        if (!this.pluginHandler) {
            return;
        }
        // @ts-expect-error objects and state object version conflicts that are none
        this.pluginHandler.setDatabaseForPlugins(this.#objects, this.#states);
        await this.#initPlugins(this.pluginHandler, (adapterConfig || {}) as IoPackageFile);
        if (!this.#states || !this.#objects || this.terminated) {
            // if adapterState was destroyed, we should not continue
            return;
        }

        this.#states
            .subscribe(`system.adapter.${this.namespace}.plugins.*`)
            .catch(e => this._logger.error(`${this.namespaceLog} Cannot subscribe to plugins: ${e.message}`));
        if (this._options.instance === undefined) {
            if (!adapterConfig || !('common' in adapterConfig) || !adapterConfig.common.enabled) {
                if (adapterConfig && 'common' in adapterConfig && adapterConfig.common.enabled !== undefined) {
                    !this._config.isInstall && this._logger.error(`${this.namespaceLog} adapter disabled`);
                } else {
                    !this._config.isInstall && this._logger.error(`${this.namespaceLog} no config found for adapter`);
                }

                if (!this._config.isInstall && (!process.argv || !this._config.forceIfDisabled)) {
                    const id = `system.adapter.${this.namespace}`;
                    await this.#setStateWithOutputCount(`${id}.alive`, { val: true, ack: true, expire: 30, from: id });
                    await this.#setStateWithOutputCount(`${id}.connected`, {
                        val: true,
                        ack: true,
                        expire: 30,
                        from: id,
                    });

                    this.terminate(EXIT_CODES.NO_ADAPTER_CONFIG_FOUND);
                    return;
                }
            }

            if (!this._config.isInstall && (!adapterConfig || !('_id' in adapterConfig))) {
                this._logger.error(`${this.namespaceLog} invalid config: no _id found`);
                this.terminate(EXIT_CODES.INVALID_ADAPTER_ID);
                return;
            }

            let name;
            let instance;

            if (!this._config.isInstall) {
                // @ts-expect-error
                const tmp = adapterConfig._id.match(/^system\.adapter\.([a-zA-Z0-9-_]+)\.([0-9]+)$/);
                if (!tmp) {
                    this._logger.error(`${this.namespaceLog} invalid config`);
                    this.terminate(EXIT_CODES.INVALID_ADAPTER_ID);
                    return;
                }
                name = tmp[1];
                instance = parseInt(tmp[2]) || 0;
            } else {
                name = this.name;
                instance = 0;
                adapterConfig = adapterConfig || {
                    // @ts-expect-error protectedNative exists on instance objects
                    common: { mode: 'once', name, protectedNative: [] },
                    native: {},
                };
            }

            // @ts-expect-error
            const configuredLogLevel: unknown = adapterConfig.common.loglevel;
            if (
                typeof configuredLogLevel === 'string' &&
                isInstanceLogLevel(configuredLogLevel) &&
                !this.overwriteLogLevel
            ) {
                // set configured in DB log level
                this.#applyLogLevel(configuredLogLevel);
            }

            // @ts-expect-error
            this.name = adapterConfig.common.name;
            this.instance = instance;
            this.namespace = `${name}.${instance}`;
            this.namespaceLog = this.namespace + (this.startedInCompactMode ? ' (COMPACT)' : ` (${process.pid})`);
            if (!this.startedInCompactMode) {
                process.title = `io.${this.namespace}`;
            }

            // @ts-expect-error
            this.config = this.#redundancy.getNative(adapterConfig);
            // @ts-expect-error
            this.host = adapterConfig.common.host || tools.getHostName();
            // @ts-expect-error
            this.common = adapterConfig.common;

            if (
                // @ts-expect-error
                adapterConfig.common.mode === 'schedule' ||
                // @ts-expect-error
                adapterConfig.common.mode === 'once'
            ) {
                this.stop = params => this._stop({ ...params, isPause: true });
            } else if (this.startedInCompactMode) {
                this.stop = params => this._stop({ ...params, isPause: false });
                this.kill = this.stop;
            } else {
                this.stop = params => this._stop({ ...params, isPause: false });
            }

            // Monitor logging state
            this.#states
                .subscribe(`${SYSTEM_ADAPTER_PREFIX}*.logging`)
                .catch(e => this._logger.error(`${this.namespaceLog} Cannot subscribe to logging: ${e.message}`));

            if (
                typeof this._options.message === 'function' &&
                // @ts-expect-error, we should infer correctly that this is an InstanceObject in this case
                !isMessageboxSupported(adapterConfig.common)
            ) {
                this._logger.error(
                    `${this.namespaceLog} : message handler implemented, but messagebox not enabled. Define common.messagebox in io-package.json for adapter or delete message handler.`,
                );
                // @ts-expect-error we should infer adapterConfig correctly
            } else if (isMessageboxSupported(adapterConfig.common)) {
                this.#states
                    .subscribeMessage(`system.adapter.${this.namespace}`)
                    .catch(e => this._logger.error(`${this.namespaceLog} Cannot subscribe to messages: ${e.message}`));
            }
        } else {
            // @ts-expect-error
            this.name = adapterConfig.name || this.name;
            // @ts-expect-error
            this.instance = adapterConfig.instance || 0;
            this.namespace = `${this.name}.${this.instance!}`;
            this.namespaceLog = this.namespace + (this.startedInCompactMode ? ' (COMPACT)' : ` (${process.pid})`);
            // @ts-expect-error
            this.config = adapterConfig.native || {};
            // @ts-expect-error
            this.common = adapterConfig.common || {};
            this.host = this.common?.host || tools.getHostName();
        }

        this.adapterConfig = adapterConfig;

        this._utils = new Validator(
            this.#objects,
            this.namespaceLog,
            this._logger as ioBroker.Logger,
            this.namespace,
            this._namespaceRegExp,
        );

        this.log = new Log(this.namespaceLog, this._config.log.level, this._logger);

        if (!this.#redundancy.isSlave) {
            await this._createInstancesObjects(adapterConfig as ioBroker.InstanceObject);
        }

        // auto oObjects
        if (this._options.objects) {
            this.oObjects = await this.getAdapterObjectsAsync();
            await this.subscribeObjectsAsync('*');
        }

        // initialize the system secret
        const secret = await this.getSystemSecret();

        // Decrypt all attributes of encryptedNative
        // @ts-expect-error
        if (Array.isArray(adapterConfig.encryptedNative)) {
            this._decryptedNativeAttributes = new Array<string>();
            // @ts-expect-error
            for (const attr of adapterConfig.encryptedNative as string[]) {
                // one attribute at a time, so a value that cannot be decrypted does not stop the others
                try {
                    decryptArray({ obj: this.config as Record<string, any>, secret, keys: [attr] });
                    // only after it worked: a failed decrypt leaves the encrypted value in place, and
                    // reading it back must decrypt it rather than hand out the cipher text
                    this._decryptedNativeAttributes.push(attr);
                } catch (e) {
                    this._logger.error(`${this.namespaceLog} Can not decrypt attribute ${attr}: ${e.message}`);
                }
            }
        } else {
            // remove encrypted native from supported features, otherwise this can cause issues, if no adapter upload done with js-c v3+ yet
            const idx = this.SUPPORTED_FEATURES.indexOf('ADAPTER_AUTO_DECRYPT_NATIVE');
            if (idx !== -1) {
                this.SUPPORTED_FEATURES.splice(idx, 1);
            }
        }

        if (!this.#states) {
            // if this.adapterStates was destroyed, we should not continue
            return;
        }

        this.#reportLogLevel();

        try {
            await this.#checkObjectsWarnLimit();
        } catch (e) {
            this._logger.error(`${this.namespaceLog} Could not check objects warn limit: ${e.message}`);
        }

        if (this._options.instance === undefined) {
            this.version = this.pack?.version
                ? this.pack.version
                : this.ioPack?.common
                  ? this.ioPack.common.version
                  : 'unknown';

            // display if it's a non-official version - only if installedFrom is explicitly given and differs it's not npm
            const isNpmVersion = isInstalledFromNpm({
                adapterName: this.name,
                installedFrom: this.ioPack.common.installedFrom,
            });

            this._logger.info(
                `${this.namespaceLog} starting. Version ${this.version} ${
                    !isNpmVersion ? `(non-npm: ${this.ioPack.common.installedFrom}) ` : ''
                }in ${this.adapterDir}, node: ${process.version}, js-controller: ${controllerVersion}`,
            );
            this._config.system = this._config.system || {};
            this._config.system.statisticsInterval = Math.round(this._config.system.statisticsInterval) || 15_000;
            if (!this._config.isInstall) {
                this._reportInterval = setInterval(() => this._reportStatus(), this._config.system.statisticsInterval);
                this._reportStatus();
                this.#reportCompactMode();
                const id = `system.adapter.${this.namespace}`;

                if (this.startedInCompactMode) {
                    const onErr = (e: Error): void => {
                        this._logger.error(`${this.namespaceLog} Cannot reset compact metric: ${e.message}`);
                    };
                    this.#states.setState(`${id}.cpu`, { ack: true, from: id, val: 0 }).catch(onErr);
                    this.#states.setState(`${id}.cputime`, { ack: true, from: id, val: 0 }).catch(onErr);
                    this.#states.setState(`${id}.memRss`, { val: 0, ack: true, from: id }).catch(onErr);
                    this.#states.setState(`${id}.memHeapTotal`, { val: 0, ack: true, from: id }).catch(onErr);
                    this.#states.setState(`${id}.memHeapUsed`, { val: 0, ack: true, from: id }).catch(onErr);
                    this.#states.setState(`${id}.eventLoopLag`, { val: 0, ack: true, from: id }).catch(onErr);
                    this.outputCount += 6;
                } else {
                    tools.measureEventLoopLag(1_000, lag => {
                        if (lag) {
                            this.eventLoopLags.push(lag);
                        }
                    });
                }
            }
        }

        if (adapterConfig && 'common' in adapterConfig && adapterConfig.common.restartSchedule) {
            try {
                this._schedule = await import('node-schedule');
            } catch {
                this._logger.error(`${this.namespaceLog} Cannot load node-schedule. Scheduled restart is disabled`);
            }
            if (this._schedule) {
                this._logger.debug(`${this.namespaceLog} Schedule restart: ${adapterConfig.common.restartSchedule}`);
                this._restartScheduleJob = this._schedule.scheduleJob(adapterConfig.common.restartSchedule, () => {
                    this._logger.info(`${this.namespaceLog} Scheduled restart.`);
                    this._stop({ isPause: false, isScheduled: true }).catch(e =>
                        this._logger.error(`${this.namespaceLog} Cannot stop adapter: ${e.message}`),
                    );
                });
            }
        }

        // auto oStates
        if (this._options.states) {
            this.getStates('*', null, (err, _states) => {
                if (this._stopInProgress) {
                    return;
                }

                this.oStates = _states;
                this.subscribeStates('*');

                if (this._firstConnection) {
                    this._firstConnection = false;
                    this._callReadyHandler();
                }

                this.adapterReady = true;
            });
        } else if (!this._stopInProgress) {
            this._callReadyHandler();
            this.adapterReady = true;
        }
    }

    /** Write the log level of this instance into its state */
    #reportLogLevel(): void {
        if (!this.#states || this.#redundancy.isSlave) {
            return;
        }
        this.outputCount++;
        this.#states
            .setState(`system.adapter.${this.namespace}.logLevel`, {
                // `off` and not the `error` the logger is set to, so that admin shows what the user chose
                val: this.#getInstanceLogLevel(),
                ack: true,
                from: `system.adapter.${this.namespace}`,
            })
            .catch(e => this._logger.error(`${this.namespaceLog} Cannot set logLevel state: ${e.message}`));
    }

    /** Write into the state of this instance whether it runs in the process of the controller */
    #reportCompactMode(): void {
        if (!this.#states || this.#redundancy.isSlave) {
            return;
        }
        this.outputCount++;
        const id = `system.adapter.${this.namespace}`;
        this.#states
            .setState(`${id}.compactMode`, { ack: true, from: id, val: !!this.startedInCompactMode })
            .catch(e => this._logger.error(`${this.namespaceLog} Cannot set compactMode state: ${e.message}`));
    }

    /**
     * Subscribe to the states whose changes this instance has to remember on the slave, and to their objects
     *
     * @param memory remembers the changes
     */
    async #subscribeToRemember(memory: ChangeMemory): Promise<void> {
        // first the changes of the objects, so nothing is missing that is changed meanwhile
        await this.subscribeForeignObjectsAsync('*');
        const { rows } = await this.getObjectViewAsync('system', 'custom', {});
        const ids = rows.filter(({ id, value }) => memory.update(id, value as any)).map(({ id }) => id);
        if (ids.length) {
            await this.subscribeForeignStatesAsync(ids.length > MAX_SINGLE_SUBSCRIPTIONS ? '*' : ids);
        }
    }

    /**
     * The adapter wanted to change something on the slave of a redundant pair
     *
     * @param method the method it called
     * @param id what it wanted to change
     */
    #logIgnoredChange(method: string, id: unknown): void {
        // with `hot` it gets the same data as the instance on the master, and stores it like there
        const isExpected =
            this.common?.redundancy?.mode === 'hot' ||
            this._stopInProgress ||
            String(id).startsWith(`system.adapter.${this.namespace}.`);
        const level = isExpected || this.#ignoredOnSlave.has(method) ? 'debug' : 'warn';
        this.#ignoredOnSlave.add(method);
        this._logger[level](
            `${this.namespaceLog} ${method}(${JSON.stringify(id)}) is ignored: this host is the slave of the redundant pair and gets all data from the master`,
        );
    }

    /**
     * The host has another role in the redundant pair now
     *
     * @param role the new role
     */
    #handleRedundancyChange(role: RedundancyRole): void {
        this._logger.info(`${this.namespaceLog} This host is the ${role} of the redundant pair now`);
        if (role === 'master' && this.adapterConfig && this._reportInterval) {
            // what was left out at the start
            this._reportStatus();
            this.#reportLogLevel();
            this.#reportCompactMode();
            for (const [id, state] of this.#redundancy.takeConnections()) {
                this.#setStateWithOutputCount(id, state as ioBroker.SettableState).catch(e =>
                    this._logger.error(`${this.namespaceLog} Cannot write ${id}: ${e.message}`),
                );
            }
            // the adapter may have changed the existing ones after its start, and does not do it again
            this._createInstancesObjects(this.adapterConfig as ioBroker.InstanceObject, true).catch(e =>
                this._logger.error(`${this.namespaceLog} Cannot create the objects of this instance: ${e.message}`),
            );
        }
        if (this.adapterReady && !this._stopInProgress) {
            Promise.resolve(this._options.redundancyChange?.(role)).catch(e =>
                this._logger.error(`${this.namespaceLog} Error in redundancyChange handler: ${e.message}`),
            );
            this.emit('redundancyChange', role);
        }
    }

    /**
     * Calls the ready handler, if it is an install run it calls the install handler instead
     */
    private _callReadyHandler(): void {
        if (
            this._config.isInstall &&
            (typeof this._options.install === 'function' || this.listeners('install').length)
        ) {
            if (typeof this._options.install === 'function') {
                Promise.resolve(this._options.install()).catch(e =>
                    this._logger.error(`${this.namespaceLog} Error in install handler: ${e.message}`),
                );
            }
            this.emit('install');
        } else {
            if (typeof this._options.ready === 'function') {
                Promise.resolve(this._options.ready()).catch(e =>
                    this._logger.error(`${this.namespaceLog} Error in ready handler: ${e.message}`),
                );
            }
            this.emit('ready');
        }
    }

    /**
     * Whether to fence: `system.fence` of iobroker.json, else only with more than one host
     */
    private async _needsFence(): Promise<boolean> {
        if (this.startedInCompactMode || this._config.isInstall || !this.#objects) {
            return false;
        }
        const configured = this._config.system?.fence;
        if (typeof configured === 'boolean') {
            return configured;
        }
        try {
            const hosts = await this.#objects.getObjectView('system', 'host', {
                startkey: 'system.host.',
                endkey: 'system.host.\u9999',
            });
            return hosts.rows.length > 1;
        } catch (e) {
            this._logger.warn(`${this.namespaceLog} Cannot count the hosts, the fence stays on: ${e.message}`);
            return true;
        }
    }

    /**
     * Fence after a reconnect: true if this instance is still assigned to this host. Otherwise it terminates
     * without unload, as it could write stale states over those of the copy on the new host.
     *
     * @param reason why the check runs, for the log
     */
    private async _fence(reason: string): Promise<boolean> {
        if (this.terminated || !this.#objects) {
            return false;
        }
        // a reconnect and an expired alive usually come together, one fence covers both
        this._aliveTs = undefined;

        const limitMs = (this._config.objects.connectTimeout || 2_000) * 2;
        let obj: ioBroker.AnyObject | null;
        try {
            // Both databases do not always lose their connections at the same time, so this one may be back in a moment
            obj = await retryUntil(
                () => this.#objects!.getObjectForFence(`system.adapter.${this.namespace}`),
                limitMs,
                () => this.terminated || !this.#objects,
            );
        } catch (e) {
            this._fenced = true;
            // a normal error code, so the controller restarts the instance with its usual delay
            this.terminate(
                `Cannot confirm the host of this instance after ${reason}: ${e.message}`,
                EXIT_CODES.NO_CONNECTION_TO_OBJ_DB,
            );
            return false;
        }

        const host = (obj as ioBroker.InstanceObject | null)?.common?.host;
        if (host && host !== this.host) {
            this._fenced = true;
            this.terminate(`Moved to host "${host}" during ${reason}`, EXIT_CODES.ADAPTER_REQUESTED_TERMINATION);
            return false;
        }
        return true;
    }

    private async _exceptionHandler(err: NodeJS.ErrnoException, isUnhandledRejection?: boolean): Promise<void> {
        if (!this._stopInProgress) {
            // If the adapter has a callback to listen for unhandled errors
            // give it a chance to handle the error itself instead of restarting it
            if (typeof this._options.error === 'function') {
                try {
                    // if the error handler in the adapter returned exactly true,
                    // we expect the error to be handled and do nothing more
                    const wasHandled = this._options.error(err);
                    if (wasHandled === true) {
                        return;
                    }
                } catch (e) {
                    console.error(`Error in adapter error handler: ${e.message}`);
                }
            }

            // the port `getPort()` found free was taken before the adapter listened on it (seen on Windows), so try
            // the next one. Only the port that `getPort()` handed out counts, any other EADDRINUSE goes on below
            if (this.getPortRunning && getPortInUse(err)?.port === this.getPortRunning.port) {
                const { host, port, callback } = this.getPortRunning;
                this._logger.warn(
                    `${this.namespaceLog} Port ${port}${host ? ` for host ${host}` : ''} is in use. Get next`,
                );

                setImmediate(() => this.getPort(port + 1, host, callback));
                return;
            }
        }

        if (isUnhandledRejection) {
            this._logger.error(
                `${this.namespaceLog} Unhandled promise rejection. This error originated either by throwing inside of an async function without a catch block, or by rejecting a promise which was not handled with .catch().`,
            );
        }
        this._logger.error(
            `${this.namespaceLog} ${isUnhandledRejection ? 'unhandled promise rejection' : 'uncaught exception'}: ${
                err ? err.message : err
            }`,
        );
        if (err?.stack) {
            this._logger.error(`${this.namespaceLog} ${err.stack}`);
        }

        if (err && !this._stopInProgress) {
            const message = err.code ? `Exception-Code: ${err.code}: ${err.message}` : err.message;
            this._logger.error(`${this.namespaceLog} ${message}`);
            const portInUse = getPortInUse(err);
            if (portInUse) {
                try {
                    const resources = await this.getHostUsedResources(
                        portInUse.protocol === 'udp' ? 'udpPort' : 'tcpPort',
                    );
                    this._logger.error(
                        `${this.namespaceLog} ${describePortInUse({ portInUse, resources, instance: this.namespace })}`,
                    );
                } catch {
                    // without the used resources of the host there is nobody to name
                }
            }
            try {
                await this.registerNotification('system', null, message);
            } catch {
                // ignore
            }
        }

        if (!this._stopInProgress) {
            try {
                this._stop({
                    isPause: false,
                    isScheduled: false,
                    exitCode: EXIT_CODES.UNCAUGHT_EXCEPTION,
                    updateAliveState: false,
                }).catch(err => this._logger.error(`${this.namespaceLog} Cannot stop adapter: ${err.message}`));
            } catch (e) {
                this._logger.error(`${this.namespaceLog} exception by stop: ${e ? e.message : e}`);
            }
        }
    }

    /**
     * Create or update the objects every instance of this adapter has
     *
     * @param instanceObj object of this instance
     * @param onlyMissing leave the existing ones as they are
     */
    private async _createInstancesObjects(instanceObj: ioBroker.InstanceObject, onlyMissing = false): Promise<void> {
        let objs: (IoPackageInstanceObject & { state?: ioBroker.StateValue })[];

        // Instances in mode "once" run like "schedule" ones: the host and the adapter write alive, sigKill, logLevel, ...
        if (instanceObj?.common && !instanceObj.common.onlyWWW) {
            objs = tools.getInstanceIndicatorObjects(this.namespace, instanceObj.common);
        } else {
            objs = [];
        }

        if (instanceObj && 'instanceObjects' in instanceObj && instanceObj.instanceObjects) {
            for (const instObj of instanceObj.instanceObjects) {
                const obj: IoPackageInstanceObject & { state?: ioBroker.StateValue } = instObj;

                const allowedTopLevelTypes: ioBroker.ObjectType[] = ['meta', 'device'];

                // the object comes from non-checked io-package, so treat the id as unknown
                if (
                    !obj ||
                    typeof (obj._id as unknown) !== 'string' ||
                    (obj._id === '' && !allowedTopLevelTypes.includes(obj.type))
                ) {
                    this._logger.error(
                        `${this.namespaceLog} ${this.namespace} invalid instance object: ${JSON.stringify(obj)}`,
                    );
                    continue;
                }

                if (!obj._id.startsWith(this.namespace)) {
                    // instanceObjects are normally defined without a namespace prefix
                    obj._id = obj._id === '' ? this.namespace : `${this.namespace}.${obj._id}`;
                }

                if (obj.common?.name) {
                    const commonName = obj.common.name;
                    // if name has many languages
                    if (tools.isObject(commonName)) {
                        for (const [lang, value] of Object.entries(commonName)) {
                            commonName[lang as ioBroker.Languages] = value.replace(
                                '%INSTANCE%',
                                this.instance!.toString(),
                            );
                        }
                    } else {
                        obj.common.name = commonName.replace('%INSTANCE%', this.instance!.toString());
                    }

                    if ('desc' in obj.common) {
                        const commonDesc = obj.common.desc;

                        // if description has many languages
                        if (tools.isObject(commonDesc)) {
                            for (const [lang, value] of Object.entries(commonDesc)) {
                                commonDesc[lang as ioBroker.Languages] = value.replace(
                                    '%INSTANCE%',
                                    this.instance!.toString(),
                                );
                            }
                        } else if (commonDesc) {
                            obj.common.desc = commonDesc.replace('%INSTANCE%', this.instance!.toString());
                        }
                    }

                    if (obj.type === 'state' && obj.common.def !== undefined) {
                        // default value given - if obj non-existing we have to set it
                        try {
                            const checkObj = await this.#objects!.objectExists(obj._id);
                            if (!checkObj) {
                                obj.state = obj.common.def;
                            }
                        } catch (e) {
                            this._logger.warn(
                                `${this.namespaceLog} Did not add default (${obj.common.def}) value on creation of ${obj._id}: ${e.message}`,
                            );
                        }
                    }
                }

                objs.push(obj);
            }
        }

        // create logging object for log-transporter instances
        if (instanceObj?.common?.logTransporter) {
            // create system.adapter.ADAPTERNAME.instance.logger
            objs.push({
                _id: `system.adapter.${this.namespace}.logging`,
                common: {
                    type: 'boolean',
                    name: 'Logging for instance activated',
                    role: 'indicator.state',
                    write: false,
                    read: true,
                    def: false,
                },
                type: 'state',
                native: {},
            });
        }

        if (onlyMissing) {
            const isMissing = await Promise.all(
                objs.map(async ({ _id }) => !(await this.#objects?.objectExists(_id).catch(() => false))),
            );
            objs = objs.filter((_, i) => isMissing[i]);
        }

        return new Promise(resolve => {
            return this._extendObjects(objs, resolve);
        });
    }

    /**
     * Check if the number of objects exceeds the warning limit
     */
    async #checkObjectsWarnLimit(): Promise<void> {
        if (!this.#objects || !this.#states) {
            throw new Error(tools.ERRORS.ERROR_DB_CLOSED);
        }

        const warnLimitId = `${SYSTEM_ADAPTER_PREFIX + this.namespace}.objectsWarnLimit`;

        const warnLimitState = await this.#getStateWithInputCount(warnLimitId);

        const objectsWarnLimit =
            typeof warnLimitState?.val === 'number' ? warnLimitState.val : DEFAULT_OBJECTS_WARN_LIMIT;

        if (warnLimitState?.ack === false) {
            await this.#setStateWithOutputCount(warnLimitId, { val: objectsWarnLimit, ack: true });
        }

        const keys = await this.#objects.getKeysAsync(`${this.namespace}*`);
        const objectsCount = keys?.length ?? 0;

        if (objectsCount > objectsWarnLimit) {
            const message = `This instance has ${objectsCount} objects, the limit for this instance is set to ${objectsWarnLimit}.`;
            this._logger.warn(`${this.namespaceLog} ${message}`);
            await this.registerNotification('system', 'numberObjectsLimitExceeded', message);
        }
    }

    /**
     * Get a state and automatically increase the input count
     *
     * @param id id of the state
     */
    #getStateWithInputCount(id: string): ioBroker.GetStatePromise {
        if (!this.#states) {
            throw new Error(tools.ERRORS.ERROR_DB_CLOSED);
        }

        this.inputCount++;
        return this.#states.getState(id);
    }

    /**
     * Set a state and automatically increase the output count
     *
     * @param id if of the state
     * @param state state to set
     */
    #setStateWithOutputCount(
        id: string,
        state: ioBroker.SettableState | ioBroker.StateValue,
    ): ioBroker.SetStatePromise {
        if (!this.#states) {
            throw new Error(tools.ERRORS.ERROR_DB_CLOSED);
        }

        this.outputCount++;
        return this.#states.setState(id, state);
    }

    private async _extendObjects(
        tasks: (IoPackageInstanceObject & { state?: ioBroker.StateValue })[],
        callback: () => void,
    ): Promise<void> {
        if (!tasks?.length) {
            return tools.maybeCallback(callback);
        }
        const task = tasks.shift();
        const state = task!.state;
        if (state !== undefined) {
            delete task!.state;
        }

        try {
            tools.validateGeneralObjectProperties(task, true);
        } catch (e) {
            this._logger.error(`${this.namespaceLog} Object ${task!._id} is invalid: ${e.message}`);
            return tools.maybeCallbackWithError(callback, e);
        }

        if (!this.#objects) {
            this._logger.info(
                `${this.namespaceLog} extendObjects not processed because Objects database not connected.`,
            );
            return tools.maybeCallbackWithError(callback, tools.ERRORS.ERROR_DB_CLOSED);
        }

        // preserve attributes on instance creation
        const options = { preserve: { common: ['name'], native: true } };

        try {
            await this.extendForeignObjectAsync(task!._id, task!, options);
        } catch {
            // ignore
        }

        if (state !== undefined) {
            if (!this.#states) {
                this._logger.info(
                    `${this.namespaceLog} extendObjects not processed because States database not connected.`,
                );
                return tools.maybeCallbackWithError(callback, tools.ERRORS.ERROR_DB_CLOSED);
            }
            this.outputCount++;
            this.#states.setState(
                task!._id,
                {
                    val: state,
                    from: `system.adapter.${this.namespace}`,
                    ack: true,
                },
                () => setImmediate(() => this._extendObjects(tasks, callback)),
            );
        } else {
            setImmediate(() => this._extendObjects(tasks, callback));
        }
    }

    /**
     * Replaces forbidden chars in an id if present
     * Additionally logs a warning
     *
     * @param id the id which will be replaced
     */
    private fixForbiddenCharsInId(id: string): string {
        const mId = id.replace(FORBIDDEN_CHARS, '_');
        if (mId !== id) {
            this._logger.warn(`${this.namespaceLog} Used invalid characters: ${id} changed to ${mId}`);
        }

        return mId;
    }

    /**
     * This method reports deprecations via Sentry (controller own instance) and can only be used internally
     *
     * @param options information about version to remove feature and the log message
     */
    private async reportDeprecation(options: InternalReportDeprecationOption): Promise<void> {
        if (!this.#states) {
            throw new Error(tools.ERRORS.ERROR_DB_CLOSED);
        }

        const { version, deprecationMessage } = options;

        const additionalMsg = version
            ? `This will throw an error up from js-controller version ${version}! `
            : 'Please report to the developer.';

        this._logger.warn(`${this.namespaceLog} ${deprecationMessage} ${additionalMsg}`);

        if (this.reportedDeprecations.has(deprecationMessage)) {
            return;
        }

        this.reportedDeprecations.add(deprecationMessage);

        const obj = {
            command: 'sendToSentry',
            message: {
                extraInfo: {
                    deprecationMessage,
                    adapter: this.name,
                    version: this.version,
                },
                message: `Deprecation ${this.name}`,
                level: 'info',
            },
            from: `system.adapter.${this.namespace}`,
        };

        await this.#states.pushMessage(`system.host.${this.host}`, obj);
    }

    /**
     * Initialize the plugin handler for this adapter
     */
    private _initPluginHandler(): void {
        const pluginSettings: PluginHandlerSettings = {
            scope: 'adapter',
            namespace: `system.adapter.${this.namespace}`,
            logNamespace: this.namespaceLog,
            // @ts-expect-error
            log: this._logger,
            iobrokerConfig: this._config,
            parentPackage: this.pack!,
            controllerVersion,
        };

        this.pluginHandler = new PluginHandler(pluginSettings);
        try {
            this.pluginHandler.addPlugins(this.ioPack.common.plugins || {}, [this.adapterDir, thisDir]); // first resolve from adapter directory, else from js-controller
        } catch (e) {
            this._logger.error(`Could not add plugins: ${e.message}`);
        }
    }

    /**
     * Initializes the adapter
     */
    private async _init(): Promise<void> {
        /**
         * Initiates the databases
         */
        const _initDBs = (): void => {
            this._initObjects(() => {
                if (this.inited) {
                    this._logger.warn(`${this.namespaceLog} Reconnection to DB.`);
                    return;
                }

                this.inited = true;
                this._initStates(() => this._prepareInitAdapter());
            });
        };

        if (fs.existsSync(`${this.adapterDir}/package.json`)) {
            this.pack = fs.readJSONSync(`${this.adapterDir}/package.json`);
        } else {
            this._logger.info(`${this.namespaceLog} Non npm module. No package.json`);
        }

        // If required system configuration. Store it in systemConfig attribute
        if (this._options.systemConfig) {
            this.systemConfig = this._config;
            // Workaround for an admin 5 issue which could lead to deleting the dataDir folder
            // TODO: 08.2022 FR remove it as soon as all adapters are fixed which use systemConfig.dataDir
            if (!Object.prototype.hasOwnProperty.call(this.systemConfig, 'dataDir')) {
                this.systemConfig.dataDir = tools.getDefaultDataDir();
            }
        }

        if (this._config.states?.type) {
            try {
                this.States = (await import(`@iobroker/db-states-${this._config.states.type}`)).Client;
            } catch (e) {
                throw new Error(`Unknown states type: ${this._config.states.type}: ${e.message}`);
            }
        } else {
            this.States = await getStatesConstructor();
        }

        if (this._config.objects?.type) {
            try {
                this.Objects = (await import(`@iobroker/db-objects-${this._config.objects.type}`)).Client;
            } catch (e) {
                throw new Error(`Unknown objects type: ${this._config.objects.type}: ${e.message}`);
            }
        } else {
            this.Objects = await getObjectsConstructor();
        }

        const ifaces = os.networkInterfaces();
        const ipArr = [];
        for (const iface of Object.values(ifaces)) {
            if (iface) {
                iface.forEach(details => !details.internal && ipArr.push(details.address));
            }
        }

        this.namespaceLog = this.namespace + (this.startedInCompactMode ? ' (COMPACT)' : ` (${process.pid})`);

        // Can be later deleted if no more appears TODO: check
        this.inited = false;

        process.once('SIGINT', () => this._stop());
        process.once('SIGTERM', () => this._stop());
        // And the exit event shuts down the child.
        process.once('exit', () => this._stop());

        process.on('uncaughtException', err => this._exceptionHandler(err));
        process.on('unhandledRejection', err => this._exceptionHandler(err as any, true));

        this._initPluginHandler();
        // finally init
        _initDBs();
    }
}

/**
 * Polyfill to allow calling without `new`
 */
export const Adapter = new Proxy(AdapterClass, {
    apply(target, thisArg, argArray) {
        // @ts-expect-error fix later on if necessary
        return new target(...argArray);
    },
});
