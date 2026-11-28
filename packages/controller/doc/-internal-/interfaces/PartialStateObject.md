[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / PartialStateObject

# Interface: PartialStateObject

Defined in: [types-dev/objects.d.ts:1118](https://github.com/ioBroker/ioBroker.js-controller/blob/e7c14fb283dd987abe4f4ee3d7c5aa1fbd608f4b/packages/types-dev/objects.d.ts#L1118)

## Extends

- `Partial`\<`Omit`\<[`StateObject`](StateObject.md), `"common"` \| `"acl"`\>\>

## Properties

### \_id?

> `optional` **\_id?**: `string`

Defined in: [types-dev/objects.d.ts:1096](https://github.com/ioBroker/ioBroker.js-controller/blob/e7c14fb283dd987abe4f4ee3d7c5aa1fbd608f4b/packages/types-dev/objects.d.ts#L1096)

The ID of this object

#### Inherited from

[`BaseObject`](BaseObject.md).[`_id`](BaseObject.md#_id)

***

### acl?

> `optional` **acl?**: `Partial`\<[`StateACL`](StateACL.md)\>

Defined in: [types-dev/objects.d.ts:1120](https://github.com/ioBroker/ioBroker.js-controller/blob/e7c14fb283dd987abe4f4ee3d7c5aa1fbd608f4b/packages/types-dev/objects.d.ts#L1120)

***

### common?

> `optional` **common?**: `Partial`\<[`StateCommon`](StateCommon.md)\>

Defined in: [types-dev/objects.d.ts:1119](https://github.com/ioBroker/ioBroker.js-controller/blob/e7c14fb283dd987abe4f4ee3d7c5aa1fbd608f4b/packages/types-dev/objects.d.ts#L1119)

***

### enums?

> `optional` **enums?**: `Record`\<`string`, `string` \| [`Translated`](../type-aliases/Translated.md)\>

Defined in: [types-dev/objects.d.ts:1102](https://github.com/ioBroker/ioBroker.js-controller/blob/e7c14fb283dd987abe4f4ee3d7c5aa1fbd608f4b/packages/types-dev/objects.d.ts#L1102)

#### Inherited from

[`BaseObject`](BaseObject.md).[`enums`](BaseObject.md#enums)

***

### from?

> `optional` **from?**: `string`

Defined in: [types-dev/objects.d.ts:1104](https://github.com/ioBroker/ioBroker.js-controller/blob/e7c14fb283dd987abe4f4ee3d7c5aa1fbd608f4b/packages/types-dev/objects.d.ts#L1104)

#### Inherited from

[`BaseObject`](BaseObject.md).[`from`](BaseObject.md#from)

***

### native?

> `optional` **native?**: `Record`\<`string`, `any`\>

Defined in: [types-dev/objects.d.ts:1100](https://github.com/ioBroker/ioBroker.js-controller/blob/e7c14fb283dd987abe4f4ee3d7c5aa1fbd608f4b/packages/types-dev/objects.d.ts#L1100)

#### Inherited from

[`BaseObject`](BaseObject.md).[`native`](BaseObject.md#native)

***

### nonEdit?

> `optional` **nonEdit?**: [`NonEditable`](NonEditable.md)

Defined in: [types-dev/objects.d.ts:1109](https://github.com/ioBroker/ioBroker.js-controller/blob/e7c14fb283dd987abe4f4ee3d7c5aa1fbd608f4b/packages/types-dev/objects.d.ts#L1109)

These properties can only be edited if the correct password is provided

#### Inherited from

[`BaseObject`](BaseObject.md).[`nonEdit`](BaseObject.md#nonedit)

***

### ts?

> `optional` **ts?**: `number`

Defined in: [types-dev/objects.d.ts:1107](https://github.com/ioBroker/ioBroker.js-controller/blob/e7c14fb283dd987abe4f4ee3d7c5aa1fbd608f4b/packages/types-dev/objects.d.ts#L1107)

#### Inherited from

[`BaseObject`](BaseObject.md).[`ts`](BaseObject.md#ts)

***

### type?

> `optional` **type?**: `"state"`

Defined in: [types-dev/objects.d.ts:1113](https://github.com/ioBroker/ioBroker.js-controller/blob/e7c14fb283dd987abe4f4ee3d7c5aa1fbd608f4b/packages/types-dev/objects.d.ts#L1113)

#### Inherited from

[`StateObject`](StateObject.md).[`type`](StateObject.md#type)

***

### user?

> `optional` **user?**: `` `system.user.${string}` ``

Defined in: [types-dev/objects.d.ts:1106](https://github.com/ioBroker/ioBroker.js-controller/blob/e7c14fb283dd987abe4f4ee3d7c5aa1fbd608f4b/packages/types-dev/objects.d.ts#L1106)

The user who created or updated this object

#### Inherited from

[`BaseObject`](BaseObject.md).[`user`](BaseObject.md#user)
