# Redundant pair

> This is a work in progress in the branch `feature/redundancy`. Do not use it for a real system yet.

Two hosts work as one system. The **master** runs all instances and sends every change to the **slave**. If the master fails, the slave takes over its role and the shared address, and starts the instances with the same data. There is no third machine and no Redis Sentinel: two hosts and the router of the network are enough.

It works on Linux, with the databases `jsonl`, `file` and `redis` (also mixed, e.g. only the states in Redis).

## What is needed

| Address              | Example      | Use                                                      |
| -------------------- | ------------ | -------------------------------------------------------- |
| shared               | 192.168.1.10 | all devices and users use it, it is always on the master |
| host A, main network | 192.168.1.11 | maintenance, copy of the databases, heartbeats           |
| host B, main network | 192.168.1.12 | maintenance, copy of the databases, heartbeats           |
| host A, direct line  | 10.10.10.1   | heartbeats, copy if the main network fails               |
| host B, direct line  | 10.10.10.2   | heartbeats, copy if the main network fails               |

The direct line is a network cable between both hosts. It is optional, but without it a broken switch looks like a failed host.

Both hosts need the same version of js-controller and of Node.js (except during an update), the same type of databases, and the packages `iproute2`, `iputils-ping` and `iputils-arping`.

## Try it

