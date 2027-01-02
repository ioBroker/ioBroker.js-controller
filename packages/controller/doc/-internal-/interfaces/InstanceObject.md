[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / InstanceObject

# Interface: InstanceObject

Defined in: [types-dev/objects.d.ts:1498](https://github.com/ioBroker/ioBroker.js-controller/blob/2ed5c69ba8b91a0ca40c9be753694521979e4440/packages/types-dev/objects.d.ts#L1498)

## Extends

- `Omit`\<[`AdapterObject`](AdapterObject.md), `"type"`\>
- [`BaseObject`](BaseObject.md)

## Properties

### \_id

> **\_id**: `` `system.adapter.${string}.${number}` ``

Defined in: [types-dev/objects.d.ts:1499](https://github.com/ioBroker/ioBroker.js-controller/blob/2ed5c69ba8b91a0ca40c9be753694521979e4440/packages/types-dev/objects.d.ts#L1499)

The ID of this object

#### Overrides

[`AdapterObject`](AdapterObject.md).[`_id`](AdapterObject.md#_id)

***

### acl?

> `optional` **acl?**: [`ObjectACL`](ObjectACL.md)

Defined in: [types-dev/objects.d.ts:1287](https://github.com/ioBroker/ioBroker.js-controller/blob/2ed5c69ba8b91a0ca40c9be753694521979e4440/packages/types-dev/objects.d.ts#L1287)

#### Inherited from

[`BaseObject`](BaseObject.md).[`acl`](BaseObject.md#acl)

***

### common

> **common**: [`InstanceCommon`](InstanceCommon.md)

Defined in: [types-dev/objects.d.ts:1501](https://github.com/ioBroker/ioBroker.js-controller/blob/2ed5c69ba8b91a0ca40c9be753694521979e4440/packages/types-dev/objects.d.ts#L1501)

#### Overrides

[`AdapterObject`](AdapterObject.md).[`common`](AdapterObject.md#common)

***

### encryptedNative?

> `optional` **encryptedNative?**: `string`[]

Defined in: [types-dev/objects.d.ts:1561](https://github.com/ioBroker/ioBroker.js-controller/blob/2ed5c69ba8b91a0ca40c9be753694521979e4440/packages/types-dev/objects.d.ts#L1561)

Like protectedNative, but the properties are also encrypted and decrypted automatically

#### Inherited from

[`AdapterObject`](AdapterObject.md).[`encryptedNative`](AdapterObject.md#encryptednative)

***

### enums?

> `optional` **enums?**: `Record`\<`string`, `string` \| [`Translated`](../type-aliases/Translated.md)\>

Defined in: [types-dev/objects.d.ts:1286](https://github.com/ioBroker/ioBroker.js-controller/blob/2ed5c69ba8b91a0ca40c9be753694521979e4440/packages/types-dev/objects.d.ts#L1286)

#### Inherited from

[`BaseObject`](BaseObject.md).[`enums`](BaseObject.md#enums)

***

### from?

> `optional` **from?**: `string`

Defined in: [types-dev/objects.d.ts:1288](https://github.com/ioBroker/ioBroker.js-controller/blob/2ed5c69ba8b91a0ca40c9be753694521979e4440/packages/types-dev/objects.d.ts#L1288)

#### Inherited from

[`BaseObject`](BaseObject.md).[`from`](BaseObject.md#from)

***

### instanceObjects?

> `optional` **instanceObjects?**: ([`ChannelObject`](ChannelObject.md) \| [`MetaObject`](MetaObject.md) \| [`FolderObject`](FolderObject.md) \| [`DeviceObject`](DeviceObject.md) \| [`StateObject`](StateObject.md))[]

Defined in: [types-dev/objects.d.ts:1565](https://github.com/ioBroker/ioBroker.js-controller/blob/2ed5c69ba8b91a0ca40c9be753694521979e4440/packages/types-dev/objects.d.ts#L1565)

Objects created for each instance, inside the namespace of this adapter

#### Inherited from

[`AdapterObject`](AdapterObject.md).[`instanceObjects`](AdapterObject.md#instanceobjects)

***

### native

> **native**: `Record`\<`string`, `any`\>

Defined in: [types-dev/objects.d.ts:1284](https://github.com/ioBroker/ioBroker.js-controller/blob/2ed5c69ba8b91a0ca40c9be753694521979e4440/packages/types-dev/objects.d.ts#L1284)

#### Inherited from

[`BaseObject`](BaseObject.md).[`native`](BaseObject.md#native)

***

### nonEdit?

> `optional` **nonEdit?**: [`NonEditable`](NonEditable.md)

Defined in: [types-dev/objects.d.ts:1293](https://github.com/ioBroker/ioBroker.js-controller/blob/2ed5c69ba8b91a0ca40c9be753694521979e4440/packages/types-dev/objects.d.ts#L1293)

These properties can only be edited if the correct password is provided

#### Inherited from

[`BaseObject`](BaseObject.md).[`nonEdit`](BaseObject.md#nonedit)

***

### notifications?

> `optional` **notifications?**: [`Notification`](Notification.md)[]

Defined in: [types-dev/objects.d.ts:1563](https://github.com/ioBroker/ioBroker.js-controller/blob/2ed5c69ba8b91a0ca40c9be753694521979e4440/packages/types-dev/objects.d.ts#L1563)

Register notifications for the built-in notification system

#### Inherited from

[`AdapterObject`](AdapterObject.md).[`notifications`](AdapterObject.md#notifications)

***

### objects?

> `optional` **objects?**: [`AnyObject`](../type-aliases/AnyObject.md)[]

Defined in: [types-dev/objects.d.ts:1567](https://github.com/ioBroker/ioBroker.js-controller/blob/2ed5c69ba8b91a0ca40c9be753694521979e4440/packages/types-dev/objects.d.ts#L1567)

Objects created for the adapter, anywhere in the global namespace

#### Inherited from

[`AdapterObject`](AdapterObject.md).[`objects`](AdapterObject.md#objects)

***

### protectedNative?

> `optional` **protectedNative?**: `string`[]

Defined in: [types-dev/objects.d.ts:1559](https://github.com/ioBroker/ioBroker.js-controller/blob/2ed5c69ba8b91a0ca40c9be753694521979e4440/packages/types-dev/objects.d.ts#L1559)

An array of `native` properties that cannot be accessed from outside the defining adapter

#### Inherited from

[`AdapterObject`](AdapterObject.md).[`protectedNative`](AdapterObject.md#protectednative)

***

### ts?

> `optional` **ts?**: `number`

Defined in: [types-dev/objects.d.ts:1291](https://github.com/ioBroker/ioBroker.js-controller/blob/2ed5c69ba8b91a0ca40c9be753694521979e4440/packages/types-dev/objects.d.ts#L1291)

#### Inherited from

[`BaseObject`](BaseObject.md).[`ts`](BaseObject.md#ts)

***

### type

> **type**: `"instance"`

Defined in: [types-dev/objects.d.ts:1500](https://github.com/ioBroker/ioBroker.js-controller/blob/2ed5c69ba8b91a0ca40c9be753694521979e4440/packages/types-dev/objects.d.ts#L1500)

#### Overrides

[`BaseObject`](BaseObject.md).[`type`](BaseObject.md#type)

***

### user?

> `optional` **user?**: `` `system.user.${string}` ``

Defined in: [types-dev/objects.d.ts:1290](https://github.com/ioBroker/ioBroker.js-controller/blob/2ed5c69ba8b91a0ca40c9be753694521979e4440/packages/types-dev/objects.d.ts#L1290)

The user who created or updated this object

#### Inherited from

[`BaseObject`](BaseObject.md).[`user`](BaseObject.md#user)
