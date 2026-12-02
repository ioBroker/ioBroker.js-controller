/**
 * The bookkeeping of the audit log: what the controller remembers of the adapters and instances of its host (the
 * snapshot), and which entries a change between two snapshots makes.
 *
 * Nothing here touches the databases, so that it can be unit tested without a running controller. Reading the
 * objects and writing the log is the job of the `AuditLogManager`.
 */

import { isDeepStrictEqual } from 'node:util';
import semver from 'semver';
import { isInstalledFromNpm } from '@iobroker/js-controller-common';

/**
 * The settings of `common` of an instance which a user changes, e.g. in the instance settings of admin. Everything
 * else in `common` comes from the io-package.json of the adapter and changes with every upgrade.
 */
export const TRACKED_COMMON_SETTINGS = [
    'loglevel',
    'schedule',
    'restartSchedule',
    'memoryLimitMB',
    'compactGroup',
    'runAsCompactMode',
    'tier',
    'nodeProcessParams',
    'titleLang',
    'logTransporter',
] as const;

/** Key of the object which stands in for a secret value in a snapshot, see {@link snapshotInstance} */
export const SECRET_MARKER = '$auditLogSecret';

/** What a secret looks like in a logged value, e.g. inside an object that was added as a whole */
export const SECRET_PLACEHOLDER = '***';

/** Values of one change which are larger than this (as JSON) are not logged, only that the setting changed */
export const MAX_CHANGE_SIZE = 16 * 1024;

/** The settings of a deleted instance are not logged if they are larger than this (as JSON) */
export const MAX_SETTINGS_SIZE = 256 * 1024;

/**
 * Turn a secret value into something that tells whether it changed, without containing it
 *
 * @param value the value as it is stored in the instance object
 * @param encrypted whether it is listed in `encryptedNative`, so stored encrypted
 */
export type SecretHasher = (value: unknown, encrypted: boolean) => string;

/** What the audit log remembers of an adapter installed on the host */
export interface AdapterSnapshot {
    /** The installed version */
    version: string;
    /** Where it was installed from, see `common.installedFrom` */
    installedFrom?: string;
}

/** What the audit log remembers of an instance of the host */
export interface InstanceSnapshot {
    /** The host the instance is assigned to */
    host: string;
    /** Whether the instance is enabled */
    enabled: boolean;
    /** The version of the adapter the instance has (`common.version`), the one its settings belong to */
    version?: string;
    /** The {@link TRACKED_COMMON_SETTINGS} the instance has, empty if the settings are not logged */
    common: Record<string, unknown>;
    /** The native settings, secrets replaced by a marker - null if the settings are not logged */
    native: Record<string, unknown> | null;
}

/** What the audit log of a host remembers between two changes, and across a stop of the controller */
export interface AuditSnapshot {
    /** Format of this file, to be able to change it later */
    format: 1;
    /** The version of the js-controller which wrote the snapshot */
    controllerVersion?: string;
    /** The adapters installed on the host, by name */
    adapters: Record<string, AdapterSnapshot>;
    /** The instances of the host, by namespace, e.g. "mqtt.0" */
    instances: Record<string, InstanceSnapshot>;
}

/** An entry of the audit log as far as it follows from the change itself, see {@link ioBroker.AuditLogEntry} */
export type AuditEventData = Omit<ioBroker.AuditLogEntry, 'ts' | 'host' | 'from' | 'user' | 'offline'>;

/** A snapshot of a host which has nothing installed */
export function emptySnapshot(): AuditSnapshot {
    return { format: 1, adapters: {}, instances: {} };
}

/**
 * Whether something read back from the database is a snapshot this version can work with
 *
 * @param value the parsed content of the snapshot file
 */
export function isAuditSnapshot(value: unknown): value is AuditSnapshot {
    if (!isPlainObject(value) || value.format !== 1) {
        return false;
    }
    return isPlainObject(value.adapters) && isPlainObject(value.instances);
}

/**
 * Whether a value is an object with keys, not an array and not the marker of a secret
 *
 * @param value the value to check
 */
function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value) && !isSecretMarker(value);
}

/**
 * Whether a value is the marker a snapshot has instead of a secret
 *
 * @param value the value to check
 */
function isSecretMarker(value: unknown): boolean {
    return (
        typeof value === 'object' &&
        value !== null &&
        !Array.isArray(value) &&
        Object.keys(value).length === 1 &&
        Object.hasOwn(value, SECRET_MARKER)
    );
}

/**
 * Remember an adapter installed on the host
 *
 * @param obj the adapter object of the host, `system.host.<name>.adapter.<adapter>`
 * @returns null if the object does not name an installed version
 */
