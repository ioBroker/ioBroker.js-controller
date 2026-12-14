[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / Logger

# Interface: Logger

Defined in: [types-dev/index.d.ts:485](https://github.com/ioBroker/ioBroker.js-controller/blob/854b5d110a12c51f18a38301a3e6ea46ce5f275d/packages/types-dev/index.d.ts#L485)

## Properties

### level

> **level**: [`LogLevel`](../type-aliases/LogLevel.md)

Defined in: [types-dev/index.d.ts:498](https://github.com/ioBroker/ioBroker.js-controller/blob/854b5d110a12c51f18a38301a3e6ea46ce5f275d/packages/types-dev/index.d.ts#L498)

Verbosity of the log output

## Methods

### debug()

> **debug**(`message`): `void`

Defined in: [types-dev/index.d.ts:489](https://github.com/ioBroker/ioBroker.js-controller/blob/854b5d110a12c51f18a38301a3e6ea46ce5f275d/packages/types-dev/index.d.ts#L489)

log a message with debug level

#### Parameters

##### message

`string`

#### Returns

`void`

***

### error()

> **error**(`message`): `void`

Defined in: [types-dev/index.d.ts:495](https://github.com/ioBroker/ioBroker.js-controller/blob/854b5d110a12c51f18a38301a3e6ea46ce5f275d/packages/types-dev/index.d.ts#L495)

log a message with error severity

#### Parameters

##### message

`string`

#### Returns

`void`

***

### info()

> **info**(`message`): `void`

Defined in: [types-dev/index.d.ts:491](https://github.com/ioBroker/ioBroker.js-controller/blob/854b5d110a12c51f18a38301a3e6ea46ce5f275d/packages/types-dev/index.d.ts#L491)

log a message with info level (default output level for all adapters)

#### Parameters

##### message

`string`

#### Returns

`void`

***

### silly()

> **silly**(`message`): `void`

Defined in: [types-dev/index.d.ts:487](https://github.com/ioBroker/ioBroker.js-controller/blob/854b5d110a12c51f18a38301a3e6ea46ce5f275d/packages/types-dev/index.d.ts#L487)

log a message with silly level

#### Parameters

##### message

`string`

#### Returns

`void`

***

### warn()

> **warn**(`message`): `void`

Defined in: [types-dev/index.d.ts:493](https://github.com/ioBroker/ioBroker.js-controller/blob/854b5d110a12c51f18a38301a3e6ea46ce5f275d/packages/types-dev/index.d.ts#L493)

log a message with warning severity

#### Parameters

##### message

`string`

#### Returns

`void`
