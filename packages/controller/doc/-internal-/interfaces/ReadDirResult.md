[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / ReadDirResult

# Interface: ReadDirResult

Defined in: [types-dev/index.d.ts:805](https://github.com/ioBroker/ioBroker.js-controller/blob/3d9e6cb046b8144b94377df0ad218493a8ed3b63/packages/types-dev/index.d.ts#L805)

Contains the return values of readDir

## Properties

### acl?

> `optional` **acl?**: [`EvaluatedFileACL`](EvaluatedFileACL.md)

Defined in: [types-dev/index.d.ts:815](https://github.com/ioBroker/ioBroker.js-controller/blob/3d9e6cb046b8144b94377df0ad218493a8ed3b63/packages/types-dev/index.d.ts#L815)

Access rights

***

### createdAt?

> `optional` **createdAt?**: `number`

Defined in: [types-dev/index.d.ts:819](https://github.com/ioBroker/ioBroker.js-controller/blob/3d9e6cb046b8144b94377df0ad218493a8ed3b63/packages/types-dev/index.d.ts#L819)

Date of creation

***

### file

> **file**: `string`

Defined in: [types-dev/index.d.ts:807](https://github.com/ioBroker/ioBroker.js-controller/blob/3d9e6cb046b8144b94377df0ad218493a8ed3b63/packages/types-dev/index.d.ts#L807)

Name of the file or directory

***

### isDir

> **isDir**: `boolean`

Defined in: [types-dev/index.d.ts:813](https://github.com/ioBroker/ioBroker.js-controller/blob/3d9e6cb046b8144b94377df0ad218493a8ed3b63/packages/types-dev/index.d.ts#L813)

Whether this is a directory or a file

***

### modifiedAt?

> `optional` **modifiedAt?**: `number`

Defined in: [types-dev/index.d.ts:817](https://github.com/ioBroker/ioBroker.js-controller/blob/3d9e6cb046b8144b94377df0ad218493a8ed3b63/packages/types-dev/index.d.ts#L817)

Date of last modification

***

### stats?

> `optional` **stats?**: `object`

Defined in: [types-dev/index.d.ts:809](https://github.com/ioBroker/ioBroker.js-controller/blob/3d9e6cb046b8144b94377df0ad218493a8ed3b63/packages/types-dev/index.d.ts#L809)

File system stats

#### size?

> `optional` **size?**: `number`
