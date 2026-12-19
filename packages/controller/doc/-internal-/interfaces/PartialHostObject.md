[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / PartialHostObject

# Interface: PartialHostObject

Defined in: [types-dev/objects.d.ts:1576](https://github.com/ioBroker/ioBroker.js-controller/blob/5476660e460b204a21e0f1007aeecaa7a5af92ae/packages/types-dev/objects.d.ts#L1576)

## Extends

- `Partial`\<`Omit`\<[`HostObject`](HostObject.md), `"common"` \| `"native"`\>\>

## Properties

### \_id?

> `optional` **\_id?**: `` `system.host.${string}` ``

Defined in: [types-dev/objects.d.ts:1570](https://github.com/ioBroker/ioBroker.js-controller/blob/5476660e460b204a21e0f1007aeecaa7a5af92ae/packages/types-dev/objects.d.ts#L1570)

The ID of this object

#### Inherited from

[`HostObject`](HostObject.md).[`_id`](HostObject.md#_id)

***

### acl?

> `optional` **acl?**: [`ObjectACL`](ObjectACL.md)

Defined in: [types-dev/objects.d.ts:1282](https://github.com/ioBroker/ioBroker.js-controller/blob/5476660e460b204a21e0f1007aeecaa7a5af92ae/packages/types-dev/objects.d.ts#L1282)

#### Inherited from

[`BaseObject`](BaseObject.md).[`acl`](BaseObject.md#acl)

***

### common?

> `optional` **common?**: `Partial`\<[`HostCommon`](HostCommon.md)\>

Defined in: [types-dev/objects.d.ts:1577](https://github.com/ioBroker/ioBroker.js-controller/blob/5476660e460b204a21e0f1007aeecaa7a5af92ae/packages/types-dev/objects.d.ts#L1577)

***

### enums?

> `optional` **enums?**: `Record`\<`string`, `string` \| [`Translated`](../type-aliases/Translated.md)\>

Defined in: [types-dev/objects.d.ts:1281](https://github.com/ioBroker/ioBroker.js-controller/blob/5476660e460b204a21e0f1007aeecaa7a5af92ae/packages/types-dev/objects.d.ts#L1281)

#### Inherited from

[`BaseObject`](BaseObject.md).[`enums`](BaseObject.md#enums)

***

### from?

> `optional` **from?**: `string`

Defined in: [types-dev/objects.d.ts:1283](https://github.com/ioBroker/ioBroker.js-controller/blob/5476660e460b204a21e0f1007aeecaa7a5af92ae/packages/types-dev/objects.d.ts#L1283)

#### Inherited from

[`BaseObject`](BaseObject.md).[`from`](BaseObject.md#from)

***

### native?

> `optional` **native?**: `Partial`\<[`HostNative`](HostNative.md)\>

Defined in: [types-dev/objects.d.ts:1578](https://github.com/ioBroker/ioBroker.js-controller/blob/5476660e460b204a21e0f1007aeecaa7a5af92ae/packages/types-dev/objects.d.ts#L1578)

***

### nonEdit?

> `optional` **nonEdit?**: [`NonEditable`](NonEditable.md)

Defined in: [types-dev/objects.d.ts:1288](https://github.com/ioBroker/ioBroker.js-controller/blob/5476660e460b204a21e0f1007aeecaa7a5af92ae/packages/types-dev/objects.d.ts#L1288)

These properties can only be edited if the correct password is provided

#### Inherited from

[`BaseObject`](BaseObject.md).[`nonEdit`](BaseObject.md#nonedit)

***

### ts?

> `optional` **ts?**: `number`

Defined in: [types-dev/objects.d.ts:1286](https://github.com/ioBroker/ioBroker.js-controller/blob/5476660e460b204a21e0f1007aeecaa7a5af92ae/packages/types-dev/objects.d.ts#L1286)

#### Inherited from

[`BaseObject`](BaseObject.md).[`ts`](BaseObject.md#ts)

***

### type?

> `optional` **type?**: `"host"`

Defined in: [types-dev/objects.d.ts:1571](https://github.com/ioBroker/ioBroker.js-controller/blob/5476660e460b204a21e0f1007aeecaa7a5af92ae/packages/types-dev/objects.d.ts#L1571)

#### Inherited from

[`HostObject`](HostObject.md).[`type`](HostObject.md#type)

***

### user?

> `optional` **user?**: `` `system.user.${string}` ``

Defined in: [types-dev/objects.d.ts:1285](https://github.com/ioBroker/ioBroker.js-controller/blob/5476660e460b204a21e0f1007aeecaa7a5af92ae/packages/types-dev/objects.d.ts#L1285)

The user who created or updated this object

#### Inherited from

[`BaseObject`](BaseObject.md).[`user`](BaseObject.md#user)
