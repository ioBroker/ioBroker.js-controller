[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / ChownFileResult

# Interface: ChownFileResult

Defined in: [types-dev/index.d.ts:832](https://github.com/ioBroker/ioBroker.js-controller/blob/8ff21b4930f2a50c8075ff5b4ce9ea986b37aab8/packages/types-dev/index.d.ts#L832)

Contains the return values of chownFile

## Properties

### acl

> **acl**: [`EvaluatedFileACL`](EvaluatedFileACL.md)

Defined in: [types-dev/index.d.ts:844](https://github.com/ioBroker/ioBroker.js-controller/blob/8ff21b4930f2a50c8075ff5b4ce9ea986b37aab8/packages/types-dev/index.d.ts#L844)

Access rights

***

### createdAt?

> `optional` **createdAt?**: `number`

Defined in: [types-dev/index.d.ts:848](https://github.com/ioBroker/ioBroker.js-controller/blob/8ff21b4930f2a50c8075ff5b4ce9ea986b37aab8/packages/types-dev/index.d.ts#L848)

Date of creation

***

### file

> **file**: `string`

Defined in: [types-dev/index.d.ts:836](https://github.com/ioBroker/ioBroker.js-controller/blob/8ff21b4930f2a50c8075ff5b4ce9ea986b37aab8/packages/types-dev/index.d.ts#L836)

Name of the file or directory

***

### isDir

> **isDir**: `boolean`

Defined in: [types-dev/index.d.ts:842](https://github.com/ioBroker/ioBroker.js-controller/blob/8ff21b4930f2a50c8075ff5b4ce9ea986b37aab8/packages/types-dev/index.d.ts#L842)

Whether this is a directory or a file

***

### modifiedAt?

> `optional` **modifiedAt?**: `number`

Defined in: [types-dev/index.d.ts:846](https://github.com/ioBroker/ioBroker.js-controller/blob/8ff21b4930f2a50c8075ff5b4ce9ea986b37aab8/packages/types-dev/index.d.ts#L846)

Date of last modification

***

### path

> **path**: `string`

Defined in: [types-dev/index.d.ts:834](https://github.com/ioBroker/ioBroker.js-controller/blob/8ff21b4930f2a50c8075ff5b4ce9ea986b37aab8/packages/types-dev/index.d.ts#L834)

The parent directory of the processed file or directory

***

### stats?

> `optional` **stats?**: `object`

Defined in: [types-dev/index.d.ts:838](https://github.com/ioBroker/ioBroker.js-controller/blob/8ff21b4930f2a50c8075ff5b4ce9ea986b37aab8/packages/types-dev/index.d.ts#L838)

File system stats

#### size?

> `optional` **size?**: `number`
