[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / VisWidget

# Interface: VisWidget

Defined in: [types-dev/objects.d.ts:697](https://github.com/ioBroker/ioBroker.js-controller/blob/8ff21b4930f2a50c8075ff5b4ce9ea986b37aab8/packages/types-dev/objects.d.ts#L697)

## Properties

### bundlerType?

> `optional` **bundlerType?**: `"module"`

Defined in: [types-dev/objects.d.ts:703](https://github.com/ioBroker/ioBroker.js-controller/blob/8ff21b4930f2a50c8075ff5b4ce9ea986b37aab8/packages/types-dev/objects.d.ts#L703)

If the widget was written with TypeScript

***

### components

> **components**: `string`[]

Defined in: [types-dev/objects.d.ts:701](https://github.com/ioBroker/ioBroker.js-controller/blob/8ff21b4930f2a50c8075ff5b4ce9ea986b37aab8/packages/types-dev/objects.d.ts#L701)

***

### i18n

> **i18n**: `true` \| [`Translated`](../type-aliases/Translated.md) \| `"component"`

Defined in: [types-dev/objects.d.ts:698](https://github.com/ioBroker/ioBroker.js-controller/blob/8ff21b4930f2a50c8075ff5b4ce9ea986b37aab8/packages/types-dev/objects.d.ts#L698)

***

### ignoreInVersions?

> `optional` **ignoreInVersions?**: `number`[]

Defined in: [types-dev/objects.d.ts:705](https://github.com/ioBroker/ioBroker.js-controller/blob/8ff21b4930f2a50c8075ff5b4ce9ea986b37aab8/packages/types-dev/objects.d.ts#L705)

The vis widget does not support the listed major versions of vis

***

### name

> **name**: `string`

Defined in: [types-dev/objects.d.ts:699](https://github.com/ioBroker/ioBroker.js-controller/blob/8ff21b4930f2a50c8075ff5b4ce9ea986b37aab8/packages/types-dev/objects.d.ts#L699)

***

### services?

> `optional` **services?**: `string`[]

Defined in: [types-dev/objects.d.ts:711](https://github.com/ioBroker/ioBroker.js-controller/blob/8ff21b4930f2a50c8075ff5b4ce9ea986b37aab8/packages/types-dev/objects.d.ts#L711)

Background components of the set, exposed by its module federation like the `components`. vis-2 renders each of them once
in the runtime, next to the views and whichever view is shown, with the widgets of the set in all views of the project that
the user may see. For what must not stop with its view, e.g. a phone that has to stay registered to ring.

***

### url

> **url**: `string`

Defined in: [types-dev/objects.d.ts:700](https://github.com/ioBroker/ioBroker.js-controller/blob/8ff21b4930f2a50c8075ff5b4ce9ea986b37aab8/packages/types-dev/objects.d.ts#L700)
