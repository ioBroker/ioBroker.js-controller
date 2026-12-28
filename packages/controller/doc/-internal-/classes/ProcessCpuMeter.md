[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / ProcessCpuMeter

# Class: ProcessCpuMeter

Defined in: common/build/esm/lib/common/processCpu.d.ts:14

Measures the CPU usage of the own process

Node.js reads the values directly from the OS, so no other process has to be started for them. `pidusage` started a
PowerShell for every measurement on a Windows without WMIC.

## Constructors

### Constructor

> **new ProcessCpuMeter**(): `ProcessCpuMeter`

#### Returns

`ProcessCpuMeter`

## Methods

### measure()

> **measure**(): [`ProcessCpuUsage`](../interfaces/ProcessCpuUsage.md)

Defined in: common/build/esm/lib/common/processCpu.d.ts:19

Measure the CPU usage, the first call returns the average load since the start of the process

#### Returns

[`ProcessCpuUsage`](../interfaces/ProcessCpuUsage.md)
