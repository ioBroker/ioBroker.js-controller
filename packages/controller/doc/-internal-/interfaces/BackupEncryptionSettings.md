[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / BackupEncryptionSettings

# Interface: BackupEncryptionSettings

Defined in: [types-dev/config.d.ts:255](https://github.com/ioBroker/ioBroker.js-controller/blob/04f51541b45c605699b09fd5313c1204a5cfc5d7/packages/types-dev/config.d.ts#L255)

How backups are encrypted

## Properties

### mode

> **mode**: `"password"` \| `"publicKey"`

Defined in: [types-dev/config.d.ts:261](https://github.com/ioBroker/ioBroker.js-controller/blob/04f51541b45c605699b09fd5313c1204a5cfc5d7/packages/types-dev/config.d.ts#L261)

`password`: with a password, asked for or taken from `--password-file` or `IOB_BACKUP_PASSWORD`.
`publicKey`: with the public key below, without a password - for unattended backups. Only the private key,
which should not be kept on this host, can restore them.

***

### publicKey?

> `optional` **publicKey?**: `string`

Defined in: [types-dev/config.d.ts:263](https://github.com/ioBroker/ioBroker.js-controller/blob/04f51541b45c605699b09fd5313c1204a5cfc5d7/packages/types-dev/config.d.ts#L263)

The public key of `iobroker backup keygen`, needed for the mode `publicKey`
