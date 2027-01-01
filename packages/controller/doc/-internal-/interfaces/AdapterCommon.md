[**@iobroker/js-controller-adapter**](../../README.md)

***

[@iobroker/js-controller-adapter](../../globals.md) / [\<internal\>](../README.md) / AdapterCommon

# Interface: AdapterCommon

Defined in: [types-dev/objects.d.ts:879](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L879)

## Extends

- [`ObjectCommon`](ObjectCommon.md)

## Extended by

- [`InstanceCommon`](InstanceCommon.md)

## Properties

### adminColumns?

> `optional` **adminColumns?**: `string` \| (`string` \| [`CustomAdminColumn`](CustomAdminColumn.md))[]

Defined in: [types-dev/objects.d.ts:881](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L881)

Custom attributes to be shown in admin in the object browser

***

### adminTab?

> `optional` **adminTab?**: `object`

Defined in: [types-dev/objects.d.ts:885](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L885)

Settings for custom Admin Tabs

#### icon?

> `optional` **icon?**: `string`

Icon for the tab: a file name relative to the "admin" folder, a URL or a base64 data URL. If not set, the adapter icon is shown

#### ignoreConfigUpdate?

> `optional` **ignoreConfigUpdate?**: `boolean`

If true, the Tab is not reloaded when the configuration changes

#### link?

> `optional` **link?**: `string`

Describes which URL should be loaded in the tab. Supports placeholders like http://%ip%:%port% or JSON(5) configs. If empty, `adapter/ADAPTERNAME/tab(_m).html` will be taken. JSON config file must be defined relative to the "admin" folder, like "jsonTab.json"

#### name?

> `optional` **name?**: [`StringOrTranslated`](../type-aliases/StringOrTranslated.md)

#### order?

> `optional` **order?**: `number`

Position in the admin menu: the built-in tabs use 1 to 120, a tab without order gets 200. 0 counts as not set. Once the user has sorted the menu, the stored order wins

#### proxy?

> `optional` **proxy?**: `boolean`

Show the tab through the proxy of admin (`/proxy/<instance>/`) instead of opening the own port of the instance directly.
The target is `native.bind`, `native.port` and `native.secure` of the instance. The tab is then reachable on the
address of admin, protected by its login, and only for members of `system.group.administrator`.

#### singleton?

> `optional` **singleton?**: `boolean`

If true, only one instance of this tab will be created for all instances

#### supportsLoadingMessage?

> `optional` **supportsLoadingMessage?**: `boolean`

If the page sends an 'iobLoaded' event:

if (window.parent !== window) {
 try {
  window.parent.postMessage('iobLoaded', '*');
 } catch {
 // ignore
 }
}

When loaded in an iframe, inform the parent window
Admin will hide a loading spinner when the message will be received.

***

### adminUI?

> `optional` **adminUI?**: [`AdminUi`](AdminUi.md)

Defined in: [types-dev/objects.d.ts:883](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L883)

Type of the admin UI

***

### allowInit?

> `optional` **allowInit?**: `boolean`

Defined in: [types-dev/objects.d.ts:920](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L920)

If the mode is `schedule`, start one time adapter by ioBroker start, or by the configuration changes

***

### automaticUpgrade?

> `optional` **automaticUpgrade?**: [`AutoUpgradePolicy`](../type-aliases/AutoUpgradePolicy.md)

Defined in: [types-dev/objects.d.ts:922](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L922)

If the adapter should be automatically upgraded and which version ranges are supported

***

### availableModes?

> `optional` **availableModes?**: [`InstanceMode`](../type-aliases/InstanceMode.md)[]

Defined in: [types-dev/objects.d.ts:924](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L924)

Possible values for the instance mode (if more than one is possible)

***

### blockedVersions?

> `optional` **blockedVersions?**: `string`[]

Defined in: [types-dev/objects.d.ts:926](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L926)

Array that lists all blocked versions. Blocked versions will not be started. Use semver notation to specify the version ranges. The information is always used from the io-package.json in the GitHub repository.

***

