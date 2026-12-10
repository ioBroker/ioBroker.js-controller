[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / VisWidget

# Interface: VisWidget

Defined in: [types-dev/objects.d.ts:589](https://github.com/ioBroker/ioBroker.js-controller/blob/e1c792dd10007f3969d1bc1edb508a7fe23bd463/packages/types-dev/objects.d.ts#L589)

## Properties

### bundlerType?

> `optional` **bundlerType?**: `"module"`

Defined in: [types-dev/objects.d.ts:595](https://github.com/ioBroker/ioBroker.js-controller/blob/e1c792dd10007f3969d1bc1edb508a7fe23bd463/packages/types-dev/objects.d.ts#L595)

If the widget was written with TypeScript

***

### components

> **components**: `string`[]

Defined in: [types-dev/objects.d.ts:593](https://github.com/ioBroker/ioBroker.js-controller/blob/e1c792dd10007f3969d1bc1edb508a7fe23bd463/packages/types-dev/objects.d.ts#L593)

***

### i18n

> **i18n**: `true` \| [`Translated`](../type-aliases/Translated.md) \| `"component"`

Defined in: [types-dev/objects.d.ts:590](https://github.com/ioBroker/ioBroker.js-controller/blob/e1c792dd10007f3969d1bc1edb508a7fe23bd463/packages/types-dev/objects.d.ts#L590)

***

### ignoreInVersions?

> `optional` **ignoreInVersions?**: `number`[]

Defined in: [types-dev/objects.d.ts:597](https://github.com/ioBroker/ioBroker.js-controller/blob/e1c792dd10007f3969d1bc1edb508a7fe23bd463/packages/types-dev/objects.d.ts#L597)

The vis widget does not support the listed major versions of vis

***

### name

> **name**: `string`

Defined in: [types-dev/objects.d.ts:591](https://github.com/ioBroker/ioBroker.js-controller/blob/e1c792dd10007f3969d1bc1edb508a7fe23bd463/packages/types-dev/objects.d.ts#L591)

***

### services?

> `optional` **services?**: `string`[]

Defined in: [types-dev/objects.d.ts:603](https://github.com/ioBroker/ioBroker.js-controller/blob/e1c792dd10007f3969d1bc1edb508a7fe23bd463/packages/types-dev/objects.d.ts#L603)

Background components of the set, exposed by its module federation like the `components`. vis-2 renders each of them once
in the runtime, next to the views and whichever view is shown, with the widgets of the set in all views of the project that
the user may see. For what must not stop with its view, e.g. a phone that has to stay registered to ring.

***

### url

> **url**: `string`

Defined in: [types-dev/objects.d.ts:592](https://github.com/ioBroker/ioBroker.js-controller/blob/e1c792dd10007f3969d1bc1edb508a7fe23bd463/packages/types-dev/objects.d.ts#L592)
