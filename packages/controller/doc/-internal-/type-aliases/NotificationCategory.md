[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / NotificationCategory

# Type Alias: NotificationCategory

> **NotificationCategory** = `object`

Defined in: [types-dev/objects.d.ts:1509](https://github.com/ioBroker/ioBroker.js-controller/blob/a751cd3223487e8fe29ca2ef599b8c56c2a54bcf/packages/types-dev/objects.d.ts#L1509)

## Properties

### category

> **category**: `"memIssues"` \| `"fsIoErrors"` \| `"noDiskSpace"` \| `"accessErrors"` \| `"nonExistingFileErrors"` \| `"remoteHostErrors"` \| `"restartLoop"` \| `"fileToJsonl"` \| `"automaticAdapterUpgradeFailed"` \| `"automaticAdapterUpgradeSuccessful"` \| `"blockedVersions"` \| `"databaseErrors"` \| `"securityIssues"` \| `"packageUpdates"` \| `"systemRebootRequired"` \| `"osUnsupported"` \| `"osOutdated"` \| `"diskSpaceIssues"` \| `string` & `object`

Defined in: [types-dev/objects.d.ts:1511](https://github.com/ioBroker/ioBroker.js-controller/blob/a751cd3223487e8fe29ca2ef599b8c56c2a54bcf/packages/types-dev/objects.d.ts#L1511)

The unique category identifier

***

### description

> **description**: [`Translated`](Translated.md)

Defined in: [types-dev/objects.d.ts:1534](https://github.com/ioBroker/ioBroker.js-controller/blob/a751cd3223487e8fe29ca2ef599b8c56c2a54bcf/packages/types-dev/objects.d.ts#L1534)

The human-readable category description

***

### limit

> **limit**: `number`

Defined in: [types-dev/objects.d.ts:1540](https://github.com/ioBroker/ioBroker.js-controller/blob/a751cd3223487e8fe29ca2ef599b8c56c2a54bcf/packages/types-dev/objects.d.ts#L1540)

Deletes older messages if more than the specified amount is present for this category

***

### name

> **name**: [`Translated`](Translated.md)

Defined in: [types-dev/objects.d.ts:1532](https://github.com/ioBroker/ioBroker.js-controller/blob/a751cd3223487e8fe29ca2ef599b8c56c2a54bcf/packages/types-dev/objects.d.ts#L1532)

The human-readable category name

***

### regex

> **regex**: `string`[]

Defined in: [types-dev/objects.d.ts:1538](https://github.com/ioBroker/ioBroker.js-controller/blob/a751cd3223487e8fe29ca2ef599b8c56c2a54bcf/packages/types-dev/objects.d.ts#L1538)

If a regex is specified, the js-controller will check error messages on adapter crashes against this regex and will generate a notification of this category

***

### severity

> **severity**: `"info"` \| `"notify"` \| `"alert"`

Defined in: [types-dev/objects.d.ts:1536](https://github.com/ioBroker/ioBroker.js-controller/blob/a751cd3223487e8fe29ca2ef599b8c56c2a54bcf/packages/types-dev/objects.d.ts#L1536)

Allows defining the severity of the notification with `info` being the lowest `notify` representing middle priority, `alert` representing high priority and often containing critical information
