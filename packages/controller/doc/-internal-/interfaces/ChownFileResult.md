[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / ChownFileResult

# Interface: ChownFileResult

Defined in: [types-dev/index.d.ts:725](https://github.com/ioBroker/ioBroker.js-controller/blob/48fdc9433018c36f579151b3da01a516ad07e01c/packages/types-dev/index.d.ts#L725)

Contains the return values of chownFile

## Properties

### acl

> **acl**: [`EvaluatedFileACL`](EvaluatedFileACL.md)

Defined in: [types-dev/index.d.ts:737](https://github.com/ioBroker/ioBroker.js-controller/blob/48fdc9433018c36f579151b3da01a516ad07e01c/packages/types-dev/index.d.ts#L737)

Access rights

***

### createdAt?

> `optional` **createdAt?**: `number`

Defined in: [types-dev/index.d.ts:741](https://github.com/ioBroker/ioBroker.js-controller/blob/48fdc9433018c36f579151b3da01a516ad07e01c/packages/types-dev/index.d.ts#L741)

Date of creation

***

### file

> **file**: `string`

Defined in: [types-dev/index.d.ts:729](https://github.com/ioBroker/ioBroker.js-controller/blob/48fdc9433018c36f579151b3da01a516ad07e01c/packages/types-dev/index.d.ts#L729)

Name of the file or directory

***

### isDir

> **isDir**: `boolean`

Defined in: [types-dev/index.d.ts:735](https://github.com/ioBroker/ioBroker.js-controller/blob/48fdc9433018c36f579151b3da01a516ad07e01c/packages/types-dev/index.d.ts#L735)

Whether this is a directory or a file

***

### modifiedAt?

> `optional` **modifiedAt?**: `number`

Defined in: [types-dev/index.d.ts:739](https://github.com/ioBroker/ioBroker.js-controller/blob/48fdc9433018c36f579151b3da01a516ad07e01c/packages/types-dev/index.d.ts#L739)

Date of last modification

***

### path

> **path**: `string`

Defined in: [types-dev/index.d.ts:727](https://github.com/ioBroker/ioBroker.js-controller/blob/48fdc9433018c36f579151b3da01a516ad07e01c/packages/types-dev/index.d.ts#L727)

The parent directory of the processed file or directory

***

### stats?

> `optional` **stats?**: `object`

Defined in: [types-dev/index.d.ts:731](https://github.com/ioBroker/ioBroker.js-controller/blob/48fdc9433018c36f579151b3da01a516ad07e01c/packages/types-dev/index.d.ts#L731)

File system stats

#### size?

> `optional` **size?**: `number`
