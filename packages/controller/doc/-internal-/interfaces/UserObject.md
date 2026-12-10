[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / UserObject

# Interface: UserObject

Defined in: [types-dev/objects.d.ts:1406](https://github.com/ioBroker/ioBroker.js-controller/blob/58836a063d083427d20ef0f4c98eccd417fe2ed5/packages/types-dev/objects.d.ts#L1406)

## Extends

- [`BaseObject`](BaseObject.md)

## Properties

### \_id

> **\_id**: `` `system.user.${string}` ``

Defined in: [types-dev/objects.d.ts:1407](https://github.com/ioBroker/ioBroker.js-controller/blob/58836a063d083427d20ef0f4c98eccd417fe2ed5/packages/types-dev/objects.d.ts#L1407)

The ID of this object

#### Overrides

[`BaseObject`](BaseObject.md).[`_id`](BaseObject.md#_id)

***

### acl?

> `optional` **acl?**: [`ObjectACL`](ObjectACL.md)

Defined in: [types-dev/objects.d.ts:1107](https://github.com/ioBroker/ioBroker.js-controller/blob/58836a063d083427d20ef0f4c98eccd417fe2ed5/packages/types-dev/objects.d.ts#L1107)

#### Inherited from

[`BaseObject`](BaseObject.md).[`acl`](BaseObject.md#acl)

***

### common

> **common**: [`UserCommon`](UserCommon.md)

Defined in: [types-dev/objects.d.ts:1409](https://github.com/ioBroker/ioBroker.js-controller/blob/58836a063d083427d20ef0f4c98eccd417fe2ed5/packages/types-dev/objects.d.ts#L1409)

#### Overrides

[`BaseObject`](BaseObject.md).[`common`](BaseObject.md#common)

***

### enums?

> `optional` **enums?**: `Record`\<`string`, `string` \| [`Translated`](../type-aliases/Translated.md)\>

Defined in: [types-dev/objects.d.ts:1106](https://github.com/ioBroker/ioBroker.js-controller/blob/58836a063d083427d20ef0f4c98eccd417fe2ed5/packages/types-dev/objects.d.ts#L1106)

#### Inherited from

[`BaseObject`](BaseObject.md).[`enums`](BaseObject.md#enums)

***

### from?

> `optional` **from?**: `string`

Defined in: [types-dev/objects.d.ts:1108](https://github.com/ioBroker/ioBroker.js-controller/blob/58836a063d083427d20ef0f4c98eccd417fe2ed5/packages/types-dev/objects.d.ts#L1108)

#### Inherited from

[`BaseObject`](BaseObject.md).[`from`](BaseObject.md#from)

***

### native

> **native**: `Record`\<`string`, `any`\>

Defined in: [types-dev/objects.d.ts:1104](https://github.com/ioBroker/ioBroker.js-controller/blob/58836a063d083427d20ef0f4c98eccd417fe2ed5/packages/types-dev/objects.d.ts#L1104)

#### Inherited from

[`BaseObject`](BaseObject.md).[`native`](BaseObject.md#native)

***

### nonEdit?

> `optional` **nonEdit?**: [`NonEditable`](NonEditable.md)

Defined in: [types-dev/objects.d.ts:1113](https://github.com/ioBroker/ioBroker.js-controller/blob/58836a063d083427d20ef0f4c98eccd417fe2ed5/packages/types-dev/objects.d.ts#L1113)

These properties can only be edited if the correct password is provided

#### Inherited from

[`BaseObject`](BaseObject.md).[`nonEdit`](BaseObject.md#nonedit)

***

### ts?

> `optional` **ts?**: `number`

Defined in: [types-dev/objects.d.ts:1111](https://github.com/ioBroker/ioBroker.js-controller/blob/58836a063d083427d20ef0f4c98eccd417fe2ed5/packages/types-dev/objects.d.ts#L1111)

#### Inherited from

[`BaseObject`](BaseObject.md).[`ts`](BaseObject.md#ts)

***

### type

> **type**: `"user"`

Defined in: [types-dev/objects.d.ts:1408](https://github.com/ioBroker/ioBroker.js-controller/blob/58836a063d083427d20ef0f4c98eccd417fe2ed5/packages/types-dev/objects.d.ts#L1408)

#### Overrides

[`BaseObject`](BaseObject.md).[`type`](BaseObject.md#type)

***

### user?

> `optional` **user?**: `` `system.user.${string}` ``

Defined in: [types-dev/objects.d.ts:1110](https://github.com/ioBroker/ioBroker.js-controller/blob/58836a063d083427d20ef0f4c98eccd417fe2ed5/packages/types-dev/objects.d.ts#L1110)

The user who created or updated this object

#### Inherited from

[`BaseObject`](BaseObject.md).[`user`](BaseObject.md#user)
