[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / ReadDirResult

# Interface: ReadDirResult

Defined in: [types-dev/index.d.ts:789](https://github.com/ioBroker/ioBroker.js-controller/blob/cc4e843e1d938adabba619d29a9868a47558dc8d/packages/types-dev/index.d.ts#L789)

Contains the return values of readDir

## Properties

### acl?

> `optional` **acl?**: [`EvaluatedFileACL`](EvaluatedFileACL.md)

Defined in: [types-dev/index.d.ts:799](https://github.com/ioBroker/ioBroker.js-controller/blob/cc4e843e1d938adabba619d29a9868a47558dc8d/packages/types-dev/index.d.ts#L799)

Access rights

***

### createdAt?

> `optional` **createdAt?**: `number`

Defined in: [types-dev/index.d.ts:803](https://github.com/ioBroker/ioBroker.js-controller/blob/cc4e843e1d938adabba619d29a9868a47558dc8d/packages/types-dev/index.d.ts#L803)

Date of creation

***

### file

> **file**: `string`

Defined in: [types-dev/index.d.ts:791](https://github.com/ioBroker/ioBroker.js-controller/blob/cc4e843e1d938adabba619d29a9868a47558dc8d/packages/types-dev/index.d.ts#L791)

Name of the file or directory

***

### isDir

> **isDir**: `boolean`

Defined in: [types-dev/index.d.ts:797](https://github.com/ioBroker/ioBroker.js-controller/blob/cc4e843e1d938adabba619d29a9868a47558dc8d/packages/types-dev/index.d.ts#L797)

Whether this is a directory or a file

***

### modifiedAt?

> `optional` **modifiedAt?**: `number`

Defined in: [types-dev/index.d.ts:801](https://github.com/ioBroker/ioBroker.js-controller/blob/cc4e843e1d938adabba619d29a9868a47558dc8d/packages/types-dev/index.d.ts#L801)

Date of last modification

***

### stats?

> `optional` **stats?**: `object`

Defined in: [types-dev/index.d.ts:793](https://github.com/ioBroker/ioBroker.js-controller/blob/cc4e843e1d938adabba619d29a9868a47558dc8d/packages/types-dev/index.d.ts#L793)

File system stats

#### size?

> `optional` **size?**: `number`
