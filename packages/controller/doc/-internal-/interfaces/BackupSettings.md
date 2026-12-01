[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / BackupSettings

# Interface: BackupSettings

Defined in: [types-dev/config.d.ts:240](https://github.com/ioBroker/ioBroker.js-controller/blob/cc4e843e1d938adabba619d29a9868a47558dc8d/packages/types-dev/config.d.ts#L240)

Settings of the backups created with `iobroker backup`

## Properties

### encryption?

> `optional` **encryption?**: [`BackupEncryptionSettings`](BackupEncryptionSettings.md)

Defined in: [types-dev/config.d.ts:242](https://github.com/ioBroker/ioBroker.js-controller/blob/cc4e843e1d938adabba619d29a9868a47558dc8d/packages/types-dev/config.d.ts#L242)

Encrypt every backup, also without `--encrypt`. Absent: backups are only encrypted with `--encrypt`
