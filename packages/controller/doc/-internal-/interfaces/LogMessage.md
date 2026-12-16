[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / LogMessage

# Interface: LogMessage

Defined in: [types-dev/index.d.ts:503](https://github.com/ioBroker/ioBroker.js-controller/blob/14988f49e1c357147861d4e7bbbedb0d95cabe69/packages/types-dev/index.d.ts#L503)

Log message

## Properties

### \_id

> **\_id**: `number`

Defined in: [types-dev/index.d.ts:505](https://github.com/ioBroker/ioBroker.js-controller/blob/14988f49e1c357147861d4e7bbbedb0d95cabe69/packages/types-dev/index.d.ts#L505)

unique ID

***

### alreadyPushed?

> `optional` **alreadyPushed?**: `boolean`

Defined in: [types-dev/index.d.ts:519](https://github.com/ioBroker/ioBroker.js-controller/blob/14988f49e1c357147861d4e7bbbedb0d95cabe69/packages/types-dev/index.d.ts#L519)

Set when the producer of this record has already pushed it to the log transporters itself, so
that a host which logs the record a second time - e.g. captured from the output of a child
process - does not push it again and show it twice

***

### from

> **from**: `string`

Defined in: [types-dev/index.d.ts:507](https://github.com/ioBroker/ioBroker.js-controller/blob/14988f49e1c357147861d4e7bbbedb0d95cabe69/packages/types-dev/index.d.ts#L507)

id of the source instance

***

### message

> **message**: `string`

Defined in: [types-dev/index.d.ts:513](https://github.com/ioBroker/ioBroker.js-controller/blob/14988f49e1c357147861d4e7bbbedb0d95cabe69/packages/types-dev/index.d.ts#L513)

actual content

***

### severity

> **severity**: `string`

Defined in: [types-dev/index.d.ts:509](https://github.com/ioBroker/ioBroker.js-controller/blob/14988f49e1c357147861d4e7bbbedb0d95cabe69/packages/types-dev/index.d.ts#L509)

log level

***

### ts

> **ts**: `number`

Defined in: [types-dev/index.d.ts:511](https://github.com/ioBroker/ioBroker.js-controller/blob/14988f49e1c357147861d4e7bbbedb0d95cabe69/packages/types-dev/index.d.ts#L511)

timestamp
