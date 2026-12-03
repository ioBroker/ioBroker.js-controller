[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / PartialScheduleObject

# Interface: PartialScheduleObject

Defined in: [types-dev/objects.d.ts:1185](https://github.com/ioBroker/ioBroker.js-controller/blob/45d8b35a61ad57a9b9b3a053e54647eeb3fadbd8/packages/types-dev/objects.d.ts#L1185)

## Extends

- `Partial`\<`Omit`\<[`ScheduleObject`](ScheduleObject.md), `"common"`\>\>

## Properties

### \_id?

> `optional` **\_id?**: `string`

Defined in: [types-dev/objects.d.ts:1100](https://github.com/ioBroker/ioBroker.js-controller/blob/45d8b35a61ad57a9b9b3a053e54647eeb3fadbd8/packages/types-dev/objects.d.ts#L1100)

The ID of this object

#### Inherited from

[`BaseObject`](BaseObject.md).[`_id`](BaseObject.md#_id)

***

### acl?

> `optional` **acl?**: [`ObjectACL`](ObjectACL.md)

Defined in: [types-dev/objects.d.ts:1107](https://github.com/ioBroker/ioBroker.js-controller/blob/45d8b35a61ad57a9b9b3a053e54647eeb3fadbd8/packages/types-dev/objects.d.ts#L1107)

#### Inherited from

[`BaseObject`](BaseObject.md).[`acl`](BaseObject.md#acl)

***

### common?

> `optional` **common?**: `Partial`\<[`ScheduleCommon`](ScheduleCommon.md)\>

Defined in: [types-dev/objects.d.ts:1186](https://github.com/ioBroker/ioBroker.js-controller/blob/45d8b35a61ad57a9b9b3a053e54647eeb3fadbd8/packages/types-dev/objects.d.ts#L1186)

***

### enums?

> `optional` **enums?**: `Record`\<`string`, `string` \| [`Translated`](../type-aliases/Translated.md)\>

Defined in: [types-dev/objects.d.ts:1106](https://github.com/ioBroker/ioBroker.js-controller/blob/45d8b35a61ad57a9b9b3a053e54647eeb3fadbd8/packages/types-dev/objects.d.ts#L1106)

#### Inherited from

[`BaseObject`](BaseObject.md).[`enums`](BaseObject.md#enums)

***

### from?

> `optional` **from?**: `string`

Defined in: [types-dev/objects.d.ts:1108](https://github.com/ioBroker/ioBroker.js-controller/blob/45d8b35a61ad57a9b9b3a053e54647eeb3fadbd8/packages/types-dev/objects.d.ts#L1108)

#### Inherited from

[`BaseObject`](BaseObject.md).[`from`](BaseObject.md#from)

***

### native?

> `optional` **native?**: `Record`\<`string`, `any`\>

Defined in: [types-dev/objects.d.ts:1104](https://github.com/ioBroker/ioBroker.js-controller/blob/45d8b35a61ad57a9b9b3a053e54647eeb3fadbd8/packages/types-dev/objects.d.ts#L1104)

#### Inherited from

[`BaseObject`](BaseObject.md).[`native`](BaseObject.md#native)

***

### nonEdit?

> `optional` **nonEdit?**: [`NonEditable`](NonEditable.md)

Defined in: [types-dev/objects.d.ts:1113](https://github.com/ioBroker/ioBroker.js-controller/blob/45d8b35a61ad57a9b9b3a053e54647eeb3fadbd8/packages/types-dev/objects.d.ts#L1113)

These properties can only be edited if the correct password is provided

#### Inherited from

[`BaseObject`](BaseObject.md).[`nonEdit`](BaseObject.md#nonedit)

***

### ts?

> `optional` **ts?**: `number`

Defined in: [types-dev/objects.d.ts:1111](https://github.com/ioBroker/ioBroker.js-controller/blob/45d8b35a61ad57a9b9b3a053e54647eeb3fadbd8/packages/types-dev/objects.d.ts#L1111)

#### Inherited from

[`BaseObject`](BaseObject.md).[`ts`](BaseObject.md#ts)

***

### type?

> `optional` **type?**: `"schedule"`

Defined in: [types-dev/objects.d.ts:1181](https://github.com/ioBroker/ioBroker.js-controller/blob/45d8b35a61ad57a9b9b3a053e54647eeb3fadbd8/packages/types-dev/objects.d.ts#L1181)

#### Inherited from

[`ScheduleObject`](ScheduleObject.md).[`type`](ScheduleObject.md#type)

***

### user?

> `optional` **user?**: `` `system.user.${string}` ``

Defined in: [types-dev/objects.d.ts:1110](https://github.com/ioBroker/ioBroker.js-controller/blob/45d8b35a61ad57a9b9b3a053e54647eeb3fadbd8/packages/types-dev/objects.d.ts#L1110)

The user who created or updated this object

#### Inherited from

[`BaseObject`](BaseObject.md).[`user`](BaseObject.md#user)
