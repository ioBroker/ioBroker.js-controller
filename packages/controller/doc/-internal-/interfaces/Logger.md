[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / Logger

# Interface: Logger

Defined in: [types-dev/index.d.ts:475](https://github.com/ioBroker/ioBroker.js-controller/blob/cc4e843e1d938adabba619d29a9868a47558dc8d/packages/types-dev/index.d.ts#L475)

## Properties

### level

> **level**: [`LogLevel`](../type-aliases/LogLevel.md)

Defined in: [types-dev/index.d.ts:488](https://github.com/ioBroker/ioBroker.js-controller/blob/cc4e843e1d938adabba619d29a9868a47558dc8d/packages/types-dev/index.d.ts#L488)

Verbosity of the log output

## Methods

### debug()

> **debug**(`message`): `void`

Defined in: [types-dev/index.d.ts:479](https://github.com/ioBroker/ioBroker.js-controller/blob/cc4e843e1d938adabba619d29a9868a47558dc8d/packages/types-dev/index.d.ts#L479)

log a message with debug level

#### Parameters

##### message

`string`

#### Returns

`void`

***

### error()

> **error**(`message`): `void`

Defined in: [types-dev/index.d.ts:485](https://github.com/ioBroker/ioBroker.js-controller/blob/cc4e843e1d938adabba619d29a9868a47558dc8d/packages/types-dev/index.d.ts#L485)

log a message with error severity

#### Parameters

##### message

`string`

#### Returns

`void`

***

### info()

> **info**(`message`): `void`

Defined in: [types-dev/index.d.ts:481](https://github.com/ioBroker/ioBroker.js-controller/blob/cc4e843e1d938adabba619d29a9868a47558dc8d/packages/types-dev/index.d.ts#L481)

log a message with info level (default output level for all adapters)

#### Parameters

##### message

`string`

#### Returns

`void`

***

### silly()

> **silly**(`message`): `void`

Defined in: [types-dev/index.d.ts:477](https://github.com/ioBroker/ioBroker.js-controller/blob/cc4e843e1d938adabba619d29a9868a47558dc8d/packages/types-dev/index.d.ts#L477)

log a message with silly level

#### Parameters

##### message

`string`

#### Returns

`void`

***

### warn()

> **warn**(`message`): `void`

Defined in: [types-dev/index.d.ts:483](https://github.com/ioBroker/ioBroker.js-controller/blob/cc4e843e1d938adabba619d29a9868a47558dc8d/packages/types-dev/index.d.ts#L483)

log a message with warning severity

#### Parameters

##### message

`string`

#### Returns

`void`
