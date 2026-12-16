[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / RepositoryJsonAdapterContent

# Interface: RepositoryJsonAdapterContent

Defined in: [types-dev/objects.d.ts:1368](https://github.com/ioBroker/ioBroker.js-controller/blob/14988f49e1c357147861d4e7bbbedb0d95cabe69/packages/types-dev/objects.d.ts#L1368)

## Indexable

> \[`other`: `string`\]: `unknown`

Other Adapter related properties, not important for this implementation

## Properties

### blockedVersions

> **blockedVersions**: `string`[]

Defined in: [types-dev/objects.d.ts:1374](https://github.com/ioBroker/ioBroker.js-controller/blob/14988f49e1c357147861d4e7bbbedb0d95cabe69/packages/types-dev/objects.d.ts#L1374)

Array of blocked versions, each entry represents a semver range

***

### dependencies

> **dependencies**: [`Dependencies`](../type-aliases/Dependencies.md)

Defined in: [types-dev/objects.d.ts:1399](https://github.com/ioBroker/ioBroker.js-controller/blob/14988f49e1c357147861d4e7bbbedb0d95cabe69/packages/types-dev/objects.d.ts#L1399)

A record of ioBroker adapters (including "js-controller") and version ranges which are required for this adapter on the same host.

***

### globalDependencies

> **globalDependencies**: [`Dependencies`](../type-aliases/Dependencies.md)

Defined in: [types-dev/objects.d.ts:1401](https://github.com/ioBroker/ioBroker.js-controller/blob/14988f49e1c357147861d4e7bbbedb0d95cabe69/packages/types-dev/objects.d.ts#L1401)

A record of ioBroker adapters (including "js-controller") and version ranges which are required for this adapter in the whole system.

***

### icon?

> `optional` **icon?**: `string`

Defined in: [types-dev/objects.d.ts:1393](https://github.com/ioBroker/ioBroker.js-controller/blob/14988f49e1c357147861d4e7bbbedb0d95cabe69/packages/types-dev/objects.d.ts#L1393)

Adapter icon

***

### licenses?

> `optional` **licenses?**: `object`[]

Defined in: [types-dev/objects.d.ts:1386](https://github.com/ioBroker/ioBroker.js-controller/blob/14988f49e1c357147861d4e7bbbedb0d95cabe69/packages/types-dev/objects.d.ts#L1386)

List of licenses

#### type

> **type**: `string`

#### url

> **url**: `string`

***

### meta

> **meta**: `string`

Defined in: [types-dev/objects.d.ts:1384](https://github.com/ioBroker/ioBroker.js-controller/blob/14988f49e1c357147861d4e7bbbedb0d95cabe69/packages/types-dev/objects.d.ts#L1384)

Link to package

***

### name

> **name**: `string`

Defined in: [types-dev/objects.d.ts:1370](https://github.com/ioBroker/ioBroker.js-controller/blob/14988f49e1c357147861d4e7bbbedb0d95cabe69/packages/types-dev/objects.d.ts#L1370)

Adapter name

***

### news

> **news**: `object`

Defined in: [types-dev/objects.d.ts:1397](https://github.com/ioBroker/ioBroker.js-controller/blob/14988f49e1c357147861d4e7bbbedb0d95cabe69/packages/types-dev/objects.d.ts#L1397)

History

#### Index Signature

\[`version`: `string`\]: [`Translated`](../type-aliases/Translated.md)

***

### packetName?

> `optional` **packetName?**: `string`

Defined in: [types-dev/objects.d.ts:1382](https://github.com/ioBroker/ioBroker.js-controller/blob/14988f49e1c357147861d4e7bbbedb0d95cabe69/packages/types-dev/objects.d.ts#L1382)

If given, the packet name differs from the adapter name, e.g. because it is a scoped package

***

### processed?

> `optional` **processed?**: `boolean`

Defined in: [types-dev/objects.d.ts:1395](https://github.com/ioBroker/ioBroker.js-controller/blob/14988f49e1c357147861d4e7bbbedb0d95cabe69/packages/types-dev/objects.d.ts#L1395)

Internally used flag

***

### published?

> `optional` **published?**: `string`

Defined in: [types-dev/objects.d.ts:1388](https://github.com/ioBroker/ioBroker.js-controller/blob/14988f49e1c357147861d4e7bbbedb0d95cabe69/packages/types-dev/objects.d.ts#L1388)

Normally by admin is a ISO string with published date

***

### ~~unsafePerm?~~

> `optional` **unsafePerm?**: `boolean`

Defined in: [types-dev/objects.d.ts:1380](https://github.com/ioBroker/ioBroker.js-controller/blob/14988f49e1c357147861d4e7bbbedb0d95cabe69/packages/types-dev/objects.d.ts#L1380)

If true, the package was installed with the `--unsafe-perm` flag

#### Deprecated

has no effect since js-controller 8: npm 7 and later do not know the flag, npm 12 refuses it

***

### url?

> `optional` **url?**: `string`

Defined in: [types-dev/objects.d.ts:1391](https://github.com/ioBroker/ioBroker.js-controller/blob/14988f49e1c357147861d4e7bbbedb0d95cabe69/packages/types-dev/objects.d.ts#L1391)

Link to adapter repo

***

### version

> **version**: `string`

Defined in: [types-dev/objects.d.ts:1372](https://github.com/ioBroker/ioBroker.js-controller/blob/14988f49e1c357147861d4e7bbbedb0d95cabe69/packages/types-dev/objects.d.ts#L1372)

Newest available version
