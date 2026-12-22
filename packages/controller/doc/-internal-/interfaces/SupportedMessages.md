[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / SupportedMessages

# Interface: SupportedMessages

Defined in: [types-dev/objects.d.ts:518](https://github.com/ioBroker/ioBroker.js-controller/blob/ce71c7e13f97c4f421e38d32358804876baaee9a/packages/types-dev/objects.d.ts#L518)

Object that defines if the adapter supports receiving messages via sendTo.
Additionally, it defines if specific messages are supported.
If one property is enabled, the object `system.adapter.<adapterName>.<adapterInstance>.messagebox will be created to send messages to the adapter (used for email, pushover, etc...)

## Properties

### custom?

> `optional` **custom?**: `boolean`

Defined in: [types-dev/objects.d.ts:520](https://github.com/ioBroker/ioBroker.js-controller/blob/ce71c7e13f97c4f421e38d32358804876baaee9a/packages/types-dev/objects.d.ts#L520)

If custom messages are supported (same as legacy messagebox)

***

### deviceManager?

> `optional` **deviceManager?**: `boolean`

Defined in: [types-dev/objects.d.ts:526](https://github.com/ioBroker/ioBroker.js-controller/blob/ce71c7e13f97c4f421e38d32358804876baaee9a/packages/types-dev/objects.d.ts#L526)

If the adapter supports the device manager and thus responds to the corresponding messages

***

### getHistory?

> `optional` **getHistory?**: `boolean`

Defined in: [types-dev/objects.d.ts:528](https://github.com/ioBroker/ioBroker.js-controller/blob/ce71c7e13f97c4f421e38d32358804876baaee9a/packages/types-dev/objects.d.ts#L528)

If the adapter supports getHistory message.

***

### health?

> `optional` **health?**: `boolean`

Defined in: [types-dev/objects.d.ts:545](https://github.com/ioBroker/ioBroker.js-controller/blob/ce71c7e13f97c4f421e38d32358804876baaee9a/packages/types-dev/objects.d.ts#L545)

If the adapter answers the message `getHealth` (HealthRequest) with HealthAnswer: what is
wrong that only the adapter knows, e.g. a license that ends, a login that is rejected or a script that
stopped. admin asks every running instance with this flag during the check of its system health.

***

### help?

> `optional` **help?**: `boolean`

Defined in: [types-dev/objects.d.ts:533](https://github.com/ioBroker/ioBroker.js-controller/blob/ce71c7e13f97c4f421e38d32358804876baaee9a/packages/types-dev/objects.d.ts#L533)

If the adapter answers the message `help` with HelpAnswer: an English text that describes its messages
(parameters and answers) and its states, for AI agents (e.g. pi-agent) and script authors.

***

### notifications?

> `optional` **notifications?**: `boolean`

Defined in: [types-dev/objects.d.ts:522](https://github.com/ioBroker/ioBroker.js-controller/blob/ce71c7e13f97c4f421e38d32358804876baaee9a/packages/types-dev/objects.d.ts#L522)

If notification handling is supported, for information, see https://github.com/foxriver76/ioBroker.notification-manager#requirements-for-messaging-adapters

***

### stateUsages?

> `optional` **stateUsages?**: `boolean`

Defined in: [types-dev/objects.d.ts:539](https://github.com/ioBroker/ioBroker.js-controller/blob/ce71c7e13f97c4f421e38d32358804876baaee9a/packages/types-dev/objects.d.ts#L539)

If the adapter answers the message `getStateUsages` (StateUsagesRequest) with StateUsagesAnswer:
where it uses states and objects (in scripts, views, scenes, ...), so admin can show where an ID is used
and warn before it is deleted.

***

### stopInstance?

> `optional` **stopInstance?**: `number` \| `boolean`

Defined in: [types-dev/objects.d.ts:524](https://github.com/ioBroker/ioBroker.js-controller/blob/ce71c7e13f97c4f421e38d32358804876baaee9a/packages/types-dev/objects.d.ts#L524)

If the adapter supports signal stopInstance. Use number if you need more than 1000 ms for the stop routine. The signal will be sent before stop to the adapter. (used if problems occurred with SIGTERM).
