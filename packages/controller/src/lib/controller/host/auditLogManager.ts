import crypto from 'node:crypto';
import { tools } from '@iobroker/js-controller-common';
import { SYSTEM_ADAPTER_PREFIX } from '@iobroker/js-controller-common-db/constants';
import type { Client as ObjectsClient } from '@iobroker/db-objects-redis';
import {
    describeAdapterChange,
    describeControllerChange,
    describeInstanceChange,
    emptySnapshot,
    isAuditSnapshot,
    snapshotAdapter,
    snapshotInstance,
    type AdapterSnapshot,
    type AuditEventData,
    type AuditSnapshot,
    type InstanceSnapshot,
    type SecretHasher,
} from '@/lib/auditLog.js';
import type { ControllerLogger } from '@/lib/controller/types.js';

/** The meta object whose files are the audit log, one folder per host */
export const AUDIT_LOG_ID = 'system.auditLog';

/** Name of the file in the folder of a host that keeps what the audit log remembers, see {@link AuditSnapshot} */
export const SNAPSHOT_FILE = 'snapshot.json';

/** How long the entries of a day are kept if `auditLog.retentionDays` is not set */
export const DEFAULT_RETENTION_DAYS = 365;

/** The files of a day: `<YYYY-MM-DD>.jsonl`, UTC date */
const DAY_FILE_PATTERN = /^(\d{4}-\d{2}-\d{2})\.jsonl$/;

/** The id of an instance object, as the instance manager matches it */
const INSTANCE_ID_PATTERN = /^system\.adapter\.[a-zA-Z0-9-_]+\.[0-9]+$/;

/** Owner and the group of administrators may read and write the files, nobody else */
const FILE_MODE = 0x660;

/** How long changes are collected before they are written, so that a burst - e.g. an adapter with its instances deleted at once - is one write */
const DEFAULT_FLUSH_DELAY_MS = 1_000;

/** How many entries are kept for another try when the database refused to take them */
const MAX_UNWRITTEN_ENTRIES = 10_000;

/** Everything the audit log manager needs to do its work */
export interface AuditLogManagerOptions {
    /** The connected objects database client */
    objects: ObjectsClient;
    /** The content of `iobroker.json`, read for `auditLog` whenever it is needed, so a changed setting applies */
    config: ioBroker.IoBrokerJson;
    /** A compact group controller keeps no audit log, its main controller does */
    isCompactGroupController: boolean;
    /** The installed version of the js-controller, with its pre-release */
    getControllerVersion: () => Promise<string>;
    /** The logger of this controller */
    logger: ControllerLogger;
    /** Prefix of all log messages of this controller */
    hostLogPrefix: string;
    /** Name of this host */
    hostname: string;
    /** Clock of the entries, injectable for tests */
    now?: () => number;
    /** How long changes are collected before they are written, see {@link DEFAULT_FLUSH_DELAY_MS} */
    flushDelayMs?: number;
}

/**
 * Escape a string for use in a regular expression
 *
 * @param text the text to escape
 */
