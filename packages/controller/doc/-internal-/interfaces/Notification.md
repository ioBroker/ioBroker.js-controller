[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / Notification

# Interface: Notification

Defined in: [types-dev/objects.d.ts:1538](https://github.com/ioBroker/ioBroker.js-controller/blob/72ee6db54da446432e67d855a858cf054b122f8f/packages/types-dev/objects.d.ts#L1538)

## Properties

### categories

> **categories**: [`NotificationCategory`](../type-aliases/NotificationCategory.md)[]

Defined in: [types-dev/objects.d.ts:1546](https://github.com/ioBroker/ioBroker.js-controller/blob/72ee6db54da446432e67d855a858cf054b122f8f/packages/types-dev/objects.d.ts#L1546)

All notification categories of this scope

***

### description

> **description**: [`Translated`](../type-aliases/Translated.md)

Defined in: [types-dev/objects.d.ts:1544](https://github.com/ioBroker/ioBroker.js-controller/blob/72ee6db54da446432e67d855a858cf054b122f8f/packages/types-dev/objects.d.ts#L1544)

The human-readable description of this scope

***

### name

> **name**: [`Translated`](../type-aliases/Translated.md)

Defined in: [types-dev/objects.d.ts:1542](https://github.com/ioBroker/ioBroker.js-controller/blob/72ee6db54da446432e67d855a858cf054b122f8f/packages/types-dev/objects.d.ts#L1542)

The human-readable name of this scope

***

### scope

> **scope**: `string`

Defined in: [types-dev/objects.d.ts:1540](https://github.com/ioBroker/ioBroker.js-controller/blob/72ee6db54da446432e67d855a858cf054b122f8f/packages/types-dev/objects.d.ts#L1540)

E.g., `system`. Each adapter can define its own "scopes" for own notifications with its own categories, which then will be available in the system. Adapters should only register one scope which matches the name of the adapter.
