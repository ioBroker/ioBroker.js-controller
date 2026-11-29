[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / BackupSettings

# Interface: BackupSettings

Defined in: [types-dev/config.d.ts:228](https://github.com/ioBroker/ioBroker.js-controller/blob/4102305350b83a0de96f523cb365955dc9d0d679/packages/types-dev/config.d.ts#L228)

Settings of the backups created with `iobroker backup`

## Properties

### encryption?

> `optional` **encryption?**: [`BackupEncryptionSettings`](BackupEncryptionSettings.md)

Defined in: [types-dev/config.d.ts:230](https://github.com/ioBroker/ioBroker.js-controller/blob/4102305350b83a0de96f523cb365955dc9d0d679/packages/types-dev/config.d.ts#L230)

Encrypt every backup, also without `--encrypt`. Absent: backups are only encrypted with `--encrypt`
