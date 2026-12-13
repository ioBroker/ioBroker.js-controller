[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / ChownFileResult

# Interface: ChownFileResult

Defined in: [types-dev/index.d.ts:826](https://github.com/ioBroker/ioBroker.js-controller/blob/27c7c6d640409a23a631fb0ef86625ff2ce9d18e/packages/types-dev/index.d.ts#L826)

Contains the return values of chownFile

## Properties

### acl

> **acl**: [`EvaluatedFileACL`](EvaluatedFileACL.md)

Defined in: [types-dev/index.d.ts:838](https://github.com/ioBroker/ioBroker.js-controller/blob/27c7c6d640409a23a631fb0ef86625ff2ce9d18e/packages/types-dev/index.d.ts#L838)

Access rights

***

### createdAt?

> `optional` **createdAt?**: `number`

Defined in: [types-dev/index.d.ts:842](https://github.com/ioBroker/ioBroker.js-controller/blob/27c7c6d640409a23a631fb0ef86625ff2ce9d18e/packages/types-dev/index.d.ts#L842)

Date of creation

***

### file

> **file**: `string`

Defined in: [types-dev/index.d.ts:830](https://github.com/ioBroker/ioBroker.js-controller/blob/27c7c6d640409a23a631fb0ef86625ff2ce9d18e/packages/types-dev/index.d.ts#L830)

Name of the file or directory

***

### isDir

> **isDir**: `boolean`

Defined in: [types-dev/index.d.ts:836](https://github.com/ioBroker/ioBroker.js-controller/blob/27c7c6d640409a23a631fb0ef86625ff2ce9d18e/packages/types-dev/index.d.ts#L836)

Whether this is a directory or a file

***

### modifiedAt?

> `optional` **modifiedAt?**: `number`

Defined in: [types-dev/index.d.ts:840](https://github.com/ioBroker/ioBroker.js-controller/blob/27c7c6d640409a23a631fb0ef86625ff2ce9d18e/packages/types-dev/index.d.ts#L840)

Date of last modification

***

### path

> **path**: `string`

Defined in: [types-dev/index.d.ts:828](https://github.com/ioBroker/ioBroker.js-controller/blob/27c7c6d640409a23a631fb0ef86625ff2ce9d18e/packages/types-dev/index.d.ts#L828)

The parent directory of the processed file or directory

***

### stats?

> `optional` **stats?**: `object`

Defined in: [types-dev/index.d.ts:832](https://github.com/ioBroker/ioBroker.js-controller/blob/27c7c6d640409a23a631fb0ef86625ff2ce9d18e/packages/types-dev/index.d.ts#L832)

File system stats

#### size?

> `optional` **size?**: `number`
