# Redundancy for adapter developers

A [redundant pair](redundancy.md) are two hosts with the same system. The master runs all instances, and the slave takes over if the master fails. Every adapter works in a pair without a change: its instances start on the slave as soon as that is the master. With a few lines they are already running there, and work again within a second after the takeover.

## The modes

| Mode   | On the slave                                 | What the adapter has to do                                  |
| ------ | -------------------------------------------- | ----------------------------------------------------------- |
| `cold` | not started                                  | nothing, this is the default                                |
| `warm` | runs and has its data, but no connections    | wait for `whenActive()` before it opens or writes something |
| `hot`  | runs with its connections, but sends nothing | check `active` before everything it sends                   |
| `none` | the instance only runs on one of the hosts   | nothing, the user binds the instance to a host              |

`warm` is the right one for almost every adapter: the process is there and its modules are loaded, which takes most of the time of a start. `hot` only saves the time a connection needs, some milliseconds. In return a broker disconnects a second client with the same ID, many devices only allow one or two connections, and a bus has twice the load.

Only instances that run all the time (`common.mode: "daemon"`) can be `warm` or `hot`. Python adapters are always `cold`.

## Declare it

In `io-package.json`:

```json
{
    "common": {
        "redundancy": {
            "supportedModes": ["cold", "warm"],
            "mode": "warm",
            "hostSpecific": ["serialPort", "params.comName"],
            "files": ["certificates/%INSTANCE%"]
        }
    }
}
```

