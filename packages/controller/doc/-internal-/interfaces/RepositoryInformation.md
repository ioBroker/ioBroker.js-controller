[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / RepositoryInformation

# Interface: RepositoryInformation

Defined in: [types-dev/objects.d.ts:1425](https://github.com/ioBroker/ioBroker.js-controller/blob/5476660e460b204a21e0f1007aeecaa7a5af92ae/packages/types-dev/objects.d.ts#L1425)

## Properties

### adapterCount?

> `optional` **adapterCount?**: `number`

Defined in: [types-dev/objects.d.ts:1449](https://github.com/ioBroker/ioBroker.js-controller/blob/5476660e460b204a21e0f1007aeecaa7a5af92ae/packages/types-dev/objects.d.ts#L1449)

Number of adapters in the content

***

### blockedVersions?

> `optional` **blockedVersions?**: `Record`\<`string`, `string`[]\>

Defined in: [types-dev/objects.d.ts:1451](https://github.com/ioBroker/ioBroker.js-controller/blob/5476660e460b204a21e0f1007aeecaa7a5af92ae/packages/types-dev/objects.d.ts#L1451)

`blockedVersions` of the adapters in the content that have any, by adapter name

***

### file?

> `optional` **file?**: `string`

Defined in: [types-dev/objects.d.ts:1445](https://github.com/ioBroker/ioBroker.js-controller/blob/5476660e460b204a21e0f1007aeecaa7a5af92ae/packages/types-dev/objects.d.ts#L1445)

Name of the file of `system.repositories.files` with the content of the repository, as gzipped JSON
(`RepositoryJson`), e.g. `beta.json.gz`. Missing as long as the repository was not downloaded

***

### hash?

> `optional` **hash?**: `string`

Defined in: [types-dev/objects.d.ts:1436](https://github.com/ioBroker/ioBroker.js-controller/blob/5476660e460b204a21e0f1007aeecaa7a5af92ae/packages/types-dev/objects.d.ts#L1436)

Hash of the content as the repository server announced it

***

### ~~json~~

> **json**: [`RepositoryJson`](RepositoryJson.md) \| `null`

Defined in: [types-dev/objects.d.ts:1434](https://github.com/ioBroker/ioBroker.js-controller/blob/5476660e460b204a21e0f1007aeecaa7a5af92ae/packages/types-dev/objects.d.ts#L1434)

The content of the repository up to js-controller 7.

#### Deprecated

since js-controller 8 the content is a file, see `file`, and this is `null`. Read the file,
or ask the host with `getRepository`. Only an object that was not migrated yet still has it

***

### link

> **link**: `string`

Defined in: [types-dev/objects.d.ts:1427](https://github.com/ioBroker/ioBroker.js-controller/blob/5476660e460b204a21e0f1007aeecaa7a5af92ae/packages/types-dev/objects.d.ts#L1427)

Url to the repository

***

### repoInfo?

> `optional` **repoInfo?**: [`RepoInfo`](RepoInfo.md)

Defined in: [types-dev/objects.d.ts:1447](https://github.com/ioBroker/ioBroker.js-controller/blob/5476660e460b204a21e0f1007aeecaa7a5af92ae/packages/types-dev/objects.d.ts#L1447)

`_repoInfo` of the content, with `repoReadTime` set when the host checked the repository the last time

***

### stable?

> `optional` **stable?**: `boolean`

Defined in: [types-dev/objects.d.ts:1440](https://github.com/ioBroker/ioBroker.js-controller/blob/5476660e460b204a21e0f1007aeecaa7a5af92ae/packages/types-dev/objects.d.ts#L1440)

If this repository stable

***

### time?

> `optional` **time?**: `string`

Defined in: [types-dev/objects.d.ts:1438](https://github.com/ioBroker/ioBroker.js-controller/blob/5476660e460b204a21e0f1007aeecaa7a5af92ae/packages/types-dev/objects.d.ts#L1438)

When the content was downloaded the last time, as ISO string
