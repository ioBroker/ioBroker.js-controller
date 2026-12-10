[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / BackupEncryptionSettings

# Interface: BackupEncryptionSettings

Defined in: [types-dev/config.d.ts:246](https://github.com/ioBroker/ioBroker.js-controller/blob/58836a063d083427d20ef0f4c98eccd417fe2ed5/packages/types-dev/config.d.ts#L246)

How backups are encrypted

## Properties

### mode

> **mode**: `"password"` \| `"publicKey"`

Defined in: [types-dev/config.d.ts:252](https://github.com/ioBroker/ioBroker.js-controller/blob/58836a063d083427d20ef0f4c98eccd417fe2ed5/packages/types-dev/config.d.ts#L252)

`password`: with a password, asked for or taken from `--password-file` or `IOB_BACKUP_PASSWORD`.
`publicKey`: with the public key below, without a password - for unattended backups. Only the private key,
which should not be kept on this host, can restore them.

***

### publicKey?

> `optional` **publicKey?**: `string`

Defined in: [types-dev/config.d.ts:254](https://github.com/ioBroker/ioBroker.js-controller/blob/58836a063d083427d20ef0f4c98eccd417fe2ed5/packages/types-dev/config.d.ts#L254)

The public key of `iobroker backup keygen`, needed for the mode `publicKey`
