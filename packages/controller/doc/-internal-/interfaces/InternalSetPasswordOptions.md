[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / InternalSetPasswordOptions

# Interface: InternalSetPasswordOptions

Defined in: [adapter/src/lib/\_Types.ts:373](https://github.com/ioBroker/ioBroker.js-controller/blob/d6b641f892d8a327f63edae0b423bfcb942ef1a2/packages/adapter/src/lib/_Types.ts#L373)

Options for setting a user's password

## Properties

### callback?

> `optional` **callback?**: [`ErrorCallback`](../type-aliases/ErrorCallback.md)

Defined in: [adapter/src/lib/\_Types.ts:381](https://github.com/ioBroker/ioBroker.js-controller/blob/d6b641f892d8a327f63edae0b423bfcb942ef1a2/packages/adapter/src/lib/_Types.ts#L381)

Called once the password has been set

***

### options?

> `optional` **options?**: \{ `user?`: `` `system.user.${string}` ``; \} \| `null`

Defined in: [adapter/src/lib/\_Types.ts:379](https://github.com/ioBroker/ioBroker.js-controller/blob/d6b641f892d8a327f63edae0b423bfcb942ef1a2/packages/adapter/src/lib/_Types.ts#L379)

Optional settings including the user context

***

### pw

> **pw**: `string`

Defined in: [adapter/src/lib/\_Types.ts:377](https://github.com/ioBroker/ioBroker.js-controller/blob/d6b641f892d8a327f63edae0b423bfcb942ef1a2/packages/adapter/src/lib/_Types.ts#L377)

The new password

***

### user

> **user**: `string`

Defined in: [adapter/src/lib/\_Types.ts:375](https://github.com/ioBroker/ioBroker.js-controller/blob/d6b641f892d8a327f63edae0b423bfcb942ef1a2/packages/adapter/src/lib/_Types.ts#L375)

The user whose password is set
