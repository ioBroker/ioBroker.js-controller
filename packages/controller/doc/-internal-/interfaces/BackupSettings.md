[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / BackupSettings

# Interface: BackupSettings

Defined in: [types-dev/config.d.ts:240](https://github.com/ioBroker/ioBroker.js-controller/blob/854b5d110a12c51f18a38301a3e6ea46ce5f275d/packages/types-dev/config.d.ts#L240)

Settings of the backups created with `iobroker backup`

## Properties

### encryption?

> `optional` **encryption?**: [`BackupEncryptionSettings`](BackupEncryptionSettings.md)

Defined in: [types-dev/config.d.ts:242](https://github.com/ioBroker/ioBroker.js-controller/blob/854b5d110a12c51f18a38301a3e6ea46ce5f275d/packages/types-dev/config.d.ts#L242)

Encrypt every backup, also without `--encrypt`. Absent: backups are only encrypted with `--encrypt`

***

### restoreOnStart?

> `optional` **restoreOnStart?**: `boolean`

Defined in: [types-dev/config.d.ts:249](https://github.com/ioBroker/ioBroker.js-controller/blob/854b5d110a12c51f18a38301a3e6ea46ce5f275d/packages/types-dev/config.d.ts#L249)

Restore the newest backup from the folder `iobroker-restore` of a USB stick or of a drive below `/mnt` or `/media`
when the controller starts, as long as the system is fresh. Off when absent - ready-made images switch it on,
because only the image knows that a device is fresh. Switched off by the restore, and at the first start at
which the system is no longer fresh, so a stick plugged in later never overwrites a system that is set up.
