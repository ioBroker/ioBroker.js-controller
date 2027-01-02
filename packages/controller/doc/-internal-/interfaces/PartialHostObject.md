[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / PartialHostObject

# Interface: PartialHostObject

Defined in: [types-dev/objects.d.ts:1581](https://github.com/ioBroker/ioBroker.js-controller/blob/a751cd3223487e8fe29ca2ef599b8c56c2a54bcf/packages/types-dev/objects.d.ts#L1581)

## Extends

- `Partial`\<`Omit`\<[`HostObject`](HostObject.md), `"common"` \| `"native"`\>\>

## Properties

### \_id?

> `optional` **\_id?**: `` `system.host.${string}` ``

Defined in: [types-dev/objects.d.ts:1575](https://github.com/ioBroker/ioBroker.js-controller/blob/a751cd3223487e8fe29ca2ef599b8c56c2a54bcf/packages/types-dev/objects.d.ts#L1575)

The ID of this object

#### Inherited from

[`HostObject`](HostObject.md).[`_id`](HostObject.md#_id)

***

### acl?

> `optional` **acl?**: [`ObjectACL`](ObjectACL.md)

Defined in: [types-dev/objects.d.ts:1287](https://github.com/ioBroker/ioBroker.js-controller/blob/a751cd3223487e8fe29ca2ef599b8c56c2a54bcf/packages/types-dev/objects.d.ts#L1287)

#### Inherited from

[`BaseObject`](BaseObject.md).[`acl`](BaseObject.md#acl)

***

### common?

> `optional` **common?**: `Partial`\<[`HostCommon`](HostCommon.md)\>

Defined in: [types-dev/objects.d.ts:1582](https://github.com/ioBroker/ioBroker.js-controller/blob/a751cd3223487e8fe29ca2ef599b8c56c2a54bcf/packages/types-dev/objects.d.ts#L1582)

***

### enums?

> `optional` **enums?**: `Record`\<`string`, `string` \| [`Translated`](../type-aliases/Translated.md)\>

Defined in: [types-dev/objects.d.ts:1286](https://github.com/ioBroker/ioBroker.js-controller/blob/a751cd3223487e8fe29ca2ef599b8c56c2a54bcf/packages/types-dev/objects.d.ts#L1286)

#### Inherited from

[`BaseObject`](BaseObject.md).[`enums`](BaseObject.md#enums)

***

### from?

> `optional` **from?**: `string`

Defined in: [types-dev/objects.d.ts:1288](https://github.com/ioBroker/ioBroker.js-controller/blob/a751cd3223487e8fe29ca2ef599b8c56c2a54bcf/packages/types-dev/objects.d.ts#L1288)

#### Inherited from

[`BaseObject`](BaseObject.md).[`from`](BaseObject.md#from)

***

### native?

> `optional` **native?**: `Partial`\<[`HostNative`](HostNative.md)\>

Defined in: [types-dev/objects.d.ts:1583](https://github.com/ioBroker/ioBroker.js-controller/blob/a751cd3223487e8fe29ca2ef599b8c56c2a54bcf/packages/types-dev/objects.d.ts#L1583)

***

### nonEdit?

> `optional` **nonEdit?**: [`NonEditable`](NonEditable.md)

Defined in: [types-dev/objects.d.ts:1293](https://github.com/ioBroker/ioBroker.js-controller/blob/a751cd3223487e8fe29ca2ef599b8c56c2a54bcf/packages/types-dev/objects.d.ts#L1293)

These properties can only be edited if the correct password is provided

#### Inherited from

[`BaseObject`](BaseObject.md).[`nonEdit`](BaseObject.md#nonedit)

***

### ts?

> `optional` **ts?**: `number`

Defined in: [types-dev/objects.d.ts:1291](https://github.com/ioBroker/ioBroker.js-controller/blob/a751cd3223487e8fe29ca2ef599b8c56c2a54bcf/packages/types-dev/objects.d.ts#L1291)

#### Inherited from

[`BaseObject`](BaseObject.md).[`ts`](BaseObject.md#ts)

***

### type?

> `optional` **type?**: `"host"`

Defined in: [types-dev/objects.d.ts:1576](https://github.com/ioBroker/ioBroker.js-controller/blob/a751cd3223487e8fe29ca2ef599b8c56c2a54bcf/packages/types-dev/objects.d.ts#L1576)

#### Inherited from

[`HostObject`](HostObject.md).[`type`](HostObject.md#type)

***

### user?

> `optional` **user?**: `` `system.user.${string}` ``

Defined in: [types-dev/objects.d.ts:1290](https://github.com/ioBroker/ioBroker.js-controller/blob/a751cd3223487e8fe29ca2ef599b8c56c2a54bcf/packages/types-dev/objects.d.ts#L1290)

The user who created or updated this object

#### Inherited from

[`BaseObject`](BaseObject.md).[`user`](BaseObject.md#user)
