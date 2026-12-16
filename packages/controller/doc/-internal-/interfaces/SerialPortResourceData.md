[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / SerialPortResourceData

# Interface: SerialPortResourceData

Defined in: [types-dev/index.d.ts:104](https://github.com/ioBroker/ioBroker.js-controller/blob/ea586c812d683d76aecfc7cf95388df6c933c454/packages/types-dev/index.d.ts#L104)

A serial port occupied by an instance

## Properties

### baudRate?

> `optional` **baudRate?**: `number`

Defined in: [types-dev/index.d.ts:111](https://github.com/ioBroker/ioBroker.js-controller/blob/ea586c812d683d76aecfc7cf95388df6c933c454/packages/types-dev/index.d.ts#L111)

Baud rate the port is opened with, if known

***

### device?

> `optional` **device?**: `string`

Defined in: [types-dev/index.d.ts:117](https://github.com/ioBroker/ioBroker.js-controller/blob/ea586c812d683d76aecfc7cf95388df6c933c454/packages/types-dev/index.d.ts#L117)

The device `port` resolves to, e.g. "/dev/ttyUSB0" for a "/dev/serial/by-id/..." link or "COM3" for
"\\\\.\\com3". Set by the host on registration and used to recognize the same port under different
names; an adapter does not set it.

***

### port

> **port**: `string`

Defined in: [types-dev/index.d.ts:109](https://github.com/ioBroker/ioBroker.js-controller/blob/ea586c812d683d76aecfc7cf95388df6c933c454/packages/types-dev/index.d.ts#L109)

System path or name of the serial port as the adapter opens it, e.g. "/dev/ttyUSB0", a stable
"/dev/serial/by-id/..." link or "COM3"
