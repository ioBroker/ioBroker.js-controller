[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / SerialPortResourceData

# Interface: SerialPortResourceData

Defined in: [types-dev/index.d.ts:103](https://github.com/ioBroker/ioBroker.js-controller/blob/27c7c6d640409a23a631fb0ef86625ff2ce9d18e/packages/types-dev/index.d.ts#L103)

A serial port occupied by an instance

## Properties

### baudRate?

> `optional` **baudRate?**: `number`

Defined in: [types-dev/index.d.ts:110](https://github.com/ioBroker/ioBroker.js-controller/blob/27c7c6d640409a23a631fb0ef86625ff2ce9d18e/packages/types-dev/index.d.ts#L110)

Baud rate the port is opened with, if known

***

### device?

> `optional` **device?**: `string`

Defined in: [types-dev/index.d.ts:116](https://github.com/ioBroker/ioBroker.js-controller/blob/27c7c6d640409a23a631fb0ef86625ff2ce9d18e/packages/types-dev/index.d.ts#L116)

The device `port` resolves to, e.g. "/dev/ttyUSB0" for a "/dev/serial/by-id/..." link or "COM3" for
"\\\\.\\com3". Set by the host on registration and used to recognize the same port under different
names; an adapter does not set it.

***

### port

> **port**: `string`

Defined in: [types-dev/index.d.ts:108](https://github.com/ioBroker/ioBroker.js-controller/blob/27c7c6d640409a23a631fb0ef86625ff2ce9d18e/packages/types-dev/index.d.ts#L108)

System path or name of the serial port as the adapter opens it, e.g. "/dev/ttyUSB0", a stable
"/dev/serial/by-id/..." link or "COM3"
