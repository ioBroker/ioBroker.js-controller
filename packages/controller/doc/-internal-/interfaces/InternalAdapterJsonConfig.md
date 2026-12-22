[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / InternalAdapterJsonConfig

# Interface: InternalAdapterJsonConfig

Defined in: [adapter/src/lib/adapter/adapter.ts:878](https://github.com/ioBroker/ioBroker.js-controller/blob/ce71c7e13f97c4f421e38d32358804876baaee9a/packages/adapter/src/lib/adapter/adapter.ts#L878)

Contents of iobroker.json plus some internal variables

## Extends

- [`IoBrokerJson`](../type-aliases/IoBrokerJson.md)

## Properties

### // dataDir

> **// dataDir**: `string`

Defined in: [types-dev/config.d.ts:213](https://github.com/ioBroker/ioBroker.js-controller/blob/ce71c7e13f97c4f421e38d32358804876baaee9a/packages/types-dev/config.d.ts#L213)

Comment/hint shown next to the dataDir setting in the JSON config

#### Inherited from

`ioBroker.IoBrokerJson.// dataDir`

***

### // dnsResolution

> **// dnsResolution**: `string`

Defined in: [types-dev/config.d.ts:222](https://github.com/ioBroker/ioBroker.js-controller/blob/ce71c7e13f97c4f421e38d32358804876baaee9a/packages/types-dev/config.d.ts#L222)

Comment/hint shown next to the dnsResolution setting in the JSON config

#### Inherited from

`ioBroker.IoBrokerJson.// dnsResolution`

***

### auditLog?

> `optional` **auditLog?**: [`AuditLogSettings`](AuditLogSettings.md)

Defined in: [types-dev/config.d.ts:228](https://github.com/ioBroker/ioBroker.js-controller/blob/ce71c7e13f97c4f421e38d32358804876baaee9a/packages/types-dev/config.d.ts#L228)

Settings of the audit log of this host, see `doc/audit-log.md`. Absent: everything is logged, for 365 days

#### Inherited from

`ioBroker.IoBrokerJson.auditLog`

***

### backup?

> `optional` **backup?**: [`BackupSettings`](BackupSettings.md)

Defined in: [types-dev/config.d.ts:226](https://github.com/ioBroker/ioBroker.js-controller/blob/ce71c7e13f97c4f421e38d32358804876baaee9a/packages/types-dev/config.d.ts#L226)

Settings of the backups created with `iobroker backup` (not the backups of the databases, see `objects.backup`)

#### Inherited from

`ioBroker.IoBrokerJson.backup`

***

### consoleOutput?

> `optional` **consoleOutput?**: `boolean`

Defined in: [adapter/src/lib/adapter/adapter.ts:882](https://github.com/ioBroker/ioBroker.js-controller/blob/ce71c7e13f97c4f421e38d32358804876baaee9a/packages/adapter/src/lib/adapter/adapter.ts#L882)

If logs must be printed to stdout

***

### dataDir

> **dataDir**: `string`

Defined in: [types-dev/config.d.ts:211](https://github.com/ioBroker/ioBroker.js-controller/blob/ce71c7e13f97c4f421e38d32358804876baaee9a/packages/types-dev/config.d.ts#L211)

Always relative to iobroker.js-controller/

#### Inherited from

`ioBroker.IoBrokerJson.dataDir`

***

### dnsResolution

> **dnsResolution**: `"verbatim"` \| `"ipv4first"`

Defined in: [types-dev/config.d.ts:224](https://github.com/ioBroker/ioBroker.js-controller/blob/ce71c7e13f97c4f421e38d32358804876baaee9a/packages/types-dev/config.d.ts#L224)

Use 'verbatim' for ipv6 first, else use 'ipv4first'

#### Inherited from

`ioBroker.IoBrokerJson.dnsResolution`

***

### forceIfDisabled?

> `optional` **forceIfDisabled?**: `boolean`

Defined in: [adapter/src/lib/adapter/adapter.ts:884](https://github.com/ioBroker/ioBroker.js-controller/blob/ce71c7e13f97c4f421e38d32358804876baaee9a/packages/adapter/src/lib/adapter/adapter.ts#L884)

Start instance even if it disabled in config

***

### instance?

> `optional` **instance?**: `number`

Defined in: [adapter/src/lib/adapter/adapter.ts:886](https://github.com/ioBroker/ioBroker.js-controller/blob/ce71c7e13f97c4f421e38d32358804876baaee9a/packages/adapter/src/lib/adapter/adapter.ts#L886)

Instance number

***

### isInstall?

> `optional` **isInstall?**: `boolean`

Defined in: [adapter/src/lib/adapter/adapter.ts:880](https://github.com/ioBroker/ioBroker.js-controller/blob/ce71c7e13f97c4f421e38d32358804876baaee9a/packages/adapter/src/lib/adapter/adapter.ts#L880)

Is instance started with the `--install` flag

***

### log

> **log**: `object`

Defined in: [types-dev/config.d.ts:204](https://github.com/ioBroker/ioBroker.js-controller/blob/ce71c7e13f97c4f421e38d32358804876baaee9a/packages/types-dev/config.d.ts#L204)

Logging configuration

#### level

> **level**: [`LogLevel`](../type-aliases/LogLevel.md)

#### maxDays

> **maxDays**: `number`

#### noStdout

> **noStdout**: `boolean`

#### transport

> **transport**: `Record`\<`string`, `any`\>

#### Inherited from

`ioBroker.IoBrokerJson.log`

***

### multihostService

> **multihostService**: `object`

Defined in: [types-dev/config.d.ts:186](https://github.com/ioBroker/ioBroker.js-controller/blob/ce71c7e13f97c4f421e38d32358804876baaee9a/packages/types-dev/config.d.ts#L186)

Configuration of the multihost service used to connect several ioBroker hosts

#### enabled

> **enabled**: `boolean`

#### pairing?

> `optional` **pairing?**: `boolean`

Whether this host offers itself to be attached to a master: it announces itself via mDNS and
accepts the `join` command of a master over UDP 50005. Off when absent - ready-made images
switch it on, because only the image knows that a device is fresh. Switched off again by the
join, and without effect once the host uses a remote database.

#### password

> **password**: `string`

#### persist

> **persist**: `boolean`

#### secure

> **secure**: `boolean`

#### Inherited from

`ioBroker.IoBrokerJson.multihostService`

***

### objects

> **objects**: [`ObjectsDatabaseOptions`](ObjectsDatabaseOptions.md)

Defined in: [types-dev/config.d.ts:200](https://github.com/ioBroker/ioBroker.js-controller/blob/ce71c7e13f97c4f421e38d32358804876baaee9a/packages/types-dev/config.d.ts#L200)

Configuration of the objects database

#### Inherited from

`ioBroker.IoBrokerJson.objects`

***

### plugins

> **plugins**: `object`

Defined in: [types-dev/config.d.ts:215](https://github.com/ioBroker/ioBroker.js-controller/blob/ce71c7e13f97c4f421e38d32358804876baaee9a/packages/types-dev/config.d.ts#L215)

Controller plugins configuration keyed by plugin name

#### Index Signature

\[`pluginName`: `string`\]: `object`

#### Inherited from

`ioBroker.IoBrokerJson.plugins`

***

### states

> **states**: [`StatesDatabaseOptions`](StatesDatabaseOptions.md)

Defined in: [types-dev/config.d.ts:202](https://github.com/ioBroker/ioBroker.js-controller/blob/ce71c7e13f97c4f421e38d32358804876baaee9a/packages/types-dev/config.d.ts#L202)

Configuration of the states database

#### Inherited from

`ioBroker.IoBrokerJson.states`

***

### system

> **system**: `object`

Defined in: [types-dev/config.d.ts:155](https://github.com/ioBroker/ioBroker.js-controller/blob/ce71c7e13f97c4f421e38d32358804876baaee9a/packages/types-dev/config.d.ts#L155)

System-wide controller settings

#### // allowShellCommands

> **// allowShellCommands**: `string`

#### // checkDiskInterval

> **// checkDiskInterval**: `string`

#### // compact

> **// compact**: `string`

#### // memLimitError

> **// memLimitError**: `string`

#### // memLimitWarn

> **// memLimitWarn**: `string`

#### // statisticsInterval

> **// statisticsInterval**: `string`

#### allowShellCommands

> **allowShellCommands**: `boolean`

Allow execution of "shell" sendToHost commands

#### checkDiskInterval

> **checkDiskInterval**: `number`

Interval how often the disk size will be checked in ms

#### compact

> **compact**: `boolean`

Controller will try to start the instances as a part of the same process. No spawn will be done. Only by adapters that support it and have flag compact flag in io-package.json

#### dbLossTimeout?

> `optional` **dbLossTimeout?**: `number`

Stop all instances if the objects or states DB did not answer for this time in ms, until the DB answers again and the controller starts them. Absent: 60000 where the fence is on and both DBs are Redis Sentinel, else off. 0: off. Values below 5000 are ignored with a warning

#### fence?

> `optional` **fence?**: `boolean`

Whether adapters confirm their host after a DB reconnect before sending commands. Absent: only with more than one host

#### hostname

> **hostname**: `string`

If empty, determine use real hostname

#### instanceStartInterval

> **instanceStartInterval**: `number`

Interval to wait between multiple instances starts

#### memLimitError

> **memLimitError**: `number`

If the available RAM is below this threshold on adapter start, an error will be logged.

#### memLimitWarn

> **memLimitWarn**: `number`

If the available RAM is below this threshold on adapter start, a warning will be logged.

#### memoryLimitMB

> **memoryLimitMB**: `number`

Do not use more than memory limit mb by ioB process (0 to deactivate)

#### statisticsInterval

> **statisticsInterval**: `number`

Interval how often the counters for input/output in adapters and controller will be updated in ms

#### Inherited from

`ioBroker.IoBrokerJson.system`
