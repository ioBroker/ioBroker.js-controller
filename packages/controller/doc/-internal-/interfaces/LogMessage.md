[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / LogMessage

# Interface: LogMessage

Defined in: [types-dev/index.d.ts:502](https://github.com/ioBroker/ioBroker.js-controller/blob/854b5d110a12c51f18a38301a3e6ea46ce5f275d/packages/types-dev/index.d.ts#L502)

Log message

## Properties

### \_id

> **\_id**: `number`

Defined in: [types-dev/index.d.ts:504](https://github.com/ioBroker/ioBroker.js-controller/blob/854b5d110a12c51f18a38301a3e6ea46ce5f275d/packages/types-dev/index.d.ts#L504)

unique ID

***

### alreadyPushed?

> `optional` **alreadyPushed?**: `boolean`

Defined in: [types-dev/index.d.ts:518](https://github.com/ioBroker/ioBroker.js-controller/blob/854b5d110a12c51f18a38301a3e6ea46ce5f275d/packages/types-dev/index.d.ts#L518)

Set when the producer of this record has already pushed it to the log transporters itself, so
that a host which logs the record a second time - e.g. captured from the output of a child
process - does not push it again and show it twice

***

### from

> **from**: `string`

Defined in: [types-dev/index.d.ts:506](https://github.com/ioBroker/ioBroker.js-controller/blob/854b5d110a12c51f18a38301a3e6ea46ce5f275d/packages/types-dev/index.d.ts#L506)

id of the source instance

***

### message

> **message**: `string`

Defined in: [types-dev/index.d.ts:512](https://github.com/ioBroker/ioBroker.js-controller/blob/854b5d110a12c51f18a38301a3e6ea46ce5f275d/packages/types-dev/index.d.ts#L512)

actual content

***

### severity

> **severity**: `string`

Defined in: [types-dev/index.d.ts:508](https://github.com/ioBroker/ioBroker.js-controller/blob/854b5d110a12c51f18a38301a3e6ea46ce5f275d/packages/types-dev/index.d.ts#L508)

log level

***

### ts

> **ts**: `number`

Defined in: [types-dev/index.d.ts:510](https://github.com/ioBroker/ioBroker.js-controller/blob/854b5d110a12c51f18a38301a3e6ea46ce5f275d/packages/types-dev/index.d.ts#L510)

timestamp
