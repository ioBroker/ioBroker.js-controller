[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / PartialInstanceObject

# Interface: PartialInstanceObject

Defined in: [types-dev/objects.d.ts:1457](https://github.com/ioBroker/ioBroker.js-controller/blob/ea586c812d683d76aecfc7cf95388df6c933c454/packages/types-dev/objects.d.ts#L1457)

## Extends

- `Partial`\<`Omit`\<[`InstanceObject`](InstanceObject.md), `"common"`\>\>

## Properties

### \_id?

> `optional` **\_id?**: `` `system.adapter.${string}.${number}` ``

Defined in: [types-dev/objects.d.ts:1452](https://github.com/ioBroker/ioBroker.js-controller/blob/ea586c812d683d76aecfc7cf95388df6c933c454/packages/types-dev/objects.d.ts#L1452)

#### Inherited from

[`InstanceObject`](InstanceObject.md).[`_id`](InstanceObject.md#_id)

***

### acl?

> `optional` **acl?**: [`ObjectACL`](ObjectACL.md)

Defined in: [types-dev/objects.d.ts:1240](https://github.com/ioBroker/ioBroker.js-controller/blob/ea586c812d683d76aecfc7cf95388df6c933c454/packages/types-dev/objects.d.ts#L1240)

#### Inherited from

[`BaseObject`](BaseObject.md).[`acl`](BaseObject.md#acl)

***

### common?

> `optional` **common?**: `Partial`\<[`InstanceCommon`](InstanceCommon.md)\>

Defined in: [types-dev/objects.d.ts:1458](https://github.com/ioBroker/ioBroker.js-controller/blob/ea586c812d683d76aecfc7cf95388df6c933c454/packages/types-dev/objects.d.ts#L1458)

***

### encryptedNative?

> `optional` **encryptedNative?**: `string`[]

Defined in: [types-dev/objects.d.ts:1514](https://github.com/ioBroker/ioBroker.js-controller/blob/ea586c812d683d76aecfc7cf95388df6c933c454/packages/types-dev/objects.d.ts#L1514)

Like protectedNative, but the properties are also encrypted and decrypted automatically

#### Inherited from

[`AdapterObject`](AdapterObject.md).[`encryptedNative`](AdapterObject.md#encryptednative)

***

### enums?

> `optional` **enums?**: `Record`\<`string`, `string` \| [`Translated`](../type-aliases/Translated.md)\>

Defined in: [types-dev/objects.d.ts:1239](https://github.com/ioBroker/ioBroker.js-controller/blob/ea586c812d683d76aecfc7cf95388df6c933c454/packages/types-dev/objects.d.ts#L1239)

#### Inherited from

[`BaseObject`](BaseObject.md).[`enums`](BaseObject.md#enums)

***

### from?

> `optional` **from?**: `string`

Defined in: [types-dev/objects.d.ts:1241](https://github.com/ioBroker/ioBroker.js-controller/blob/ea586c812d683d76aecfc7cf95388df6c933c454/packages/types-dev/objects.d.ts#L1241)

#### Inherited from

[`BaseObject`](BaseObject.md).[`from`](BaseObject.md#from)

***

### instanceObjects?

> `optional` **instanceObjects?**: ([`ChannelObject`](ChannelObject.md) \| [`MetaObject`](MetaObject.md) \| [`FolderObject`](FolderObject.md) \| [`DeviceObject`](DeviceObject.md) \| [`StateObject`](StateObject.md))[]

Defined in: [types-dev/objects.d.ts:1518](https://github.com/ioBroker/ioBroker.js-controller/blob/ea586c812d683d76aecfc7cf95388df6c933c454/packages/types-dev/objects.d.ts#L1518)

Objects created for each instance, inside the namespace of this adapter

#### Inherited from

[`AdapterObject`](AdapterObject.md).[`instanceObjects`](AdapterObject.md#instanceobjects)

***

### native?

> `optional` **native?**: `Record`\<`string`, `any`\>

Defined in: [types-dev/objects.d.ts:1237](https://github.com/ioBroker/ioBroker.js-controller/blob/ea586c812d683d76aecfc7cf95388df6c933c454/packages/types-dev/objects.d.ts#L1237)

#### Inherited from

[`BaseObject`](BaseObject.md).[`native`](BaseObject.md#native)

***

### nonEdit?

> `optional` **nonEdit?**: [`NonEditable`](NonEditable.md)

Defined in: [types-dev/objects.d.ts:1246](https://github.com/ioBroker/ioBroker.js-controller/blob/ea586c812d683d76aecfc7cf95388df6c933c454/packages/types-dev/objects.d.ts#L1246)

These properties can only be edited if the correct password is provided

#### Inherited from

[`BaseObject`](BaseObject.md).[`nonEdit`](BaseObject.md#nonedit)

***

### notifications?

> `optional` **notifications?**: [`Notification`](Notification.md)[]

Defined in: [types-dev/objects.d.ts:1516](https://github.com/ioBroker/ioBroker.js-controller/blob/ea586c812d683d76aecfc7cf95388df6c933c454/packages/types-dev/objects.d.ts#L1516)

Register notifications for the built-in notification system

#### Inherited from

[`AdapterObject`](AdapterObject.md).[`notifications`](AdapterObject.md#notifications)

***

### objects?

> `optional` **objects?**: [`AnyObject`](../type-aliases/AnyObject.md)[]

Defined in: [types-dev/objects.d.ts:1520](https://github.com/ioBroker/ioBroker.js-controller/blob/ea586c812d683d76aecfc7cf95388df6c933c454/packages/types-dev/objects.d.ts#L1520)

Objects created for the adapter, anywhere in the global namespace

#### Inherited from

[`AdapterObject`](AdapterObject.md).[`objects`](AdapterObject.md#objects)

***

### protectedNative?

> `optional` **protectedNative?**: `string`[]

Defined in: [types-dev/objects.d.ts:1512](https://github.com/ioBroker/ioBroker.js-controller/blob/ea586c812d683d76aecfc7cf95388df6c933c454/packages/types-dev/objects.d.ts#L1512)

An array of `native` properties that cannot be accessed from outside the defining adapter

#### Inherited from

[`AdapterObject`](AdapterObject.md).[`protectedNative`](AdapterObject.md#protectednative)

***

### ts?

> `optional` **ts?**: `number`

Defined in: [types-dev/objects.d.ts:1244](https://github.com/ioBroker/ioBroker.js-controller/blob/ea586c812d683d76aecfc7cf95388df6c933c454/packages/types-dev/objects.d.ts#L1244)

#### Inherited from

[`BaseObject`](BaseObject.md).[`ts`](BaseObject.md#ts)

***

### type?

> `optional` **type?**: `"instance"`

Defined in: [types-dev/objects.d.ts:1453](https://github.com/ioBroker/ioBroker.js-controller/blob/ea586c812d683d76aecfc7cf95388df6c933c454/packages/types-dev/objects.d.ts#L1453)

#### Inherited from

[`InstanceObject`](InstanceObject.md).[`type`](InstanceObject.md#type)

***

### user?

> `optional` **user?**: `` `system.user.${string}` ``

Defined in: [types-dev/objects.d.ts:1243](https://github.com/ioBroker/ioBroker.js-controller/blob/ea586c812d683d76aecfc7cf95388df6c933c454/packages/types-dev/objects.d.ts#L1243)

The user who created or updated this object

#### Inherited from

[`BaseObject`](BaseObject.md).[`user`](BaseObject.md#user)
