[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / Notification

# Interface: Notification

Defined in: [types-dev/objects.d.ts:1363](https://github.com/ioBroker/ioBroker.js-controller/blob/55c148e277bc14e9fa71d8dfddce46c3480f5e4a/packages/types-dev/objects.d.ts#L1363)

## Properties

### categories

> **categories**: [`NotificationCategory`](../type-aliases/NotificationCategory.md)[]

Defined in: [types-dev/objects.d.ts:1371](https://github.com/ioBroker/ioBroker.js-controller/blob/55c148e277bc14e9fa71d8dfddce46c3480f5e4a/packages/types-dev/objects.d.ts#L1371)

All notification categories of this scope

***

### description

> **description**: [`Translated`](../type-aliases/Translated.md)

Defined in: [types-dev/objects.d.ts:1369](https://github.com/ioBroker/ioBroker.js-controller/blob/55c148e277bc14e9fa71d8dfddce46c3480f5e4a/packages/types-dev/objects.d.ts#L1369)

The human-readable description of this scope

***

### name

> **name**: [`Translated`](../type-aliases/Translated.md)

Defined in: [types-dev/objects.d.ts:1367](https://github.com/ioBroker/ioBroker.js-controller/blob/55c148e277bc14e9fa71d8dfddce46c3480f5e4a/packages/types-dev/objects.d.ts#L1367)

The human-readable name of this scope

***

### scope

> **scope**: `string`

Defined in: [types-dev/objects.d.ts:1365](https://github.com/ioBroker/ioBroker.js-controller/blob/55c148e277bc14e9fa71d8dfddce46c3480f5e4a/packages/types-dev/objects.d.ts#L1365)

E.g., `system`. Each adapter can define its own "scopes" for own notifications with its own categories, which then will be available in the system. Adapters should only register one scope which matches the name of the adapter.
