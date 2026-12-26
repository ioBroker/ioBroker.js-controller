[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / MessageCallbackInfo

# Interface: MessageCallbackInfo

Defined in: [types-dev/index.d.ts:537](https://github.com/ioBroker/ioBroker.js-controller/blob/8ff21b4930f2a50c8075ff5b4ce9ea986b37aab8/packages/types-dev/index.d.ts#L537)

Callback information for a passed message

## Properties

### ack

> **ack**: `boolean`

Defined in: [types-dev/index.d.ts:543](https://github.com/ioBroker/ioBroker.js-controller/blob/8ff21b4930f2a50c8075ff5b4ce9ea986b37aab8/packages/types-dev/index.d.ts#L543)

If ack is false, it means the message is a request. If ack is true, it means the message is a response

***

### id

> **id**: `number`

Defined in: [types-dev/index.d.ts:541](https://github.com/ioBroker/ioBroker.js-controller/blob/8ff21b4930f2a50c8075ff5b4ce9ea986b37aab8/packages/types-dev/index.d.ts#L541)

ID of this callback

***

### message

> **message**: `any`

Defined in: [types-dev/index.d.ts:539](https://github.com/ioBroker/ioBroker.js-controller/blob/8ff21b4930f2a50c8075ff5b4ce9ea986b37aab8/packages/types-dev/index.d.ts#L539)

The original message payload

***

### time

> **time**: `number`

Defined in: [types-dev/index.d.ts:545](https://github.com/ioBroker/ioBroker.js-controller/blob/8ff21b4930f2a50c8075ff5b4ce9ea986b37aab8/packages/types-dev/index.d.ts#L545)

Timestamp of this message
