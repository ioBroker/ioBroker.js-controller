[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / RepositoryInformation

# Interface: RepositoryInformation

Defined in: [types-dev/objects.d.ts:1250](https://github.com/ioBroker/ioBroker.js-controller/blob/bb74b7aec96b56f4aa89c1ef108d8f8a50e3c9a0/packages/types-dev/objects.d.ts#L1250)

## Properties

### adapterCount?

> `optional` **adapterCount?**: `number`

Defined in: [types-dev/objects.d.ts:1274](https://github.com/ioBroker/ioBroker.js-controller/blob/bb74b7aec96b56f4aa89c1ef108d8f8a50e3c9a0/packages/types-dev/objects.d.ts#L1274)

Number of adapters in the content

***

### blockedVersions?

> `optional` **blockedVersions?**: `Record`\<`string`, `string`[]\>

Defined in: [types-dev/objects.d.ts:1276](https://github.com/ioBroker/ioBroker.js-controller/blob/bb74b7aec96b56f4aa89c1ef108d8f8a50e3c9a0/packages/types-dev/objects.d.ts#L1276)

`blockedVersions` of the adapters in the content that have any, by adapter name

***

### file?

> `optional` **file?**: `string`

Defined in: [types-dev/objects.d.ts:1270](https://github.com/ioBroker/ioBroker.js-controller/blob/bb74b7aec96b56f4aa89c1ef108d8f8a50e3c9a0/packages/types-dev/objects.d.ts#L1270)

Name of the file of `system.repositories.files` with the content of the repository, as gzipped JSON
(`RepositoryJson`), e.g. `beta.json.gz`. Missing as long as the repository was not downloaded

***

### hash?

> `optional` **hash?**: `string`

Defined in: [types-dev/objects.d.ts:1261](https://github.com/ioBroker/ioBroker.js-controller/blob/bb74b7aec96b56f4aa89c1ef108d8f8a50e3c9a0/packages/types-dev/objects.d.ts#L1261)

Hash of the content as the repository server announced it

***

### ~~json~~

> **json**: [`RepositoryJson`](RepositoryJson.md) \| `null`

Defined in: [types-dev/objects.d.ts:1259](https://github.com/ioBroker/ioBroker.js-controller/blob/bb74b7aec96b56f4aa89c1ef108d8f8a50e3c9a0/packages/types-dev/objects.d.ts#L1259)

The content of the repository up to js-controller 7.

#### Deprecated

since js-controller 8 the content is a file, see `file`, and this is `null`. Read the file,
or ask the host with `getRepository`. Only an object that was not migrated yet still has it

***

### link

> **link**: `string`

Defined in: [types-dev/objects.d.ts:1252](https://github.com/ioBroker/ioBroker.js-controller/blob/bb74b7aec96b56f4aa89c1ef108d8f8a50e3c9a0/packages/types-dev/objects.d.ts#L1252)

Url to the repository

***

### repoInfo?

> `optional` **repoInfo?**: [`RepoInfo`](RepoInfo.md)

Defined in: [types-dev/objects.d.ts:1272](https://github.com/ioBroker/ioBroker.js-controller/blob/bb74b7aec96b56f4aa89c1ef108d8f8a50e3c9a0/packages/types-dev/objects.d.ts#L1272)

`_repoInfo` of the content, with `repoReadTime` set when the host checked the repository the last time

***

### stable?

> `optional` **stable?**: `boolean`

Defined in: [types-dev/objects.d.ts:1265](https://github.com/ioBroker/ioBroker.js-controller/blob/bb74b7aec96b56f4aa89c1ef108d8f8a50e3c9a0/packages/types-dev/objects.d.ts#L1265)

If this repository stable

***

### time?

> `optional` **time?**: `string`

Defined in: [types-dev/objects.d.ts:1263](https://github.com/ioBroker/ioBroker.js-controller/blob/bb74b7aec96b56f4aa89c1ef108d8f8a50e3c9a0/packages/types-dev/objects.d.ts#L1263)

When the content was downloaded the last time, as ISO string
