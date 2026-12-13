[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / MessageCallbackInfo

# Interface: MessageCallbackInfo

Defined in: [types-dev/index.d.ts:533](https://github.com/ioBroker/ioBroker.js-controller/blob/27c7c6d640409a23a631fb0ef86625ff2ce9d18e/packages/types-dev/index.d.ts#L533)

Callback information for a passed message

## Properties

### ack

> **ack**: `boolean`

Defined in: [types-dev/index.d.ts:539](https://github.com/ioBroker/ioBroker.js-controller/blob/27c7c6d640409a23a631fb0ef86625ff2ce9d18e/packages/types-dev/index.d.ts#L539)

If ack is false, it means the message is a request. If ack is true, it means the message is a response

***

### id

> **id**: `number`

Defined in: [types-dev/index.d.ts:537](https://github.com/ioBroker/ioBroker.js-controller/blob/27c7c6d640409a23a631fb0ef86625ff2ce9d18e/packages/types-dev/index.d.ts#L537)

ID of this callback

***

### message

> **message**: `any`

Defined in: [types-dev/index.d.ts:535](https://github.com/ioBroker/ioBroker.js-controller/blob/27c7c6d640409a23a631fb0ef86625ff2ce9d18e/packages/types-dev/index.d.ts#L535)

The original message payload

***

### time

> **time**: `number`

Defined in: [types-dev/index.d.ts:541](https://github.com/ioBroker/ioBroker.js-controller/blob/27c7c6d640409a23a631fb0ef86625ff2ce9d18e/packages/types-dev/index.d.ts#L541)

Timestamp of this message
