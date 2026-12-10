[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / RepositoryInformation

# Interface: RepositoryInformation

Defined in: [types-dev/objects.d.ts:1304](https://github.com/ioBroker/ioBroker.js-controller/blob/e1c792dd10007f3969d1bc1edb508a7fe23bd463/packages/types-dev/objects.d.ts#L1304)

## Properties

### adapterCount?

> `optional` **adapterCount?**: `number`

Defined in: [types-dev/objects.d.ts:1328](https://github.com/ioBroker/ioBroker.js-controller/blob/e1c792dd10007f3969d1bc1edb508a7fe23bd463/packages/types-dev/objects.d.ts#L1328)

Number of adapters in the content

***

### blockedVersions?

> `optional` **blockedVersions?**: `Record`\<`string`, `string`[]\>

Defined in: [types-dev/objects.d.ts:1330](https://github.com/ioBroker/ioBroker.js-controller/blob/e1c792dd10007f3969d1bc1edb508a7fe23bd463/packages/types-dev/objects.d.ts#L1330)

`blockedVersions` of the adapters in the content that have any, by adapter name

***

### file?

> `optional` **file?**: `string`

Defined in: [types-dev/objects.d.ts:1324](https://github.com/ioBroker/ioBroker.js-controller/blob/e1c792dd10007f3969d1bc1edb508a7fe23bd463/packages/types-dev/objects.d.ts#L1324)

Name of the file of `system.repositories.files` with the content of the repository, as gzipped JSON
(`RepositoryJson`), e.g. `beta.json.gz`. Missing as long as the repository was not downloaded

***

### hash?

> `optional` **hash?**: `string`

Defined in: [types-dev/objects.d.ts:1315](https://github.com/ioBroker/ioBroker.js-controller/blob/e1c792dd10007f3969d1bc1edb508a7fe23bd463/packages/types-dev/objects.d.ts#L1315)

Hash of the content as the repository server announced it

***

### ~~json~~

> **json**: [`RepositoryJson`](RepositoryJson.md) \| `null`

Defined in: [types-dev/objects.d.ts:1313](https://github.com/ioBroker/ioBroker.js-controller/blob/e1c792dd10007f3969d1bc1edb508a7fe23bd463/packages/types-dev/objects.d.ts#L1313)

The content of the repository up to js-controller 7.

#### Deprecated

since js-controller 8 the content is a file, see `file`, and this is `null`. Read the file,
or ask the host with `getRepository`. Only an object that was not migrated yet still has it

***

### link

> **link**: `string`

Defined in: [types-dev/objects.d.ts:1306](https://github.com/ioBroker/ioBroker.js-controller/blob/e1c792dd10007f3969d1bc1edb508a7fe23bd463/packages/types-dev/objects.d.ts#L1306)

Url to the repository

***

### repoInfo?

> `optional` **repoInfo?**: [`RepoInfo`](RepoInfo.md)

Defined in: [types-dev/objects.d.ts:1326](https://github.com/ioBroker/ioBroker.js-controller/blob/e1c792dd10007f3969d1bc1edb508a7fe23bd463/packages/types-dev/objects.d.ts#L1326)

`_repoInfo` of the content, with `repoReadTime` set when the host checked the repository the last time

***

### stable?

> `optional` **stable?**: `boolean`

Defined in: [types-dev/objects.d.ts:1319](https://github.com/ioBroker/ioBroker.js-controller/blob/e1c792dd10007f3969d1bc1edb508a7fe23bd463/packages/types-dev/objects.d.ts#L1319)

If this repository stable

***

### time?

> `optional` **time?**: `string`

Defined in: [types-dev/objects.d.ts:1317](https://github.com/ioBroker/ioBroker.js-controller/blob/e1c792dd10007f3969d1bc1edb508a7fe23bd463/packages/types-dev/objects.d.ts#L1317)

When the content was downloaded the last time, as ISO string