| Attribute        | Meaning                                                                                                                                                                                                                                                                                                    |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `supportedModes` | What the adapter is prepared for. `cold` and `none` always work. Absent: `["cold", "none"]`                                                                                                                                                                                                                |
| `mode`           | Mode of new instances. Absent: `cold`. What the user has chosen for an existing instance stays                                                                                                                                                                                                             |
| `hostSpecific`   | Settings of `native` that can be different on both hosts. A dot leads into an object. Admin offers a field for each host. Paths that begin with `/dev/` are offered without it                                                                                                                             |
| `ownFiles`       | Files and directories below `iobroker-data` that are not copied while the instance runs on both hosts, as each one writes its own ones and keeps them the same with [`syncRecords()`](#adapters-that-record-values). It has to be a whole entry that would be copied otherwise, e.g. `recorder.%INSTANCE%` |
| `files`          | Files and directories below `iobroker-data` the slave needs too. `iobroker-data/<adapter>.<instance>` and `common.dataFolder` are copied anyway. `%INSTANCE%` is replaced by the number                                                                                                                    |

An older js-controller ignores all of it.

The user can change the mode, and set other values for each host. js-controller merges them into `native` before the instance starts, so the adapter just reads `this.config`:

```json
{
    "common": {
        "redundancy": {
            "mode": "warm",
            "hosts": {
                "192.168.1.11": { "serialPort": "/dev/serial/by-id/usb-a" },
                "192.168.1.12": { "serialPort": "/dev/serial/by-id/usb-b" }
            }
        }
    }
}
```

## warm

Most adapters need one line. On the slave the process waits there until its host is the master:

```js
async onReady() {
    this.settings = await this.readSettings();
    // on the master and on a host without a pair it does not wait, and an older js-controller does not have it
    await this.redundancy?.whenActive?.();
    this.connect();
}
```

In TypeScript, as long as `@iobroker/types` does not know it yet:

```ts
await (this as { redundancy?: { whenActive?: () => Promise<void> } }).redundancy?.whenActive?.();
```

What belongs **before** the line: loading modules (also the ones that are imported later, e.g. a database driver), reading settings, compiling, preparing everything that takes time.

What has to come **after** it:

- everything that opens a port or connects
- everything that writes to a device
- reading files of the instance and values that change while the adapter works. The copy on the slave is from the moment of the start and may be old, so read them again here
- creating objects and writing states, as this is ignored on the slave

Check these places too:

- `onUnload` can be called before `whenActive()` has resolved. Whatever is created later is missing then
- `onStateChange` and `onObjectChange` are called on the slave too, see below. Do not let them use a connection that does not exist yet

## hot

The instance has its connections on the slave too, so it checks its role directly before everything it sends:

```js
async onReady() {
    this.connect();
}

send(command) {
    if (this.redundancy.active) {
        this.device.write(command);
    }
}
```

Do not remember the value. `active` also gets `false` if the host was hanging and the other one has taken over meanwhile, before anybody could have told it to the adapter.

## Adapters that record values

An adapter that collects values before it writes them loses them if the master fails. There are two ways to avoid it:

**Every host has a database of its own.** The instance on the slave does not wait and writes into it like the one on the master. By default it does not get changes with `ack: false`, so it asks for them. js-controller remembers when an instance did not run, and gets the values of this time from the instance on the other host. The adapter only gives access to its database:

```js
async onReady() {
    const isOwn = this.config.host === 'localhost' || !!this.redundancy?.isHostSpecific('host');
    if (isOwn && this.redundancy?.role === 'slave') {
        this.redundancy.receiveCommands();
    }
    await this.connect();
    if (isOwn) {
        this.redundancy?.syncRecords({
            // all states with values. Everything in the object is there again in `write()`
            getSeries: () => this.query('SELECT id, type FROM datapoints'),
            // values of the time from `start` to `end`, both included, in the order of their time
            read: async (id, start, end, limit) => {
                await this.writeBuffer(id);
                return this.query('SELECT ts, val, ack FROM ... WHERE ... ORDER BY ts LIMIT ...');
            },
            // some of them can be there already
            write: (series, values) => this.query('INSERT IGNORE INTO ...'),
            // time of the oldest value in the buffer - 1, or now
            getStoredUntil: () => this.getStoredUntil(),
        });
    }
}
```

- Whether each host has its own database: `isHostSpecific(setting)` says whether both hosts have another value for a setting. A database in a container of the Docker plugin only runs on the master, unless the instance calls `startContainers()` on the slave
- All values are sent as JSON. Use names and not the numbers of the own database, they are different on the other host
- `read()` gets the time of the last value as the next `start`. So `write()` gets some values twice. If more than `limit` values can have the same time, return all of them
- Optional: `beforeFill()` is called before the first values of a state are written, `isNew()` says that the database was created right now, so everything is missing, and `getCompleteFrom()` until when values are missing after the start, e.g. as an interval has begun before
- Only the instance on the master gets messages. If one of them changes values, tell it the other host with `changeRecords(change)`. There `applyChange(change)` is called, also if it was off meanwhile
- The slave must not do anything else than recording. Wait for `whenActive()` before
- It does not work in compact mode

**There is one database, or js-controller copies the files.** js-controller remembers the changes of all states with `common.custom['<adapter>.<instance>'].enabled` as long as the instance is on the slave, but not more than the last 20 minutes:

```js
async onReady() {
    await this.redundancy?.rememberChanges();
    await this.redundancy?.whenActive();
    await this.connect();
    const changes = this.redundancy?.takeChanges() ?? {};
    for (const [id, { since, states, before }] of Object.entries(changes)) {
        const last = await this.readTimeOfLastValue(id);
        for (const state of states.filter(({ ts }) => !last || ts > last)) {
            await this.store(id, state);
        }
    }
}
```

- `since` is the time from which on all changes are known. If the last stored value is older, there may be a gap
- `before` is the last change before `since`, e.g. to find out whether a value has changed
- Until `takeChanges()` the event `stateChange` is not called for these states. The changes are in the list, so none is missing or there twice
- The former master has stored most of the changes. Compare the time of the last value, or write in a way that the same value at the same time replaces the first one
- On the master and on a host without a pair `takeChanges()` returns an empty object

## The API

| `adapter.redundancy`      | Meaning                                                                                                                                                          |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `whenActive()`            | Resolves as soon as the instance may control its devices. On the master and on a host without a pair at once                                                     |
| `active`                  | Whether the instance may control its devices right now. Always `true` on a host without a pair                                                                   |
| `role`                    | `single` (no pair), `master` or `slave`                                                                                                                          |
| `receiveCommands()`       | From now on `stateChange` is also called on the slave for changes with `ack: false`                                                                              |
| `rememberChanges()`       | On the slave: remember the changes of all states with settings for this instance, see [below](#adapters-that-record-values)                                      |
| `syncRecords(store)`      | Keep the values the same that this instance records into a database on each host, see [below](#adapters-that-record-values)                                      |
| `changeRecords(change)`   | Tell the other host a change of these values that came with a message                                                                                            |
| `isHostSpecific(setting)` | Whether both hosts have another value for a setting, e.g. `host` or `params.comName`                                                                             |
| `startContainers()`       | Start the containers of the Docker plugin on the slave too. Call it before the instance needs them                                                               |
| `ownAddress`              | The address of this host, `null` without a pair                                                                                                                  |
| `takeChanges()`           | Get the remembered changes                                                                                                                                       |
| `sharedAddress`           | The address the devices have to use, `null` without a pair. Use it where an adapter tells a device its own address, e.g. as callback address or in a certificate |

The event `redundancyChange` tells every change of the role: `adapter.on('redundancyChange', role => ...)`.

## What an instance can do on the slave

- **It reads** all objects, states and files. They are the ones of the master
- **It gets** all changes of states and objects it has subscribed to, but no commands (`ack: false`, except after `receiveCommands()`) and no messages (`sendTo`)
- **It writes nothing.** Everything is ignored without an error, as the master writes the same. Only `info.connection` is remembered and written as soon as the instance becomes active. Everything else the former master may have reset at its end has to be written again after `whenActive()`
- Messages to the own host (`sendToHost`) wait after a takeover until js-controller has taken the instance over. `registerUsedResource` and the other functions for used resources do not wait, they are sent later
- Containers of the Docker plugin start when the host is the master, or with `startContainers()`
- The files of the instance are copied from the master every 10 seconds. An instance on the slave must not write them, except `ownFiles`

## Is there a new master, or was the adapter just started?

For the adapter there is no difference, except that the former master could not end properly if it has failed. So `onUnload` was not called there: a device can still have an open connection, a subscription or a state like `info.connection` from it. Devices with only one connection need some seconds until they accept the next one. Try it again after a short time instead of 30 seconds.

## Test it

You do not need two machines. `packages/controller/test/redundancy` of js-controller starts a complete pair in containers:

```bash
npm ci --ignore-scripts && npm run build
cd packages/controller/test/redundancy
node install.mjs
npm install --ignore-scripts --prefix image/install /path/to/iobroker.my-adapter.tgz
cp -r image/adapter image/install/node_modules/iobroker.pairtest
docker build -q -t iob-pair-host image
DATABASE=jsonl docker compose -p iob-pair up -d
```

Then use the CLI in the containers, e.g. to add an instance and to move the role:

```bash
iob() { docker exec --user node "iob-pair-$1-1" node /opt/iobroker/node_modules/iobroker.js-controller/iobroker.js "${@:2}"; }
iob a add my-adapter
iob a redundancy move
iob b redundancy status
```

`docker kill iob-pair-a-1` is a power failure. Check these points:

1. On the slave the instance runs, but has no open port and no connection: `docker exec iob-pair-b-1 ss -tunp`
2. After a move and after a failure it works again, without a warning in the log
3. An instance on a host without a pair works as before, also with an older js-controller
