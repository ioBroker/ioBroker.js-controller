[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / GroupObject

# Interface: GroupObject

Defined in: [types-dev/objects.d.ts:1470](https://github.com/ioBroker/ioBroker.js-controller/blob/e1c792dd10007f3969d1bc1edb508a7fe23bd463/packages/types-dev/objects.d.ts#L1470)

## Extends

- [`BaseObject`](BaseObject.md)

## Properties

### \_id

> **\_id**: `` `system.group.${string}` ``

Defined in: [types-dev/objects.d.ts:1471](https://github.com/ioBroker/ioBroker.js-controller/blob/e1c792dd10007f3969d1bc1edb508a7fe23bd463/packages/types-dev/objects.d.ts#L1471)

The ID of this object

#### Overrides

[`BaseObject`](BaseObject.md).[`_id`](BaseObject.md#_id)

***

### acl?

> `optional` **acl?**: [`ObjectACL`](ObjectACL.md)

Defined in: [types-dev/objects.d.ts:1161](https://github.com/ioBroker/ioBroker.js-controller/blob/e1c792dd10007f3969d1bc1edb508a7fe23bd463/packages/types-dev/objects.d.ts#L1161)

#### Inherited from

[`BaseObject`](BaseObject.md).[`acl`](BaseObject.md#acl)

***

### common

> **common**: [`GroupCommon`](GroupCommon.md)

Defined in: [types-dev/objects.d.ts:1473](https://github.com/ioBroker/ioBroker.js-controller/blob/e1c792dd10007f3969d1bc1edb508a7fe23bd463/packages/types-dev/objects.d.ts#L1473)

#### Overrides

[`BaseObject`](BaseObject.md).[`common`](BaseObject.md#common)

***

### enums?

> `optional` **enums?**: `Record`\<`string`, `string` \| [`Translated`](../type-aliases/Translated.md)\>

Defined in: [types-dev/objects.d.ts:1160](https://github.com/ioBroker/ioBroker.js-controller/blob/e1c792dd10007f3969d1bc1edb508a7fe23bd463/packages/types-dev/objects.d.ts#L1160)

#### Inherited from

[`BaseObject`](BaseObject.md).[`enums`](BaseObject.md#enums)

***

### from?

> `optional` **from?**: `string`

Defined in: [types-dev/objects.d.ts:1162](https://github.com/ioBroker/ioBroker.js-controller/blob/e1c792dd10007f3969d1bc1edb508a7fe23bd463/packages/types-dev/objects.d.ts#L1162)

#### Inherited from

[`BaseObject`](BaseObject.md).[`from`](BaseObject.md#from)

***

### native

> **native**: `Record`\<`string`, `any`\>

Defined in: [types-dev/objects.d.ts:1158](https://github.com/ioBroker/ioBroker.js-controller/blob/e1c792dd10007f3969d1bc1edb508a7fe23bd463/packages/types-dev/objects.d.ts#L1158)

#### Inherited from

[`BaseObject`](BaseObject.md).[`native`](BaseObject.md#native)

***

### nonEdit?

> `optional` **nonEdit?**: [`NonEditable`](NonEditable.md)

Defined in: [types-dev/objects.d.ts:1167](https://github.com/ioBroker/ioBroker.js-controller/blob/e1c792dd10007f3969d1bc1edb508a7fe23bd463/packages/types-dev/objects.d.ts#L1167)

These properties can only be edited if the correct password is provided

#### Inherited from

[`BaseObject`](BaseObject.md).[`nonEdit`](BaseObject.md#nonedit)

***

### ts?

> `optional` **ts?**: `number`

Defined in: [types-dev/objects.d.ts:1165](https://github.com/ioBroker/ioBroker.js-controller/blob/e1c792dd10007f3969d1bc1edb508a7fe23bd463/packages/types-dev/objects.d.ts#L1165)

#### Inherited from

[`BaseObject`](BaseObject.md).[`ts`](BaseObject.md#ts)

***

### type

> **type**: `"group"`

Defined in: [types-dev/objects.d.ts:1472](https://github.com/ioBroker/ioBroker.js-controller/blob/e1c792dd10007f3969d1bc1edb508a7fe23bd463/packages/types-dev/objects.d.ts#L1472)

#### Overrides

[`BaseObject`](BaseObject.md).[`type`](BaseObject.md#type)

***

### user?

> `optional` **user?**: `` `system.user.${string}` ``

Defined in: [types-dev/objects.d.ts:1164](https://github.com/ioBroker/ioBroker.js-controller/blob/e1c792dd10007f3969d1bc1edb508a7fe23bd463/packages/types-dev/objects.d.ts#L1164)

The user who created or updated this object

#### Inherited from

[`BaseObject`](BaseObject.md).[`user`](BaseObject.md#user)
