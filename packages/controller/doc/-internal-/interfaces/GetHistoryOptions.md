[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / GetHistoryOptions

# Interface: GetHistoryOptions

Defined in: [types-dev/index.d.ts:582](https://github.com/ioBroker/ioBroker.js-controller/blob/cc4e843e1d938adabba619d29a9868a47558dc8d/packages/types-dev/index.d.ts#L582)

## Properties

### ack?

> `optional` **ack?**: `boolean`

Defined in: [types-dev/index.d.ts:595](https://github.com/ioBroker/ioBroker.js-controller/blob/cc4e843e1d938adabba619d29a9868a47558dc8d/packages/types-dev/index.d.ts#L595)

if `ack` field should be included in answer

***

### addId?

> `optional` **addId?**: `boolean`

Defined in: [types-dev/index.d.ts:599](https://github.com/ioBroker/ioBroker.js-controller/blob/cc4e843e1d938adabba619d29a9868a47558dc8d/packages/types-dev/index.d.ts#L599)

if `id` field should be included in answer

***

### aggregate?

> `optional` **aggregate?**: `"max"` \| `"min"` \| `"count"` \| `"none"` \| `"onchange"` \| `"minmax"` \| `"average"` \| `"total"` \| `"percentile"` \| `"quantile"` \| `"integral"` \| `"integralTotal"`

Defined in: [types-dev/index.d.ts:609](https://github.com/ioBroker/ioBroker.js-controller/blob/cc4e843e1d938adabba619d29a9868a47558dc8d/packages/types-dev/index.d.ts#L609)

aggregate method (Default: 'average')

***

### count?

> `optional` **count?**: `number`

Defined in: [types-dev/index.d.ts:591](https://github.com/ioBroker/ioBroker.js-controller/blob/cc4e843e1d938adabba619d29a9868a47558dc8d/packages/types-dev/index.d.ts#L591)

number of values if aggregate is 'onchange' or number of intervals if other aggregate method. Count will be ignored if step is set, else default is 500 if not set

***

### end?

> `optional` **end?**: `number`

Defined in: [types-dev/index.d.ts:587](https://github.com/ioBroker/ioBroker.js-controller/blob/cc4e843e1d938adabba619d29a9868a47558dc8d/packages/types-dev/index.d.ts#L587)

End time in ms. If not defined, it is "now"

***

### from?

> `optional` **from?**: `boolean`

Defined in: [types-dev/index.d.ts:593](https://github.com/ioBroker/ioBroker.js-controller/blob/cc4e843e1d938adabba619d29a9868a47558dc8d/packages/types-dev/index.d.ts#L593)

if `from` field should be included in answer

***

### ignoreNull?

> `optional` **ignoreNull?**: `boolean` \| `0`

Defined in: [types-dev/index.d.ts:605](https://github.com/ioBroker/ioBroker.js-controller/blob/cc4e843e1d938adabba619d29a9868a47558dc8d/packages/types-dev/index.d.ts#L605)

if null values should be included (false), replaced by last not null value (true) or replaced with 0 (0)

***

### instance?

> `optional` **instance?**: `string`

Defined in: [types-dev/index.d.ts:583](https://github.com/ioBroker/ioBroker.js-controller/blob/cc4e843e1d938adabba619d29a9868a47558dc8d/packages/types-dev/index.d.ts#L583)

***

### integralInterpolation?

> `optional` **integralInterpolation?**: `"none"` \| `"linear"`

Defined in: [types-dev/index.d.ts:633](https://github.com/ioBroker/ioBroker.js-controller/blob/cc4e843e1d938adabba619d29a9868a47558dc8d/packages/types-dev/index.d.ts#L633)

when using aggregate method `integral` defines the interpolation method (defaults to `none`).

***

### integralUnit?

> `optional` **integralUnit?**: `number`

Defined in: [types-dev/index.d.ts:631](https://github.com/ioBroker/ioBroker.js-controller/blob/cc4e843e1d938adabba619d29a9868a47558dc8d/packages/types-dev/index.d.ts#L631)

when using aggregate method `integral` defines the unit in seconds (defaults to 60 seconds). E.g., to get integral in hours for Wh or such, set to 3600.

***

### limit?

> `optional` **limit?**: `number`

Defined in: [types-dev/index.d.ts:601](https://github.com/ioBroker/ioBroker.js-controller/blob/cc4e843e1d938adabba619d29a9868a47558dc8d/packages/types-dev/index.d.ts#L601)

do not return more entries than limit

***

### percentile?

> `optional` **percentile?**: `number`

Defined in: [types-dev/index.d.ts:627](https://github.com/ioBroker/ioBroker.js-controller/blob/cc4e843e1d938adabba619d29a9868a47558dc8d/packages/types-dev/index.d.ts#L627)

when using aggregate method `percentile` defines the percentile level (0..100)(defaults to 50)

***

### q?

> `optional` **q?**: `boolean`

Defined in: [types-dev/index.d.ts:597](https://github.com/ioBroker/ioBroker.js-controller/blob/cc4e843e1d938adabba619d29a9868a47558dc8d/packages/types-dev/index.d.ts#L597)

if `q` field should be included in answer

***

### quantile?

> `optional` **quantile?**: `number`

Defined in: [types-dev/index.d.ts:629](https://github.com/ioBroker/ioBroker.js-controller/blob/cc4e843e1d938adabba619d29a9868a47558dc8d/packages/types-dev/index.d.ts#L629)

when using aggregate method `quantile` defines the quantile level (0..1)(defaults to 0.5)

***

### removeBorderValues?

> `optional` **removeBorderValues?**: `boolean`

Defined in: [types-dev/index.d.ts:625](https://github.com/ioBroker/ioBroker.js-controller/blob/cc4e843e1d938adabba619d29a9868a47558dc8d/packages/types-dev/index.d.ts#L625)

By default, the additional border values are returned to optimize charting. Set this option to true if this is not wanted (e.g., for script data processing)

***

### returnNewestEntries?

> `optional` **returnNewestEntries?**: `boolean`

Defined in: [types-dev/index.d.ts:623](https://github.com/ioBroker/ioBroker.js-controller/blob/cc4e843e1d938adabba619d29a9868a47558dc8d/packages/types-dev/index.d.ts#L623)

Returned data is normally sorted ascending by date, this option lets you return the newest instead of the oldest values if the number of returned points is limited

***

### round?

> `optional` **round?**: `number`

Defined in: [types-dev/index.d.ts:603](https://github.com/ioBroker/ioBroker.js-controller/blob/cc4e843e1d938adabba619d29a9868a47558dc8d/packages/types-dev/index.d.ts#L603)

round result to number of digits after decimal point

***

### sessionId?

> `optional` **sessionId?**: `number`

Defined in: [types-dev/index.d.ts:607](https://github.com/ioBroker/ioBroker.js-controller/blob/cc4e843e1d938adabba619d29a9868a47558dc8d/packages/types-dev/index.d.ts#L607)

This number will be returned in answer, so the client can assign the request for it

***

### start?

> `optional` **start?**: `number`

Defined in: [types-dev/index.d.ts:585](https://github.com/ioBroker/ioBroker.js-controller/blob/cc4e843e1d938adabba619d29a9868a47558dc8d/packages/types-dev/index.d.ts#L585)

Start time in ms

***

### step?

> `optional` **step?**: `number`

Defined in: [types-dev/index.d.ts:589](https://github.com/ioBroker/ioBroker.js-controller/blob/cc4e843e1d938adabba619d29a9868a47558dc8d/packages/types-dev/index.d.ts#L589)

Step in ms of intervals. Used in aggregate (max, min, average, total, ...)

***

### user?

> `optional` **user?**: `` `system.user.${string}` ``

Defined in: [types-dev/index.d.ts:635](https://github.com/ioBroker/ioBroker.js-controller/blob/cc4e843e1d938adabba619d29a9868a47558dc8d/packages/types-dev/index.d.ts#L635)

If user is set, it will be checked if this user may read the variable
