[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / SendToOptions

# Interface: SendToOptions

Defined in: [adapter/src/lib/\_Types.ts:678](https://github.com/ioBroker/ioBroker.js-controller/blob/d6b641f892d8a327f63edae0b423bfcb942ef1a2/packages/adapter/src/lib/_Types.ts#L678)

Options controlling how a message is sent

## Properties

### timeout?

> `optional` **timeout?**: `number`

Defined in: [adapter/src/lib/\_Types.ts:680](https://github.com/ioBroker/ioBroker.js-controller/blob/d6b641f892d8a327f63edae0b423bfcb942ef1a2/packages/adapter/src/lib/_Types.ts#L680)

Method throws or calls error cb if callback not called in time, works for single targets only

***

### user?

> `optional` **user?**: `` `system.user.${string}` ``

Defined in: [adapter/src/lib/\_Types.ts:682](https://github.com/ioBroker/ioBroker.js-controller/blob/d6b641f892d8a327f63edae0b423bfcb942ef1a2/packages/adapter/src/lib/_Types.ts#L682)

The user on whose behalf the message is sent
