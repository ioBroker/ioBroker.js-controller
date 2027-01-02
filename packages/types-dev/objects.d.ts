import type * as os from 'node:os';
import type { Branded } from './utils';

declare global {
    namespace ioBroker {
        /** Defines access rights for a single file */
        interface FileACL {
            /** Full name of the user who owns this file, e.g. "system.user.admin" */
            owner: ioBroker.ObjectIDs.User;
            /** Full name of the group who owns this file, e.g. "system.group.administrator" */
            ownerGroup: ioBroker.ObjectIDs.Group;
            /** Linux-type permissions defining access to this file */
            permissions: number;
        }

        /** Defines access rights for a single file, applied to a user or group */
        interface EvaluatedFileACL extends FileACL {
            /** Whether the user may read the file */
            read: boolean;
            /** Whether the user may write the file */
            write: boolean;
        }

        /** Defines access rights for a single object */
        interface ObjectACL {
            /** Full name of the user who owns this object, e.g. "system.user.admin" */
            owner: ioBroker.ObjectIDs.User;
            /** Full name of the group who owns this object, e.g. "system.group.administrator" */
            ownerGroup: ioBroker.ObjectIDs.Group;
            /** Linux-type permissions defining access to this object */
            object: number;
        }

        /** Defines access rights for a single state object */
        interface StateACL extends ObjectACL {
            /** Linux-type permissions defining access to this state */
            state: number;
        }

        /** Defines the existing object types in ioBroker */
        type ObjectType =
            | 'state'
            | 'channel'
            | 'device'
            | 'folder'
            | 'enum'
            | 'adapter'
            | 'config'
            | 'group'
            | 'host'
            | 'instance'
            | 'meta'
            | 'script'
            | 'user'
            | 'chart'
            | 'schedule'
            | 'design';

        // Define the naming schemes for objects, so we can provide more specific types for get/setObject
        namespace ObjectIDs {
            // Guaranteed meta objects
            type Meta =
                | `${string}.${number}`
                | `${string}.${'meta' | 'admin'}`
                | `${string}.meta.${string}`
                | `${string}.${number}.meta.${string}`;

            // Unsure, can be folder, device, channel or state
            // --> We need this match to avoid matching the more specific types below
            type Misc = `system.host.${string}.${string}` | `0_userdata.0.${string}`;

            // Guaranteed channel objects
            type Channel = `script.js.${'common' | 'global'}` | `${string}.${number}.info`;
            // Either script or channel object, of any script engine (script.js.*, script.py.*, ...)
            type ScriptOrChannel = `script.${string}.${string}`;
            // Guaranteed state objects
            type State = `system.adapter.${string}.${number}.${string}`;
            // Guaranteed enum objects
            type Enum = `enum.${string}`;
            // Guaranteed instance objects
            type Instance = `system.adapter.${string}.${number}`;
            // Guaranteed adapter objects
            type Adapter = `system.adapter.${string}` | `system.host.${string}.adapter.${string}`;
            // Guaranteed group objects
            type Group = `system.group.${string}`;
            // Guaranteed user objects
            type User = `system.user.${string}`;
            // Guaranteed host objects
            type Host = `system.host.${string}`;
            // Guaranteed repository object
            type Repository = 'system.repositories';
            // Guaranteed repository object
            type DockerConfigs = 'system.dockers';
            // Guaranteed config objects
            type Config = 'system.certificates';
            // Guaranteed system config objects
            type SystemConfig = 'system.config';
            // Guaranteed design objects
            type Design = `_design/${string}`;

            // Unsure, can be folder, device, channel or state (or whatever an adapter does)
            type AdapterScoped = `${string}.${number}.${string}`;

            /** All possible typed object IDs */
            type Any =
                | Meta
                | Misc
                | Channel
                | ScriptOrChannel
                | State
                | Enum
                | Instance
                | Adapter
                | Group
                | User
                | Host
                | Config
                | AdapterScoped;
        }

        type ObjectIdToObjectType<T extends string, Read extends 'read' | 'write' = 'read'> =
            // State must come before Adapter or system.adapter.admin.0.foobar will resolve to AdapterObject
            T extends ObjectIDs.State
                ? StateObject
                : // Instance and Adapter must come before meta or `system.adapter.admin` will resolve to MetaObject
                  T extends ObjectIDs.Instance
                  ? InstanceObject
                  : T extends ObjectIDs.Adapter
                    ? AdapterObject
                    : T extends ObjectIDs.Channel
                      ? ChannelObject
                      : T extends ObjectIDs.Meta
                        ? MetaObject
                        : T extends ObjectIDs.Misc
                          ? AdapterScopedObject
                          : T extends ObjectIDs.ScriptOrChannel
                            ? ScriptObject | ChannelObject
                            : T extends ObjectIDs.Enum
                              ? EnumObject
                              : T extends ObjectIDs.Group
                                ? GroupObject
                                : T extends ObjectIDs.User
                                  ? UserObject
                                  : T extends ObjectIDs.Host
                                    ? HostObject
                                    : T extends ObjectIDs.Design
                                      ? DesignObject
                                      : T extends ObjectIDs.Repository
                                        ? RepositoryObject
                                        : T extends ObjectIDs.SystemConfig
                                          ? SystemConfigObject
                                          : T extends ObjectIDs.DockerConfigs
                                            ? DockerApiObject
                                            : T extends ObjectIDs.Config
                                              ? OtherObject & { type: 'config' }
                                              : T extends ObjectIDs.AdapterScoped
                                                ? AdapterScopedObject
                                                : Read extends 'read'
                                                  ? ioBroker.Object
                                                  : AnyObject;

        type Languages = 'en' | 'de' | 'ru' | 'pt' | 'nl' | 'fr' | 'it' | 'es' | 'pl' | 'uk' | 'zh-cn';
        type Translated = { en: string } & { [lang in Languages]?: string };

        /** For objects, we require the English language to be present */
        type StringOrTranslated = string | Translated;

        type CommonType = 'number' | 'string' | 'boolean' | 'array' | 'object' | 'mixed';

        interface ObjectCommon {
            /** The name of this object as a simple string or an object with translations */
            name: StringOrTranslated;

            /** Description of this object */
            desc?: StringOrTranslated;

            /** When set to true, this object may not be deleted */
            dontDelete?: true;

            /** When set to true, this object is only visible when the expert mode is turned on in admin */
            expert?: true;
            /** Color attribute used in UI */
            color?: string;

            // Icon and role aren't defined in SCHEMA.md,
            // but they are being used by some adapters
            /** Icon for this object */
            icon?: string;
            /** role of the object */
            role?: string;
        }

        type SmartNameObject = { [lang in ioBroker.Languages]?: string } & {
            /** Description of which kind of device it is */
            smartType?: string | null;
            /** Which value to set when the ON command is issued */
            byON?: string | null;
        };

        type SmartName = null | false | string | SmartNameObject;

        interface StateCommon extends ObjectCommon {
            /** Type of this state. See https://github.com/ioBroker/ioBroker/blob/master/doc/SCHEMA.md#state-commonrole for a detailed description */
            type: CommonType;
            /** minimum value */
            min?: number;
            /** maximum value */
            max?: number;
            /** allowed interval for numeric values */
            step?: number;
            /** unit of the value */
            unit?: string;

            /** if this state is readable */
            read: boolean;
            /** if this state is writable */
            write: boolean;
            /** role of the state (used in user interfaces to indicate which widget to choose) */
            role: string;

            /** the default value */
            def?: any;
            /** the default status of the ack flag */
            defAck?: boolean;

            /** Configures this state as an alias for another state */
            alias?: {
                /** The target state id */
                id:
                    | string
                    | {
                          read: string;
                          write: string;
                      };
                /** An optional conversion function when reading, e.g. `"(val − 32) * 5/9"` */
                read?: string;
                /** An optional conversion function when reading, e.g. `"(val * 9/5) + 32"` */
                write?: string;
            };

            /**
             * Dictionary of possible values for this state in the form
             * ```jsonc
             * {
             *     "internal value 1": "displayed value 1",
             *     "internal value 2": "displayed value 2",
             *     // ...
             * }
             * ```
             *
             * or as an array:
             * ```jsonc
             * [ "value 1", "value 2", // ... ]
             * ```
             *
             * In old ioBroker versions, this could also be a string of the form
             * `"val1:text1;val2:text2"` (now deprecated)
             */
            states?: Record<string, string> | string[] | string;

            /** ID of a helper state indicating if the handler of this state is working */
            workingID?: string;

            /** attached history information */
            history?: any;

            /** Custom settings for this state */
            custom?: Record<string, any>;

            /** Custom-defined properties for backward compatibility of material adapter */
            material?: any;

            /** Custom-defined properties for backward compatibility of habpanel adapter */
            habpanel?: any;

            /** Custom-defined properties for backward compatibility of habpanel adapter */
            mobile?: any;

            /**
             * Settings for IOT adapters and how the state should be named in e.g., Alexa.
             * The string "ignore" (deprecated please use boolean `false` instead) or boolean value `false` is a special case, causing the state to be ignored.
             * A value of `null` means that the device should be removed by the IOT adapters
             */
            smartName?: SmartName;
        }

        interface ChannelCommon extends ObjectCommon {
            // Make it possible to narrow the object type using the custom property
            custom?: undefined;
        }

        interface DeviceCommon extends ObjectCommon {
            statusStates?: {
                /** State, which is truthy if a device is online */
                onlineId?: string;
                /** State, which is truthy if a device is offline */
                offlineId?: string;
                /** State, which is truthy if a device is in error state */
                errorId?: string;
            };
            // Make it possible to narrow the object type using the custom property
            custom?: undefined;
        }

        interface ScheduleCommon extends ObjectCommon {
            enabled?: boolean;
            // Make it possible to narrow the object type using the custom property
            custom?: undefined;
        }

        interface RepositoryCommon extends ObjectCommon {
            custom?: undefined;
        }

        interface ChartCommon extends ObjectCommon {
            enabled?: boolean;
            // Make it possible to narrow the object type using the custom property
            custom?: undefined;
        }

        interface EnumCommon extends ObjectCommon {
            /** The IDs of the enum members */
            members?: string[];

            // Make it possible to narrow the object type using the custom property
            custom?: undefined;

            /**
             * Settings for IOT adapters and how the state should be named in e.g., Alexa.
             * The string "ignore" (deprecated please use boolean `false` instead) or boolean value `false` is a special case, causing the state to be ignored.
             * A value of `null` means that the device should be removed by the IOT adapters
             */
            smartName?: SmartName;
        }

        interface MetaCommon extends ObjectCommon {
            // Can be of type `user` for folders, where a user can store files or `folder` for adapter internal structures
            type: 'meta.user' | 'meta.folder';

            // Make it possible to narrow the object type using the custom property
            custom?: undefined;
        }

        type InstanceMode = 'none' | 'daemon' | 'schedule' | 'once' | 'extension';

        /**
         * What an instance does on the slave of a redundant pair:
         * - `cold`: it is not started before the slave becomes the master. Works with every adapter
         * - `warm`: it runs and has loaded its data, but has no connections to devices
         * - `hot`: it runs and has its connections, but does not send anything
         * - `none`: it only runs on one of the two hosts, e.g. as only this one has the device
         */
        type RedundancyMode = 'cold' | 'warm' | 'hot' | 'none';

        /** What an adapter needs to work in a redundant pair of hosts, see `doc/redundancy.md` */
        interface AdapterRedundancy {
            /**
             * What the adapter is prepared for. `cold` and `none` always work. An adapter with `warm` waits for
             * `adapter.redundancy.whenActive()` before it opens a port or a connection, one with `hot` checks
             * `adapter.redundancy.active` before it sends anything. Absent: `['cold', 'none']`
             */
            supportedModes?: RedundancyMode[];
            /** Mode of new instances. Absent: `cold` */
            mode?: RedundancyMode;
            /**
             * Attributes of `native` that can be different on both hosts, e.g. the path of a serial port. A dot leads
             * into an object: `params.comName`
             */
            hostSpecific?: string[];
            /**
             * Files and directories below `iobroker-data` that both hosts need. The directory of the instance and
             * `dataFolder` are copied anyway. Supports the placeholder `%INSTANCE%`
             */
            files?: string[];
            /**
             * Files and directories below `iobroker-data` every host writes by itself, as the instance keeps them the same
             * with `adapter.redundancy.syncRecords()`. They are not copied as long as the instance runs on both hosts, so
             * with the mode `warm` or `hot`. Each one has to be a whole entry that would be copied otherwise, e.g.
             * `recorder.%INSTANCE%`. Supports the placeholder `%INSTANCE%`
             */
            ownFiles?: string[];
        }

        /** How an instance works in a redundant pair of hosts. An update of the adapter keeps what the user has set */
        interface InstanceRedundancy extends AdapterRedundancy {
            /** Address of the only host the instance runs on, for the mode `none` */
            host?: string;
            /**
             * Values for `native` that are only used on one host, per address of the host, e.g.
             * `{ "192.168.1.11": { "serialPort": "/dev/serial/by-id/..." } }`
             */
            hosts?: Record<string, Record<string, unknown>>;
        }

        interface AdminUi {
            /** UI type of config page inside admin UI */
            config: 'html' | 'json' | 'materialize' | 'none';
            /** UI type of custom tab inside admin UI */
            custom?: 'json';
            /** UI type of tab inside admin UI */
            tab?: 'html' | 'json' | 'materialize';
        }

        /** Installed from an attribute of an instance/adapter object */
        type InstalledFrom = Branded<string, 'InstalledFrom'>;

        interface InstanceCommon extends AdapterCommon {
            version: string;
            /** The name of the host where this instance is running */
            host: string;
            enabled: boolean;
            /** How and when this instance should be started */
            mode: InstanceMode;
            /**
             * The starting priority of this adapter:
             * - **1:** Logic adapters
             * - **2:** Data providers
             * - **3:** All other adapters
             */
            tier?: 1 | 2 | 3;
            /** Variables of this adapter must be subscribed with sendTo to enable updates */
            subscribable?: boolean;
            /** If compact mode is supported */
            compact?: boolean;
            /** If compact mode is active */
            runAsCompactMode?: boolean;
            /** Active compact group, instances in this group will be started in one process */
            compactGroup?: number;
            /** String (or array) with names of attributes in common of instance, which will not be deleted. */
            preserveSettings?: string | string[];
            /** Source, where this adapter has been installed from, to enable reinstalling on e.g., backup restore */
            installedFrom?: InstalledFrom;
            /** Arguments passed to the adapter process, this disables compact mode */
            nodeProcessParams?: string[];
            /** How this instance works in a redundant pair of hosts */
            redundancy?: InstanceRedundancy;
            /** If adapter can consume log messages, like admin, javascript or logparser */
            logTransporter?: boolean;
            /** Optional memory limit for this instance */
            memoryLimitMB?: number;
            // Make it possible to narrow the object type using the custom property
            custom?: undefined;
        }

        interface HostCommon extends ObjectCommon {
            /** The display name of this host */
            name: string;
            /** Changeable name of the host */
            title: string;
            /** base64 encoded icon */
            icon?: string;
            installedVersion: string; // e.g. 1.2.3 (following semver)
            /** The command line of the executable */
            cmd: string;
            hostname: string;
            /** An array of IP addresses this host exposes */
            address: string[]; // IPv4 or IPv6

            type: 'js-controller';
            platform: 'Javascript/Node.js';

            // Make it possible to narrow the object type using the custom property
            custom?: undefined;

            /** If set to true, the reporting by sentry on this host is disabled for all instances */
            disableDataReporting?: boolean;
        }

        interface HostNative {
            process: {
                title: string;
                versions: NodeJS.ProcessVersions;
                env: NodeJS.ProcessEnv;
            };
            os: {
                hostname: string;
                type: ReturnType<(typeof os)['type']>;
                platform: ReturnType<(typeof os)['platform']>;
                arch: ReturnType<(typeof os)['arch']>;
                release: ReturnType<(typeof os)['release']>;
                endianness: ReturnType<(typeof os)['endianness']>;
                tmpdir: ReturnType<(typeof os)['tmpdir']>;
            };
            hardware: {
                /** Return value of `os.cpu` but property `times` could be removed from every entry */
                cpus: (Omit<ReturnType<(typeof os)['cpus']>[number], 'times'> &
                    Partial<Pick<ReturnType<(typeof os)['cpus']>[number], 'times'>>)[];
                totalmem: ReturnType<(typeof os)['totalmem']>;
                networkInterfaces: ReturnType<(typeof os)['networkInterfaces']>;
            };
        }

        interface UserCommon extends ObjectCommon {
            /** The username */
            name: StringOrTranslated;
            /** The hashed password */
            password: string;
            /** Whether this user is enabled */
            enabled: boolean;
            /** External authentications besides password, e.g. OIDC */
            externalAuthentication?: Record<string, unknown>;

            // Make it possible to narrow the object type using the custom property
            custom?: undefined;
        }

        interface GroupCommon extends ObjectCommon {
            /** The name of this group */
            name: StringOrTranslated;
            /** The users of this group */
            members: ObjectIDs.User[]; // system.user.name, ...
            /** The default permissions of this group */
            acl: Omit<PermissionSet, 'user' | 'groups'>;
            /** A group can be disabled, if missing, a group is active */
            enabled?: boolean;
            // Make it possible to narrow the object type using the custom property
            custom?: undefined;
        }

        interface ScriptCommon extends ObjectCommon {
            name: string;
            /**
             * Defines the type of the script, e.g., TypeScript/ts, Javascript/js or Blockly.
             * Engines of other languages use `<Language>/<extension>`, e.g. Python/py
             */
            engineType:
                | 'TypeScript/ts'
                | 'Blockly'
                | 'Rules'
                | 'FBD'
                | 'Javascript/js'
                | 'Python/py'
                // `& {}` keeps the values above in the editor's suggestions
                | (`${string}/${string}` & {});
            /** The instance id of the instance that executes this script */
            engine: string;
            /** The source code of this script */
            source: string;
            debug: boolean;
            verbose: boolean;
            /** Whether this script should be executed */
            enabled: boolean;
            /** Is used to determine whether a script has changed and needs to be recompiled */
            sourceHash?: string;
            /** If the script uses a compiled language like TypeScript, this contains the compilation output */
            compiled?: string;
            /** If the script uses a compiled language like TypeScript, this contains the generated declarations (global scripts only) */
            declarations?: string;

            // Make it possible to narrow the object type using the custom property
            custom?: undefined;
        }

        type WelcomeScreenEntry =
            | string
            | {
                  link: string;
                  name: string;
                  img: string;
                  color: string;
                  order?: number;
              };

        /**
         * Object that defines if the adapter supports receiving messages via sendTo.
         * Additionally, it defines if specific messages are supported.
         * If one property is enabled, the object `system.adapter.<adapterName>.<adapterInstance>.messagebox will be created to send messages to the adapter (used for email, pushover, etc...)
         */
        interface SupportedMessages {
            /** If custom messages are supported (same as legacy messagebox) */
            custom?: boolean;
            /** If notification handling is supported, for information, see https://github.com/foxriver76/ioBroker.notification-manager#requirements-for-messaging-adapters */
            notifications?: boolean;
            /** If the adapter supports signal stopInstance. Use number if you need more than 1000 ms for the stop routine. The signal will be sent before stop to the adapter. (used if problems occurred with SIGTERM). */
            stopInstance?: boolean | number;
            /** If the adapter supports the device manager and thus responds to the corresponding messages */
            deviceManager?: boolean;
            /** If the adapter supports getHistory message. */
            getHistory?: boolean;
            /**
             * If the adapter answers the message `help` with {@link HelpAnswer}: an English text that describes its messages
             * (parameters and answers) and its states, for AI agents (e.g. pi-agent) and script authors.
             */
            help?: boolean;
            /**
             * If the adapter answers the message `getStateUsages` ({@link StateUsagesRequest}) with {@link StateUsagesAnswer}:
             * where it uses states and objects (in scripts, views, scenes, ...), so admin can show where an ID is used
             * and warn before it is deleted.
             */
            stateUsages?: boolean;
            /**
             * If the adapter answers the message `getHealth` ({@link HealthRequest}) with {@link HealthAnswer}: what is
             * wrong that only the adapter knows, e.g. a license that ends, a login that is rejected or a script that
             * stopped. admin asks every running instance with this flag during the check of its system health.
             */
            health?: boolean;
        }

        /** The message `getHealth` to an adapter with `common.supportedMessages.health` */
        interface HealthRequest {
            /** The language of the system, for the texts that are not given in all languages */
            lang?: Languages;
        }

        /** The area of the system health that a finding counts in */
        type HealthLens = 'running' | 'config' | 'devices' | 'security' | 'recovery' | 'tidy';

        /**
         * One finding of an adapter: a condition, not an event. It is reported as long as it is true, and it is gone
         * when the adapter no longer reports it.
         */
        interface HealthFinding {
            /** The kind of finding, e.g. `licenseExpires`: letters, digits, `_` and `-`. Findings of one kind are shown together */
            check: string;
            /** `error` - something does not work, `warning` - it will not work soon or works badly, `info` - good to know */
            severity: 'error' | 'warning' | 'info';
            /** The area of the score, `config` if not set */
            lens?: HealthLens;
            /** What it is about, e.g. `script.js.Heating`; the instance if not set. Two findings of one kind need different subjects */
            subject?: string;
            /** The heading of the findings of this kind, e.g. "Licenses that expire soon" */
            title: StringOrTranslated;
            /** What is wrong, e.g. "The license expires on 3 January" */
            message: StringOrTranslated;
            /** Where it is repaired: starting with `#`, a route inside admin, otherwise a URL. The settings of the instance if not set */
            link?: string;
        }

        /**
         * The answer to the message `getHealth`, within 10 seconds: answer from what the adapter knows, do not ask a
         * server for it. admin takes at most 20 findings.
         */
        type HealthAnswer = HealthFinding[] | { findings: HealthFinding[] };

        /** The message `getStateUsages` to an adapter with `common.supportedMessages.stateUsages` */
        interface StateUsagesRequest {
            /**
             * Only the usages of these IDs, including the patterns that match one of them. Without it: all usages -
             * admin asks so whenever its object browser opens, to mark the used objects. Answer that from a cache,
             * do not read all scripts or projects anew for every request.
             */
            ids?: string[];
            /** Language of the texts in {@link StateUsage.where} */
            lang?: Languages;
        }

        /** The answer to the message `getStateUsages` */
        interface StateUsagesAnswer {
            /** Version of the format */
            version: 1;
            /** The usages; an ID used at several places has one entry per place */
            usages: StateUsage[];
            /** Set if the adapter could not determine (all of) its usages */
            error?: string;
        }

        /** How a state is used: `read` - its value is read or shown, `write` - it is written or controlled, `trigger` - its change starts something */
        type StateUsageAccess = 'read' | 'write' | 'trigger';

        /** One place where an adapter uses a state or an object */
        interface StateUsage {
            /** ID of the state or object, or a pattern if {@link pattern} is set */
            id: string;
            /** `id` is a pattern: with `*` as wildcard (like `subscribeForeignStates`) or a regular expression as `/.../flags` */
            pattern?: boolean;
            /** How the ID is used here */
            access?: StateUsageAccess[];
            /**
             * The object types explicitly accepted at this usage, as alternatives (e.g. `["state"]` for a state API).
             * Omit if the expected type is unknown or unrestricted. Relevant for exact, active, non-runtime references.
             */
            expectedTypes?: ObjectType[];
            /** The place, from coarse to fine, in the requested language, e.g. `['Script "Heating"', 'Line 12']` or `['Project main', 'View Kitchen', 'Widget w00012']` */
            where: string[];
            /** ID of the object that holds the usage, e.g. `script.js.Heating` or `scene.0.Evening` */
            objectId?: string;
            /**
             * Opens the place: starting with `#`, a route inside admin (e.g. `#tab-javascript/script.js.Heating`), otherwise a URL.
             * It may contain the placeholders of `common.localLinks` (e.g. `%ip%`, `%web_port%`), resolved for the answering instance
             */
            link?: string;
            /** `false` if the usage is not active now, e.g. the script or the scene is disabled */
            active?: boolean;
            /** The ID was only seen at runtime (e.g. built dynamically in a script), not in the configuration */
            runtime?: boolean;
        }

        /**
         * The host message `getStateUsages`, which starts the {@link AdapterCommon.stateUsagesCollector} of an instance on
         * its host, and what the collector gets on its call `getRequest`
         */
        interface StateUsagesInstanceRequest extends StateUsagesRequest {
            /** The instance whose usages are wanted, e.g. `vis.0`; the message goes to the host of the instance */
            instance: string;
        }

        /** The methods a {@link AdapterCommon.stateUsagesCollector} can call at the js-controller, with their results */
        interface StateUsagesCollectorMethods {
            /** What is wanted */
            getRequest(): StateUsagesInstanceRequest;
            /** An object, `null` if it does not exist */
            getObject(id: string): Object | null;
            /** The rows of a view, e.g. `('system', 'state', { startkey: 'scene.0.', endkey: 'scene.0.\u9999' })` */
            getObjectView(
                design: string,
                search: string,
                params?: GetObjectViewParams,
            ): { rows: GetObjectViewItem<AnyObject>[] };
            /** The entries of a directory of the files DB */
            readDir(id: string, name: string): ReadDirResult[];
            /** A file of the files DB; a Buffer arrives as Uint8Array through the IPC channel */
            readFile(id: string, name: string): { file: string | Uint8Array | null; mimeType?: string };
            /** Whether a file or directory of the files DB exists */
            fileExists(id: string, name: string): boolean;
        }

        /** A message of the {@link AdapterCommon.stateUsagesCollector} to the js-controller through the IPC channel */
        type StateUsagesCollectorMessage =
            | {
                  type: 'call';
                  /** Number of the call, repeated in the reply */
                  id: number;
                  method: keyof StateUsagesCollectorMethods;
                  args: unknown[];
              }
            | {
                  /** The end: the js-controller answers the host message with it and stops the process */
                  type: 'result';
                  result: StateUsagesAnswer;
              };

        /** The reply of the js-controller to a call of the {@link AdapterCommon.stateUsagesCollector} */
        interface StateUsagesCollectorReply {
            type: 'reply';
            /** The number of the call */
            id: number;
            /** What the method returned */
            result?: unknown;
            /** Set if the call failed */
            error?: string;
        }

        /** The answer to the message `help` of an adapter with `common.supportedMessages.help` */
        interface HelpAnswer {
            /** English text: the messages with their parameters and answers, the states, and how to use them */
            help: string;
            /** The messages; `write: true` for every message that changes something (writes states, switches devices, deletes data) */
            commands?: { command: string; write: boolean }[];
        }

        type AutoUpgradePolicy = 'none' | 'patch' | 'minor' | 'major';

        interface VisWidget {
            i18n: 'component' | true | Translated;
            name: string;
            url: string;
            components: string[];
            /** If the widget was written with TypeScript */
            bundlerType?: 'module';
            /** The vis widget does not support the listed major versions of vis */
            ignoreInVersions?: number[];
            /**
             * Background components of the set, exposed by its module federation like the `components`. vis-2 renders each of them once
             * in the runtime, next to the views and whichever view is shown, with the widgets of the set in all views of the project that
             * the user may see. For what must not stop with its view, e.g. a phone that has to stay registered to ring.
             */
            services?: string[];
        }

        /**
         * This structure defines the widgets for "devices" adapter
         */
        export interface DevicesWidgets {
            /** Link to the file with components relatively to `admin/dm-widgets` in admin or `${adapterName}` in web. Default is customDevices.js */
            url?: string;
            /**
             * Link to the file (icons.json) with specific icons in form
             * ```ts
             *  type IconDescription = {
             *   name: ioBroker.Translated,
             *   icons: [{id: string, label: ioBroker.Translated, category: string, icon: 'data:image/svg+xml;base64,...'}]
             *  };
             *  ```
             */
            iconsManifest?: string;
            /** Description of the components (widgets). It could be multiple widgets in one adapter */
            components: {
                /** Name of the class */
                name: string;
                /** Title */
                label: ioBroker.StringOrTranslated;
                /** Description */
                description?: ioBroker.StringOrTranslated;
                /** Icon as a link to picture imageName.png relative to the admin folder or base64 */
                icon: string;
            }[];
            /**
             * Background components, exported by the `Components` module of the plugin like the widgets. The devices app renders each of
             * them once, next to the category and whichever category is shown, with the widgets of this adapter in all categories that the
             * user may see. For what must not stop with its category, e.g. a phone that has to stay registered to ring.
             */
            services?: string[];
        }

        /**
         * A web component of `common.webComponents` with a short form of its manifest. The manifest stays the source:
         * the short form is generated from it (`@iobroker/web-components`) and copied into the repository, so that a
         * host can list the component before its adapter is installed. Settings and description are left out on purpose,
         * as `common` is copied into every instance object
         */
        interface WebComponentEntry {
            /** The manifest file (`.json`), relative to the admin folder, like a plain entry of `webComponents` */
            manifest: string;
            /** Name of the custom element, as in the manifest */
            tag: string;
            /** Name of the component, as in the manifest */
            name: ioBroker.StringOrTranslated;
            /** Picture of the component, as in the manifest: relative to the manifest file, or a `data:` URL */
            icon?: string;
            /** The size the element looks best in, as in the manifest */
            size?: {
                /** In px */
                width: number;
                /** In px */
                height: number;
                /** The component works in exactly this size only */
                noResize?: boolean;
            };
        }

        interface VisIconSet {
            name?: ioBroker.StringOrTranslated;
            url: string;
            /** If set, this is not a widget set, but an icon set. url, name and icon are required */
            icon?: string; // base 64 string for iconSet (not used for widgetSets)
            /** The vis icon set does not support the listed major versions of vis */
            ignoreInVersions?: number[];
        }

        type PaidLicenseType = 'paid' | 'commercial' | 'limited';

        interface LicenseInformationFree {
            /** License of the software */
            license?: string;
            /** Use 'paid' for adapters which do not work without a paid license. Use 'commercial' for adapters which require a license for commercial use only. Use 'limited' if some functionalities are not available without a paid license. */
            type: 'free';
            /**
             * Hyperlink, where information about the license can be found. For non-free licenses, the linked page should contain information about free features (if applicable), time of validity, link to shop and seller information.
             * This is required if the license type is different from 'free'. For 'free' licenses, an optional link to the license file can be placed here.
             */
            link?: string;
        }

        interface LicenseInformationWithPayment {
            /** License of the software */
            license?: string;
            /** Use 'paid' for adapters which do not work without a paid license. Use 'commercial' for adapters which require a license for commercial use only. Use 'limited' if some functionalities are not available without a paid license. */
            type: PaidLicenseType;
            /**
             * Hyperlink, where information about the license can be found. For non-free licenses, the linked page should contain information about free features (if applicable), time of validity, link to shop and seller information.
             * This is required if the license type is different from 'free'. For 'free' licenses, an optional link to the license file can be placed here.
             */
            link: string;
        }

        type LicenseInformation = LicenseInformationFree | LicenseInformationWithPayment;

        interface MessageRule {
            /** The message title */
            title: ioBroker.Translated;
            /** The message content */
            text: ioBroker.Translated;
            /** Optional link */
            link?: string;
            /** Text of the link */
            linkText?: ioBroker.Translated;
            /** The severity level of the message */
            level: 'warn' | 'error' | 'info';
            /** The buttons that should be shown on the message dialog */
            buttons?: ('agree' | 'cancel' | 'ok')[];
            /** The condition that needs to be met to display the message */
            condition: {
                operand: 'and' | 'or';
                rules: string[];
            };
        }

        interface CustomAdminColumn {
            path: string;
            name?: ioBroker.StringOrTranslated;
            objTypes?: ObjectType | ObjectType[];
            width?: number;
            edit?: boolean;
            type?: CommonType;
            align?: 'left' | 'center' | 'right';
        }

        /**
         * Where the adapter gets its data from:
         * - `local`: from a device or hub in the local network
         * - `cloud`: from a cloud service
         * - `none`: the adapter does not communicate with any device, hub or cloud service (e.g. pure logic or calculation adapters)
         */
        type ConnectionType = 'local' | 'cloud' | 'none';

        type LocalLink = {
            /** Link to the web service of this adapter, like: "%web_protocol%://%ip%:%web_port%/vis-2/edit.html" */
            link: string;
            /** Name of the link. Could be multi-language */
            name?: ioBroker.StringOrTranslated;
            /** Color */
            color?: string;
            /** Link to icon, like "vis-2/img/favicon.png" */
            icon?: string;
            /** Link to the adapter if it could be shown in the free cloud, like: vis-2/index.html according to "https://iobroker.net/" */
            cloud?: string;
            /** Link to the adapter if it could be shown in the pro-cloud, like: vis-2/edit.html according to "https://iobroker.pro/" */
            pro?: string;
            /** If this link should be shown on the intro tab in admin. false = do not show */
            intro?: boolean;
            /** Order of the card. Used on "intro" and cloud tabs to sort the links */
            order?: number;
            /** Description of the link. Could be multi-language */
            description?: ioBroker.StringOrTranslated;
        };

        /** Format for local and global dependencies */
        type Dependencies = { [adapterName: string]: string }[] | string[];

        interface AdapterCommon extends ObjectCommon {
            /** Custom attributes to be shown in admin in the object browser */
            adminColumns?: string | (string | CustomAdminColumn)[];
            /** Type of the admin UI */
            adminUI?: AdminUi;
            /** Settings for custom Admin Tabs */
            adminTab?: {
                name?: StringOrTranslated;
                /** Icon for the tab: a file name relative to the "admin" folder, a URL or a base64 data URL. If not set, the adapter icon is shown */
                icon?: string;
                /** If true, the Tab is not reloaded when the configuration changes */
                ignoreConfigUpdate?: boolean;
                /** Describes which URL should be loaded in the tab. Supports placeholders like http://%ip%:%port% or JSON(5) configs. If empty, `adapter/ADAPTERNAME/tab(_m).html` will be taken. JSON config file must be defined relative to the "admin" folder, like "jsonTab.json"  */
                link?: string;
                /** If true, only one instance of this tab will be created for all instances */
                singleton?: boolean;
                /**
                 * Show the tab through the proxy of admin (`/proxy/<instance>/`) instead of opening the own port of the instance directly.
                 * The target is `native.bind`, `native.port` and `native.secure` of the instance. The tab is then reachable on the
                 * address of admin, protected by its login, and only for members of `system.group.administrator`.
                 */
                proxy?: boolean;
                /** Position in the admin menu: the built-in tabs use 1 to 120, a tab without order gets 200. 0 counts as not set. Once the user has sorted the menu, the stored order wins */
                order?: number;
                /**
                 * If the page sends an 'iobLoaded' event:
                 *
                 * if (window.parent !== window) {
                 *  try {
                 *   window.parent.postMessage('iobLoaded', '*');
                 *  } catch {
                 *  // ignore
                 *  }
                 * }
                 *
                 * When loaded in an iframe, inform the parent window
                 * Admin will hide a loading spinner when the message will be received.
                 */
                supportsLoadingMessage?: boolean;
            };
            /** If the mode is `schedule`, start one time adapter by ioBroker start, or by the configuration changes */
            allowInit?: boolean;
            /** If the adapter should be automatically upgraded and which version ranges are supported */
            automaticUpgrade?: AutoUpgradePolicy;
            /** Possible values for the instance mode (if more than one is possible) */
            availableModes?: InstanceMode[];
            /** Array that lists all blocked versions. Blocked versions will not be started. Use semver notation to specify the version ranges. The information is always used from the io-package.json in the GitHub repository. */
            blockedVersions?: string[];
            /** Whether this adapter includes custom blocks for Blockly. If true, `admin/blockly.js` must exist. */
            blockly?: boolean;
            /** Where the adapter will get its data from. Set this together with {@link dataSource} */
            connectionType?: ConnectionType;
            /** If true, this adapter can be started in compact mode (in the same process as other adapters) */
            compact?: boolean;
            /** The directory relative to iobroker-data where the adapter stores the data. Supports the placeholder `%INSTANCE%`. This folder will be backed up and restored automatically. */
            dataFolder?: string;
            /** How the adapter will mainly receive its data. Set this together with {@link connectionType}. Use `none` if the adapter does not communicate with any device, hub or cloud service */
            dataSource?: 'poll' | 'push' | 'assumption' | 'none';
            /** A record of ioBroker adapters (including "js-controller") and version ranges which are required for this adapter on the same host. */
            dependencies?: Dependencies;
            /** A record of ioBroker adapters (including "js-controller") and version ranges which are required for this adapter in the whole system. */
            globalDependencies?: Dependencies;
            /** Similar to `dependencies`, but only checked if the specified adapter is already installed. If the adapter is not installed, the version check will pass */
            ifInstalledDependencies?: { [adapterName: string]: string };
            /** Definition of the widgets for "devices" adapter */
            deviceWidgets?: DevicesWidgets;
            /** Which files outside the README.md have documentation for the adapter */
            docs?: Partial<Record<Languages, string | string[]>>;
            /** Whether new instances should be enabled by default. *Should* be `false`! */
            enabled: boolean;
            /** If true, all previous data in the target directory (web) should be deleted before uploading */
            eraseOnUpload?: boolean;
            /** URL of an external icon that is shown for adapters that are not installed */
            extIcon?: string;
            /** Whether this adapter responds to `getHistory` messages */
            getHistory?: boolean;
            /** Filename of the local icon that is shown for installed adapters. Should be located in the `admin` directory */
            icon?: string;
            /** The adapter will be executed once additionally after installation, and the `install` event will be emitted during this run. This allows for executing one-time installation code. */
            install?: boolean;
            /** Source, where this adapter has been installed from, to enable reinstalling on e.g., backup restore */
            installedFrom?: InstalledFrom;
            /** Shows which version of this adapter is installed */
            installedVersion: string;
            /** Version installed on this host before the current one (set by the js-controller on an upgrade, downgrade or installation from another source) */
            previousVersion?: string;
            /** Source, where the version in `previousVersion` had been installed from */
            previousInstalledFrom?: InstalledFrom;
            /** Keywords are used by search in admin. Do not write ioBroker here */
            keywords?: string[];
            /** A dictionary of links to web services this adapter provides */
            localLinks?: Record<string, string | LocalLink>;
            /** @deprecated Use {@link localLinks} */
            localLink?: string;
            /**
             * Default log level for this adapter. It can be changed for every instance separately.
             * `off` (for an instance, set by the user) switches every output of the instance off, also errors
             */
            loglevel?: InstanceLogLevel;
            /** Whether this adapter receives logs from other hosts and adapters (e.g., to store them somewhere) */
            logTransporter?: boolean;
            /** Path to the start file of the adapter. Should be the same as in `package.json` */
            main?: string;
            /** Whether the admin tab is written in a materialized style. Required for Admin 3+ */
            materializeTab?: boolean;
            /** Whether the admin configuration dialog is written in a materialized style. Required for Admin 3+ */
            /** @deprecated Use adminUI with config = "materialize". But better use jsonConfig.json */
            materialize: boolean;
            /** @deprecated Use {@link supportedMessages} up from controller v5 */
            messagebox?: true;
            /** Messages which are supported by the adapter, supportedMessages.custom: true is the equivalent to messagebox: true */
            supportedMessages?: SupportedMessages;
            /** Running mode: `none`, `daemon`, `schedule`, `once`, `extension` */
            mode: InstanceMode;
            /** Name of the adapter (without leading `ioBroker.`) */
            name: string;
            /** News per version in i18n */
            news?: { [version: string]: Translated };
            /** If `true`, no configuration dialog will be shown */
            noConfig?: true;
            /** If `true`, this adapter's instances will not be shown in the admin overview screen. Useful for icon sets and widgets... */
            noIntro?: true;
            /** Set to `true` if the adapter is not available in the official ioBroker repositories. */
            noRepository?: true;
            /** If `true`, manual installation from GitHub is not possible */
            nogit?: true;
            /** If `true`, this adapter cannot be deleted or updated manually. */
            nondeletable?: true;
            /** If `true`, this "adapter" only contains HTML files and no main executable */
            onlyWWW?: boolean;
            /** Used to configure native (OS) dependencies of this adapter that need to be installed with the system package manager before installing the adapter */
            osDependencies?: {
                /** For OSX */
                darwin: string[];
                /** For Linux */
                linux: string[];
                /** For Windows */
                win32: string[];
            };
            /** Which OSes this adapter supports */
            os?: 'linux' | 'darwin' | 'win32' | Array<'linux' | 'darwin' | 'win32'>;
            /**
             * Language the adapter is written in. `Javascript/Node.js` is the default and covers
             * every existing adapter. `Python` makes the controller start the adapter from the
             * virtual environment maintained by the `py-controller` adapter instead of with
             * Node.js; `main` of `package.json` then points at the package's `__main__.py`.
             */
            platform: 'Javascript/Node.js' | 'Python';
            /** The keys of common attributes (e.g. `history`) which are not deleted in a `setObject` call even if they are not present. Deletion must be done explicitly by setting them to `null`. */
            preserveSettings?: string | string[];
            /** Url of the ReadMe file */
            readme?: string;
            /** What the adapter needs to work in a redundant pair of hosts */
            redundancy?: AdapterRedundancy;
            /** Which adapters must be restarted after installing or updating this adapter. */
            restartAdapters?: string[];
            /** CRON schedule to restart mode `daemon` adapters */
            restartSchedule?: string;
            /** If the adapter runs in `schedule` mode, this contains the CRON */
            schedule?: string;
            /** Whether this adapter may only be installed once per host */
            singletonHost?: boolean;
            /** Whether this adapter may only be installed once in the whole system */
            singleton?: boolean;
            /**
             * File of the adapter package, relative to its directory (e.g. `lib/stateUsages.js`), that tells where the adapter
             * uses states and objects without a running instance - for adapters without a process (`onlyWWW`, `mode: none`),
             * running only now and then (`once`, `schedule`) or stopped. The js-controller of the host of the instance starts
             * it as its own Node.js process on the host message `getStateUsages` ({@link StateUsagesInstanceRequest}).
             *
             * The file talks to the js-controller only through the IPC channel ({@link StateUsagesCollectorMessage}): it
             * calls `getRequest` for what is wanted, reads the objects and files with the other methods of
             * {@link StateUsagesCollectorMethods} (read only, it has no database connection of its own) and ends with
             * `{ type: 'result', result }` ({@link StateUsagesAnswer}). It is stopped after the result or after 10 s.
             * A running instance should use the same code for the message `getStateUsages`.
             */
            stateUsagesCollector?: string;
            /** Whether the adapter must be stopped before an update */
            stopBeforeUpdate?: boolean;
            /** Overrides the default timeout that ioBroker will wait before force-stopping the adapter */
            stopTimeout?: number;
            /** This adapter supports a special mode: if someone subscribes on its states, it starts to read them. It is done to save the bandwidth or load of the slave device */
            subscribable?: boolean;
            /** If `true`, this adapter provides custom per-state settings. Requires a `custom_m.html` file in the `admin` directory. */
            supportCustoms?: boolean;
            /** @deprecated Use {@link supportedMessages} up from controller v5 */
            supportStopInstance?: boolean;
            /** The translated names of this adapter to be shown in the admin UI */
            titleLang?: StringOrTranslated;
            /** @deprecated The name of this adapter to be shown in the admin UI. Use {@link titleLang} instead. */
            title?: string;
            /** The type of this adapter */
            type?:
                | 'alarm'
                | 'climate-control'
                | 'communication'
                | 'date-and-time'
                | 'energy'
                | 'garden'
                | 'general'
                | 'geoposition'
                | 'hardware'
                | 'health'
                | 'household'
                | 'infrastructure'
                | 'iot-systems'
                | 'lighting'
                | 'logic'
                | 'messaging'
                | 'metering'
                | 'misc-data'
                | 'multimedia'
                | 'network'
                | 'protocols'
                | 'storage'
                | 'utility'
                | 'vehicle'
                | 'visualization'
                | 'visualization-icons'
                | 'visualization-widgets'
                | 'weather';
            /**
             * If `true`, the `npm` package was installed with the `--unsafe-perm` flag
             *
             * @deprecated has no effect since js-controller 8: npm 7 and later do not know the flag, npm 12 refuses it
             */
            unsafePerm?: true;
            /**
             * If `true`, the adapter declares the exclusive resources it occupies (serial ports, TCP/UDP ports, ...)
             * itself via `adapter.registerUsedResource(...)`. Set this when the occupied resources are not simply
             * the configured `native.port`.
             *
             * If not set, js-controller maintains the registry for this adapter and derives the entries from the
             * instance's `native.port` / `native.bind`.
             *
             * If `false`, the adapter does not declare any resources and js-controller does not derive any either,
             * so its instances have no entries in the registry. Use this when `native.port` is not a port the
             * adapter listens on, e.g. the port of the device it connects to.
             */
            declareUsedResources?: boolean;
            /** The available version in the ioBroker repo. */
            version: string;
            /** Definition of the vis-2 widgets */
            visWidgets?: Record<string, VisWidget>;
            /** Definition of the vis-2 icon sets */
            visIconSets?: Record<string, VisIconSet>;
            /** Include the adapter version in the URL of the web adapter, e.g. `http://ip:port/1.2.3/material` instead of `http://ip:port/material` */
            webByVersion?: boolean;
            /**
             * Web components of the adapter (see `@iobroker/web-components`): their manifest files (`.json`),
             * relative to the admin folder, which admin and web serve as `/adapter/<name>/`. A manifest names the ES
             * module of its element; vis-2, devices and admin read the manifests and load a module only when they show
             * its element. An ES module that exports its manifest is accepted too.
             * An entry may also be an object with the manifest file and a short form of the manifest (tag, name, icon,
             * size), so that a host can list a component whose adapter is not installed, from the repository alone
             */
            webComponents?: (string | WebComponentEntry)[];
            /** Whether the web server in this adapter can be extended with plugin/extensions */
            webExtendable?: boolean;
            /** Relative path to a module that contains an extension for the web adapter. Use together with {@link native.webInstance} to configure which instances this affects */
            webExtension?: string;
            /** List of parameters that must be included in info.js by webServer adapter. (Example material: `"webPreSettings": { "materialBackground": "native.loadingBackground" }`). Web adapter uses this setting to create a customized info.js file to provide some essential settings for the index.html file before the socket connection is established to provide e.g., background color of the loading screen. */
            webPreSettings?: Record<string, any>;
            /** @deprecated (where is it necessary?) Array of web server's instances that should serve content from the adapter's www folder */
            webservers?: string[];
            /** @deprecated (use localLinks) A list of pages that should be shown on the "web" index page */
            welcomeScreen?: WelcomeScreenEntry[];
            /** @deprecated (use localLinks) A list of pages that should be shown on the ioBroker cloud index page */
            welcomeScreenPro?: WelcomeScreenEntry[];
            /** @deprecated (rename the `www` folder in e.g. `adminWww`) If true, the `www` folder will be not uploaded into DB */
            wwwDontUpload?: boolean;
            /** @deprecated Use 'common.licenseInformation' instead */
            license?: string;
            /** An object representing information with the license details */
            licenseInformation?: LicenseInformation;
            /** Messages that will be shown (if the condition evaluates to true) by upgrade or installation */
            messages?: MessageRule[];
            /** If a specific update of this adapter should be ignored, specifies version number to be ignored */
            ignoreVersion?: string;
            /** Sentry and other plugins */
            plugins?: { [pluginName: string]: Record<string, any> };
            /** Rules blocks for JavaScript rules */
            javascriptRules?: {
                /** Translations */
                i18n?: boolean | Record<string, Record<ioBroker.Languages, string>> | Record<string, string>;
                /** Where to load the blocks, like "rules/customRuleBlocks.js" */
                url: string;
                /** Rules block name, like "ActionTelegram" */
                name: string;
                /** Load it as a TypeScript module */
                type?: 'module';
            };
            /**
             * Defines the default value for objectsWarnLimit,
             * which is the maximum number of objects that can be stored in the system.
             * If this limit is exceeded, a warning will be shown in the admin UI.
             * This is used to prevent performance issues caused by too many objects.
             * The system default is actually 5000
             */
            defaultObjectsWarnLimit?: number;

            // Make it possible to narrow the object type using the custom property
            custom?: undefined;
        }

        interface SystemConfigCommon extends ObjectCommon {
            /** Name of all active repositories */
            activeRepo: string[];
            /** Current configured language */
            language: Languages;
            /** If floating comma is used instead of dot */
            isFloatComma: boolean;
            /** Configured longitude */
            longitude?: number;
            /** Configured latitude */
            latitude?: number;
            /** Optional user's city (only for diagnostics) */
            city?: string;
            /** Optional user's country (only for diagnostics) */
            country?: string;
            /** User-defined temperature unit */
            tempUnit?: '°C' | '°F';
            /** User-defined currency */
            currency?: string;
            /** User-defined first day of the week */
            firstDayOfWeek?: 'monday' | 'sunday';
            /** Default history instance */
            defaultHistory: string;
            /** Which diag data is allowed to be sent */
            diag: 'none' | 'extended' | 'no-city';
            /** If the license has already been confirmed */
            licenseConfirmed: boolean;
            /** System wide default log level */
            defaultLogLevel?: LogLevel;
            /** Used date format for formatting */
            dateFormat: string;
            /** This name will be shown in the admin's header. Just to identify the whole installation */
            siteName?: string;
            /** Default acl for new objects */
            defaultNewAcl: {
                object: number;
                state: number;
                file: number;
                owner: ObjectIDs.User;
                ownerGroup: ObjectIDs.Group;
            };
            /** Configured auto upgrade policy */
            adapterAutoUpgrade?: {
                /** Configuration for each repository */
                repositories: {
                    [repoName: string]: boolean;
                };
                /** Default policy, if none has been set explicit for the adapter */
                defaultPolicy: AutoUpgradePolicy;
            };
            /** Deactivated instances that should not be shown in admin/Intro page */
            intro?: string[];
            /** Defines which tabs are visible in the left menu of the admin */
            tabsVisible?: {
                /** Name of the tab */
                name: string;
                /** If the tab should be visible */
                visible: boolean;
                /** Optional color of the tab */
                color?: string;
            }[];
            /** Global saved expert mode for admin */
            expertMode?: boolean;
            /** The "Did you know ...?" tips of the admin are not shown when it is opened */
            tipsDisabled?: boolean;

            // Make it possible to narrow the object type using the custom property
            custom?: undefined;
        }

        interface OtherCommon extends ObjectCommon {
            [propName: string]: any;

            // Make it possible to narrow the object type using the custom property
            custom?: undefined;
        }

        /**
         * ioBroker has built-in protection for specific attributes of objects. If this protection is installed in the object, then the protected attributes of an object cannot be changed by the user without a valid password.
         * To protect the properties from change, the special attribute "nonEdit" must be added to the object. This attribute contains the password, which is required to change the object.
         * If an object does not have a "nonEdit" attribute, so the hash will be saved into "nonEdit.passHash". After that, if someone changes the object, he must provide the password in "nonEdit.password".
         * If the password is correct, the object attributes will be updated. If the password is wrong, the object will not be changed.
         * Note that all properties outside "nonEdit" can be updated without providing the password. Furthermore, do not confuse e.g. "nonEdit.common" with "obj.common" they are not linked in any way.
         */
        interface NonEditable {
            /** Password needed to edit non-editable information */
            password?: string;
            /** Hashed version of the current password */
            passHash?: string;
            /** These properties can only be changed by providing the password, else they stay on the initial value */
            common?: Record<string, any>;
            /** These properties can only be changed by providing the password, else they stay on the initial value */
            native?: Record<string, any>;
        }

        /* Base type for Objects. Should not be used directly */
        interface BaseObject {
            /** The ID of this object */
            _id: string;
            type: ObjectType; // specified in the derived interfaces
            // Ideally we would limit this to JSON-serializable objects, but TypeScript doesn't allow this
            // without bugging users to change their code --> https://github.com/microsoft/TypeScript/issues/15300
            native: Record<string, any>;
            common: Record<string, any>;
            enums?: Record<string, string | Translated>;
            acl?: ObjectACL;
            from?: string;
            /** The user who created or updated this object */
            user?: ioBroker.ObjectIDs.User;
            ts?: number;
            /** These properties can only be edited if the correct password is provided */
            nonEdit?: NonEditable;
        }

        interface StateObject extends BaseObject {
            type: 'state';
            common: StateCommon;
            acl?: StateACL;
        }

        interface PartialStateObject extends Partial<Omit<StateObject, 'common' | 'acl'>> {
            common?: Partial<StateCommon>;
            acl?: Partial<StateACL>;
        }

        interface ChannelObject extends BaseObject {
            type: 'channel';
            common: ChannelCommon;
        }

        interface PartialChannelObject extends Partial<Omit<ChannelObject, 'common'>> {
            common?: Partial<ChannelCommon>;
        }

        interface DeviceObject extends BaseObject {
            type: 'device';
            common: DeviceCommon;
        }

        interface PartialDeviceObject extends Partial<Omit<DeviceObject, 'common'>> {
            common?: Partial<DeviceCommon>;
        }

        interface FolderObject extends BaseObject {
            type: 'folder';
            // Nothing is set in stone here, so start with allowing every property
            common: OtherCommon;
        }

        interface PartialFolderObject extends Partial<Omit<FolderObject, 'common'>> {
            common?: Partial<OtherCommon>;
        }

        interface EnumObject extends BaseObject {
            type: 'enum';
            common: EnumCommon;
        }

        interface PartialEnumObject extends Partial<Omit<EnumObject, 'common'>> {
            common?: Partial<EnumCommon>;
        }

        interface MetaObject extends BaseObject {
            type: 'meta';
            common: MetaCommon;
        }

        interface PartialMetaObject extends Partial<Omit<MetaObject, 'common'>> {
            common?: Partial<MetaCommon>;
        }

        interface ChartObject extends BaseObject {
            type: 'chart';
            common: ChartCommon;
        }

        type PartialChartObject = ChartObject;

        interface ScheduleObject extends BaseObject {
            type: 'schedule';
            common: ScheduleCommon;
        }

        interface PartialScheduleObject extends Partial<Omit<ScheduleObject, 'common'>> {
            common?: Partial<ScheduleCommon>;
        }

        interface PartialRepositoryObject extends Partial<Omit<RepositoryObject, 'common'>> {
            common?: Partial<RepositoryCommon>;
        }

        interface RepositoryJsonAdapterContent {
            /** Adapter name */
            name: string;
            /** Newest available version */
            version: string;
            /** Array of blocked versions, each entry represents a semver range */
            blockedVersions: string[];
            /**
             * If true, the package was installed with the `--unsafe-perm` flag
             *
             * @deprecated has no effect since js-controller 8: npm 7 and later do not know the flag, npm 12 refuses it
             */
            unsafePerm?: boolean;
            /** If given, the packet name differs from the adapter name, e.g. because it is a scoped package */
            packetName?: string;
            /** Link to package */
            meta: string;
            /** List of licenses */
            licenses?: { type: string; url: string }[];
            /** Normally by admin is a ISO string with published date */
            published?: string;

            /** Link to adapter repo */
            url?: string;
            /** Adapter icon */
            icon?: string;
            /** Internally used flag */
            processed?: boolean;
            /** History */
            news: { [version: string]: ioBroker.Translated };
            /** A record of ioBroker adapters (including "js-controller") and version ranges which are required for this adapter on the same host. */
            dependencies: Dependencies;
            /** A record of ioBroker adapters (including "js-controller") and version ranges which are required for this adapter in the whole system. */
            globalDependencies: Dependencies;
            /** Other Adapter related properties, not important for this implementation */
            [other: string]: unknown;
        }

        interface RepoInfo {
            /** If it is the official stable repository */
            stable?: boolean;
            /** i18n name of the repository */
            name: Required<ioBroker.Translated>;
            /** Time of repository update */
            repoTime: string;
            /** Time when the repository was last read/fetched */
            repoReadTime?: string;
        }

        interface RepositoryJson {
            /** Information about the repository: creation time, name, is it stable */
            _repoInfo: RepoInfo;

            /** Information about each adapter */
            [adapter: string]: RepositoryJsonAdapterContent | RepoInfo;
        }

        interface RepositoryInformation {
            /** Url to the repository */
            link: string;
            /**
             * The content of the repository up to js-controller 7.
             *
             * @deprecated since js-controller 8 the content is a file, see `file`, and this is `null`. Read the file,
             * or ask the host with `getRepository`. Only an object that was not migrated yet still has it
             */
            json: RepositoryJson | null;
            /** Hash of the content as the repository server announced it */
            hash?: string;
            /** When the content was downloaded the last time, as ISO string */
            time?: string;
            /** If this repository stable */
            stable?: boolean;
            /**
             * Name of the file of `system.repositories.files` with the content of the repository, as gzipped JSON
             * (`RepositoryJson`), e.g. `beta.json.gz`. Missing as long as the repository was not downloaded
             */
            file?: string;
            /** `_repoInfo` of the content, with `repoReadTime` set when the host checked the repository the last time */
            repoInfo?: RepoInfo;
            /** Number of adapters in the content */
            adapterCount?: number;
            /** `blockedVersions` of the adapters in the content that have any, by adapter name */
            blockedVersions?: Record<string, string[]>;
        }

        interface RepositoryObject extends BaseObject {
            _id: ObjectIDs.Repository;
            type: 'config';
            native: {
                repositories: {
                    [repoName: string]: RepositoryInformation;
                };
                oldRepositories?: {
                    [repoName: string]: RepositoryInformation;
                };
            };
            common: RepositoryCommon;
        }

        interface DockerApiConfig {
            socketPath?: string;
            host?: string;
            port?: number | string;
            username?: string;
            /** Filename, name in ioBroker certificate or base64 certificate */
            ca?: string;
            cert?: string;
            key?: string;
            protocol?: 'https' | 'http';
        }

        /** Docker API configuration */
        interface DockerApiObject extends BaseObject {
            _id: ObjectIDs.DockerConfigs;
            type: 'config';
            native: {
                dockerApis: {
                    [configName: string]: DockerApiConfig;
                };
            };
            // Make it possible to narrow the object type using the custom property
            common: ObjectCommon & { custom?: undefined };
        }

        interface InstanceObject extends Omit<AdapterObject, 'type'>, BaseObject {
            _id: ObjectIDs.Instance;
            type: 'instance';
            common: InstanceCommon;
        }

        interface PartialInstanceObject extends Partial<Omit<InstanceObject, 'common'>> {
            common?: Partial<InstanceCommon>;
        }

        // it is defined in notificationHandler.ts
        type NotificationCategory = {
            /** The unique category identifier */
            category:
                | 'memIssues'
                | 'fsIoErrors'
                | 'noDiskSpace'
                | 'accessErrors'
                | 'nonExistingFileErrors'
                | 'remoteHostErrors'
                | 'restartLoop'
                | 'fileToJsonl'
                | 'automaticAdapterUpgradeFailed'
                | 'automaticAdapterUpgradeSuccessful'
                | 'blockedVersions'
                | 'databaseErrors'
                | 'securityIssues'
                | 'packageUpdates'
                | 'systemRebootRequired'
                | 'osUnsupported'
                | 'osOutdated'
                | 'diskSpaceIssues'
                | (string & {});
            /** The human-readable category name */
            name: Translated;
            /** The human-readable category description */
            description: Translated;
            /** Allows defining the severity of the notification with `info` being the lowest `notify` representing middle priority, `alert` representing high priority and often containing critical information */
            severity: 'info' | 'notify' | 'alert';
            /** If a regex is specified, the js-controller will check error messages on adapter crashes against this regex and will generate a notification of this category */
            regex: string[];
            /** Deletes older messages if more than the specified amount is present for this category */
            limit: number;
        };

        interface Notification {
            /** E.g., `system`. Each adapter can define its own "scopes" for own notifications with its own categories, which then will be available in the system. Adapters should only register one scope which matches the name of the adapter. */
            scope: string;
            /** The human-readable name of this scope */
            name: Translated;
            /** The human-readable description of this scope */
            description: Translated;
            /** All notification categories of this scope */
            categories: NotificationCategory[];
        }

        interface AdapterObject extends BaseObject {
            _id: ObjectIDs.Adapter;
            type: 'adapter';
            common: AdapterCommon;
            /** An array of `native` properties that cannot be accessed from outside the defining adapter */
            protectedNative?: string[];
            /** Like protectedNative, but the properties are also encrypted and decrypted automatically */
            encryptedNative?: string[];
            /** Register notifications for the built-in notification system */
            notifications?: Notification[];
            /** Objects created for each instance, inside the namespace of this adapter */
            instanceObjects?: (StateObject | DeviceObject | ChannelObject | FolderObject | MetaObject)[];
            /** Objects created for the adapter, anywhere in the global namespace */
            objects?: ioBroker.AnyObject[];
        }

        interface PartialAdapterObject extends Partial<Omit<AdapterObject, 'common'>> {
            common?: Partial<AdapterCommon>;
        }

        interface HostObject extends BaseObject {
            _id: ObjectIDs.Host;
            type: 'host';
            common: HostCommon;
            native: HostNative;
        }

        interface PartialHostObject extends Partial<Omit<HostObject, 'common' | 'native'>> {
            common?: Partial<HostCommon>;
            native?: Partial<HostNative>;
        }

        interface UserObject extends BaseObject {
            _id: ObjectIDs.User;
            type: 'user';
            common: UserCommon;
        }

        interface PartialUserObject extends Partial<Omit<UserObject, 'common'>> {
            common?: Partial<UserCommon>;
        }

        interface GroupObject extends BaseObject {
            _id: ObjectIDs.Group;
            type: 'group';
            common: GroupCommon;
        }

        interface PartialGroupObject extends Partial<Omit<GroupObject, 'common'>> {
            common?: Partial<GroupCommon>;
        }

        interface ScriptObject extends BaseObject {
            type: 'script';
            common: ScriptCommon;
        }

        interface PartialScriptObject extends Partial<Omit<ScriptObject, 'common'>> {
            common?: Partial<ScriptCommon>;
        }

        interface SystemConfigObject extends BaseObject {
            type: 'config';
            common: SystemConfigCommon;
        }

        interface PartialSystemConfigObject extends Partial<Omit<SystemConfigObject, 'common'>> {
            common?: Partial<SystemConfigCommon>;
        }

        interface OtherObject extends BaseObject {
            type: 'config' | 'chart';
            common: OtherCommon;
        }

        interface PartialOtherObject extends Partial<Omit<OtherObject, 'common'>> {
            common?: Partial<OtherCommon>;
        }

        interface DesignObject extends Omit<BaseObject, 'common'> {
            // allow narrowing the type without making it a pain
            type: 'design';
            _id: ObjectIDs.Design;
            language: 'javascript';
            common?: OtherCommon;
            views: Record<string, { map: string }>;
        }

        interface PartialDesignObject extends Partial<Omit<DesignObject, 'common'>> {
            common?: Partial<OtherCommon>;
        }

        type AnyObject =
            | StateObject
            | ChannelObject
            | DeviceObject
            | FolderObject
            | EnumObject
            | MetaObject
            | HostObject
            | AdapterObject
            | InstanceObject
            | UserObject
            | GroupObject
            | ScriptObject
            | ChartObject
            | ScheduleObject
            | RepositoryObject
            | OtherObject
            | DesignObject;

        type AnyPartialObject =
            | PartialStateObject
            | PartialChannelObject
            | PartialDeviceObject
            | PartialFolderObject
            | PartialEnumObject
            | PartialMetaObject
            | PartialHostObject
            | PartialAdapterObject
            | PartialInstanceObject
            | PartialUserObject
            | PartialGroupObject
            | PartialScriptObject
            | PartialChartObject
            | PartialScheduleObject
            | PartialRepositoryObject
            | PartialSystemConfigObject
            | PartialOtherObject
            | PartialDesignObject;

        /** All objects that usually appear in an adapter scope */
        type AdapterScopedObject = FolderObject | DeviceObject | ChannelObject | StateObject;

        // For all objects that are exposed to the user, we need to tone the strictness down.
        // Otherwise, every operation on objects becomes a pain to work with
        type Object = AnyObject & {
            common: Record<string, any>;
            native: Record<string, any>;
        };

        // In set[Foreign]Object[NotExists] methods, the ID and acl of the object is optional
        type SettableObjectWorker<T> = T extends AnyObject
            ? Omit<T, '_id' | 'acl'> & {
                  _id?: T['_id'];
                  acl?: T['acl'];
              }
            : never;
        // in extend[Foreign]Object, most properties are optional
        type PartialObjectWorker<T> = T extends AnyObject ? AnyPartialObject & { type?: T['type'] } : never;

        type PartialObject<T extends AnyObject = AnyObject> = PartialObjectWorker<T>;

        // Convenient definitions for manually specifying settable object types
        type SettableObject<T extends AnyObject = AnyObject> = SettableObjectWorker<T>;
        type SettableStateObject = SettableObject<StateObject>;
        type SettableChannelObject = SettableObject<ChannelObject>;
        type SettableDeviceObject = SettableObject<DeviceObject>;
        type SettableFolderObject = SettableObject<FolderObject>;
        type SettableEnumObject = SettableObject<EnumObject>;
        type SettableMetaObject = SettableObject<MetaObject>;
        type SettableHostObject = SettableObject<HostObject>;
        type SettableAdapterObject = SettableObject<AdapterObject>;
        type SettableInstanceObject = SettableObject<InstanceObject>;
        type SettableUserObject = SettableObject<UserObject>;
        type SettableGroupObject = SettableObject<GroupObject>;
        type SettableScriptObject = SettableObject<ScriptObject>;
        type SettableScheduleObject = SettableObject<ScheduleObject>;
        type SettableChartObject = SettableObject<ChartObject>;
        type SettableDesignObject = SettableObject<DesignObject>;
        type SettableRepositoryObject = SettableObject<RepositoryObject>;
        type SettableSystemConfigObject = SettableObject<SystemConfigObject>;
        type SettableOtherObject = SettableObject<OtherObject>;

        // Used to infer the return type of GetObjectView
        type InferGetObjectViewItemType<Design extends string, View extends string> = Design extends 'system'
            ? View extends 'host'
                ? HostObject
                : View extends 'adapter'
                  ? AdapterObject
                  : View extends 'instance'
                    ? InstanceObject
                    : View extends 'meta'
                      ? MetaObject
                      : View extends 'device'
                        ? DeviceObject
                        : View extends 'channel'
                          ? ChannelObject
                          : View extends 'state'
                            ? StateObject
                            : View extends 'folder'
                              ? FolderObject
                              : View extends 'enum'
                                ? EnumObject
                                : View extends 'script'
                                  ? ScriptObject
                                  : View extends 'group'
                                    ? GroupObject
                                    : View extends 'user'
                                      ? UserObject
                                      : View extends 'chart'
                                        ? ChartObject
                                        : View extends 'schedule'
                                          ? ScheduleObject
                                          : View extends 'config'
                                            ? | RepositoryObject
                                              | SystemConfigObject
                                              | (OtherObject & {
                                                    type: 'config';
                                                })
                                            : View extends 'custom'
                                              ? NonNullable<StateObject['common']['custom']>
                                              : ioBroker.Object
            : any;
    }
}
