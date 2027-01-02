[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / StateObject

# Interface: StateObject

Defined in: [types-dev/objects.d.ts:1296](https://github.com/ioBroker/ioBroker.js-controller/blob/a751cd3223487e8fe29ca2ef599b8c56c2a54bcf/packages/types-dev/objects.d.ts#L1296)

## Extends

- [`BaseObject`](BaseObject.md)

## Properties

### \_id

> **\_id**: `string`

Defined in: [types-dev/objects.d.ts:1280](https://github.com/ioBroker/ioBroker.js-controller/blob/a751cd3223487e8fe29ca2ef599b8c56c2a54bcf/packages/types-dev/objects.d.ts#L1280)

The ID of this object

#### Inherited from

[`BaseObject`](BaseObject.md).[`_id`](BaseObject.md#_id)

***

### acl?

> `optional` **acl?**: [`StateACL`](StateACL.md)

Defined in: [types-dev/objects.d.ts:1299](https://github.com/ioBroker/ioBroker.js-controller/blob/a751cd3223487e8fe29ca2ef599b8c56c2a54bcf/packages/types-dev/objects.d.ts#L1299)

#### Overrides

[`BaseObject`](BaseObject.md).[`acl`](BaseObject.md#acl)

***

### common

> **common**: [`StateCommon`](StateCommon.md)

Defined in: [types-dev/objects.d.ts:1298](https://github.com/ioBroker/ioBroker.js-controller/blob/a751cd3223487e8fe29ca2ef599b8c56c2a54bcf/packages/types-dev/objects.d.ts#L1298)

#### Overrides

[`BaseObject`](BaseObject.md).[`common`](BaseObject.md#common)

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

### native

> **native**: `Record`\<`string`, `any`\>

Defined in: [types-dev/objects.d.ts:1284](https://github.com/ioBroker/ioBroker.js-controller/blob/a751cd3223487e8fe29ca2ef599b8c56c2a54bcf/packages/types-dev/objects.d.ts#L1284)

#### Inherited from

[`BaseObject`](BaseObject.md).[`native`](BaseObject.md#native)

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

### type

> **type**: `"state"`

Defined in: [types-dev/objects.d.ts:1297](https://github.com/ioBroker/ioBroker.js-controller/blob/a751cd3223487e8fe29ca2ef599b8c56c2a54bcf/packages/types-dev/objects.d.ts#L1297)

#### Overrides

[`BaseObject`](BaseObject.md).[`type`](BaseObject.md#type)

***

### user?

> `optional` **user?**: `` `system.user.${string}` ``

Defined in: [types-dev/objects.d.ts:1290](https://github.com/ioBroker/ioBroker.js-controller/blob/a751cd3223487e8fe29ca2ef599b8c56c2a54bcf/packages/types-dev/objects.d.ts#L1290)

The user who created or updated this object

#### Inherited from

[`BaseObject`](BaseObject.md).[`user`](BaseObject.md#user)
