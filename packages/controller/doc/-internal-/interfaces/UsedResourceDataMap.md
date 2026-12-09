[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / UsedResourceDataMap

# Interface: UsedResourceDataMap

Defined in: [types-dev/index.d.ts:175](https://github.com/ioBroker/ioBroker.js-controller/blob/e4ec16e0951ef8481f19ca39f0c848cf271ec797/packages/types-dev/index.d.ts#L175)

Maps every known resource type to its strictly typed payload.
To introduce a new resource type, add its `RESOURCE_TYPE: RESOURCE_TYPE_Data` entry here
(this map is intentionally open for module augmentation by adapters that own custom resources).

## Properties

### bluetooth

> **bluetooth**: [`BluetoothResourceData`](BluetoothResourceData.md)

Defined in: [types-dev/index.d.ts:180](https://github.com/ioBroker/ioBroker.js-controller/blob/e4ec16e0951ef8481f19ca39f0c848cf271ec797/packages/types-dev/index.d.ts#L180)

***

### gpio

> **gpio**: [`GpioResourceData`](GpioResourceData.md)

Defined in: [types-dev/index.d.ts:181](https://github.com/ioBroker/ioBroker.js-controller/blob/e4ec16e0951ef8481f19ca39f0c848cf271ec797/packages/types-dev/index.d.ts#L181)

***

### serialPort

> **serialPort**: [`SerialPortResourceData`](SerialPortResourceData.md)

Defined in: [types-dev/index.d.ts:176](https://github.com/ioBroker/ioBroker.js-controller/blob/e4ec16e0951ef8481f19ca39f0c848cf271ec797/packages/types-dev/index.d.ts#L176)

***

### tcpPort

> **tcpPort**: [`TcpPortResourceData`](TcpPortResourceData.md)

Defined in: [types-dev/index.d.ts:177](https://github.com/ioBroker/ioBroker.js-controller/blob/e4ec16e0951ef8481f19ca39f0c848cf271ec797/packages/types-dev/index.d.ts#L177)

***

### udpPort

> **udpPort**: [`UdpPortResourceData`](UdpPortResourceData.md)

Defined in: [types-dev/index.d.ts:178](https://github.com/ioBroker/ioBroker.js-controller/blob/e4ec16e0951ef8481f19ca39f0c848cf271ec797/packages/types-dev/index.d.ts#L178)

***

### usb

> **usb**: [`UsbResourceData`](UsbResourceData.md)

Defined in: [types-dev/index.d.ts:179](https://github.com/ioBroker/ioBroker.js-controller/blob/e4ec16e0951ef8481f19ca39f0c848cf271ec797/packages/types-dev/index.d.ts#L179)