export function snapshotAdapter(obj: ioBroker.AdapterObject): AdapterSnapshot | null {
    const version = obj.common?.installedVersion || obj.common?.version;
    if (typeof version !== 'string' || !version) {
        return null;
    }

    const snapshot: AdapterSnapshot = { version };
    if (typeof obj.common.installedFrom === 'string' && obj.common.installedFrom) {
        snapshot.installedFrom = obj.common.installedFrom;
    }
    return snapshot;
}

/**
 * The attributes of the native settings an instance keeps secret, and whether they are stored encrypted
 *
 * @param obj the instance object
 * @returns the attribute paths, e.g. "password" or "devices.token", mapped to whether they are encrypted
 */
function getSecretAttributes(obj: ioBroker.InstanceObject): Map<string, boolean> {
    const attributes = new Map<string, boolean>();
    const add = (list: unknown, encrypted: boolean): void => {
        if (!Array.isArray(list)) {
            return;
        }
        for (const attribute of list) {
            if (typeof attribute === 'string' && attribute) {
                // an attribute that is encrypted and protected is still encrypted
                attributes.set(attribute, encrypted || !!attributes.get(attribute));
            }
        }
    };

    add(obj.protectedNative, false);
    add(obj.encryptedNative, true);
    return attributes;
}

/**
 * Replace the value of an attribute by what `replace` makes of it, wherever the path leads. A path through an array
 * applies to every element, as `encryptedNative` does - `devices.token` is the token of every device.
 *
 * @param node the object, or array, the path starts in
 * @param parts the parts of the attribute path
 * @param index the part to resolve in `node`
 * @param replace makes the replacement of a found value
 */
function replaceAttribute(node: unknown, parts: string[], index: number, replace: (value: unknown) => unknown): void {
    if (Array.isArray(node)) {
        for (const element of node) {
            replaceAttribute(element, parts, index, replace);
        }
        return;
    }
    if (typeof node !== 'object' || node === null || !Object.hasOwn(node, parts[index])) {
        return;
    }

    const record = node as Record<string, unknown>;
    if (index === parts.length - 1) {
        if (record[parts[index]] !== undefined) {
            record[parts[index]] = replace(record[parts[index]]);
        }
        return;
    }
    replaceAttribute(record[parts[index]], parts, index + 1, replace);
}

/**
 * Remember an instance of the host.
 *
 * The secrets (`encryptedNative`, `protectedNative`) are not kept, not even encrypted: a marker with what
 * `hashSecret` makes of the value stands in for them, which is enough to tell that a secret changed.
 *
 * @param obj the instance object
 * @param withSettings whether the settings are logged; without, only what the events need is kept
 * @param hashSecret makes the marker of a secret value
 */
export function snapshotInstance(
    obj: ioBroker.InstanceObject,
    withSettings: boolean,
    hashSecret: SecretHasher,
): InstanceSnapshot {
    const snapshot: InstanceSnapshot = {
        host: obj.common.host,
        enabled: !!obj.common.enabled,
        common: {},
        native: null,
    };
    if (typeof obj.common.version === 'string') {
        snapshot.version = obj.common.version;
    }

    if (!withSettings) {
        return snapshot;
    }

    const common = obj.common as unknown as Record<string, unknown>;
    for (const key of TRACKED_COMMON_SETTINGS) {
        if (common[key] !== undefined) {
            snapshot.common[key] = structuredClone(common[key]);
        }
    }

    const native = isPlainObject(obj.native) ? structuredClone(obj.native) : {};
    for (const [attribute, encrypted] of getSecretAttributes(obj)) {
        replaceAttribute(native, attribute.split('.'), 0, value => ({
            [SECRET_MARKER]: hashSecret(value, encrypted),
        }));
    }
    snapshot.native = native;

    return snapshot;
}

/**
 * A copy of a value in which the markers of secrets are replaced by {@link SECRET_PLACEHOLDER}
 *
 * @param value a value of a snapshot
 */
function withoutSecrets(value: unknown): unknown {
    if (isSecretMarker(value)) {
        return SECRET_PLACEHOLDER;
    }
    if (Array.isArray(value)) {
        return value.map(withoutSecrets);
    }
    if (isPlainObject(value)) {
        const copy: Record<string, unknown> = {};
        for (const [key, entry] of Object.entries(value)) {
            copy[key] = withoutSecrets(entry);
        }
        return copy;
    }
    return value;
}

/**
 * The size of a value as JSON
 *
 * @param value the value
 */
