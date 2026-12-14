[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / ReadDirResult

# Interface: ReadDirResult

Defined in: [types-dev/index.d.ts:800](https://github.com/ioBroker/ioBroker.js-controller/blob/db6f9887322fd09147fc96fcd5bca86084ddfdbc/packages/types-dev/index.d.ts#L800)

Contains the return values of readDir

## Properties

### acl?

> `optional` **acl?**: [`EvaluatedFileACL`](EvaluatedFileACL.md)

Defined in: [types-dev/index.d.ts:810](https://github.com/ioBroker/ioBroker.js-controller/blob/db6f9887322fd09147fc96fcd5bca86084ddfdbc/packages/types-dev/index.d.ts#L810)

Access rights

***

### createdAt?

> `optional` **createdAt?**: `number`

Defined in: [types-dev/index.d.ts:814](https://github.com/ioBroker/ioBroker.js-controller/blob/db6f9887322fd09147fc96fcd5bca86084ddfdbc/packages/types-dev/index.d.ts#L814)

Date of creation

***

### file

> **file**: `string`

Defined in: [types-dev/index.d.ts:802](https://github.com/ioBroker/ioBroker.js-controller/blob/db6f9887322fd09147fc96fcd5bca86084ddfdbc/packages/types-dev/index.d.ts#L802)

Name of the file or directory

***

### isDir

> **isDir**: `boolean`

Defined in: [types-dev/index.d.ts:808](https://github.com/ioBroker/ioBroker.js-controller/blob/db6f9887322fd09147fc96fcd5bca86084ddfdbc/packages/types-dev/index.d.ts#L808)

Whether this is a directory or a file

***

### modifiedAt?

> `optional` **modifiedAt?**: `number`

Defined in: [types-dev/index.d.ts:812](https://github.com/ioBroker/ioBroker.js-controller/blob/db6f9887322fd09147fc96fcd5bca86084ddfdbc/packages/types-dev/index.d.ts#L812)

Date of last modification

***

### stats?

> `optional` **stats?**: `object`

Defined in: [types-dev/index.d.ts:804](https://github.com/ioBroker/ioBroker.js-controller/blob/db6f9887322fd09147fc96fcd5bca86084ddfdbc/packages/types-dev/index.d.ts#L804)

File system stats

#### size?

> `optional` **size?**: `number`
