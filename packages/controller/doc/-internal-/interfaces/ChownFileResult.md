[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / ChownFileResult

# Interface: ChownFileResult

Defined in: [types-dev/index.d.ts:825](https://github.com/ioBroker/ioBroker.js-controller/blob/e4ec16e0951ef8481f19ca39f0c848cf271ec797/packages/types-dev/index.d.ts#L825)

Contains the return values of chownFile

## Properties

### acl

> **acl**: [`EvaluatedFileACL`](EvaluatedFileACL.md)

Defined in: [types-dev/index.d.ts:837](https://github.com/ioBroker/ioBroker.js-controller/blob/e4ec16e0951ef8481f19ca39f0c848cf271ec797/packages/types-dev/index.d.ts#L837)

Access rights

***

### createdAt?

> `optional` **createdAt?**: `number`

Defined in: [types-dev/index.d.ts:841](https://github.com/ioBroker/ioBroker.js-controller/blob/e4ec16e0951ef8481f19ca39f0c848cf271ec797/packages/types-dev/index.d.ts#L841)

Date of creation

***

### file

> **file**: `string`

Defined in: [types-dev/index.d.ts:829](https://github.com/ioBroker/ioBroker.js-controller/blob/e4ec16e0951ef8481f19ca39f0c848cf271ec797/packages/types-dev/index.d.ts#L829)

Name of the file or directory

***

### isDir

> **isDir**: `boolean`

Defined in: [types-dev/index.d.ts:835](https://github.com/ioBroker/ioBroker.js-controller/blob/e4ec16e0951ef8481f19ca39f0c848cf271ec797/packages/types-dev/index.d.ts#L835)

Whether this is a directory or a file

***

### modifiedAt?

> `optional` **modifiedAt?**: `number`

Defined in: [types-dev/index.d.ts:839](https://github.com/ioBroker/ioBroker.js-controller/blob/e4ec16e0951ef8481f19ca39f0c848cf271ec797/packages/types-dev/index.d.ts#L839)

Date of last modification

***

### path

> **path**: `string`

Defined in: [types-dev/index.d.ts:827](https://github.com/ioBroker/ioBroker.js-controller/blob/e4ec16e0951ef8481f19ca39f0c848cf271ec797/packages/types-dev/index.d.ts#L827)

The parent directory of the processed file or directory

***

### stats?

> `optional` **stats?**: `object`

Defined in: [types-dev/index.d.ts:831](https://github.com/ioBroker/ioBroker.js-controller/blob/e4ec16e0951ef8481f19ca39f0c848cf271ec797/packages/types-dev/index.d.ts#L831)

File system stats

#### size?

> `optional` **size?**: `number`
