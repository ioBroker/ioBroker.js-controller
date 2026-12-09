[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / RepositoryJsonAdapterContent

# Interface: RepositoryJsonAdapterContent

Defined in: [types-dev/objects.d.ts:1193](https://github.com/ioBroker/ioBroker.js-controller/blob/e31a50df16a243607870c548c8f90f43129f59a8/packages/types-dev/objects.d.ts#L1193)

## Indexable

> \[`other`: `string`\]: `unknown`

Other Adapter related properties, not important for this implementation

## Properties

### blockedVersions

> **blockedVersions**: `string`[]

Defined in: [types-dev/objects.d.ts:1199](https://github.com/ioBroker/ioBroker.js-controller/blob/e31a50df16a243607870c548c8f90f43129f59a8/packages/types-dev/objects.d.ts#L1199)

Array of blocked versions, each entry represents a semver range

***

### dependencies

> **dependencies**: [`Dependencies`](../type-aliases/Dependencies.md)

Defined in: [types-dev/objects.d.ts:1224](https://github.com/ioBroker/ioBroker.js-controller/blob/e31a50df16a243607870c548c8f90f43129f59a8/packages/types-dev/objects.d.ts#L1224)

A record of ioBroker adapters (including "js-controller") and version ranges which are required for this adapter on the same host.

***

### globalDependencies

> **globalDependencies**: [`Dependencies`](../type-aliases/Dependencies.md)

Defined in: [types-dev/objects.d.ts:1226](https://github.com/ioBroker/ioBroker.js-controller/blob/e31a50df16a243607870c548c8f90f43129f59a8/packages/types-dev/objects.d.ts#L1226)

A record of ioBroker adapters (including "js-controller") and version ranges which are required for this adapter in the whole system.

***

### icon?

> `optional` **icon?**: `string`

Defined in: [types-dev/objects.d.ts:1218](https://github.com/ioBroker/ioBroker.js-controller/blob/e31a50df16a243607870c548c8f90f43129f59a8/packages/types-dev/objects.d.ts#L1218)

Adapter icon

***

### licenses?

> `optional` **licenses?**: `object`[]

Defined in: [types-dev/objects.d.ts:1211](https://github.com/ioBroker/ioBroker.js-controller/blob/e31a50df16a243607870c548c8f90f43129f59a8/packages/types-dev/objects.d.ts#L1211)

List of licenses

#### type

> **type**: `string`

#### url

> **url**: `string`

***

### meta

> **meta**: `string`

Defined in: [types-dev/objects.d.ts:1209](https://github.com/ioBroker/ioBroker.js-controller/blob/e31a50df16a243607870c548c8f90f43129f59a8/packages/types-dev/objects.d.ts#L1209)

Link to package

***

### name

> **name**: `string`

Defined in: [types-dev/objects.d.ts:1195](https://github.com/ioBroker/ioBroker.js-controller/blob/e31a50df16a243607870c548c8f90f43129f59a8/packages/types-dev/objects.d.ts#L1195)

Adapter name

***

### news

> **news**: `object`

Defined in: [types-dev/objects.d.ts:1222](https://github.com/ioBroker/ioBroker.js-controller/blob/e31a50df16a243607870c548c8f90f43129f59a8/packages/types-dev/objects.d.ts#L1222)

History

#### Index Signature

\[`version`: `string`\]: [`Translated`](../type-aliases/Translated.md)

***

### packetName?

> `optional` **packetName?**: `string`

Defined in: [types-dev/objects.d.ts:1207](https://github.com/ioBroker/ioBroker.js-controller/blob/e31a50df16a243607870c548c8f90f43129f59a8/packages/types-dev/objects.d.ts#L1207)

If given, the packet name differs from the adapter name, e.g. because it is a scoped package

***

### processed?

> `optional` **processed?**: `boolean`

Defined in: [types-dev/objects.d.ts:1220](https://github.com/ioBroker/ioBroker.js-controller/blob/e31a50df16a243607870c548c8f90f43129f59a8/packages/types-dev/objects.d.ts#L1220)

Internally used flag

***

### published?

> `optional` **published?**: `string`

Defined in: [types-dev/objects.d.ts:1213](https://github.com/ioBroker/ioBroker.js-controller/blob/e31a50df16a243607870c548c8f90f43129f59a8/packages/types-dev/objects.d.ts#L1213)

Normally by admin is a ISO string with published date

***

### ~~unsafePerm?~~

> `optional` **unsafePerm?**: `boolean`

Defined in: [types-dev/objects.d.ts:1205](https://github.com/ioBroker/ioBroker.js-controller/blob/e31a50df16a243607870c548c8f90f43129f59a8/packages/types-dev/objects.d.ts#L1205)

If true, the package was installed with the `--unsafe-perm` flag

#### Deprecated

has no effect since js-controller 8: npm 7 and later do not know the flag, npm 12 refuses it

***

### url?

> `optional` **url?**: `string`

Defined in: [types-dev/objects.d.ts:1216](https://github.com/ioBroker/ioBroker.js-controller/blob/e31a50df16a243607870c548c8f90f43129f59a8/packages/types-dev/objects.d.ts#L1216)

Link to adapter repo

***

### version

> **version**: `string`

Defined in: [types-dev/objects.d.ts:1197](https://github.com/ioBroker/ioBroker.js-controller/blob/e31a50df16a243607870c548c8f90f43129f59a8/packages/types-dev/objects.d.ts#L1197)

Newest available version