### blockly?

> `optional` **blockly?**: `boolean`

Defined in: [types-dev/objects.d.ts:928](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L928)

Whether this adapter includes custom blocks for Blockly. If true, `admin/blockly.js` must exist.

***

### color?

> `optional` **color?**: `string`

Defined in: [types-dev/objects.d.ts:183](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L183)

Color attribute used in UI

#### Inherited from

[`ObjectCommon`](ObjectCommon.md).[`color`](ObjectCommon.md#color)

***

### compact?

> `optional` **compact?**: `boolean`

Defined in: [types-dev/objects.d.ts:932](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L932)

If true, this adapter can be started in compact mode (in the same process as other adapters)

***

### connectionType?

> `optional` **connectionType?**: [`ConnectionType`](../type-aliases/ConnectionType.md)

Defined in: [types-dev/objects.d.ts:930](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L930)

Where the adapter will get its data from. Set this together with [dataSource](InstanceCommon.md#datasource)

***

### custom?

> `optional` **custom?**: `undefined`

Defined in: [types-dev/objects.d.ts:1179](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L1179)

***

### dataFolder?

> `optional` **dataFolder?**: `string`

Defined in: [types-dev/objects.d.ts:934](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L934)

The directory relative to iobroker-data where the adapter stores the data. Supports the placeholder `%INSTANCE%`. This folder will be backed up and restored automatically.

***

### dataSource?

> `optional` **dataSource?**: `"push"` \| `"none"` \| `"poll"` \| `"assumption"`

Defined in: [types-dev/objects.d.ts:936](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L936)

How the adapter will mainly receive its data. Set this together with [connectionType](InstanceCommon.md#connectiontype). Use `none` if the adapter does not communicate with any device, hub or cloud service

***

### declareUsedResources?

> `optional` **declareUsedResources?**: `boolean`

Defined in: [types-dev/objects.d.ts:1116](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L1116)

If `true`, the adapter declares the exclusive resources it occupies (serial ports, TCP/UDP ports, ...)
itself via `adapter.registerUsedResource(...)`. Set this when the occupied resources are not simply
the configured `native.port`.

If not set, js-controller maintains the registry for this adapter and derives the entries from the
instance's `native.port` / `native.bind`.

If `false`, the adapter does not declare any resources and js-controller does not derive any either,
so its instances have no entries in the registry. Use this when `native.port` is not a port the
adapter listens on, e.g. the port of the device it connects to.

***

### defaultObjectsWarnLimit?

> `optional` **defaultObjectsWarnLimit?**: `number`

Defined in: [types-dev/objects.d.ts:1176](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L1176)

Defines the default value for objectsWarnLimit,
which is the maximum number of objects that can be stored in the system.
If this limit is exceeded, a warning will be shown in the admin UI.
This is used to prevent performance issues caused by too many objects.
The system default is actually 5000

***

### dependencies?

> `optional` **dependencies?**: [`Dependencies`](../type-aliases/Dependencies.md)

Defined in: [types-dev/objects.d.ts:938](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L938)

A record of ioBroker adapters (including "js-controller") and version ranges which are required for this adapter on the same host.

***

### desc?

> `optional` **desc?**: [`StringOrTranslated`](../type-aliases/StringOrTranslated.md)

Defined in: [types-dev/objects.d.ts:175](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L175)

Description of this object

#### Inherited from

[`ObjectCommon`](ObjectCommon.md).[`desc`](ObjectCommon.md#desc)

***

### deviceWidgets?

> `optional` **deviceWidgets?**: [`DevicesWidgets`](DevicesWidgets.md)

Defined in: [types-dev/objects.d.ts:944](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L944)

Definition of the widgets for "devices" adapter

***

### docs?

> `optional` **docs?**: `Partial`\<`Record`\<[`Languages`](../type-aliases/Languages.md), `string` \| `string`[]\>\>

Defined in: [types-dev/objects.d.ts:946](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L946)

Which files outside the README.md have documentation for the adapter

***

### dontDelete?

> `optional` **dontDelete?**: `true`

Defined in: [types-dev/objects.d.ts:178](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L178)

When set to true, this object may not be deleted

#### Inherited from

[`ObjectCommon`](ObjectCommon.md).[`dontDelete`](ObjectCommon.md#dontdelete)

***

### enabled

> **enabled**: `boolean`

Defined in: [types-dev/objects.d.ts:948](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L948)

Whether new instances should be enabled by default. *Should* be `false`!

***

### eraseOnUpload?

> `optional` **eraseOnUpload?**: `boolean`

Defined in: [types-dev/objects.d.ts:950](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L950)

If true, all previous data in the target directory (web) should be deleted before uploading

***

### expert?

> `optional` **expert?**: `true`

Defined in: [types-dev/objects.d.ts:181](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L181)

When set to true, this object is only visible when the expert mode is turned on in admin

#### Inherited from

[`ObjectCommon`](ObjectCommon.md).[`expert`](ObjectCommon.md#expert)

***

### extIcon?

> `optional` **extIcon?**: `string`

Defined in: [types-dev/objects.d.ts:952](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L952)

URL of an external icon that is shown for adapters that are not installed

***

### getHistory?

> `optional` **getHistory?**: `boolean`

Defined in: [types-dev/objects.d.ts:954](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L954)

Whether this adapter responds to `getHistory` messages

***

### globalDependencies?

> `optional` **globalDependencies?**: [`Dependencies`](../type-aliases/Dependencies.md)

Defined in: [types-dev/objects.d.ts:940](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L940)

A record of ioBroker adapters (including "js-controller") and version ranges which are required for this adapter in the whole system.

***

### icon?

> `optional` **icon?**: `string`

Defined in: [types-dev/objects.d.ts:956](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L956)

Filename of the local icon that is shown for installed adapters. Should be located in the `admin` directory

#### Overrides

[`ObjectCommon`](ObjectCommon.md).[`icon`](ObjectCommon.md#icon)

***

### ifInstalledDependencies?

> `optional` **ifInstalledDependencies?**: `object`

Defined in: [types-dev/objects.d.ts:942](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L942)

Similar to `dependencies`, but only checked if the specified adapter is already installed. If the adapter is not installed, the version check will pass

#### Index Signature

\[`adapterName`: `string`\]: `string`

***

### ignoreVersion?

> `optional` **ignoreVersion?**: `string`

Defined in: [types-dev/objects.d.ts:1155](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L1155)

If a specific update of this adapter should be ignored, specifies version number to be ignored

***

### install?

> `optional` **install?**: `boolean`

Defined in: [types-dev/objects.d.ts:958](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L958)

The adapter will be executed once additionally after installation, and the `install` event will be emitted during this run. This allows for executing one-time installation code.

***

### installedFrom?

> `optional` **installedFrom?**: [`InstalledFrom`](../type-aliases/InstalledFrom.md)

Defined in: [types-dev/objects.d.ts:960](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L960)

Source, where this adapter has been installed from, to enable reinstalling on e.g., backup restore

***

### installedVersion

> **installedVersion**: `string`

Defined in: [types-dev/objects.d.ts:962](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L962)

Shows which version of this adapter is installed

***

### javascriptRules?

> `optional` **javascriptRules?**: `object`

Defined in: [types-dev/objects.d.ts:1159](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L1159)

Rules blocks for JavaScript rules

#### i18n?

> `optional` **i18n?**: `boolean` \| `Record`\<`string`, `string`\> \| `Record`\<`string`, `Record`\<[`Languages`](../type-aliases/Languages.md), `string`\>\>

Translations

#### name

> **name**: `string`

Rules block name, like "ActionTelegram"

#### type?

> `optional` **type?**: `"module"`

Load it as a TypeScript module

#### url

> **url**: `string`

Where to load the blocks, like "rules/customRuleBlocks.js"

***

### keywords?

> `optional` **keywords?**: `string`[]

Defined in: [types-dev/objects.d.ts:968](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L968)

Keywords are used by search in admin. Do not write ioBroker here

***

### ~~license?~~

> `optional` **license?**: `string`

Defined in: [types-dev/objects.d.ts:1149](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L1149)

#### Deprecated

Use 'common.licenseInformation' instead

***

### licenseInformation?

> `optional` **licenseInformation?**: [`LicenseInformation`](../type-aliases/LicenseInformation.md)

Defined in: [types-dev/objects.d.ts:1151](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L1151)

An object representing information with the license details

***

### ~~localLink?~~

> `optional` **localLink?**: `string`

Defined in: [types-dev/objects.d.ts:972](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L972)

#### Deprecated

Use [localLinks](InstanceCommon.md#locallinks)

***

### localLinks?

> `optional` **localLinks?**: `Record`\<`string`, `string` \| [`LocalLink`](../type-aliases/LocalLink.md)\>

Defined in: [types-dev/objects.d.ts:970](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L970)

A dictionary of links to web services this adapter provides

***

### loglevel?

> `optional` **loglevel?**: [`InstanceLogLevel`](../type-aliases/InstanceLogLevel.md)

Defined in: [types-dev/objects.d.ts:977](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L977)

Default log level for this adapter. It can be changed for every instance separately.
`off` (for an instance, set by the user) switches every output of the instance off, also errors

***

### logTransporter?

> `optional` **logTransporter?**: `boolean`

Defined in: [types-dev/objects.d.ts:979](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L979)

Whether this adapter receives logs from other hosts and adapters (e.g., to store them somewhere)

***

### main?

> `optional` **main?**: `string`

Defined in: [types-dev/objects.d.ts:981](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L981)

Path to the start file of the adapter. Should be the same as in `package.json`

***

### ~~materialize~~

> **materialize**: `boolean`

Defined in: [types-dev/objects.d.ts:986](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L986)

#### Deprecated

Use adminUI with config = "materialize". But better use jsonConfig.json

***

### materializeTab?

> `optional` **materializeTab?**: `boolean`

Defined in: [types-dev/objects.d.ts:983](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L983)

Whether the admin tab is written in a materialized style. Required for Admin 3+

***

### ~~messagebox?~~

> `optional` **messagebox?**: `true`

Defined in: [types-dev/objects.d.ts:988](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L988)

#### Deprecated

Use [supportedMessages](InstanceCommon.md#supportedmessages) up from controller v5

***

### messages?

> `optional` **messages?**: [`MessageRule`](MessageRule.md)[]

Defined in: [types-dev/objects.d.ts:1153](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L1153)

Messages that will be shown (if the condition evaluates to true) by upgrade or installation

***

### mode

> **mode**: [`InstanceMode`](../type-aliases/InstanceMode.md)

Defined in: [types-dev/objects.d.ts:992](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L992)

Running mode: `none`, `daemon`, `schedule`, `once`, `extension`

***

### name

> **name**: `string`

Defined in: [types-dev/objects.d.ts:994](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L994)

Name of the adapter (without leading `ioBroker.`)

#### Overrides

[`ObjectCommon`](ObjectCommon.md).[`name`](ObjectCommon.md#name)

***

### news?

> `optional` **news?**: `object`

Defined in: [types-dev/objects.d.ts:996](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L996)

News per version in i18n

#### Index Signature

\[`version`: `string`\]: [`Translated`](../type-aliases/Translated.md)

***

### noConfig?

> `optional` **noConfig?**: `true`

Defined in: [types-dev/objects.d.ts:998](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L998)

If `true`, no configuration dialog will be shown

***

### nogit?

> `optional` **nogit?**: `true`

Defined in: [types-dev/objects.d.ts:1004](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L1004)

If `true`, manual installation from GitHub is not possible

***

### noIntro?

> `optional` **noIntro?**: `true`

Defined in: [types-dev/objects.d.ts:1000](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L1000)

If `true`, this adapter's instances will not be shown in the admin overview screen. Useful for icon sets and widgets...

***

### nondeletable?

> `optional` **nondeletable?**: `true`

Defined in: [types-dev/objects.d.ts:1006](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L1006)

If `true`, this adapter cannot be deleted or updated manually.

***

### noRepository?

> `optional` **noRepository?**: `true`

Defined in: [types-dev/objects.d.ts:1002](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L1002)

Set to `true` if the adapter is not available in the official ioBroker repositories.

***

### onlyWWW?

> `optional` **onlyWWW?**: `boolean`

Defined in: [types-dev/objects.d.ts:1008](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L1008)

If `true`, this "adapter" only contains HTML files and no main executable

***

### os?

> `optional` **os?**: `"linux"` \| `"darwin"` \| `"win32"` \| (`"linux"` \| `"darwin"` \| `"win32"`)[]

Defined in: [types-dev/objects.d.ts:1019](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L1019)

Which OSes this adapter supports

***

### osDependencies?

> `optional` **osDependencies?**: `object`

Defined in: [types-dev/objects.d.ts:1010](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L1010)

Used to configure native (OS) dependencies of this adapter that need to be installed with the system package manager before installing the adapter

#### darwin

> **darwin**: `string`[]

For OSX

#### linux

> **linux**: `string`[]

For Linux

#### win32

> **win32**: `string`[]

For Windows

***

### platform

> **platform**: `"Javascript/Node.js"` \| `"Python"`

Defined in: [types-dev/objects.d.ts:1026](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L1026)

Language the adapter is written in. `Javascript/Node.js` is the default and covers
every existing adapter. `Python` makes the controller start the adapter from the
virtual environment maintained by the `py-controller` adapter instead of with
Node.js; `main` of `package.json` then points at the package's `__main__.py`.

***

### plugins?

> `optional` **plugins?**: `object`

Defined in: [types-dev/objects.d.ts:1157](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L1157)

Sentry and other plugins

#### Index Signature

\[`pluginName`: `string`\]: `Record`\<`string`, `any`\>

***

### preserveSettings?

> `optional` **preserveSettings?**: `string` \| `string`[]

Defined in: [types-dev/objects.d.ts:1028](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L1028)

The keys of common attributes (e.g. `history`) which are not deleted in a `setObject` call even if they are not present. Deletion must be done explicitly by setting them to `null`.

***

### previousInstalledFrom?

> `optional` **previousInstalledFrom?**: [`InstalledFrom`](../type-aliases/InstalledFrom.md)

Defined in: [types-dev/objects.d.ts:966](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L966)

Source, where the version in `previousVersion` had been installed from

***

### previousVersion?

> `optional` **previousVersion?**: `string`

Defined in: [types-dev/objects.d.ts:964](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L964)

Version installed on this host before the current one (set by the js-controller on an upgrade, downgrade or installation from another source)

***

### readme?

> `optional` **readme?**: `string`

Defined in: [types-dev/objects.d.ts:1030](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L1030)

Url of the ReadMe file

***

### restartAdapters?

> `optional` **restartAdapters?**: `string`[]

Defined in: [types-dev/objects.d.ts:1032](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L1032)

Which adapters must be restarted after installing or updating this adapter.

***

### restartSchedule?

> `optional` **restartSchedule?**: `string`

Defined in: [types-dev/objects.d.ts:1034](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L1034)

CRON schedule to restart mode `daemon` adapters

***

### role?

> `optional` **role?**: `string`

Defined in: [types-dev/objects.d.ts:190](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L190)

role of the object

#### Inherited from

[`ObjectCommon`](ObjectCommon.md).[`role`](ObjectCommon.md#role)

***

### schedule?

> `optional` **schedule?**: `string`

Defined in: [types-dev/objects.d.ts:1036](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L1036)

If the adapter runs in `schedule` mode, this contains the CRON

***

### singleton?

> `optional` **singleton?**: `boolean`

Defined in: [types-dev/objects.d.ts:1040](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L1040)

Whether this adapter may only be installed once in the whole system

***

### singletonHost?

> `optional` **singletonHost?**: `boolean`

Defined in: [types-dev/objects.d.ts:1038](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L1038)

Whether this adapter may only be installed once per host

***

### stateUsagesCollector?

> `optional` **stateUsagesCollector?**: `string`

Defined in: [types-dev/objects.d.ts:1053](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L1053)

File of the adapter package, relative to its directory (e.g. `lib/stateUsages.js`), that tells where the adapter
uses states and objects without a running instance - for adapters without a process (`onlyWWW`, `mode: none`),
running only now and then (`once`, `schedule`) or stopped. The js-controller of the host of the instance starts
it as its own Node.js process on the host message `getStateUsages` (StateUsagesInstanceRequest).

The file talks to the js-controller only through the IPC channel (StateUsagesCollectorMessage): it
calls `getRequest` for what is wanted, reads the objects and files with the other methods of
StateUsagesCollectorMethods (read only, it has no database connection of its own) and ends with
`{ type: 'result', result }` (StateUsagesAnswer). It is stopped after the result or after 10 s.
A running instance should use the same code for the message `getStateUsages`.

***

### stopBeforeUpdate?

> `optional` **stopBeforeUpdate?**: `boolean`

Defined in: [types-dev/objects.d.ts:1055](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L1055)

Whether the adapter must be stopped before an update

***

### stopTimeout?

> `optional` **stopTimeout?**: `number`

Defined in: [types-dev/objects.d.ts:1057](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L1057)

Overrides the default timeout that ioBroker will wait before force-stopping the adapter

***

### subscribable?

> `optional` **subscribable?**: `boolean`

Defined in: [types-dev/objects.d.ts:1059](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L1059)

This adapter supports a special mode: if someone subscribes on its states, it starts to read them. It is done to save the bandwidth or load of the slave device

***

### supportCustoms?

> `optional` **supportCustoms?**: `boolean`

Defined in: [types-dev/objects.d.ts:1061](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L1061)

If `true`, this adapter provides custom per-state settings. Requires a `custom_m.html` file in the `admin` directory.

***

### supportedMessages?

> `optional` **supportedMessages?**: [`SupportedMessages`](SupportedMessages.md)

Defined in: [types-dev/objects.d.ts:990](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L990)

Messages which are supported by the adapter, supportedMessages.custom: true is the equivalent to messagebox: true

***

### ~~supportStopInstance?~~

> `optional` **supportStopInstance?**: `boolean`

Defined in: [types-dev/objects.d.ts:1063](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L1063)

#### Deprecated

Use [supportedMessages](InstanceCommon.md#supportedmessages) up from controller v5

***

### ~~title?~~

> `optional` **title?**: `string`

Defined in: [types-dev/objects.d.ts:1067](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L1067)

#### Deprecated

The name of this adapter to be shown in the admin UI. Use [titleLang](InstanceCommon.md#titlelang) instead.

***

### titleLang?

> `optional` **titleLang?**: [`StringOrTranslated`](../type-aliases/StringOrTranslated.md)

Defined in: [types-dev/objects.d.ts:1065](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L1065)

The translated names of this adapter to be shown in the admin UI

***

### type?

> `optional` **type?**: `"health"` \| `"alarm"` \| `"climate-control"` \| `"communication"` \| `"date-and-time"` \| `"energy"` \| `"garden"` \| `"general"` \| `"geoposition"` \| `"hardware"` \| `"household"` \| `"infrastructure"` \| `"iot-systems"` \| `"lighting"` \| `"logic"` \| `"messaging"` \| `"metering"` \| `"misc-data"` \| `"multimedia"` \| `"network"` \| `"protocols"` \| `"storage"` \| `"utility"` \| `"vehicle"` \| `"visualization"` \| `"visualization-icons"` \| `"visualization-widgets"` \| `"weather"`

Defined in: [types-dev/objects.d.ts:1069](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L1069)

The type of this adapter

***

### ~~unsafePerm?~~

> `optional` **unsafePerm?**: `true`

Defined in: [types-dev/objects.d.ts:1103](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L1103)

If `true`, the `npm` package was installed with the `--unsafe-perm` flag

#### Deprecated

has no effect since js-controller 8: npm 7 and later do not know the flag, npm 12 refuses it

***

### version

> **version**: `string`

Defined in: [types-dev/objects.d.ts:1118](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L1118)

The available version in the ioBroker repo.

***

### visIconSets?

> `optional` **visIconSets?**: `Record`\<`string`, [`VisIconSet`](VisIconSet.md)\>

Defined in: [types-dev/objects.d.ts:1122](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L1122)

Definition of the vis-2 icon sets

***

### visWidgets?

> `optional` **visWidgets?**: `Record`\<`string`, [`VisWidget`](VisWidget.md)\>

Defined in: [types-dev/objects.d.ts:1120](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L1120)

Definition of the vis-2 widgets

***

### webByVersion?

> `optional` **webByVersion?**: `boolean`

Defined in: [types-dev/objects.d.ts:1124](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L1124)

Include the adapter version in the URL of the web adapter, e.g. `http://ip:port/1.2.3/material` instead of `http://ip:port/material`

***

### webComponents?

> `optional` **webComponents?**: (`string` \| [`WebComponentEntry`](WebComponentEntry.md))[]

Defined in: [types-dev/objects.d.ts:1133](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L1133)

Web components of the adapter (see `@iobroker/web-components`): their manifest files (`.json`),
relative to the admin folder, which admin and web serve as `/adapter/<name>/`. A manifest names the ES
module of its element; vis-2, devices and admin read the manifests and load a module only when they show
its element. An ES module that exports its manifest is accepted too.
An entry may also be an object with the manifest file and a short form of the manifest (tag, name, icon,
size), so that a host can list a component whose adapter is not installed, from the repository alone

***

### webExtendable?

> `optional` **webExtendable?**: `boolean`

Defined in: [types-dev/objects.d.ts:1135](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L1135)

Whether the web server in this adapter can be extended with plugin/extensions

***

### webExtension?

> `optional` **webExtension?**: `string`

Defined in: [types-dev/objects.d.ts:1137](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L1137)

Relative path to a module that contains an extension for the web adapter. Use together with native.webInstance to configure which instances this affects

***

### webPreSettings?

> `optional` **webPreSettings?**: `Record`\<`string`, `any`\>

Defined in: [types-dev/objects.d.ts:1139](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L1139)

List of parameters that must be included in info.js by webServer adapter. (Example material: `"webPreSettings": { "materialBackground": "native.loadingBackground" }`). Web adapter uses this setting to create a customized info.js file to provide some essential settings for the index.html file before the socket connection is established to provide e.g., background color of the loading screen.

***

### ~~webservers?~~

> `optional` **webservers?**: `string`[]

Defined in: [types-dev/objects.d.ts:1141](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L1141)

#### Deprecated

(where is it necessary?) Array of web server's instances that should serve content from the adapter's www folder

***

### ~~welcomeScreen?~~

> `optional` **welcomeScreen?**: [`WelcomeScreenEntry`](../type-aliases/WelcomeScreenEntry.md)[]

Defined in: [types-dev/objects.d.ts:1143](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L1143)

#### Deprecated

(use localLinks) A list of pages that should be shown on the "web" index page

***

### ~~welcomeScreenPro?~~

> `optional` **welcomeScreenPro?**: [`WelcomeScreenEntry`](../type-aliases/WelcomeScreenEntry.md)[]

Defined in: [types-dev/objects.d.ts:1145](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L1145)

#### Deprecated

(use localLinks) A list of pages that should be shown on the ioBroker cloud index page

***

### ~~wwwDontUpload?~~

> `optional` **wwwDontUpload?**: `boolean`

Defined in: [types-dev/objects.d.ts:1147](https://github.com/ioBroker/ioBroker.js-controller/blob/eb642e4b4a8d7685a708d7493b3b346c41ea7932/packages/types-dev/objects.d.ts#L1147)

#### Deprecated

(rename the `www` folder in e.g. `adminWww`) If true, the `www` folder will be not uploaded into DB
