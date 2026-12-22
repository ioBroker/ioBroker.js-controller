[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / UsedResourceDataMap

# Interface: UsedResourceDataMap

Defined in: [types-dev/index.d.ts:180](https://github.com/ioBroker/ioBroker.js-controller/blob/ce71c7e13f97c4f421e38d32358804876baaee9a/packages/types-dev/index.d.ts#L180)

Maps every known resource type to its strictly typed payload.
To introduce a new resource type, add its `RESOURCE_TYPE: RESOURCE_TYPE_Data` entry here
(this map is intentionally open for module augmentation by adapters that own custom resources).

## Properties

### bluetooth

> **bluetooth**: [`BluetoothResourceData`](BluetoothResourceData.md)

Defined in: [types-dev/index.d.ts:185](https://github.com/ioBroker/ioBroker.js-controller/blob/ce71c7e13f97c4f421e38d32358804876baaee9a/packages/types-dev/index.d.ts#L185)

***

### gpio

> **gpio**: [`GpioResourceData`](GpioResourceData.md)

Defined in: [types-dev/index.d.ts:186](https://github.com/ioBroker/ioBroker.js-controller/blob/ce71c7e13f97c4f421e38d32358804876baaee9a/packages/types-dev/index.d.ts#L186)

***

### serialPort

> **serialPort**: [`SerialPortResourceData`](SerialPortResourceData.md)

Defined in: [types-dev/index.d.ts:181](https://github.com/ioBroker/ioBroker.js-controller/blob/ce71c7e13f97c4f421e38d32358804876baaee9a/packages/types-dev/index.d.ts#L181)

***

### tcpPort

> **tcpPort**: [`TcpPortResourceData`](TcpPortResourceData.md)

Defined in: [types-dev/index.d.ts:182](https://github.com/ioBroker/ioBroker.js-controller/blob/ce71c7e13f97c4f421e38d32358804876baaee9a/packages/types-dev/index.d.ts#L182)

***

### udpPort

> **udpPort**: [`UdpPortResourceData`](UdpPortResourceData.md)

Defined in: [types-dev/index.d.ts:183](https://github.com/ioBroker/ioBroker.js-controller/blob/ce71c7e13f97c4f421e38d32358804876baaee9a/packages/types-dev/index.d.ts#L183)

***

### usb

> **usb**: [`UsbResourceData`](UsbResourceData.md)

Defined in: [types-dev/index.d.ts:184](https://github.com/ioBroker/ioBroker.js-controller/blob/ce71c7e13f97c4f421e38d32358804876baaee9a/packages/types-dev/index.d.ts#L184)
