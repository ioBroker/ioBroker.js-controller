[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / RepositoryInformation

# Interface: RepositoryInformation

Defined in: [types-dev/objects.d.ts:1383](https://github.com/ioBroker/ioBroker.js-controller/blob/db6f9887322fd09147fc96fcd5bca86084ddfdbc/packages/types-dev/objects.d.ts#L1383)

## Properties

### adapterCount?

> `optional` **adapterCount?**: `number`

Defined in: [types-dev/objects.d.ts:1407](https://github.com/ioBroker/ioBroker.js-controller/blob/db6f9887322fd09147fc96fcd5bca86084ddfdbc/packages/types-dev/objects.d.ts#L1407)

Number of adapters in the content

***

### blockedVersions?

> `optional` **blockedVersions?**: `Record`\<`string`, `string`[]\>

Defined in: [types-dev/objects.d.ts:1409](https://github.com/ioBroker/ioBroker.js-controller/blob/db6f9887322fd09147fc96fcd5bca86084ddfdbc/packages/types-dev/objects.d.ts#L1409)

`blockedVersions` of the adapters in the content that have any, by adapter name

***

### file?

> `optional` **file?**: `string`

Defined in: [types-dev/objects.d.ts:1403](https://github.com/ioBroker/ioBroker.js-controller/blob/db6f9887322fd09147fc96fcd5bca86084ddfdbc/packages/types-dev/objects.d.ts#L1403)

Name of the file of `system.repositories.files` with the content of the repository, as gzipped JSON
(`RepositoryJson`), e.g. `beta.json.gz`. Missing as long as the repository was not downloaded

***

### hash?

> `optional` **hash?**: `string`

Defined in: [types-dev/objects.d.ts:1394](https://github.com/ioBroker/ioBroker.js-controller/blob/db6f9887322fd09147fc96fcd5bca86084ddfdbc/packages/types-dev/objects.d.ts#L1394)

Hash of the content as the repository server announced it

***

### ~~json~~

> **json**: [`RepositoryJson`](RepositoryJson.md) \| `null`

Defined in: [types-dev/objects.d.ts:1392](https://github.com/ioBroker/ioBroker.js-controller/blob/db6f9887322fd09147fc96fcd5bca86084ddfdbc/packages/types-dev/objects.d.ts#L1392)

The content of the repository up to js-controller 7.

#### Deprecated

since js-controller 8 the content is a file, see `file`, and this is `null`. Read the file,
or ask the host with `getRepository`. Only an object that was not migrated yet still has it

***

### link

> **link**: `string`

Defined in: [types-dev/objects.d.ts:1385](https://github.com/ioBroker/ioBroker.js-controller/blob/db6f9887322fd09147fc96fcd5bca86084ddfdbc/packages/types-dev/objects.d.ts#L1385)

Url to the repository

***

### repoInfo?

> `optional` **repoInfo?**: [`RepoInfo`](RepoInfo.md)

Defined in: [types-dev/objects.d.ts:1405](https://github.com/ioBroker/ioBroker.js-controller/blob/db6f9887322fd09147fc96fcd5bca86084ddfdbc/packages/types-dev/objects.d.ts#L1405)

`_repoInfo` of the content, with `repoReadTime` set when the host checked the repository the last time

***

### stable?

> `optional` **stable?**: `boolean`

Defined in: [types-dev/objects.d.ts:1398](https://github.com/ioBroker/ioBroker.js-controller/blob/db6f9887322fd09147fc96fcd5bca86084ddfdbc/packages/types-dev/objects.d.ts#L1398)

If this repository stable

***

### time?

> `optional` **time?**: `string`

Defined in: [types-dev/objects.d.ts:1396](https://github.com/ioBroker/ioBroker.js-controller/blob/db6f9887322fd09147fc96fcd5bca86084ddfdbc/packages/types-dev/objects.d.ts#L1396)

When the content was downloaded the last time, as ISO string
