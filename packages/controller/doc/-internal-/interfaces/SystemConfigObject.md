[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / SystemConfigObject

# Interface: SystemConfigObject

Defined in: [types-dev/objects.d.ts:1568](https://github.com/ioBroker/ioBroker.js-controller/blob/27c7c6d640409a23a631fb0ef86625ff2ce9d18e/packages/types-dev/objects.d.ts#L1568)

## Extends

- [`BaseObject`](BaseObject.md)

## Properties

### \_id

> **\_id**: `string`

Defined in: [types-dev/objects.d.ts:1233](https://github.com/ioBroker/ioBroker.js-controller/blob/27c7c6d640409a23a631fb0ef86625ff2ce9d18e/packages/types-dev/objects.d.ts#L1233)

The ID of this object

#### Inherited from

[`BaseObject`](BaseObject.md).[`_id`](BaseObject.md#_id)

***

### acl?

> `optional` **acl?**: [`ObjectACL`](ObjectACL.md)

Defined in: [types-dev/objects.d.ts:1240](https://github.com/ioBroker/ioBroker.js-controller/blob/27c7c6d640409a23a631fb0ef86625ff2ce9d18e/packages/types-dev/objects.d.ts#L1240)

#### Inherited from

[`BaseObject`](BaseObject.md).[`acl`](BaseObject.md#acl)

***

### common

> **common**: [`SystemConfigCommon`](SystemConfigCommon.md)

Defined in: [types-dev/objects.d.ts:1570](https://github.com/ioBroker/ioBroker.js-controller/blob/27c7c6d640409a23a631fb0ef86625ff2ce9d18e/packages/types-dev/objects.d.ts#L1570)

#### Overrides

[`BaseObject`](BaseObject.md).[`common`](BaseObject.md#common)

***

### enums?

> `optional` **enums?**: `Record`\<`string`, `string` \| [`Translated`](../type-aliases/Translated.md)\>

Defined in: [types-dev/objects.d.ts:1239](https://github.com/ioBroker/ioBroker.js-controller/blob/27c7c6d640409a23a631fb0ef86625ff2ce9d18e/packages/types-dev/objects.d.ts#L1239)

#### Inherited from

[`BaseObject`](BaseObject.md).[`enums`](BaseObject.md#enums)

***

### from?

> `optional` **from?**: `string`

Defined in: [types-dev/objects.d.ts:1241](https://github.com/ioBroker/ioBroker.js-controller/blob/27c7c6d640409a23a631fb0ef86625ff2ce9d18e/packages/types-dev/objects.d.ts#L1241)

#### Inherited from

[`BaseObject`](BaseObject.md).[`from`](BaseObject.md#from)

***

### native

> **native**: `Record`\<`string`, `any`\>

Defined in: [types-dev/objects.d.ts:1237](https://github.com/ioBroker/ioBroker.js-controller/blob/27c7c6d640409a23a631fb0ef86625ff2ce9d18e/packages/types-dev/objects.d.ts#L1237)

#### Inherited from

[`BaseObject`](BaseObject.md).[`native`](BaseObject.md#native)

***

### nonEdit?

> `optional` **nonEdit?**: [`NonEditable`](NonEditable.md)

Defined in: [types-dev/objects.d.ts:1246](https://github.com/ioBroker/ioBroker.js-controller/blob/27c7c6d640409a23a631fb0ef86625ff2ce9d18e/packages/types-dev/objects.d.ts#L1246)

These properties can only be edited if the correct password is provided

#### Inherited from

[`BaseObject`](BaseObject.md).[`nonEdit`](BaseObject.md#nonedit)

***

### ts?

> `optional` **ts?**: `number`

Defined in: [types-dev/objects.d.ts:1244](https://github.com/ioBroker/ioBroker.js-controller/blob/27c7c6d640409a23a631fb0ef86625ff2ce9d18e/packages/types-dev/objects.d.ts#L1244)

#### Inherited from

[`BaseObject`](BaseObject.md).[`ts`](BaseObject.md#ts)

***

### type

> **type**: `"config"`

Defined in: [types-dev/objects.d.ts:1569](https://github.com/ioBroker/ioBroker.js-controller/blob/27c7c6d640409a23a631fb0ef86625ff2ce9d18e/packages/types-dev/objects.d.ts#L1569)

#### Overrides

[`BaseObject`](BaseObject.md).[`type`](BaseObject.md#type)

***

### user?

> `optional` **user?**: `` `system.user.${string}` ``

Defined in: [types-dev/objects.d.ts:1243](https://github.com/ioBroker/ioBroker.js-controller/blob/27c7c6d640409a23a631fb0ef86625ff2ce9d18e/packages/types-dev/objects.d.ts#L1243)

The user who created or updated this object

#### Inherited from

[`BaseObject`](BaseObject.md).[`user`](BaseObject.md#user)
