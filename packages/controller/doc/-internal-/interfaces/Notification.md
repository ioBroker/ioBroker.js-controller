[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / Notification

# Interface: Notification

Defined in: [types-dev/objects.d.ts:1543](https://github.com/ioBroker/ioBroker.js-controller/blob/04f51541b45c605699b09fd5313c1204a5cfc5d7/packages/types-dev/objects.d.ts#L1543)

## Properties

### categories

> **categories**: [`NotificationCategory`](../type-aliases/NotificationCategory.md)[]

Defined in: [types-dev/objects.d.ts:1551](https://github.com/ioBroker/ioBroker.js-controller/blob/04f51541b45c605699b09fd5313c1204a5cfc5d7/packages/types-dev/objects.d.ts#L1551)

All notification categories of this scope

***

### description

> **description**: [`Translated`](../type-aliases/Translated.md)

Defined in: [types-dev/objects.d.ts:1549](https://github.com/ioBroker/ioBroker.js-controller/blob/04f51541b45c605699b09fd5313c1204a5cfc5d7/packages/types-dev/objects.d.ts#L1549)

The human-readable description of this scope

***

### name

> **name**: [`Translated`](../type-aliases/Translated.md)

Defined in: [types-dev/objects.d.ts:1547](https://github.com/ioBroker/ioBroker.js-controller/blob/04f51541b45c605699b09fd5313c1204a5cfc5d7/packages/types-dev/objects.d.ts#L1547)

The human-readable name of this scope

***

### scope

> **scope**: `string`

Defined in: [types-dev/objects.d.ts:1545](https://github.com/ioBroker/ioBroker.js-controller/blob/04f51541b45c605699b09fd5313c1204a5cfc5d7/packages/types-dev/objects.d.ts#L1545)

E.g., `system`. Each adapter can define its own "scopes" for own notifications with its own categories, which then will be available in the system. Adapters should only register one scope which matches the name of the adapter.