function jsonSize(value: unknown): number {
    return value === undefined ? 0 : (JSON.stringify(value)?.length ?? 0);
}

/**
 * Describe one changed setting
 *
 * @param path where the setting is
 * @param before the value before, undefined if it was added
 * @param after the value after, undefined if it was removed
 */
function describeSettingChange(path: string[], before: unknown, after: unknown): ioBroker.AuditLogChange {
    if (isSecretMarker(before) || isSecretMarker(after)) {
        return { path, secret: true };
    }

    const oldValue = withoutSecrets(before);
    const newValue = withoutSecrets(after);
    if (jsonSize(oldValue) + jsonSize(newValue) > MAX_CHANGE_SIZE) {
        return { path, tooLarge: true };
    }

    const change: ioBroker.AuditLogChange = { path };
    if (before !== undefined) {
        change.old = oldValue;
    }
    if (after !== undefined) {
        change.new = newValue;
    }
    return change;
}

/**
 * Collect the changes between two values: objects are compared key by key, everything else - also an array - as a
 * whole, so that a change can be undone by setting `old` at its path again.
 *
 * @param path where the values are
 * @param before the value before
 * @param after the value after
 * @param changes collects the changes
 */
function collectChanges(path: string[], before: unknown, after: unknown, changes: ioBroker.AuditLogChange[]): void {
    if (isDeepStrictEqual(before, after)) {
        return;
    }

    if (isPlainObject(before) && isPlainObject(after)) {
        const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
        for (const key of keys) {
            collectChanges(
                [...path, key],
                Object.hasOwn(before, key) ? before[key] : undefined,
                Object.hasOwn(after, key) ? after[key] : undefined,
                changes,
            );
        }
        return;
    }

    changes.push(describeSettingChange(path, before, after));
}

/**
 * The changed settings of an instance
 *
 * @param before the instance as remembered
 * @param after the instance now
 * @returns the changes, empty if the settings did not change or are not logged in one of the two
 */
export function diffInstanceSettings(before: InstanceSnapshot, after: InstanceSnapshot): ioBroker.AuditLogChange[] {
    if (!before.native || !after.native) {
        // the settings were not logged in one of the two: everything would look added or removed
        return [];
    }

    const changes: ioBroker.AuditLogChange[] = [];
    collectChanges(['common'], before.common, after.common, changes);
    collectChanges(['native'], before.native, after.native, changes);
    return changes;
}

/**
 * Whether going from one version to another is a downgrade
 *
 * @param before the version before
 * @param after the version after
 */
function isDowngrade(before: string, after: string): boolean {
    const from = semver.valid(before);
    const to = semver.valid(after);
    // a version semver cannot read - e.g. a GitHub commit - cannot be compared, a change is then an upgrade
    return !!from && !!to && semver.lt(to, from);
}

/**
 * Whether an adapter now comes from another source than before, e.g. from GitHub instead of npm.
 *
 * Two npm sources of the same version are the same, even when one is spelled without the version, and a source
 * that is not known on one side is no change - as `iobroker upload` sees it for `common.previousInstalledFrom`.
 *
 * @param adapter the name of the adapter
 * @param before where it was installed from before
 * @param after where it is installed from now
 */
function isOtherSource(adapter: string, before: string | undefined, after: string | undefined): boolean {
    if (!before || !after || before === after) {
        return false;
    }
    const isPlainNpm = (installedFrom: string): boolean =>
        isInstalledFromNpm({ adapterName: adapter, installedFrom: installedFrom as ioBroker.InstalledFrom }) &&
        !installedFrom.includes('@npm:');

    return !(isPlainNpm(before) && isPlainNpm(after));
}

/**
 * What happened to an adapter of the host
 *
 * @param adapter the name of the adapter, e.g. "mqtt"
 * @param before the adapter as remembered, undefined if it was not installed
 * @param after the adapter now, undefined if it is not installed anymore
 * @returns the event, or null if nothing the audit log cares about changed
 */
export function describeAdapterChange(
    adapter: string,
    before: AdapterSnapshot | undefined,
    after: AdapterSnapshot | undefined,
): AuditEventData | null {
    if (!before && !after) {
        return null;
    }

    if (!before) {
        return withoutUndefined({
            event: 'adapterInstalled',
            adapter,
            version: after!.version,
            installedFrom: after!.installedFrom,
        });
    }

    if (!after) {
        return withoutUndefined({
            event: 'adapterDeleted',
            adapter,
            previousVersion: before.version,
            previousInstalledFrom: before.installedFrom,
        });
    }

    let event: ioBroker.AuditLogEvent;
    if (before.version !== after.version) {
        event = isDowngrade(before.version, after.version) ? 'adapterDowngraded' : 'adapterUpgraded';
    } else if (isOtherSource(adapter, before.installedFrom, after.installedFrom)) {
        event = 'adapterSourceChanged';
    } else {
        return null;
    }

    return withoutUndefined({
        event,
        adapter,
        version: after.version,
        previousVersion: before.version,
        installedFrom: after.installedFrom,
        previousInstalledFrom: before.installedFrom,
    });
}

