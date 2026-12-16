[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / UsbResourceData

# Interface: UsbResourceData

Defined in: [types-dev/index.d.ts:141](https://github.com/ioBroker/ioBroker.js-controller/blob/ea586c812d683d76aecfc7cf95388df6c933c454/packages/types-dev/index.d.ts#L141)

A USB device occupied by an instance

## Properties

### path

> **path**: `string`

Defined in: [types-dev/index.d.ts:143](https://github.com/ioBroker/ioBroker.js-controller/blob/ea586c812d683d76aecfc7cf95388df6c933c454/packages/types-dev/index.d.ts#L143)

System path of the USB device, e.g. "/dev/bus/usb/001/004" or "\\\\.\\COM3"

***

### productId?

> `optional` **productId?**: `string`

Defined in: [types-dev/index.d.ts:147](https://github.com/ioBroker/ioBroker.js-controller/blob/ea586c812d683d76aecfc7cf95388df6c933c454/packages/types-dev/index.d.ts#L147)

USB product id (hex string), e.g. "ea60"

***

### vendorId?

> `optional` **vendorId?**: `string`

Defined in: [types-dev/index.d.ts:145](https://github.com/ioBroker/ioBroker.js-controller/blob/ea586c812d683d76aecfc7cf95388df6c933c454/packages/types-dev/index.d.ts#L145)

USB vendor id (hex string), e.g. "10c4"
