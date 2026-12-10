[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / ReadDirResult

# Interface: ReadDirResult

Defined in: [types-dev/index.d.ts:798](https://github.com/ioBroker/ioBroker.js-controller/blob/58836a063d083427d20ef0f4c98eccd417fe2ed5/packages/types-dev/index.d.ts#L798)

Contains the return values of readDir

## Properties

### acl?

> `optional` **acl?**: [`EvaluatedFileACL`](EvaluatedFileACL.md)

Defined in: [types-dev/index.d.ts:808](https://github.com/ioBroker/ioBroker.js-controller/blob/58836a063d083427d20ef0f4c98eccd417fe2ed5/packages/types-dev/index.d.ts#L808)

Access rights

***

### createdAt?

> `optional` **createdAt?**: `number`

Defined in: [types-dev/index.d.ts:812](https://github.com/ioBroker/ioBroker.js-controller/blob/58836a063d083427d20ef0f4c98eccd417fe2ed5/packages/types-dev/index.d.ts#L812)

Date of creation

***

### file

> **file**: `string`

Defined in: [types-dev/index.d.ts:800](https://github.com/ioBroker/ioBroker.js-controller/blob/58836a063d083427d20ef0f4c98eccd417fe2ed5/packages/types-dev/index.d.ts#L800)

Name of the file or directory

***

### isDir

> **isDir**: `boolean`

Defined in: [types-dev/index.d.ts:806](https://github.com/ioBroker/ioBroker.js-controller/blob/58836a063d083427d20ef0f4c98eccd417fe2ed5/packages/types-dev/index.d.ts#L806)

Whether this is a directory or a file

***

### modifiedAt?

> `optional` **modifiedAt?**: `number`

Defined in: [types-dev/index.d.ts:810](https://github.com/ioBroker/ioBroker.js-controller/blob/58836a063d083427d20ef0f4c98eccd417fe2ed5/packages/types-dev/index.d.ts#L810)

Date of last modification

***

### stats?

> `optional` **stats?**: `object`

Defined in: [types-dev/index.d.ts:802](https://github.com/ioBroker/ioBroker.js-controller/blob/58836a063d083427d20ef0f4c98eccd417fe2ed5/packages/types-dev/index.d.ts#L802)

File system stats

#### size?

> `optional` **size?**: `number`
