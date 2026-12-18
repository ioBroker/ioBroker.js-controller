[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / PartialDesignObject

# Interface: PartialDesignObject

Defined in: [types-dev/objects.d.ts:1637](https://github.com/ioBroker/ioBroker.js-controller/blob/b25784de813f5f8ffeb9e0674fad7b91ad6774cc/packages/types-dev/objects.d.ts#L1637)

## Extends

- `Partial`\<`Omit`\<[`DesignObject`](DesignObject.md), `"common"`\>\>

## Properties

### \_id?

> `optional` **\_id?**: `` `_design/${string}` ``

Defined in: [types-dev/objects.d.ts:1631](https://github.com/ioBroker/ioBroker.js-controller/blob/b25784de813f5f8ffeb9e0674fad7b91ad6774cc/packages/types-dev/objects.d.ts#L1631)

The ID of this object

#### Inherited from

[`DesignObject`](DesignObject.md).[`_id`](DesignObject.md#_id)

***

### acl?

> `optional` **acl?**: [`ObjectACL`](ObjectACL.md)

Defined in: [types-dev/objects.d.ts:1282](https://github.com/ioBroker/ioBroker.js-controller/blob/b25784de813f5f8ffeb9e0674fad7b91ad6774cc/packages/types-dev/objects.d.ts#L1282)

#### Inherited from

[`BaseObject`](BaseObject.md).[`acl`](BaseObject.md#acl)

***

### common?

> `optional` **common?**: `Partial`\<[`OtherCommon`](OtherCommon.md)\>

Defined in: [types-dev/objects.d.ts:1638](https://github.com/ioBroker/ioBroker.js-controller/blob/b25784de813f5f8ffeb9e0674fad7b91ad6774cc/packages/types-dev/objects.d.ts#L1638)

***

### enums?

> `optional` **enums?**: `Record`\<`string`, `string` \| [`Translated`](../type-aliases/Translated.md)\>

Defined in: [types-dev/objects.d.ts:1281](https://github.com/ioBroker/ioBroker.js-controller/blob/b25784de813f5f8ffeb9e0674fad7b91ad6774cc/packages/types-dev/objects.d.ts#L1281)

#### Inherited from

[`BaseObject`](BaseObject.md).[`enums`](BaseObject.md#enums)

***

### from?

> `optional` **from?**: `string`

Defined in: [types-dev/objects.d.ts:1283](https://github.com/ioBroker/ioBroker.js-controller/blob/b25784de813f5f8ffeb9e0674fad7b91ad6774cc/packages/types-dev/objects.d.ts#L1283)

#### Inherited from

[`BaseObject`](BaseObject.md).[`from`](BaseObject.md#from)

***

### language?

> `optional` **language?**: `"javascript"`

Defined in: [types-dev/objects.d.ts:1632](https://github.com/ioBroker/ioBroker.js-controller/blob/b25784de813f5f8ffeb9e0674fad7b91ad6774cc/packages/types-dev/objects.d.ts#L1632)

#### Inherited from

[`DesignObject`](DesignObject.md).[`language`](DesignObject.md#language)

***

### native?

> `optional` **native?**: `Record`\<`string`, `any`\>

Defined in: [types-dev/objects.d.ts:1279](https://github.com/ioBroker/ioBroker.js-controller/blob/b25784de813f5f8ffeb9e0674fad7b91ad6774cc/packages/types-dev/objects.d.ts#L1279)

#### Inherited from

[`BaseObject`](BaseObject.md).[`native`](BaseObject.md#native)

***

### nonEdit?

> `optional` **nonEdit?**: [`NonEditable`](NonEditable.md)

Defined in: [types-dev/objects.d.ts:1288](https://github.com/ioBroker/ioBroker.js-controller/blob/b25784de813f5f8ffeb9e0674fad7b91ad6774cc/packages/types-dev/objects.d.ts#L1288)

These properties can only be edited if the correct password is provided

#### Inherited from

[`BaseObject`](BaseObject.md).[`nonEdit`](BaseObject.md#nonedit)

***

### ts?

> `optional` **ts?**: `number`

Defined in: [types-dev/objects.d.ts:1286](https://github.com/ioBroker/ioBroker.js-controller/blob/b25784de813f5f8ffeb9e0674fad7b91ad6774cc/packages/types-dev/objects.d.ts#L1286)

#### Inherited from

[`BaseObject`](BaseObject.md).[`ts`](BaseObject.md#ts)

***

### type?

> `optional` **type?**: `"design"`

Defined in: [types-dev/objects.d.ts:1630](https://github.com/ioBroker/ioBroker.js-controller/blob/b25784de813f5f8ffeb9e0674fad7b91ad6774cc/packages/types-dev/objects.d.ts#L1630)

#### Inherited from

[`DesignObject`](DesignObject.md).[`type`](DesignObject.md#type)

***

### user?

> `optional` **user?**: `` `system.user.${string}` ``

Defined in: [types-dev/objects.d.ts:1285](https://github.com/ioBroker/ioBroker.js-controller/blob/b25784de813f5f8ffeb9e0674fad7b91ad6774cc/packages/types-dev/objects.d.ts#L1285)

The user who created or updated this object

#### Inherited from

[`BaseObject`](BaseObject.md).[`user`](BaseObject.md#user)

***

### views?

> `optional` **views?**: `Record`\<`string`, \{ `map`: `string`; \}\>

Defined in: [types-dev/objects.d.ts:1634](https://github.com/ioBroker/ioBroker.js-controller/blob/b25784de813f5f8ffeb9e0674fad7b91ad6774cc/packages/types-dev/objects.d.ts#L1634)

#### Inherited from

`Partial.views`
