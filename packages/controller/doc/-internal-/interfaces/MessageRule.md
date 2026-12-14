[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / MessageRule

# Interface: MessageRule

Defined in: [types-dev/objects.d.ts:770](https://github.com/ioBroker/ioBroker.js-controller/blob/db6f9887322fd09147fc96fcd5bca86084ddfdbc/packages/types-dev/objects.d.ts#L770)

## Properties

### buttons?

> `optional` **buttons?**: (`"cancel"` \| `"agree"` \| `"ok"`)[]

Defined in: [types-dev/objects.d.ts:782](https://github.com/ioBroker/ioBroker.js-controller/blob/db6f9887322fd09147fc96fcd5bca86084ddfdbc/packages/types-dev/objects.d.ts#L782)

The buttons that should be shown on the message dialog

***

### condition

> **condition**: `object`

Defined in: [types-dev/objects.d.ts:784](https://github.com/ioBroker/ioBroker.js-controller/blob/db6f9887322fd09147fc96fcd5bca86084ddfdbc/packages/types-dev/objects.d.ts#L784)

The condition that needs to be met to display the message

#### operand

> **operand**: `"and"` \| `"or"`

#### rules

> **rules**: `string`[]

***

### level

> **level**: `"info"` \| `"warn"` \| `"error"`

Defined in: [types-dev/objects.d.ts:780](https://github.com/ioBroker/ioBroker.js-controller/blob/db6f9887322fd09147fc96fcd5bca86084ddfdbc/packages/types-dev/objects.d.ts#L780)

The severity level of the message

***

### link?

> `optional` **link?**: `string`

Defined in: [types-dev/objects.d.ts:776](https://github.com/ioBroker/ioBroker.js-controller/blob/db6f9887322fd09147fc96fcd5bca86084ddfdbc/packages/types-dev/objects.d.ts#L776)

Optional link

***

### linkText?

> `optional` **linkText?**: [`Translated`](../type-aliases/Translated.md)

Defined in: [types-dev/objects.d.ts:778](https://github.com/ioBroker/ioBroker.js-controller/blob/db6f9887322fd09147fc96fcd5bca86084ddfdbc/packages/types-dev/objects.d.ts#L778)

Text of the link

***

### text

> **text**: [`Translated`](../type-aliases/Translated.md)

Defined in: [types-dev/objects.d.ts:774](https://github.com/ioBroker/ioBroker.js-controller/blob/db6f9887322fd09147fc96fcd5bca86084ddfdbc/packages/types-dev/objects.d.ts#L774)

The message content

***

### title

> **title**: [`Translated`](../type-aliases/Translated.md)

Defined in: [types-dev/objects.d.ts:772](https://github.com/ioBroker/ioBroker.js-controller/blob/db6f9887322fd09147fc96fcd5bca86084ddfdbc/packages/types-dev/objects.d.ts#L772)

The message title
