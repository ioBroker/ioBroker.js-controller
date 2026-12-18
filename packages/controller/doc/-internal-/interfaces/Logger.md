[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / Logger

# Interface: Logger

Defined in: [types-dev/index.d.ts:489](https://github.com/ioBroker/ioBroker.js-controller/blob/b25784de813f5f8ffeb9e0674fad7b91ad6774cc/packages/types-dev/index.d.ts#L489)

## Properties

### level

> **level**: [`LogLevel`](../type-aliases/LogLevel.md)

Defined in: [types-dev/index.d.ts:502](https://github.com/ioBroker/ioBroker.js-controller/blob/b25784de813f5f8ffeb9e0674fad7b91ad6774cc/packages/types-dev/index.d.ts#L502)

Verbosity of the log output

## Methods

### debug()

> **debug**(`message`): `void`

Defined in: [types-dev/index.d.ts:493](https://github.com/ioBroker/ioBroker.js-controller/blob/b25784de813f5f8ffeb9e0674fad7b91ad6774cc/packages/types-dev/index.d.ts#L493)

log a message with debug level

#### Parameters

##### message

`string`

#### Returns

`void`

***

### error()

> **error**(`message`): `void`

Defined in: [types-dev/index.d.ts:499](https://github.com/ioBroker/ioBroker.js-controller/blob/b25784de813f5f8ffeb9e0674fad7b91ad6774cc/packages/types-dev/index.d.ts#L499)

log a message with error severity

#### Parameters

##### message

`string`

#### Returns

`void`

***

### info()

> **info**(`message`): `void`

Defined in: [types-dev/index.d.ts:495](https://github.com/ioBroker/ioBroker.js-controller/blob/b25784de813f5f8ffeb9e0674fad7b91ad6774cc/packages/types-dev/index.d.ts#L495)

log a message with info level (default output level for all adapters)

#### Parameters

##### message

`string`

#### Returns

`void`

***

### silly()

> **silly**(`message`): `void`

Defined in: [types-dev/index.d.ts:491](https://github.com/ioBroker/ioBroker.js-controller/blob/b25784de813f5f8ffeb9e0674fad7b91ad6774cc/packages/types-dev/index.d.ts#L491)

log a message with silly level

#### Parameters

##### message

`string`

#### Returns

`void`

***

### warn()

> **warn**(`message`): `void`

Defined in: [types-dev/index.d.ts:497](https://github.com/ioBroker/ioBroker.js-controller/blob/b25784de813f5f8ffeb9e0674fad7b91ad6774cc/packages/types-dev/index.d.ts#L497)

log a message with warning severity

#### Parameters

##### message

`string`

#### Returns

`void`
