[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / DesignObject

# Interface: DesignObject

Defined in: [types-dev/objects.d.ts:1633](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L1633)

## Extends

- `Omit`\<[`BaseObject`](BaseObject.md), `"common"`\>

## Properties

### \_id

> **\_id**: `` `_design/${string}` ``

Defined in: [types-dev/objects.d.ts:1636](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L1636)

The ID of this object

#### Overrides

[`BaseObject`](BaseObject.md).[`_id`](BaseObject.md#_id)

***

### acl?

> `optional` **acl?**: [`ObjectACL`](ObjectACL.md)

Defined in: [types-dev/objects.d.ts:1287](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L1287)

#### Inherited from

[`BaseObject`](BaseObject.md).[`acl`](BaseObject.md#acl)

***

### common?

> `optional` **common?**: [`OtherCommon`](OtherCommon.md)

Defined in: [types-dev/objects.d.ts:1638](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L1638)

***

### enums?

> `optional` **enums?**: `Record`\<`string`, `string` \| [`Translated`](../type-aliases/Translated.md)\>

Defined in: [types-dev/objects.d.ts:1286](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L1286)

#### Inherited from

[`BaseObject`](BaseObject.md).[`enums`](BaseObject.md#enums)

***

### from?

> `optional` **from?**: `string`

Defined in: [types-dev/objects.d.ts:1288](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L1288)

#### Inherited from

[`BaseObject`](BaseObject.md).[`from`](BaseObject.md#from)

***

### language

> **language**: `"javascript"`

Defined in: [types-dev/objects.d.ts:1637](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L1637)

***

### native

> **native**: `Record`\<`string`, `any`\>

Defined in: [types-dev/objects.d.ts:1284](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L1284)

#### Inherited from

[`BaseObject`](BaseObject.md).[`native`](BaseObject.md#native)

***

### nonEdit?

> `optional` **nonEdit?**: [`NonEditable`](NonEditable.md)

Defined in: [types-dev/objects.d.ts:1293](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L1293)

These properties can only be edited if the correct password is provided

#### Inherited from

[`BaseObject`](BaseObject.md).[`nonEdit`](BaseObject.md#nonedit)

***

### ts?

> `optional` **ts?**: `number`

Defined in: [types-dev/objects.d.ts:1291](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L1291)

#### Inherited from

[`BaseObject`](BaseObject.md).[`ts`](BaseObject.md#ts)

***

### type

> **type**: `"design"`

Defined in: [types-dev/objects.d.ts:1635](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L1635)

#### Overrides

[`BaseObject`](BaseObject.md).[`type`](BaseObject.md#type)

***

### user?

> `optional` **user?**: `` `system.user.${string}` ``

Defined in: [types-dev/objects.d.ts:1290](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L1290)

The user who created or updated this object

#### Inherited from

[`BaseObject`](BaseObject.md).[`user`](BaseObject.md#user)

***

### views

> **views**: `Record`\<`string`, \{ `map`: `string`; \}\>

Defined in: [types-dev/objects.d.ts:1639](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L1639)
