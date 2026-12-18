[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / MessageCallbackInfo

# Interface: MessageCallbackInfo

Defined in: [types-dev/index.d.ts:537](https://github.com/ioBroker/ioBroker.js-controller/blob/b25784de813f5f8ffeb9e0674fad7b91ad6774cc/packages/types-dev/index.d.ts#L537)

Callback information for a passed message

## Properties

### ack

> **ack**: `boolean`

Defined in: [types-dev/index.d.ts:543](https://github.com/ioBroker/ioBroker.js-controller/blob/b25784de813f5f8ffeb9e0674fad7b91ad6774cc/packages/types-dev/index.d.ts#L543)

If ack is false, it means the message is a request. If ack is true, it means the message is a response

***

### id

> **id**: `number`

Defined in: [types-dev/index.d.ts:541](https://github.com/ioBroker/ioBroker.js-controller/blob/b25784de813f5f8ffeb9e0674fad7b91ad6774cc/packages/types-dev/index.d.ts#L541)

ID of this callback

***

### message

> **message**: `any`

Defined in: [types-dev/index.d.ts:539](https://github.com/ioBroker/ioBroker.js-controller/blob/b25784de813f5f8ffeb9e0674fad7b91ad6774cc/packages/types-dev/index.d.ts#L539)

The original message payload

***

### time

> **time**: `number`

Defined in: [types-dev/index.d.ts:545](https://github.com/ioBroker/ioBroker.js-controller/blob/b25784de813f5f8ffeb9e0674fad7b91ad6774cc/packages/types-dev/index.d.ts#L545)

Timestamp of this message
