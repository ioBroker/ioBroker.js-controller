[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / Notification

# Interface: Notification

Defined in: [types-dev/objects.d.ts:1496](https://github.com/ioBroker/ioBroker.js-controller/blob/db6f9887322fd09147fc96fcd5bca86084ddfdbc/packages/types-dev/objects.d.ts#L1496)

## Properties

### categories

> **categories**: [`NotificationCategory`](../type-aliases/NotificationCategory.md)[]

Defined in: [types-dev/objects.d.ts:1504](https://github.com/ioBroker/ioBroker.js-controller/blob/db6f9887322fd09147fc96fcd5bca86084ddfdbc/packages/types-dev/objects.d.ts#L1504)

All notification categories of this scope

***

### description

> **description**: [`Translated`](../type-aliases/Translated.md)

Defined in: [types-dev/objects.d.ts:1502](https://github.com/ioBroker/ioBroker.js-controller/blob/db6f9887322fd09147fc96fcd5bca86084ddfdbc/packages/types-dev/objects.d.ts#L1502)

The human-readable description of this scope

***

### name

> **name**: [`Translated`](../type-aliases/Translated.md)

Defined in: [types-dev/objects.d.ts:1500](https://github.com/ioBroker/ioBroker.js-controller/blob/db6f9887322fd09147fc96fcd5bca86084ddfdbc/packages/types-dev/objects.d.ts#L1500)

The human-readable name of this scope

***

### scope

> **scope**: `string`

Defined in: [types-dev/objects.d.ts:1498](https://github.com/ioBroker/ioBroker.js-controller/blob/db6f9887322fd09147fc96fcd5bca86084ddfdbc/packages/types-dev/objects.d.ts#L1498)

E.g., `system`. Each adapter can define its own "scopes" for own notifications with its own categories, which then will be available in the system. Adapters should only register one scope which matches the name of the adapter.
