[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / BaseObject

# Interface: BaseObject

Defined in: [types-dev/objects.d.ts:1273](https://github.com/ioBroker/ioBroker.js-controller/blob/3d9e6cb046b8144b94377df0ad218493a8ed3b63/packages/types-dev/objects.d.ts#L1273)

## Extended by

- [`EnumObject`](EnumObject.md)
- [`InstanceObject`](InstanceObject.md)
- [`AdapterObject`](AdapterObject.md)
- [`ChannelObject`](ChannelObject.md)
- [`MetaObject`](MetaObject.md)
- [`FolderObject`](FolderObject.md)
- [`DeviceObject`](DeviceObject.md)
- [`StateObject`](StateObject.md)
- [`ScriptObject`](ScriptObject.md)
- [`GroupObject`](GroupObject.md)
- [`UserObject`](UserObject.md)
- [`HostObject`](HostObject.md)
- [`RepositoryObject`](RepositoryObject.md)
- [`OtherObject`](OtherObject.md)
- [`ChartObject`](ChartObject.md)
- [`ScheduleObject`](ScheduleObject.md)
- [`SystemConfigObject`](SystemConfigObject.md)

## Properties

### \_id

> **\_id**: `string`

Defined in: [types-dev/objects.d.ts:1275](https://github.com/ioBroker/ioBroker.js-controller/blob/3d9e6cb046b8144b94377df0ad218493a8ed3b63/packages/types-dev/objects.d.ts#L1275)

The ID of this object

***

### acl?

> `optional` **acl?**: [`ObjectACL`](ObjectACL.md)

Defined in: [types-dev/objects.d.ts:1282](https://github.com/ioBroker/ioBroker.js-controller/blob/3d9e6cb046b8144b94377df0ad218493a8ed3b63/packages/types-dev/objects.d.ts#L1282)

***

### common

> **common**: `Record`\<`string`, `any`\>

Defined in: [types-dev/objects.d.ts:1280](https://github.com/ioBroker/ioBroker.js-controller/blob/3d9e6cb046b8144b94377df0ad218493a8ed3b63/packages/types-dev/objects.d.ts#L1280)

***

### enums?

> `optional` **enums?**: `Record`\<`string`, `string` \| [`Translated`](../type-aliases/Translated.md)\>

Defined in: [types-dev/objects.d.ts:1281](https://github.com/ioBroker/ioBroker.js-controller/blob/3d9e6cb046b8144b94377df0ad218493a8ed3b63/packages/types-dev/objects.d.ts#L1281)

***

### from?

> `optional` **from?**: `string`

Defined in: [types-dev/objects.d.ts:1283](https://github.com/ioBroker/ioBroker.js-controller/blob/3d9e6cb046b8144b94377df0ad218493a8ed3b63/packages/types-dev/objects.d.ts#L1283)

***

### native

> **native**: `Record`\<`string`, `any`\>

Defined in: [types-dev/objects.d.ts:1279](https://github.com/ioBroker/ioBroker.js-controller/blob/3d9e6cb046b8144b94377df0ad218493a8ed3b63/packages/types-dev/objects.d.ts#L1279)

***

### nonEdit?

> `optional` **nonEdit?**: [`NonEditable`](NonEditable.md)

Defined in: [types-dev/objects.d.ts:1288](https://github.com/ioBroker/ioBroker.js-controller/blob/3d9e6cb046b8144b94377df0ad218493a8ed3b63/packages/types-dev/objects.d.ts#L1288)

These properties can only be edited if the correct password is provided

***

### ts?

> `optional` **ts?**: `number`

Defined in: [types-dev/objects.d.ts:1286](https://github.com/ioBroker/ioBroker.js-controller/blob/3d9e6cb046b8144b94377df0ad218493a8ed3b63/packages/types-dev/objects.d.ts#L1286)

***

### type

> **type**: [`ObjectType`](../type-aliases/ObjectType.md)

Defined in: [types-dev/objects.d.ts:1276](https://github.com/ioBroker/ioBroker.js-controller/blob/3d9e6cb046b8144b94377df0ad218493a8ed3b63/packages/types-dev/objects.d.ts#L1276)

***

### user?

> `optional` **user?**: `` `system.user.${string}` ``

Defined in: [types-dev/objects.d.ts:1285](https://github.com/ioBroker/ioBroker.js-controller/blob/3d9e6cb046b8144b94377df0ad218493a8ed3b63/packages/types-dev/objects.d.ts#L1285)

The user who created or updated this object
