[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / ReadDirResult

# Interface: ReadDirResult

Defined in: [types-dev/index.d.ts:698](https://github.com/ioBroker/ioBroker.js-controller/blob/48fdc9433018c36f579151b3da01a516ad07e01c/packages/types-dev/index.d.ts#L698)

Contains the return values of readDir

## Properties

### acl?

> `optional` **acl?**: [`EvaluatedFileACL`](EvaluatedFileACL.md)

Defined in: [types-dev/index.d.ts:708](https://github.com/ioBroker/ioBroker.js-controller/blob/48fdc9433018c36f579151b3da01a516ad07e01c/packages/types-dev/index.d.ts#L708)

Access rights

***

### createdAt?

> `optional` **createdAt?**: `number`

Defined in: [types-dev/index.d.ts:712](https://github.com/ioBroker/ioBroker.js-controller/blob/48fdc9433018c36f579151b3da01a516ad07e01c/packages/types-dev/index.d.ts#L712)

Date of creation

***

### file

> **file**: `string`

Defined in: [types-dev/index.d.ts:700](https://github.com/ioBroker/ioBroker.js-controller/blob/48fdc9433018c36f579151b3da01a516ad07e01c/packages/types-dev/index.d.ts#L700)

Name of the file or directory

***

### isDir

> **isDir**: `boolean`

Defined in: [types-dev/index.d.ts:706](https://github.com/ioBroker/ioBroker.js-controller/blob/48fdc9433018c36f579151b3da01a516ad07e01c/packages/types-dev/index.d.ts#L706)

Whether this is a directory or a file

***

### modifiedAt?

> `optional` **modifiedAt?**: `number`

Defined in: [types-dev/index.d.ts:710](https://github.com/ioBroker/ioBroker.js-controller/blob/48fdc9433018c36f579151b3da01a516ad07e01c/packages/types-dev/index.d.ts#L710)

Date of last modification

***

### stats?

> `optional` **stats?**: `object`

Defined in: [types-dev/index.d.ts:702](https://github.com/ioBroker/ioBroker.js-controller/blob/48fdc9433018c36f579151b3da01a516ad07e01c/packages/types-dev/index.d.ts#L702)

File system stats

#### size?

> `optional` **size?**: `number`