/**
 * What happened to the js-controller of the host while it was not running
 *
 * @param before the version which wrote the last snapshot, undefined if unknown
 * @param after the version running now
 * @returns the event, or null if the version is the same or the one before is not known
 */
export function describeControllerChange(before: string | undefined, after: string): AuditEventData | null {
    if (!before || before === after) {
        return null;
    }

    return {
        event: isDowngrade(before, after) ? 'controllerDowngraded' : 'controllerUpgraded',
        adapter: 'js-controller',
        version: after,
        previousVersion: before,
    };
}

/** What is known about an instance change beyond the two snapshots */
export interface InstanceChangeContext {
    /** The namespace of the instance, e.g. "mqtt.0" */
    instance: string;
    /** Whether the change happened while the controller was not running, so the order of things is unknown */
    offline: boolean;
    /** The host the instance is assigned to now, if it is not assigned to this host but still exists */
    otherHost?: string;
    /**
     * Whether the instance was known on another host before it came here - then it moved here, which the host it
     * left logs
     */
    movedHere?: boolean;
}

/**
 * What happened to an instance of the host
 *
 * @param context what is known about the change beyond the two snapshots
 * @param before the instance as remembered, undefined if it was not an instance of this host
 * @param after the instance now, undefined if it is not an instance of this host anymore
 * @returns the events, in the order they are logged - empty if nothing the audit log cares about changed
 */
export function describeInstanceChange(
    context: InstanceChangeContext,
    before: InstanceSnapshot | undefined,
    after: InstanceSnapshot | undefined,
): AuditEventData[] {
    const { instance, offline, otherHost, movedHere } = context;
    const adapter = instance.substring(0, instance.lastIndexOf('.'));

    if (!before && !after) {
        return [];
    }

    if (!before) {
        if (movedHere) {
            return [];
        }
        // afterwards it cannot be told apart whether it was created or moved here
        return [
            withoutUndefined({
                event: offline ? 'instanceAdded' : 'instanceCreated',
                adapter,
                instance,
                version: after!.version,
            }),
        ];
    }

    if (!after) {
        if (otherHost) {
            return [
                withoutUndefined({
                    event: 'instanceMoved',
                    adapter,
                    instance,
                    version: before.version,
                    toHost: otherHost,
                }),
            ];
        }

        // the version the settings belong to
        const event = withoutUndefined({ event: 'instanceDeleted', adapter, instance, version: before.version });
        if (before.native) {
            const settings = {
                common: withoutSecrets(before.common) as Record<string, unknown>,
                native: withoutSecrets(before.native) as Record<string, unknown>,
            };
            if (jsonSize(settings) <= MAX_SETTINGS_SIZE) {
                event.settings = settings;
            }
        }
        return [event];
    }

    const version = after.version;
    const events: AuditEventData[] = [];
    if (before.enabled !== after.enabled) {
        events.push(
            withoutUndefined({
                event: after.enabled ? 'instanceEnabled' : 'instanceDisabled',
                adapter,
                instance,
                version,
            }),
        );
    }

    const changes = diffInstanceSettings(before, after);
    if (changes.length) {
        events.push(withoutUndefined({ event: 'instanceChanged', adapter, instance, version, changes }));
    }

    if (
        !events.length &&
        !offline &&
        before.enabled &&
        after.enabled &&
        before.version === after.version &&
        // without the settings, a changed setting cannot be told apart from a restart
        before.native !== null &&
        after.native !== null
    ) {
        // The object of an enabled instance was written again without a change of its settings: that is how admin,
        // the CLI or a script restart it, and the controller restarts an instance on every change of its object.
        // A new version is left out, the upgrade of the adapter is logged already.
        events.push(withoutUndefined({ event: 'instanceRestarted', adapter, instance, version }));
    }
    return events;
}

/**
 * A copy of an event without the fields that are undefined, so that they do not end up as `null` or missing keys
 *
 * @param event the event
 */
function withoutUndefined(event: AuditEventData): AuditEventData {
    return Object.fromEntries(Object.entries(event).filter(([, value]) => value !== undefined)) as AuditEventData;
}
