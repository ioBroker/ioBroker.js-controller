[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / BackupSettings

# Interface: BackupSettings

Defined in: [types-dev/config.d.ts:240](https://github.com/ioBroker/ioBroker.js-controller/blob/bb74b7aec96b56f4aa89c1ef108d8f8a50e3c9a0/packages/types-dev/config.d.ts#L240)

Settings of the backups created with `iobroker backup`

## Properties

### encryption?

> `optional` **encryption?**: [`BackupEncryptionSettings`](BackupEncryptionSettings.md)

Defined in: [types-dev/config.d.ts:242](https://github.com/ioBroker/ioBroker.js-controller/blob/bb74b7aec96b56f4aa89c1ef108d8f8a50e3c9a0/packages/types-dev/config.d.ts#L242)

Encrypt every backup, also without `--encrypt`. Absent: backups are only encrypted with `--encrypt`
