[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / Logger

# Interface: Logger

Defined in: [types-dev/index.d.ts:484](https://github.com/ioBroker/ioBroker.js-controller/blob/e1c792dd10007f3969d1bc1edb508a7fe23bd463/packages/types-dev/index.d.ts#L484)

## Properties

### level

> **level**: [`LogLevel`](../type-aliases/LogLevel.md)

Defined in: [types-dev/index.d.ts:497](https://github.com/ioBroker/ioBroker.js-controller/blob/e1c792dd10007f3969d1bc1edb508a7fe23bd463/packages/types-dev/index.d.ts#L497)

Verbosity of the log output

## Methods

### debug()

> **debug**(`message`): `void`

Defined in: [types-dev/index.d.ts:488](https://github.com/ioBroker/ioBroker.js-controller/blob/e1c792dd10007f3969d1bc1edb508a7fe23bd463/packages/types-dev/index.d.ts#L488)

log a message with debug level

#### Parameters

##### message

`string`

#### Returns

`void`

***

### error()

> **error**(`message`): `void`

Defined in: [types-dev/index.d.ts:494](https://github.com/ioBroker/ioBroker.js-controller/blob/e1c792dd10007f3969d1bc1edb508a7fe23bd463/packages/types-dev/index.d.ts#L494)

log a message with error severity

#### Parameters

##### message

`string`

#### Returns

`void`

***

### info()

> **info**(`message`): `void`

Defined in: [types-dev/index.d.ts:490](https://github.com/ioBroker/ioBroker.js-controller/blob/e1c792dd10007f3969d1bc1edb508a7fe23bd463/packages/types-dev/index.d.ts#L490)

log a message with info level (default output level for all adapters)

#### Parameters

##### message

`string`

#### Returns

`void`

***

### silly()

> **silly**(`message`): `void`

Defined in: [types-dev/index.d.ts:486](https://github.com/ioBroker/ioBroker.js-controller/blob/e1c792dd10007f3969d1bc1edb508a7fe23bd463/packages/types-dev/index.d.ts#L486)

log a message with silly level

#### Parameters

##### message

`string`

#### Returns

`void`

***

### warn()

> **warn**(`message`): `void`

Defined in: [types-dev/index.d.ts:492](https://github.com/ioBroker/ioBroker.js-controller/blob/e1c792dd10007f3969d1bc1edb508a7fe23bd463/packages/types-dev/index.d.ts#L492)

log a message with warning severity

#### Parameters

##### message

`string`

#### Returns

`void`
