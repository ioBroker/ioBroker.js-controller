[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / AuditLogSettings

# Interface: AuditLogSettings

Defined in: [types-dev/config.d.ts:232](https://github.com/ioBroker/ioBroker.js-controller/blob/ce71c7e13f97c4f421e38d32358804876baaee9a/packages/types-dev/config.d.ts#L232)

Settings of the audit log, which records the installations, updates and deletions of adapters and instances

## Properties

### enabled?

> `optional` **enabled?**: `boolean`

Defined in: [types-dev/config.d.ts:234](https://github.com/ioBroker/ioBroker.js-controller/blob/ce71c7e13f97c4f421e38d32358804876baaee9a/packages/types-dev/config.d.ts#L234)

Log anything at all. Absent: true

***

### retentionDays?

> `optional` **retentionDays?**: `number`

Defined in: [types-dev/config.d.ts:238](https://github.com/ioBroker/ioBroker.js-controller/blob/ce71c7e13f97c4f421e38d32358804876baaee9a/packages/types-dev/config.d.ts#L238)

Delete the entries of days older than this. Absent: 365

***

### settings?

> `optional` **settings?**: `boolean`

Defined in: [types-dev/config.d.ts:236](https://github.com/ioBroker/ioBroker.js-controller/blob/ce71c7e13f97c4f421e38d32358804876baaee9a/packages/types-dev/config.d.ts#L236)

Also log the changed settings of instances (`native` and the settings of `common`), secrets masked. Absent: true
