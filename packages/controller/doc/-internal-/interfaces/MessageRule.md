[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / MessageRule

# Interface: MessageRule

Defined in: [types-dev/objects.d.ts:812](https://github.com/ioBroker/ioBroker.js-controller/blob/ce71c7e13f97c4f421e38d32358804876baaee9a/packages/types-dev/objects.d.ts#L812)

## Properties

### buttons?

> `optional` **buttons?**: (`"cancel"` \| `"agree"` \| `"ok"`)[]

Defined in: [types-dev/objects.d.ts:824](https://github.com/ioBroker/ioBroker.js-controller/blob/ce71c7e13f97c4f421e38d32358804876baaee9a/packages/types-dev/objects.d.ts#L824)

The buttons that should be shown on the message dialog

***

### condition

> **condition**: `object`

Defined in: [types-dev/objects.d.ts:826](https://github.com/ioBroker/ioBroker.js-controller/blob/ce71c7e13f97c4f421e38d32358804876baaee9a/packages/types-dev/objects.d.ts#L826)

The condition that needs to be met to display the message

#### operand

> **operand**: `"and"` \| `"or"`

#### rules

> **rules**: `string`[]

***

### level

> **level**: `"info"` \| `"warn"` \| `"error"`

Defined in: [types-dev/objects.d.ts:822](https://github.com/ioBroker/ioBroker.js-controller/blob/ce71c7e13f97c4f421e38d32358804876baaee9a/packages/types-dev/objects.d.ts#L822)

The severity level of the message

***

### link?

> `optional` **link?**: `string`

Defined in: [types-dev/objects.d.ts:818](https://github.com/ioBroker/ioBroker.js-controller/blob/ce71c7e13f97c4f421e38d32358804876baaee9a/packages/types-dev/objects.d.ts#L818)

Optional link

***

### linkText?

> `optional` **linkText?**: [`Translated`](../type-aliases/Translated.md)

Defined in: [types-dev/objects.d.ts:820](https://github.com/ioBroker/ioBroker.js-controller/blob/ce71c7e13f97c4f421e38d32358804876baaee9a/packages/types-dev/objects.d.ts#L820)

Text of the link

***

### text

> **text**: [`Translated`](../type-aliases/Translated.md)

Defined in: [types-dev/objects.d.ts:816](https://github.com/ioBroker/ioBroker.js-controller/blob/ce71c7e13f97c4f421e38d32358804876baaee9a/packages/types-dev/objects.d.ts#L816)

The message content

***

### title

> **title**: [`Translated`](../type-aliases/Translated.md)

Defined in: [types-dev/objects.d.ts:814](https://github.com/ioBroker/ioBroker.js-controller/blob/ce71c7e13f97c4f421e38d32358804876baaee9a/packages/types-dev/objects.d.ts#L814)

The message title