function escapeRegExp(text: string): string {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * The UTC date of a point in time, which names the file of its day
 *
 * @param ts the point in time (ms)
 */
function dayOf(ts: number): string {
    return new Date(ts).toISOString().substring(0, 10);
}

/**
 * Records the installations, updates and deletions of the adapters of this host and what happens to its instances
 * into the files of {@link AUDIT_LOG_ID}, see `doc/audit-log.md`.
 *
 * The changes are taken from the objects, not from the commands that cause them, so it does not matter whether
 * admin, the CLI, the auto-upgrade or another host made them. What happened while the controller was not running -
 * e.g. an `iobroker upgrade` while it was stopped, or the upgrade of the js-controller itself - is found by
 * comparing the objects with a snapshot on the next start, and logged as `offline`.
 *
 * Every entry point does nothing in a compact group controller: the log of a host belongs to its main controller.
 */
export class AuditLogManager {
    readonly #options: AuditLogManagerOptions;
    readonly #now: () => number;
    readonly #flushDelayMs: number;
    /** Matches the id of an adapter object of this host and captures the name of the adapter */
    readonly #hostAdapterPattern: RegExp;
    /** What the log remembers of the adapters and instances of this host */
    #snapshot: AuditSnapshot = emptySnapshot();
    /** Whether the snapshot changed since it was written */
    #snapshotChanged = false;
    /** The host of every instance of the installation, to tell an instance which moved here from a new one */
    readonly #instanceHosts = new Map<string, string>();
    /** The entries not written yet */
    readonly #entries: ioBroker.AuditLogEntry[] = [];
    /** The changes which arrived before the log was started */
    readonly #pending: [id: string, obj: ioBroker.AnyObject | null][] = [];
    /** All work runs one after the other, so that a file is never read and written by two at once */
    #queue: Promise<void> = Promise.resolve();
    #flushTimer: NodeJS.Timeout | null = null;
    /** The secret of the installation, which keys the markers of secret settings */
    #secret: string | null = null;
    /** The day the old files were last looked for, so that it happens once a day */
    #retentionCheckedOn: string | null = null;
    #started = false;
    /** Whether the start compared the objects with the snapshot: a change before is taken afterwards */
    #ready = false;
    #closed = false;

    /**
     * @param options Everything the audit log manager needs to do its work
     */
    constructor(options: AuditLogManagerOptions) {
        this.#options = options;
        this.#now = options.now ?? Date.now;
        this.#flushDelayMs = options.flushDelayMs ?? DEFAULT_FLUSH_DELAY_MS;
        this.#hostAdapterPattern = new RegExp(
            `^system\\.host\\.${escapeRegExp(options.hostname)}\\.adapter\\.([^.]+)$`,
        );
    }

    /** The settings of the audit log from `iobroker.json`, with their defaults */
    get #settings(): Required<NonNullable<ioBroker.IoBrokerJson['auditLog']>> {
        const settings = this.#options.config.auditLog;
        return {
            enabled: settings?.enabled !== false,
            settings: settings?.settings !== false,
            retentionDays:
                typeof settings?.retentionDays === 'number' ? settings.retentionDays : DEFAULT_RETENTION_DAYS,
        };
    }

    /** Whether this controller keeps an audit log */
    get isActive(): boolean {
        return !this.#options.isCompactGroupController && this.#settings.enabled;
    }

    /** Name of the file of the snapshot of this host */
    get #snapshotFile(): string {
        return `${this.#options.hostname}/${SNAPSHOT_FILE}`;
    }

    /**
     * Start the log: compare the objects with the snapshot of the last run and log what happened since, then follow
     * the changes. Called once, when both databases are connected.
     */
    async start(): Promise<void> {
        if (!this.isActive || this.#started || this.#closed) {
            return;
        }
        this.#started = true;

        await this.#run(async () => {
            await this.#ensureMetaObject();
            this.#secret = await this.#readSecret();
            await this.#reconcile(await this.#readSnapshot());
            await this.#writeOut();
        });
        this.#ready = true;

        // what arrived while starting, in the order it arrived. The comparison may have seen these objects already,
        // then a change looks like the object written again unchanged - which is no restart
        for (const [id, obj] of this.#pending.splice(0)) {
            this.#enqueueChange(id, obj, true);
        }
    }

    /**
     * Compare the objects with the snapshot again, e.g. after a reconnect: the changes made while the connection was
     * gone were not delivered
     */
    recheck(): void {
        if (!this.#started || this.#closed) {
            return;
        }
        void this.#run(async () => {
            await this.#reconcile(this.#snapshot);
            this.#scheduleFlush();
        });
    }

    /**
     * Take a change of an object. Only the adapter objects of this host (`system.host.<name>.adapter.<adapter>`)
     * and the instance objects are looked at.
     *
     * @param id the id of the changed object
     * @param obj the object, or null if it was deleted
     */
    handleObjectChange(id: string, obj: ioBroker.AnyObject | null | undefined): void {
        if (!this.isActive || this.#closed) {
            return;
        }
        if (!this.#hostAdapterPattern.test(id) && !INSTANCE_ID_PATTERN.test(id)) {
            return;
        }

        if (!this.#ready || this.#pending.length) {
            // the start has not compared the objects with the snapshot yet, the change would be compared with an
            // empty one
            this.#pending.push([id, obj ?? null]);
            return;
        }
        this.#enqueueChange(id, obj ?? null);
    }

    /**
     * Log something the objects do not show, e.g. what a move was forced past
     *
     * @param event what happened
     * @param obj the object after the change, it tells who made it
     */
    record(event: AuditEventData, obj: ioBroker.AnyObject): void {
        if (!this.isActive || this.#closed) {
            return;
        }
        void this.#run(() => {
            this.#add(event, obj, false);
            this.#scheduleFlush();
        });
    }

    /**
     * Write what is not written yet and stop following changes, e.g. when the controller stops
     */
    async close(): Promise<void> {
        if (this.#closed) {
            return;
        }
        this.#closed = true;
        if (this.#flushTimer) {
            clearTimeout(this.#flushTimer);
            this.#flushTimer = null;
        }
        if (this.#started) {
            await this.#run(() => this.#writeOut());
        }
    }

    /**
     * Write what is not written yet, without waiting for the delay - for tests and a controlled stop
     */
    async flush(): Promise<void> {
        if (this.#flushTimer) {
            clearTimeout(this.#flushTimer);
            this.#flushTimer = null;
        }
        await this.#run(() => this.#writeOut());
    }

    /**
     * Run a piece of work after everything queued before. A failure is logged, it must not stop the queue.
     *
     * @param task the work
     */
    #run(task: () => Promise<void> | void): Promise<void> {
        const next = this.#queue.then(task).catch(e => {
            this.#options.logger.warn(`${this.#options.hostLogPrefix} Audit log: ${e.message}`);
        });
        this.#queue = next;
        return next;
    }

    /**
     * Queue a change for processing
     *
     * @param id the id of the changed object
     * @param obj the object, or null if it was deleted
     * @param replayed whether it arrived while the log started, see {@link #processInstanceChange}
     */
    #enqueueChange(id: string, obj: ioBroker.AnyObject | null, replayed = false): void {
        void this.#run(() => {
            this.#processChange(id, obj, replayed);
            this.#scheduleFlush();
        });
    }

    /** Make sure the meta object which holds the files exists */
    async #ensureMetaObject(): Promise<void> {
        const { objects, hostname } = this.#options;
        if (await objects.objectExists(AUDIT_LOG_ID)) {
            return;
        }
        await objects.setObject(AUDIT_LOG_ID, {
            type: 'meta',
            common: { name: 'Audit log of adapters and instances', type: 'meta.folder' },
            native: {},
            // the folders of the hosts can only be listed with the rights of the files themselves
            acl: {
                owner: 'system.user.admin',
                ownerGroup: 'system.group.administrator',
                object: 0x664,
                file: FILE_MODE,
            } as ioBroker.ObjectACL,
            from: `system.host.${hostname}`,
            ts: this.#now(),
        });
    }

    /** The secret of the installation, null if there is none */
    async #readSecret(): Promise<string | null> {
        try {
            const config = await this.#options.objects.getObject('system.config');
            const secret = config?.native?.secret;
            return typeof secret === 'string' && secret ? secret : null;
        } catch {
            return null;
        }
    }

    /**
     * Make the marker of a secret value. A secret stored encrypted is decrypted first: it is encrypted with a new
     * IV on every save, so the stored value changes although the secret does not. The marker is keyed with the
     * secret of the installation, so that it cannot be used to guess a password without it.
     *
     * @param value the value as it is stored in the instance object
     * @param encrypted whether it is listed in `encryptedNative`
     */
    readonly #hashSecret: SecretHasher = (value, encrypted) => {
        const secret = this.#secret;
        let plain = value;
        if (encrypted && secret) {
            const decrypt = (entry: unknown): unknown => {
                if (typeof entry !== 'string') {
                    return entry;
                }
                try {
                    return tools.decrypt(secret, entry);
                } catch {
                    return entry;
                }
            };
            plain = Array.isArray(value) ? value.map(decrypt) : decrypt(value);
        }

        return crypto
            .createHmac('sha256', secret || this.#options.hostname)
            .update(JSON.stringify(plain) ?? 'undefined')
            .digest('hex')
            .substring(0, 32);
    };

    /** The snapshot of the last run, or null if there is none - then the log starts now and reports nothing older */
    async #readSnapshot(): Promise<AuditSnapshot | null> {
        const content = await this.#readFile(this.#snapshotFile);
        if (content === null) {
            return null;
        }
        try {
            const parsed: unknown = JSON.parse(content);
            if (isAuditSnapshot(parsed)) {
                return parsed;
            }
        } catch {
            // falls through
        }
        this.#options.logger.warn(
            `${this.#options.hostLogPrefix} Audit log: the snapshot of the last run cannot be read, changes made while the controller was not running are not logged this time`,
        );
        return null;
    }

    /**
     * Read a file of the audit log
     *
     * @param name the name of the file
     * @returns its content, or null if it does not exist
     */
    async #readFile(name: string): Promise<string | null> {
        try {
            const { file } = await this.#options.objects.readFile(AUDIT_LOG_ID, name);
            return file === null || file === undefined ? '' : file.toString();
        } catch (e) {
            if (e.message === tools.ERRORS.ERROR_NOT_FOUND) {
                return null;
            }
            throw e;
        }
    }

    /**
     * Compare the objects with a snapshot and log the differences as `offline`: they happened while the controller
     * was not running, or was not connected
     *
     * @param previous the snapshot to compare with, null if there is none - then nothing is logged
     */
    async #reconcile(previous: AuditSnapshot | null): Promise<void> {
        const { objects, hostname, getControllerVersion } = this.#options;
        const withSettings = this.#settings.settings;

        const current = emptySnapshot();
        current.controllerVersion = await getControllerVersion();

        const adapterObjects = new Map<string, ioBroker.AdapterObject>();
        const adapterView = await objects.getObjectViewAsync('system', 'adapter', {
            startkey: `system.host.${hostname}.adapter.`,
            endkey: `system.host.${hostname}.adapter.香`,
        });
        for (const row of adapterView.rows) {
            const name = row.value?._id && this.#hostAdapterPattern.exec(row.value._id)?.[1];
            const snapshot = name ? snapshotAdapter(row.value) : null;
            if (name && snapshot) {
                current.adapters[name] = snapshot;
                adapterObjects.set(name, row.value);
            }
        }

        const instanceObjects = new Map<string, ioBroker.InstanceObject>();
        const instanceView = await objects.getObjectViewAsync('system', 'instance', {
            startkey: SYSTEM_ADAPTER_PREFIX,
            endkey: `${SYSTEM_ADAPTER_PREFIX}香`,
        });
        this.#instanceHosts.clear();
        for (const row of instanceView.rows) {
            const obj = row.value;
            if (!obj?._id || !INSTANCE_ID_PATTERN.test(obj._id)) {
                continue;
            }
            const namespace = obj._id.substring(SYSTEM_ADAPTER_PREFIX.length);
            if (typeof obj.common?.host === 'string') {
                this.#instanceHosts.set(namespace, obj.common.host);
            }
            if (tools.isInstanceAssignedToHost(obj, hostname)) {
                current.instances[namespace] = snapshotInstance(obj, withSettings, this.#hashSecret);
                instanceObjects.set(namespace, obj);
            }
        }

        if (previous) {
            const controllerEvent = describeControllerChange(previous.controllerVersion, current.controllerVersion);
            if (controllerEvent) {
                this.#add(controllerEvent, null, true);
            }

            for (const name of new Set([...Object.keys(previous.adapters), ...Object.keys(current.adapters)])) {
                const event = describeAdapterChange(name, previous.adapters[name], current.adapters[name]);
                if (event) {
                    this.#add(event, adapterObjects.get(name) ?? null, true);
                }
            }

            for (const namespace of new Set([...Object.keys(previous.instances), ...Object.keys(current.instances)])) {
                const otherHost = this.#instanceHosts.get(namespace);
                const events = describeInstanceChange(
                    {
                        instance: namespace,
                        offline: true,
                        otherHost: otherHost && otherHost !== hostname ? otherHost : undefined,
                    },
                    previous.instances[namespace],
                    current.instances[namespace],
                );
                for (const event of events) {
                    this.#add(event, instanceObjects.get(namespace) ?? null, true);
                }
            }
        }

        this.#snapshot = current;
        this.#snapshotChanged = true;
    }

    /**
     * Log what a change of an object means and remember the object in the snapshot
     *
     * @param id the id of the changed object
     * @param obj the object, or null if it was deleted
     * @param replayed whether it arrived while the log started, see {@link #processInstanceChange}
     */
    #processChange(id: string, obj: ioBroker.AnyObject | null, replayed: boolean): void {
        const adapterName = this.#hostAdapterPattern.exec(id)?.[1];
        if (adapterName) {
            this.#processAdapterChange(adapterName, obj as ioBroker.AdapterObject | null);
        } else {
            this.#processInstanceChange(
                id.substring(SYSTEM_ADAPTER_PREFIX.length),
                obj as ioBroker.InstanceObject | null,
                replayed,
            );
        }
    }

    /**
     * Process a change of the adapter object of this host
     *
     * @param name the name of the adapter
     * @param obj the adapter object, or null if it was deleted
     */
    #processAdapterChange(name: string, obj: ioBroker.AdapterObject | null): void {
        const before: AdapterSnapshot | undefined = this.#snapshot.adapters[name];
        const after = (obj && snapshotAdapter(obj)) || undefined;

        const event = describeAdapterChange(name, before, after);
        if (event) {
            this.#add(event, obj, false);
        }

        if (after) {
            this.#snapshot.adapters[name] = after;
        } else {
            delete this.#snapshot.adapters[name];
        }
        this.#snapshotChanged ||= !!event || !!before !== !!after;
    }

    /**
     * Process a change of an instance object - of any host, because an instance can move here or away
     *
     * @param namespace the namespace of the instance, e.g. "mqtt.0"
     * @param obj the instance object, or null if it was deleted
     * @param replayed whether it arrived while the log started: the comparison on the start may have taken it already,
     *   so an unchanged object is no restart
     */
    #processInstanceChange(namespace: string, obj: ioBroker.InstanceObject | null, replayed: boolean): void {
        const { hostname } = this.#options;
        const previousHost = this.#instanceHosts.get(namespace);
        const currentHost = typeof obj?.common?.host === 'string' ? obj.common.host : undefined;
        if (currentHost) {
            this.#instanceHosts.set(namespace, currentHost);
        } else {
            this.#instanceHosts.delete(namespace);
        }

        const before: InstanceSnapshot | undefined = this.#snapshot.instances[namespace];
        const isHere = !!obj && tools.isInstanceAssignedToHost(obj, hostname);
        if (!before && !isHere) {
            // an instance of another host
            return;
        }

        const after = isHere ? snapshotInstance(obj, this.#settings.settings, this.#hashSecret) : undefined;
        const events = describeInstanceChange(
            {
                instance: namespace,
                offline: false,
                otherHost: obj && !isHere ? currentHost : undefined,
                movedHere: !!previousHost && previousHost !== hostname,
            },
            before,
            after,
        );
        for (const event of events) {
            if (replayed && event.event === 'instanceRestarted') {
                continue;
            }
            this.#add(event, obj, false);
        }

        if (after) {
            this.#snapshot.instances[namespace] = after;
        } else {
            delete this.#snapshot.instances[namespace];
        }
        this.#snapshotChanged = true;
    }

    /**
     * Add an entry
     *
     * @param event what happened
     * @param obj the object after the change, it tells who made it - null if it was deleted
     * @param offline whether it happened while the controller was not running or not connected
     */
    #add(event: AuditEventData, obj: ioBroker.AnyObject | null, offline: boolean): void {
        const now = this.#now();
        // a change noticed afterwards happened when the object was written, as far as that is known
        const ts = offline && typeof obj?.ts === 'number' && obj.ts > 0 && obj.ts <= now ? obj.ts : now;

        // the fields every entry has first, so that the lines are easy to read
        const { event: name, ...details } = event;
        const entry: ioBroker.AuditLogEntry = { ts, event: name, host: this.#options.hostname, ...details };
        if (obj && typeof obj.from === 'string' && obj.from) {
            entry.from = obj.from;
        }
        // a controller writes no user: one in an object it changed is left from an earlier change
        const byController = !!entry.from?.startsWith('system.host.') && !entry.from.endsWith('.cli');
        if (obj && typeof obj.user === 'string' && obj.user && !byController) {
            entry.user = obj.user;
        }
        if (offline) {
            entry.offline = true;
        }
        this.#entries.push(entry);
    }

    /** Write the entries and the snapshot after a short delay */
    #scheduleFlush(): void {
        if (this.#flushTimer || this.#closed) {
            return;
        }
        this.#flushTimer = setTimeout(() => {
            this.#flushTimer = null;
            void this.#run(() => this.#writeOut());
        }, this.#flushDelayMs);
    }

    /** Write the entries not written yet into the files of their days, and the snapshot if it changed */
    async #writeOut(): Promise<void> {
        const { objects, hostname, logger, hostLogPrefix } = this.#options;

        const entries = this.#entries.splice(0);
        const byDay = new Map<string, ioBroker.AuditLogEntry[]>();
        for (const entry of entries) {
            const day = dayOf(entry.ts);
            byDay.set(day, [...(byDay.get(day) ?? []), entry]);
        }

        for (const [day, dayEntries] of byDay) {
            const name = `${hostname}/${day}.jsonl`;
            try {
                const existing = (await this.#readFile(name)) ?? '';
                const lines = dayEntries.map(entry => `${JSON.stringify(entry)}\n`).join('');
                const separator = existing && !existing.endsWith('\n') ? '\n' : '';
                await objects.writeFileAsync(AUDIT_LOG_ID, name, `${existing}${separator}${lines}`, {
                    mode: FILE_MODE,
                });
            } catch (e) {
                logger.warn(`${hostLogPrefix} Audit log: cannot write ${dayEntries.length} entries: ${e.message}`);
                // try again with the next write, but do not collect forever while the database refuses
                if (this.#entries.length + dayEntries.length <= MAX_UNWRITTEN_ENTRIES) {
                    this.#entries.unshift(...dayEntries);
                }
            }
        }

        if (this.#snapshotChanged) {
            this.#snapshotChanged = false;
            try {
                await objects.writeFileAsync(AUDIT_LOG_ID, this.#snapshotFile, JSON.stringify(this.#snapshot), {
                    mode: FILE_MODE,
                });
            } catch (e) {
                this.#snapshotChanged = true;
                logger.warn(`${hostLogPrefix} Audit log: cannot write the snapshot: ${e.message}`);
            }
        }

        await this.#deleteOldDays();
    }

    /** Delete the files of the days older than `auditLog.retentionDays`, once a day - 0 keeps everything */
    async #deleteOldDays(): Promise<void> {
        const { retentionDays } = this.#settings;
        const now = this.#now();
        const today = dayOf(now);
        if (!(retentionDays > 0) || this.#retentionCheckedOn === today) {
            return;
        }
        this.#retentionCheckedOn = today;

        const { objects, hostname, logger, hostLogPrefix } = this.#options;
        const oldest = dayOf(now - retentionDays * 24 * 60 * 60 * 1_000);
        let files: ioBroker.ReadDirResult[];
        try {
            files = await objects.readDirAsync(AUDIT_LOG_ID, hostname);
        } catch {
            return;
        }

        for (const { file } of files) {
            const day = DAY_FILE_PATTERN.exec(file)?.[1];
            if (day && day < oldest) {
                try {
                    await objects.unlinkAsync(AUDIT_LOG_ID, `${hostname}/${file}`);
                } catch (e) {
                    logger.warn(`${hostLogPrefix} Audit log: cannot delete ${file}: ${e.message}`);
                }
            }
        }
    }
}
