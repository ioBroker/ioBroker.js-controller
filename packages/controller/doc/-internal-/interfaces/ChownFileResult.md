[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / ChownFileResult

# Interface: ChownFileResult

Defined in: [types-dev/index.d.ts:820](https://github.com/ioBroker/ioBroker.js-controller/blob/a3f6cec7d4354ce3ceaa301751a9641ba9c3b33a/packages/types-dev/index.d.ts#L820)

Contains the return values of chownFile

## Properties

### acl

> **acl**: [`EvaluatedFileACL`](EvaluatedFileACL.md)

Defined in: [types-dev/index.d.ts:832](https://github.com/ioBroker/ioBroker.js-controller/blob/a3f6cec7d4354ce3ceaa301751a9641ba9c3b33a/packages/types-dev/index.d.ts#L832)

Access rights

***

### createdAt?

> `optional` **createdAt?**: `number`

Defined in: [types-dev/index.d.ts:836](https://github.com/ioBroker/ioBroker.js-controller/blob/a3f6cec7d4354ce3ceaa301751a9641ba9c3b33a/packages/types-dev/index.d.ts#L836)

Date of creation

***

### file

> **file**: `string`

Defined in: [types-dev/index.d.ts:824](https://github.com/ioBroker/ioBroker.js-controller/blob/a3f6cec7d4354ce3ceaa301751a9641ba9c3b33a/packages/types-dev/index.d.ts#L824)

Name of the file or directory

***

### isDir

> **isDir**: `boolean`

Defined in: [types-dev/index.d.ts:830](https://github.com/ioBroker/ioBroker.js-controller/blob/a3f6cec7d4354ce3ceaa301751a9641ba9c3b33a/packages/types-dev/index.d.ts#L830)

Whether this is a directory or a file

***

### modifiedAt?

> `optional` **modifiedAt?**: `number`

Defined in: [types-dev/index.d.ts:834](https://github.com/ioBroker/ioBroker.js-controller/blob/a3f6cec7d4354ce3ceaa301751a9641ba9c3b33a/packages/types-dev/index.d.ts#L834)

Date of last modification

***

### path

> **path**: `string`

Defined in: [types-dev/index.d.ts:822](https://github.com/ioBroker/ioBroker.js-controller/blob/a3f6cec7d4354ce3ceaa301751a9641ba9c3b33a/packages/types-dev/index.d.ts#L822)

The parent directory of the processed file or directory

***

### stats?

> `optional` **stats?**: `object`

Defined in: [types-dev/index.d.ts:826](https://github.com/ioBroker/ioBroker.js-controller/blob/a3f6cec7d4354ce3ceaa301751a9641ba9c3b33a/packages/types-dev/index.d.ts#L826)

File system stats

#### size?

> `optional` **size?**: `number`