Every run of the workflow [Redundancy](https://github.com/ioBroker/ioBroker.js-controller/actions/workflows/redundancy.yml) offers js-controller of this branch as the artifact `js-controller`. It is a zip with one `tgz` file. To build it yourself:

```bash
npm ci --ignore-scripts && npm run build
node packages/controller/test/redundancy/pack.mjs
```

Make a backup first, then copy the file to `/opt/iobroker` on both hosts and install it. It has to stay there, npm may need it again later:

```bash
iobroker stop
cd /opt/iobroker
sudo -H -u iobroker npm install ./iobroker.js-controller-<version>.tgz
iobroker start
```

## Setup

On the host with the existing system:

```bash
iobroker redundancy setup --shared 192.168.1.10 --partner 192.168.1.12 --direct 10.10.10.1 --direct-partner 10.10.10.2
```

Both hosts get the name of this one. For another common name add `--hostname <name>` and stop ioBroker before, as the host and its instances are renamed.

The command finds out the own address and the router, and writes the settings into `iobroker.json`. Then it shows how to install the agent as a service, and the command for the other host. That one gets everything from the first host, its own objects, states and files are replaced (with jsonl and file databases they are kept in `iobroker-data/backup-redundancy`).

`iobroker redundancy status` shows the state of the pair, `iobroker redundancy move` makes the other host the master, e.g. before an update of the operating system, and `iobroker redundancy disable` ends it. If the master is broken and the slave has not got all data, it does not take over by itself. `iobroker redundancy takeover` on the slave lets it work with what it has.

An adapter from GitHub is installed on the slave from the same address. If the master has it from a file, the slave takes the same version from npm and shows it as a problem.

If something does not work for five minutes, e.g. the direct line, the adapters of the other host or a USB stick that is only connected to one host, the notification `redundancy` tells it.

### Updates

- **Adapters** are updated as always. The slave installs the same version by itself.
- **js-controller, Node.js or the operating system:** first update the slave, and wait until `iobroker redundancy status` says that it can take over again. Then move the role with `iobroker redundancy move` and update the other host. The devices are without a master only for the seconds of the move. If the new js-controller is a later version, it runs its setup on the first start, so this host gets a whole copy of the data once more, and again as soon as its host is the master. The agent starts again by itself when the new js-controller connects to it. After an update from a version before this one run `sudo systemctl restart iobroker-redundancy` once.

### End a pair

`iobroker redundancy disable` lets a host work alone again. If you set up a pair with it later, it gets a new key, and its data counts more than the one of the former partner. That has to join with the command that `setup` shows, and does nothing before.

### Restore a backup

The other host would replace the restored data by its own, so stop ioBroker on both hosts first. Then restore the backup on one of them and start it. As soon as it is the master, start the other one, which gets the restored data. The host stays in the pair, whatever the backup says about it.

### Settings

| Setting in `redundancy` | Default | Meaning                                                                                                                                                                         |
| ----------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `key`                   |         | 64 hexadecimal digits, the same on both hosts. It protects the heartbeats and the copy                                                                                          |
| `sharedAddress`         |         | the address with its prefix, e.g. `192.168.1.10/24`                                                                                                                             |
| `router`                |         | address of the router                                                                                                                                                           |
| `main`, `direct`        |         | `address` of this host and `partner`                                                                                                                                            |
| `port`                  | 9002    | TCP for the copy, UDP for the heartbeats                                                                                                                                        |
| `priority`              | 0       | if both hosts start with the same data, the higher one becomes the master                                                                                                       |
| `startWaitTime`         | 30      | seconds a host waits for the other one before it starts alone                                                                                                                   |
| `outdatedWaitTime`      | 600     | the same if the other host can have newer data, as it was the master or could have become it. With 0 the host never starts alone then, only with `iobroker redundancy takeover` |
| `instanceStartInterval` | 500     | milliseconds between the starts of two instances after a takeover                                                                                                               |
| `copy`                  | false   | this host has no data of its own and cannot become the master before it has got it                                                                                              |

`system.hostname` has to be the same on both hosts, so the instances belong to both.

## Adapters

All instances exist on both hosts, nothing is moved. What an instance does on the slave is its mode:

| Mode   | On the slave                                 | For                                |
| ------ | -------------------------------------------- | ---------------------------------- |
| `cold` | not started                                  | every adapter, this is the default |
| `warm` | runs and has its data, but no connections    | adapters that need long to start   |
| `hot`  | runs with its connections, but sends nothing | MQTT, KNX, ...                     |
| `none` | the instance only runs on one of the hosts   | a device that only one host has    |

The developer says in `io-package.json` what the adapter can do:

```json
{
    "common": {
        "redundancy": {
            "supportedModes": ["cold", "warm"],
            "hostSpecific": ["serialPort"],
            "files": ["certificates/%INSTANCE%"]
        }
    }
}
```

The user chooses the mode in admin (tab "Hosts", symbol with two arrows) or in the object of the instance, an update of the adapter keeps it. He can also use other settings on each host, and bind an instance to a host:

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

With the mode `none`, `host` is the address of the host the instance runs on. If the settings of an adapter are nested, a dot leads into them, here and in `hostSpecific`: `"params.comName": "/dev/ttyUSB1"`.

These adapters are prepared. The times are from two virtual machines with one processor core each, from the moment the master is switched off hard until the port is open again on the shared address, or the scripts run. All instances start at the same time. More than 2 s of it are the time until the slave takes over:

| Adapter                             | Mode   | With `cold` | With `warm` |
| ----------------------------------- | ------ | ----------- | ----------- |
| `admin`                             | `warm` | 21.9 s      | 3.5 s       |
| `web`                               | `warm` | 23.2 s      | 2.8 s       |
| `rest-api`                          | `warm` | 24.0 s      | 3.0 s       |
| `mqtt`                              | `warm` | 20.8 s      | 2.9 s       |
| `javascript`                        | `warm` | 27.5 s      | 4.9 s       |
| `modbus` (in containers, two cores) | `warm` | 12.5 s      | 3.2 s       |
| `shelly` (in containers, two cores) | `warm` | 12.7 s      | 2.8 s       |
| `hm-rpc` (in containers)            | `warm` | 11.0 s      | 3.0 s       |
| `zigbee` (in containers)            | `warm` | 10.5 s      | 2.8 s       |
| `history` (in containers)           | `warm` | 7.8 s       | 2.7 s       |
| `sql` (in containers)               | `warm` | 10.5 s      | 2.9 s       |
| `influxdb` (in containers)          | `warm` | 10.8 s      | 3.4 s       |
| `iot` (in containers)               | `warm` | 11.0 s      | 2.6 s       |
| `discovery`, `backitup`             | `cold` |             |             |

The time of `zigbee` ends when it connects to the coordinator, and the one of `iot` before it connects to the cloud, as there were no real ones in the test.

`discovery` and `backitup` have nothing to gain, nobody waits for them. `hot` would only save the time a connection needs, some milliseconds. In return a broker disconnects a second client with the same ID, many devices only allow one or two connections, and the bus has twice the load.

### API for warm and hot

Most adapters only need one line for the mode `warm`. On the slave the process is running, its modules are loaded and it has read what it needs. As soon as the host is the master it goes on:

```js
async onReady() {
    this.settings = await this.readSettings();
    // on the master and on a host without a pair it does not wait, and an older js-controller does not have it
    await this.redundancy?.whenActive?.();
    this.connect();
}
```

Everything that opens a port, connects or writes something comes after this line. `onUnload` can be called before it.

With the mode `hot` the instance has its connections on the slave too, so it has to check its role directly before everything it sends:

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

- `adapter.redundancy.whenActive()` waits until the instance may control its devices. The event `redundancyChange` tells it too, with the role.
- Messages to the own host (`sendToHost`) wait after a takeover until js-controller has taken the instance over. `registerUsedResource` and the other functions for used resources do not wait: they are sent later.
- `adapter.redundancy.active` is `true` on the master and on every host without a pair. It also is `false` if the host was hanging and the other one has taken over meanwhile, before anybody could have told it to the adapter.
- `adapter.redundancy.role` is `single`, `master` or `slave`.
- `adapter.redundancy.sharedAddress` is the address devices have to use, or `null`.
- On the slave the instance gets all changes of states and objects, but no commands (`ack: false`) and no messages. Everything it writes is ignored, as the master writes the same. Only `info.connection` is remembered and written as soon as the instance becomes active. Everything else the former master may have reset at its end has to be written again on `redundancyChange`.
- The files of the instance (`iobroker-data/<adapter>.<instance>` and `dataFolder`) are copied from the master every 10 seconds. An instance on the slave must not write them and has to read them again when it becomes active.

## Processes

- **js-controller** runs as always. On the slave it only opens its databases, which refuse all changes, copies the master, installs the adapters in the versions of the master and runs the instances with the modes `warm` and `hot`. The programs of all others it only reads, at the start and every 15 minutes: the system then has them in its memory, and they start much faster after a takeover than from a cold hard disk or SD card. This uses at most half of the available memory, and the system takes it back as soon as something else needs it. It starts completely when the host becomes the master. If it loses the role it ends all instances and starts again.
- **The redundancy agent** (`build/esm/lib/redundancy/agent/main.js` of js-controller) runs next to it as the same user. It sends the heartbeats, decides about the role and sets the shared address. It is a process of its own because the controller can be busy for seconds, and because neither the controller nor the adapters should be able to change addresses. So only its service has the rights `CAP_NET_ADMIN` and `CAP_NET_RAW`, it does not need root. Both talk over `/run/iobroker-redundancy/agent.sock`. If the controller ends, the agent ends all instances that are left.

## Who is the master

The code and its reasons are in `election.ts`. In short:

- A running master stays the master. The role only changes after a failure or if someone moves it, there is no automatic way back.
- Heartbeats go over both networks every 200 ms and carry the answer to the last heartbeat of the other side. So both know whether the connection works in both directions.
- The slave takes over if it does not hear the master for 2 s, sees the router, has all data, and nobody has the shared address. A host sees the router if that answers to `ping` or to a question for its address (ARP). Some routers limit the number of answers to `ping`, but every one answers to the other.
- The master stops after 1 s if it neither gets answers nor sees the router. If only the other host sees the router, it gives its role away. If both hosts still hear each other in the main network, this only happens after 30 seconds (`startWaitTime`), as the devices are most likely still there.
- A host that hangs loses the role by itself: the kernel removes the shared address after 2 s if it is not renewed.
- Linux tries to deliver the data of a killed process for more than a minute. If the network cable of the master is pulled and comes back later, a device would still get its last commands, although the other host already controls it. So the agent sets `net.ipv4.tcp_orphan_retries` to 1 as long as its host is not the master.
- If a host stops, its agent tells it the other one, so that does not have to wait.
- Without a master the host with the newer data wins, then the higher `priority`, then the higher address.
- A host remembers in `iobroker-data/redundancy.json` whether the other one can have newer data. If so, it does not start alone after 30 seconds, but only after 10 minutes: after a power failure the other host may just need more time. If the other host is broken, `iobroker redundancy takeover` ends the waiting.
- A slave without all data never takes over by itself.
- A slave that hears neither the master nor the router for 4 seconds is cut off, and the master may go on without it. When the network is back and the master does not answer, it waits like a host with old data. The time without a network does not count.
- While a host waits, `iobroker redundancy status` and the log of the agent say for what and how long.

## The copy of the data

The slave connects to the master, encrypted with the key of the pair (TLS with a pre-shared key).

- **jsonl and file:** every change of an object, a state or a file gets a number. The slave says its position and gets what it is missing. After a longer interruption, a crash or if both hosts have different data it gets a whole copy. Only what is different is written, and everything that is replaced goes to `iobroker-data/backup-redundancy`. An object is only confirmed to its writer when the slave has it, or if there is no slave that could take over. States are confirmed at once, so the last milliseconds can get lost if the master fails.
- **Redis:** every host has its own Redis server, js-controller switches its replication (`REPLICAOF`). The data goes through the connection of the pair, so Redis does not have to be reachable from outside. Both servers need the same password. Everything in the server is copied, also what does not belong to ioBroker. Redis confirms objects at once too, so the last ones can get lost if the master fails. js-controller uses `CONFIG`, it must not be renamed.
- **If both hosts have worked without each other**, one of them has changes the other one does not know, and they are replaced. The notification `redundancyConflict` tells it. The replaced data is kept in `iobroker-data/backup-redundancy/conflicts` on the host that had it, with Redis too (objects and states, but not the files).
- **Directories of the instances:** every 10 seconds and before the role is moved, with very many files less often. The directories with the least to copy are the first ones, and after 20 seconds the slave asks what has changed meanwhile. So the devices of Zigbee do not have to wait until years of `history` are copied. Files larger than 64 MB and directories outside of `iobroker-data` are not copied. The directory of an instance can be a link to another disk, on both hosts independently of each other, but links in it are not copied. If the master cannot read a directory or a file, the slave keeps what it has. `iobroker redundancy status` shows all of this.

## Other hosts

Ordinary hosts of a multihost system can use the databases of the pair. They need the shared address in `iobroker.json`, `iobroker multihost connect` gets it from the master by itself, together with settings for a fast reconnect. Their instances go on during a takeover, they cannot reach the databases for some seconds.

## Tests

- `packages/controller/src/lib/redundancy/election.test.ts` simulates the pair, its network and its clocks. `REDUNDANCY_SEEDS=1000` repeats everything with other times, `REDUNDANCY_FIRST_SEED` repeats a failed one.
- `packages/controller/src/lib/redundancy/**/*.test.ts` copy real databases over a connection that breaks.
- `npm run test-redundancy` runs two complete hosts and an ordinary one in containers, see `packages/controller/test/redundancy`. `DATABASE=redis` or `DATABASE=mixed` uses Redis.

## Not done yet

- Admin can show the pair, move the role and change the settings of the instances (branch `feature/redundancy` of ioBroker.admin), but the setup is only possible with the CLI. The address of the slave shows nothing in the browser
- Python adapters always work as `cold`
- The slave installs an adapter with npm in the version of the master. The packages the adapter needs can have other versions then, it needs a connection to the internet, and it does not install the packages of the operating system (`common.osDependencies`)
- Docker: the containers an adapter starts have their data on one host only, e.g. a database. They start when the host is the master, also with the mode `warm`
