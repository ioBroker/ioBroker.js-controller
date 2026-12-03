[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / LogMessage

# Interface: LogMessage

Defined in: [types-dev/index.d.ts:495](https://github.com/ioBroker/ioBroker.js-controller/blob/45d8b35a61ad57a9b9b3a053e54647eeb3fadbd8/packages/types-dev/index.d.ts#L495)

Log message

## Properties

### \_id

> **\_id**: `number`

Defined in: [types-dev/index.d.ts:497](https://github.com/ioBroker/ioBroker.js-controller/blob/45d8b35a61ad57a9b9b3a053e54647eeb3fadbd8/packages/types-dev/index.d.ts#L497)

unique ID

***

### alreadyPushed?

> `optional` **alreadyPushed?**: `boolean`

Defined in: [types-dev/index.d.ts:511](https://github.com/ioBroker/ioBroker.js-controller/blob/45d8b35a61ad57a9b9b3a053e54647eeb3fadbd8/packages/types-dev/index.d.ts#L511)

Set when the producer of this record has already pushed it to the log transporters itself, so
that a host which logs the record a second time - e.g. captured from the output of a child
process - does not push it again and show it twice

***

### from

> **from**: `string`

Defined in: [types-dev/index.d.ts:499](https://github.com/ioBroker/ioBroker.js-controller/blob/45d8b35a61ad57a9b9b3a053e54647eeb3fadbd8/packages/types-dev/index.d.ts#L499)

id of the source instance

***

### message

> **message**: `string`

Defined in: [types-dev/index.d.ts:505](https://github.com/ioBroker/ioBroker.js-controller/blob/45d8b35a61ad57a9b9b3a053e54647eeb3fadbd8/packages/types-dev/index.d.ts#L505)

actual content

***

### severity

> **severity**: `string`

Defined in: [types-dev/index.d.ts:501](https://github.com/ioBroker/ioBroker.js-controller/blob/45d8b35a61ad57a9b9b3a053e54647eeb3fadbd8/packages/types-dev/index.d.ts#L501)

log level

***

### ts

> **ts**: `number`

Defined in: [types-dev/index.d.ts:503](https://github.com/ioBroker/ioBroker.js-controller/blob/45d8b35a61ad57a9b9b3a053e54647eeb3fadbd8/packages/types-dev/index.d.ts#L503)

timestamp
