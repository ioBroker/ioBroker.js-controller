# Redundant pair

> This is new. So far it has only been tested in containers and in virtual machines, so make a backup and test it with your own system before you rely on it.

Two hosts work as one ioBroker system. The **master** runs all instances and sends every change to the **slave**. If the master fails, the slave takes over within seconds: it gets the shared address and goes on with the same objects, states, files and adapters.

```
                 devices, browsers, apps
                            |
             shared address 192.168.1.10
                            |
      +---------------------+--------------------+
      |                  router                  |
      |                                          |
+-----+---------------+                +---------+-----------+
| host A   (master)   |  main network  | host B    (slave)   |
| 192.168.1.11        +================+ 192.168.1.12        |
| runs all instances  |                | keeps a copy        |
| 10.10.10.1          +----------------+ 10.10.10.2          |
+---------------------+  direct line   +---------------------+
```

Two hosts and the router of the network are enough. There is no third machine, no Redis Sentinel and no cloud.

This page is for everybody who runs a pair. There are two more:

- [Redundancy for adapter developers](redundancy-adapters.md): the modes, `io-package.json`, the API
- [Redundancy internals](redundancy-internals.md): processes, election, the copy, tests

**Contents:** [What it does](#what-it-does-and-what-it-does-not) · [Failures](#failures-and-how-the-hosts-come-back) · [Requirements](#requirements) · [Setup](#setup) · [Daily use](#daily-use) · [Adapters](#adapters) · [Updates](#updates) · [Backups](#backups) · [End a pair](#end-a-pair) · [Troubleshooting](#troubleshooting) · [Settings](#settings) · [States](#states) · [Limits](#limits)

## What it does, and what it does not

| If this happens                                   | the pair does this                                                                        |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| The master loses power, crashes or hangs          | The slave takes over after about 2 seconds                                                |
| The network cable of the master is pulled         | The master stops its instances after 1 second, the slave takes over after about 2 seconds |
| The slave fails                                   | The master goes on. The slave gets what it has missed as soon as it is back               |
| The direct line or the switch fails               | Nothing, the other connection is enough. A notification tells it                          |
| js-controller of the master is stopped or updated | The slave takes over, but it has got the last changes before                              |
| Both hosts lose power                             | The one with the newer data becomes the master, whoever starts first                      |
| The router fails                                  | The master goes on, but the slave cannot take over until the router is back               |

How long the devices are without a master depends on the adapter. Prepared adapters already run on the slave and work again after about 3 seconds, all others have to start first and need 10 to 30 seconds. See [Adapters](#adapters).

A pair does not replace a backup: whatever is deleted on the master is deleted on the slave a moment later.

## Failures, and how the hosts come back

Host A is the master at the start, and host B is the slave and has all data. The times are the ones until the new master has the shared address, the start of the adapters is not included.

There is no automatic way back: whoever is the master stays it until something fails or [the role is moved](#command-line). A host that comes back becomes the slave and gets what it has missed.

### One failure

| What fails                               | What host A does                                                                                      | What host B does                                                      | When it is back                                       |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | ----------------------------------------------------- |
| Host B                                   | goes on                                                                                               | is off                                                                | B is the slave again                                  |
| Host A loses power or crashes            | is off                                                                                                | is the master after 2 to 3 seconds                                    | A becomes the slave                                   |
| js-controller of A is stopped or updated | gives its last changes to B and says that it stops                                                    | is the master after about half a second                               | A becomes the slave                                   |
| Host A hangs for some seconds            | hangs. As soon as it goes on, it stops its instances and becomes the slave                            | is the master after about 3 seconds                                   | Nothing changes                                       |
| The virtual machine of A is paused       | does not notice it. When it goes on, it stops its instances and becomes the slave                     | is the master after about 3 seconds, and stays it                     | Nothing changes. Its clock can be wrong for some time |
| The router                               | goes on                                                                                               | stays the slave, but cannot take over                                 | Nothing changes                                       |
| The router only does not answer host A   | gives the role away after 30 seconds, with its last changes, and is the slave. It can take over again | is the master after about 31 seconds                                  | Nothing changes, B stays the master                   |
| The network cable of A                   | stops its instances. With a direct line it is the slave, without one it waits until it hears B again  | is the master after 1 to 3 seconds                                    | A is the slave and gets what it has missed            |
| The network cable of B                   | goes on                                                                                               | With a direct network cable it still gets every change, else it waits | B can take over again                                 |
| The direct line                          | goes on, a notification tells it                                                                      | stays the slave                                                       | Nothing changes                                       |
| The switch, with a direct line           | stays the master, although it does not reach the network                                              | stays the slave                                                       | Nothing changes                                       |
| The switch, without a direct line        | stops its instances after 1 second and waits                                                          | waits                                                                 | A is the master again in less than a second           |

A host that waits is neither the master nor the slave: it runs no instances, except for the ones that are [prepared for a pair](#adapters), and does not have the shared address. It never becomes the master while it does not see the router, except if both hosts hear each other and there is no master.

If the router only does not answer host A, both hosts still hear each other in the main network. So the devices can be reached, and there is time: some routers do not answer for a while. This is the same with and without a direct line.

### Two failures

| What fails                                                         | Meanwhile                                                                                  | When it is back                                                                                                                                                                   |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Both hosts lose power, and both come back                          |                                                                                            | As soon as they hear each other, the one with the newer data becomes the master, whoever starts first                                                                             |
| Both hosts lose power, and only one comes back                     |                                                                                            | It waits **10 minutes**, as the other one can have newer data, and starts alone then                                                                                              |
| B is off for some time, and A loses power for a moment             |                                                                                            | A starts alone after 30 seconds, as nobody can have newer data                                                                                                                    |
| Power failure, and the router needs longer to start than the hosts | With a direct line one of them is the master at once. Without it both wait for the network | Without a direct line, one is the master in less than a second                                                                                                                    |
| B is off, then the router fails                                    | A goes on                                                                                  | Nothing changes                                                                                                                                                                   |
| The router fails, then B loses power                               | A stops after 1 second. It cannot know whether it is cut off itself and B has taken over   | If B is back first, A is the master in less than a second. If the router is back first, A waits **1 minute** for B, or 10 minutes if the router was gone for more than 10 minutes |
| The router fails, then A loses power                               | Nobody is the master                                                                       | If A is back first, B is the master in less than a second. If the router is back first, B waits **10 minutes** for A                                                              |
| The direct line, and the network cable of A                        | B is the master after 2 to 3 seconds                                                       | A becomes the slave                                                                                                                                                               |
| The direct line, then the switch                                   | A stops after 1 second, nobody is the master                                               | A is the master again in less than a second                                                                                                                                       |
| No heartbeat gets through, but both hosts are in the network       | A goes on. B finds the shared address in use and waits                                     | B gets the rest and can take over again                                                                                                                                           |
| A fails while B still copies its data                              | B waits, it never starts alone with only a part of the data                                | A is the master again                                                                                                                                                             |

- `iobroker redundancy takeover` ends the waiting at once if you know that the other host is broken. How long a host waits can be changed, see `startWaitTime` and `outdatedWaitTime` in the [settings](#settings).
- Do not connect the router and one of the hosts to the same power strip. If both fail together, the other host waits as in the table.
- With a serial line it is the same as with a direct network cable, but the slave does not get any changes while the main network does not work.

## Requirements

- Two hosts with **Linux and systemd**. They do not have to be the same, but if they have the same processor, the same major version of Node.js and the same system, the slave can copy the adapters instead of installing them
- The **same version of js-controller** on both, except during an update
- Recommended: **2 GB of memory** or more. The service of the pair then keeps Node.js in the memory (about 130 MB) for itself, js-controller and all instances, so a host that runs out of memory, e.g. while an adapter is installed, does not have to read it from the disk all the time and does not lose its role. Perl does this, which every Debian and Ubuntu has
- The databases `jsonl`, `file` or `redis`, also mixed (e.g. only the states in Redis). Both hosts need the same type. With Redis every host has its own server, and both have the same password
- The packages `iproute2`, `iputils-ping` and `iputils-arping`: `sudo apt install iproute2 iputils-ping iputils-arping`
- **Fixed addresses**, and a router that answers in the network. It decides which host is cut off if both do not hear each other
- The **right time** on both, e.g. with `systemd-timesyncd`: `timedatectl` says `System clock synchronized: yes`. Else the time of all new values jumps when the role moves, and charts and schedules are wrong
- Recommended: a **direct line** between both hosts. This is a network cable, e.g. with a USB adapter, or a [serial line](#a-serial-line-as-the-direct-one), e.g. three wires between two Raspberry Pi. Without it a broken switch looks like a failed host

| Address              | Example      | Use                                                      |
| -------------------- | ------------ | -------------------------------------------------------- |
| shared               | 192.168.1.10 | all devices and users use it, it is always on the master |
| host A, main network | 192.168.1.11 | maintenance, copy, heartbeats                            |
| host B, main network | 192.168.1.12 | maintenance, copy, heartbeats                            |
| host A, direct line  | 10.10.10.1   | heartbeats, copy if the main network fails               |
| host B, direct line  | 10.10.10.2   | heartbeats, copy if the main network fails               |

The addresses of the main network must not be given to other devices, so take them out of the DHCP range of the router. The shared address belongs to no host, js-controller sets it. If a device uses one of them anyway, the setup says so, and the service looks for it every five minutes too, as it can come later.

The hosts talk to each other on port 9002 (TCP and UDP). Everything is encrypted or signed with the key of the pair.

## Setup

The first host keeps its system. The second one gets everything from it, **its own objects, states and files are replaced.**

### 1. Prepare both hosts

Install ioBroker on both hosts and make a backup of the first one. Give both the fixed addresses. For the direct line with NetworkManager, e.g. on Raspberry Pi OS (use the name of your interface instead of `eth1`, and `10.10.10.2/24` on host B):

```bash
sudo nmcli connection add type ethernet ifname eth1 con-name iobroker-direct \
    ipv4.method manual ipv4.addresses 10.10.10.1/24 ipv6.method disabled
```

As long as this is not a released version, js-controller has to be installed from the branch on both hosts, see [Try it before the release](#try-it-before-the-release).

### With admin

Admin leads through all of the following steps: open the details of the host in the tab _Hosts_, and click _Set up_ next to _Redundant pair_. It shows the network cards and serial ports, proposes the addresses, checks whether the router and the other host answer, and writes the settings. Only two things have to be done on the console, and admin shows the commands for them: to give the second network card its address, and to install the service.

![Admin asks how the hosts are connected and shows the wires of a serial line](img/redundancy-setup.png)

Start on the host that keeps its data. At the end it shows a command for the second host. Open admin of the second host, click _Set up_ there, choose _This is the second host_ and paste the command.

The same with the console:

### 2. The first host

```bash
iobroker redundancy setup --shared 192.168.1.10 --partner 192.168.1.12 \
    --direct 10.10.10.1 --direct-partner 10.10.10.2
```

Leave the last two options out if there is no direct line. The command finds out the own address and the router and shows them, please check both. Then it prints two things:

1. how to install the service for the shared address and how to restart ioBroker. Do this now:

    ```bash
    iobroker redundancy service | sudo tee /etc/systemd/system/iobroker-redundancy.service
    sudo systemctl daemon-reload
    sudo systemctl enable iobroker-redundancy
    sudo systemctl restart iobroker-redundancy
    iobroker restart
    ```

2. the complete command for the second host. It contains the key of the pair, so keep it secret.

If you have lost that command, run `iobroker redundancy setup` with the same options again. The key stays the same.

Both hosts get the name of the first one. For another common name add `--hostname <name>` and stop ioBroker before, as the host and its instances are renamed.

### 3. The second host

Run the command the first host has shown. It looks like this:

```bash
iobroker redundancy setup --join --shared 192.168.1.10/24 --address 192.168.1.12 --partner 192.168.1.11 \
    --router 192.168.1.1 --direct 10.10.10.2 --direct-partner 10.10.10.1 --hostname iobroker --key <key>
```

It prints the same steps for the service. After the restart this host copies everything. With `jsonl` and `file` databases its former data is kept in `iobroker-data/backup-redundancy`.

### 4. Check it

```console
$ iobroker redundancy status
Shared address:              192.168.1.10/24
Master:                      192.168.1.11
Slave:                       192.168.1.12
This host:                   192.168.1.11, master
The slave can take over:     yes
The slave answers:           yes
  in the main network:       yes
  on the direct line:        yes
The master sees the router:  yes
The slave sees the router:   yes
Changes still to copy:       0
```

Then try it: move the role with `iobroker redundancy move`, and later pull the plug of the master once. It is better to find a problem now than in the night in which the hardware fails.

### 5. Use the shared address everywhere

Every device, app and browser has to use the shared address, e.g. the MQTT clients, the CCU (`callback address`), vis or the ioBroker app. Whoever uses the address of one host loses the connection when the role moves.

Other hosts of a multihost system can use the databases of the pair. They need the shared address too, `iobroker multihost connect` gets it from the master by itself. Their instances go on during a takeover, they only cannot reach the databases for some seconds.

### A serial line as the direct one

Two Raspberry Pi can be connected with three wires. Only the heartbeats use them, about 3 KB per second, so nothing is copied over a serial line. If the main network does not work, the slave does not get changes until it is back. If the network cable of the master is pulled, the slave takes over as without a direct line, and the changes of the last seconds stay on the former master.

| Host A              |                 | Host B              |
| ------------------- | --------------- | ------------------- |
| pin 8, GPIO 14, TX  | 1 kΩ in between | pin 10, GPIO 15, RX |
| pin 10, GPIO 15, RX | 1 kΩ in between | pin 8, GPIO 14, TX  |
| pin 6, GND          |                 | pin 6, GND          |

- **Do not leave out the resistors.** Without them the host that is on feeds the one that is off through the data line
- Keep the wires shorter than about 1 m. All pins work with 3.3 V only, never connect 5 V
- If a radio module uses these pins, take two USB serial adapters with 3.3 V, connected the same way: TX with RX, RX with TX, GND with GND

Switch on the port on both hosts and restart them:

- Raspberry Pi 3 and 4: `sudo raspi-config`, _Interface Options_, _Serial Port_: login shell **no**, serial port hardware **yes**. The port is `/dev/serial0`
- Raspberry Pi 5: add the line `dtparam=uart0=on` to `/boot/firmware/config.txt`. The port is `/dev/ttyAMA0`, as `/dev/serial0` is the small connector for debugging there
- USB adapter: use its name in `/dev/serial/by-id`, it stays the same after a restart

Then use `--serial` instead of `--direct` and `--direct-partner`. The port can have different names on both hosts:

```bash
iobroker redundancy setup --shared 192.168.1.10 --partner 192.168.1.12 --serial /dev/serial0
```

`iobroker redundancy status` shows whether the other host answers `on the direct line`. If not, `journalctl -u iobroker-redundancy` says what is wrong, e.g. that the host only hears itself.

This was tested with simulated ports so far, not with real wires.

## Daily use

### Admin

The tab **Hosts** shows a symbol with two arrows at a host that belongs to a pair. It is green if the slave can take over at any time, blue if it can but does not have everything yet, yellow if something does not work there, and red if nobody could take over. A ring around it shows that something is being copied, and how much of it is done. If you open the data of the host with the arrow at the end of its row, the section **Redundant pair** says the same in words. A click on the symbol or on **Show synchronization** in this section opens the view with all details.

A click opens everything about the pair:

![Admin shows both hosts, their connections and what is being copied](img/redundancy-admin.png)

- **The two hosts** with their role, versions, load, memory and disk, the connections between them, the router, and how much the master sends
- **Synchronization**: objects, states, files, the directories of the instances, the adapters and the backups. Each one shows whether both hosts have the same, and if not, what is being copied, how much is missing and how long it takes. The directories and the adapters can be opened to see every single one
- **Instances**: what each instance does on the slave, whether it runs there already, settings that are different on both hosts, and what does not work
- **Events**: the last 100 changes, e.g. who was the master, when a connection was interrupted and what was copied

The buttons at the bottom change the setup, [end the pair](#end-a-pair), [restart the hosts](#restart-or-update-both-hosts), and make the other host the master.

### The address of the slave

Admin only runs on the master. Whoever opens the slave at the port of admin, e.g. `http://192.168.1.12:8081`, gets a small page instead:

![The page says that ioBroker runs on the other host, and has a button that opens admin there](img/redundancy-slave.png)

It is also there if no host is the master, and then it is the only thing that works in a browser. It says what this host waits for and which command ends the waiting, that the service `iobroker-redundancy` does not run, or that the [pair has ended](#end-a-pair). It changes by itself, and as soon as this host is the master, admin takes its place.

- The port, the address and HTTPS are the ones in the settings of admin. For HTTPS it uses the same certificate
- It has no login, so it only shows the addresses of the hosts and cannot change anything
- Programs get the status `503` and the same as plain text, so a proxy or a monitoring knows that ioBroker is not here
- If admin was open at the address of one host when the role moved, it shows a button to the other host

Other adapters, e.g. `web`, do not answer on the slave.

### Command line

| Command                        | What it does                                                                                  |
| ------------------------------ | --------------------------------------------------------------------------------------------- |
| `iobroker redundancy status`   | Shows the state of the pair. It works on both hosts                                           |
| `iobroker redundancy move`     | Makes the other host the master, e.g. before an update of the operating system                |
| `iobroker redundancy restart`  | [Restarts the systems of both hosts](#restart-or-update-both-hosts) one after another         |
| `iobroker redundancy takeover` | Makes this host the master although it may not have all data, only if the other one is broken |
| `iobroker redundancy setup`    | Sets up a pair, or shows the command for the other host again                                 |
| `iobroker redundancy service`  | Prints the systemd service of the redundancy agent                                            |
| `iobroker redundancy disable`  | [Ends the pair](#end-a-pair): the master goes on alone, the slave does not start anymore      |

Change something (install an adapter, edit an object) only on the master. The databases of the slave refuse it.

### Notifications

If something does not work for five minutes, the notification `redundancy` tells it, e.g. that the direct line is interrupted or that a USB stick is only connected to one host. It disappears as soon as the slave can take over again. A takeover because of a failure is told at once.

The notification `redundancyConflict` means that both hosts have worked without each other for some time and one of them had changes the other one did not know. They were replaced. The former data is in `iobroker-data/backup-redundancy/conflicts` on the host that had it.

## Adapters

All instances exist on both hosts, nothing is moved. The mode says what an instance does on the slave:

| Mode   | On the slave                                 | After a takeover it works again   |
| ------ | -------------------------------------------- | --------------------------------- |
| `cold` | is not started                               | when it has started, 10 to 30 s   |
| `warm` | runs and has its data, but no connections    | after about 3 s                   |
| `hot`  | runs with its connections, but sends nothing | at once, after the takeover time  |
| `none` | the instance only runs on one of the hosts   | only when that host is the master |

`cold` works with every adapter and is the default. `warm` and `hot` need an adapter that is prepared for it. You can choose the mode in admin (**Hosts**, symbol with two arrows, tab **Instances**). An update of the adapter keeps it.

These adapters are prepared for `warm`. The times are from the moment the master is switched off hard until the port is open again on the shared address, or the scripts run. The first five are from virtual machines with one processor core, the others from containers. All instances start at the same time, and more than 2 seconds are the time until the slave takes over:

| Adapter      | With `cold` | With `warm` |
| ------------ | ----------- | ----------- |
| `admin`      | 21.9 s      | 3.5 s       |
| `web`        | 23.2 s      | 2.8 s       |
| `rest-api`   | 24.0 s      | 3.0 s       |
| `mqtt`       | 20.8 s      | 2.9 s       |
| `javascript` | 27.5 s      | 4.9 s       |
| `modbus`     | 12.5 s      | 3.2 s       |
| `shelly`     | 12.7 s      | 2.8 s       |
| `hm-rpc`     | 11.0 s      | 3.0 s       |
| `zigbee`     | 10.5 s      | 2.8 s       |
| `history`    | 7.8 s       | 2.7 s       |
| `sql`        | 10.5 s      | 2.9 s       |
| `influxdb`   | 10.8 s      | 3.4 s       |
| `iot`        | 11.0 s      | 2.6 s       |
| `ws`         | 10.5 s      | 2.7 s       |
| `socketio`   | 10.6 s      | 2.7 s       |
| `simple-api` | 10.7 s      | 2.8 s       |
| `hm-rega`    | 7.8 s       | 3.0 s       |
| `sonoff`     | 9.4 s       | 3.2 s       |
| `scenes`     | 11.0 s      | 3.2 s       |
| `cloud`      | 9.7 s       | 2.7 s       |

The time of `zigbee` ends when it connects to the coordinator, the ones of `iot` and `cloud` before they connect to the cloud, as there were no real ones in the test. The one of `hm-rega` ends with its first question to the CCU, and the one of `scenes` when a scene has switched its members. `discovery` and `backitup` stay `cold`, nobody waits for them.

### Settings per host

There is only one instance with one set of settings, and both hosts use it. What has to be different, e.g. the path of a USB stick or the address of a database, gets a value for each host in admin. The adapter says which settings these are, and admin has a field for each host above the settings of the instance:

![Above the settings of an instance admin says which ones are different, and has a field for each host](img/redundancy-settings.png)

They are also in the overview of the pair: **Hosts**, symbol with two arrows, tab **Instances**, column **Settings per host**. Passwords are stored encrypted, like the normal ones.

The address of the host decides which value is used, not the role. So nothing changes for a host when it becomes the master. js-controller stores the values in the object of the instance, and replaces the normal ones with them before the instance starts:

```json
{
    "native": { "host": "192.168.1.51", "port": 3306, "dbname": "iobroker" },
    "common": {
        "redundancy": {
            "mode": "warm",
            "hosts": {
                "192.168.1.12": { "host": "192.168.1.52" }
            }
        }
    }
}
```

Here the host `192.168.1.11` uses the database at `192.168.1.51`, and the host `192.168.1.12` the one at `192.168.1.52`. Port and name are the same for both.

### Recorded values

`history`, `sql`, `influxdb` and `recorder` record on both hosts. There are two kinds:

**Every host has files or a database of its own.** The instance on the slave writes into them all the time, so nothing is missing after a takeover. If a host was off, its instance gets the values of this time from the instance on the other host, in both directions. The first time the slave gets everything, and so does a host whose database or directory is new, e.g. after its disk was replaced.

| Adapter    | When every host has its own ones                                                                                                                                                                                                |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sql`      | SQLite (not on a network drive), MySQL in Docker that the adapter starts, the address is `localhost` or a socket, or address, port, socket or name of the database are different in the [settings per host](#settings-per-host) |
| `influxdb` | InfluxDB in Docker that the adapter starts, the address is `localhost`, or address, port, path, database or organization are different in the settings per host                                                                 |
| `history`  | The storage directory is not on a network drive, or it is another one in the settings per host                                                                                                                                  |
| `recorder` | Always                                                                                                                                                                                                                          |

- The values go through the connection of the pair. The databases do not have to be reachable for the other host, and can have different types, e.g. SQLite and MySQL
- What scripts or users store, change or delete with messages (`storeState`, `update`, `delete`, ...) is done on both hosts. If the other host is off, up to 10 000 of these changes wait for it
- Changes other programs make in one of the databases, or in the files of `history`, are not copied
- The storage directory of `history` can be anywhere, also on another disk. js-controller does not copy it anymore, as both instances write into their own one
- Admin shows for each instance and host whether something is missing, and how far the copy is: tab **Synchronization**, **Recorded values**
- Containers the adapter starts run on both hosts then

**There is only one.** Only the master writes. The slave remembers the changes of the last 20 minutes, and adds what the former master had only in its memory:

- A database server on a third computer, e.g. a NAS
- The files of `history` or SQLite in the same directory of a network drive

The limits of this way:

- If the master fails in the first minutes after the start of the slave, the slave does not know all changes. `history` and `sql` close the time before with `null` then, as after a restart
- Not more than 100 000 changes are remembered per instance. With more, the time is shorter than 20 minutes

### Devices at one host

A USB stick is only connected to one host. There are three ways:

1. Use a device both hosts can reach, e.g. a coordinator with a network connection. This is the best one
2. Connect the same device to both hosts, and set its path for every host in admin. Whether two sticks can replace each other depends on the device
3. Set the mode `none` and choose the host. The instance does not run while the other host is the master

### Installing adapters

Install, update and delete adapters on the master as always, with admin or on its console. On the slave these commands say which host is the master, and do nothing. The slave gets the same: the adapter **with exactly the same packages**, and this without the internet.

1. npm installs the adapter on the master
2. The slave compares its packages with the ones of the master, by the checksums of npm, and copies only what is different. The master waits for it, but not longer than 2 minutes. `iobroker install`, `upgrade` and `url` show it: `The other host has them after 1.4 s`
3. The master writes the new version into the database and restarts the instances
4. The slave replaces its packages and restarts the instances that already run there

If the master fails in step 2, the slave goes on with the old version, which still fits to the database.

This only works if both hosts have the same processor, major version of Node.js, C library and version of js-controller, because some packages are built for them. Otherwise npm installs the same versions on the slave, and builds what is needed. Then the slave needs a connection to the internet. Admin shows which way is used and why.

The slave also installs the packages of the operating system an adapter needs (`osDependencies`). If it is not allowed to do this, admin shows what is missing.

js-controller itself is never copied, see [Updates](#updates).

## Updates

**Adapters** are updated on the master, the slave follows by itself.

**js-controller**: the update in admin does it on [both hosts one after another](#restart-or-update-both-hosts).

**Node.js, the operating system, or js-controller by hand**: update one host after another, the slave first.

1. Update the slave and wait until `iobroker redundancy status` says that it can take over again
2. Move the role with `iobroker redundancy move`
3. Update the other host

The devices are without a master only for the seconds of the move. As long as the hosts have different versions of js-controller or Node.js, npm installs new adapters on the slave.

If the new js-controller is a later version, it runs its setup on the first start. So this host gets a whole copy of the data once more, and again as soon as its host is the master. The agent starts again by itself when the new js-controller connects to it.

If `iobroker redundancy status` says that the service was made by another version, install it again with the commands it shows. Do this on the slave first, as the role moves if it is the master.

### Restart or update both hosts

An update of the kernel needs a restart of the system, and admin offers the updates of js-controller. With a pair, both are done on **both hosts one after another**:

1. The slave restarts its system, or installs the new js-controller. The master goes on, so nobody notices it
2. As soon as the slave is back, has all data and its instances run again, it is the turn of the master. The slave becomes the master, the devices are without one only for the seconds of this move
3. The new master waits until the other host is back too

So the role moves once, and the hosts have changed their roles at the end. Admin shows how far it is, also after the move.

If the slave does not come back within 20 minutes, still has the former js-controller or does not have all data after an hour, nothing happens to the master, and the notification `redundancy` says why. The same is true if the role moves for another reason meanwhile. Start it again when the slave works: a host that has the new js-controller already is left out.

Both hosts need a connection to the internet for the update of js-controller.

Only one of the hosts can be restarted too. On the command line the restart is `iobroker redundancy restart`, or `restart slave` and `restart master` for only one host. ioBroker needs the right to restart the system, which the installer gives it (`sudo -n reboot`).

## Backups

Make backups as always, on the master. `backitup` runs there only.

The slave copies them, so they are not lost with the master: everything that `backitup` or `iobroker backup` has stored in `/opt/iobroker/backups`. Admin shows it below **Synchronization**.

- A new backup is on the slave after one or two minutes, a large one needs the time of its copy. The last one is copied first. Nothing waits for it, and the slave can take over meanwhile
- If `backitup` removes old backups on the master, the slave removes them too. Backups that only the slave has are never removed, e.g. the ones from the time before the pair. If the master has no backup at all anymore, the slave keeps its ones
- At least 512 MB stay free on the disk of the slave. If a backup does not fit, admin shows it as a problem
- If the directory is on a network drive, nothing is copied, as the backups are not on the master then. `backitup` connects a network drive only while it makes a backup, this works too

With `"copyBackups": false` in the [settings](#settings) of both hosts, the slave does not copy them.

To **restore** one, the other host must not replace the restored data by its own:

1. Stop ioBroker on both hosts
2. Restore the backup on one of them and start it
3. As soon as it is the master, start the other one. It gets the restored data

The host stays in the pair, whatever the backup says about it.

## End a pair

The master goes on alone, and the slave does not start anymore. In admin, click the symbol of the pair and then **End the pair**. Or run this on the master:

```bash
iobroker redundancy disable
iobroker restart
```

What happens then:

- The master tells the slave over both connections that the pair has ended. The slave remembers it, also after a restart, so **both hosts never control the devices at the same time**.
- If the slave is off at this moment, the service `iobroker-redundancy` on the master tells it as soon as it is on again.
- The former master starts once more, this takes as long as every start of ioBroker. All instances, states and settings stay. The values an instance only had on this host, e.g. its serial port, become its normal settings.
- An instance that only worked on the other host starts here now. Switch it off if its device is not here.
- The former master keeps the shared address, so nothing has to be changed on devices, apps or other hosts. The service is still needed for this. It also keeps the common name, `iobroker host` can change that.

If the other host is broken and this one waits for its data, the same command lets it go on alone too.

**Do not leave the shared address to the service** if the other host is gone for good, or if you want to remove the service. The order matters, the service would remove the address otherwise:

```bash
iobroker redundancy disable                              # the second time, this host forgets the pair
sudo systemctl disable --now iobroker-redundancy
sudo nmcli connection modify "Wired connection 1" +ipv4.addresses 192.168.1.10/24
sudo nmcli connection up "Wired connection 1"
```

There are three ways to use the former slave:

- **As a pair again**: set up the pair on the former master with admin or `iobroker redundancy setup`, and run the command it shows on the other host. That one gets a new copy of everything.
- **As an ordinary host of the former master**: `iobroker redundancy disable` and `sudo systemctl disable --now iobroker-redundancy` there, then give it another name with `iobroker host` and [connect it with multihost](#5-use-the-shared-address-everywhere).
- **Alone**: `iobroker redundancy disable`, `sudo systemctl disable --now iobroker-redundancy` and `iobroker restart`. **It has a copy of all instances and starts them**, so switch the former master off before, or delete the instances here at once.

A new pair gets a new key, so a former partner does not understand it. If the slave was off when the pair ended, switch it on once before you set up a new pair with another host. Otherwise nobody can tell it anymore, and it could start when the others are off.

## Troubleshooting

`iobroker redundancy status` and admin say in words what does not work. The log of js-controller has everything about the copy, the one of the agent everything about the role:

```bash
journalctl -u iobroker-redundancy -n 100
```

| What you see                                                               | What it means and what to do                                                                                                                                                                                                                                                     |
| -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Cannot talk to the redundancy agent of this host`                         | The service does not run: `systemctl status iobroker-redundancy`. Without it the host cannot be the master                                                                                                                                                                       |
| `js-controller does not run on this host`                                  | Start it: `iobroker start`                                                                                                                                                                                                                                                       |
| `This host has not got the data of the other one yet`                      | It has joined the pair and waits for the first copy. Is ioBroker running on the other host?                                                                                                                                                                                      |
| `... can have newer data, so this one waits for it`                        | The other host was the master before and may have newer data. Start it. If it is broken, `iobroker redundancy takeover` ends the waiting                                                                                                                                         |
| `The pair has ended, and ... goes on alone`                                | The user has [ended the pair](#end-a-pair) on the other host. Join again, or let this host work alone                                                                                                                                                                            |
| `The other host does not see the router`                                   | Check the cable of the main network and the address of the router. Some routers do not answer to `ping`, then the host needs `iputils-arping`                                                                                                                                    |
| `Please install ... there`                                                 | One of the three programs is missing on that host                                                                                                                                                                                                                                |
| `does not know the key of this pair` in the log                            | The hosts have different keys. Run the command of `setup` on the other host again                                                                                                                                                                                                |
| `The other host has another version of js-controller or other databases`   | Update the older one, and check that both have the same types of databases in `iobroker.json`                                                                                                                                                                                    |
| `not the same version of Node.js` (or processor, ...)                      | The packages of the master do not work on the slave, so npm installs them. This is fine if the slave has a connection to the internet                                                                                                                                            |
| `the device /dev/... is not connected`                                     | The slave does not have the stick of this instance, see [Devices at one host](#devices-at-one-host)                                                                                                                                                                              |
| `the clock of the slave is ... behind the one of the master` (or ahead of) | The clocks differ by more than 2 seconds. `timedatectl` on both hosts shows which one is wrong. A virtual machine that was paused can need more than half an hour until it asks for the time again, `sudo systemctl restart systemd-timesyncd` does it at once                   |
| `the file is too large to be copied`                                       | Files larger than 64 MB in the directories of the instances are not copied. The adapter has to work without it, or needs another place, e.g. a database server                                                                                                                   |
| `there is not enough space for the backup`                                 | At least 512 MB have to stay free on the slave. Remove files there, let `backitup` keep fewer backups, or store them on a network drive                                                                                                                                          |
| `it is not in the data directory` or `it is a link`                        | Only directories in `iobroker-data` are copied. The directory itself can be a link to another disk on both hosts, but not one inside of it                                                                                                                                       |
| `another device with the hardware address ... uses this address too`       | Two devices have the same address, so the network finds only one of them. The first half of the hardware address often tells the manufacturer, and the list of devices in the router the name. Give that device another address. The message disappears about five minutes later |
| `If this host has no memory left, it can lose its role` in the log         | The host has less than 2 GB of memory, or the service cannot keep Node.js in the memory. The text says why. The pair works, but if the host runs out of memory, js-controller and the service can hang for many seconds, and the role moves                                      |
| Admin does not open anymore after the role has moved                       | You have used the address of a host. Use the shared address                                                                                                                                                                                                                      |
| Both hosts say that they are the master                                    | They do not hear each other. As soon as they do, the one with the older role stops. Check the cables, and that both hosts have the same key                                                                                                                                      |

## Settings

They are in `redundancy` of `iobroker-data/iobroker.json`. `iobroker redundancy setup` writes them, only the ones with a default can be worth a change. Restart ioBroker and the service afterwards.

| Setting                 | Default | Meaning                                                                                                                                                                                                                                                                                                             |
| ----------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `enabled`               |         | this host belongs to a pair                                                                                                                                                                                                                                                                                         |
| `key`                   |         | 64 hexadecimal digits, the same on both hosts. It protects the heartbeats and the copy                                                                                                                                                                                                                              |
| `sharedAddress`         |         | the address with its prefix, e.g. `192.168.1.10/24`                                                                                                                                                                                                                                                                 |
| `router`                |         | address of the router                                                                                                                                                                                                                                                                                               |
| `main`, `direct`        |         | `address` of this host and `partner`                                                                                                                                                                                                                                                                                |
| `serial`                |         | Instead of `direct`: `port` of the serial line on this host, and `baudRate` if it is not 115200. Both hosts need the same speed                                                                                                                                                                                     |
| `port`                  | 9002    | TCP for the copy, UDP for the heartbeats                                                                                                                                                                                                                                                                            |
| `priority`              | 0       | if both hosts start with the same data, the higher one becomes the master                                                                                                                                                                                                                                           |
| `startWaitTime`         | 30      | seconds a host waits for the other one before it starts alone                                                                                                                                                                                                                                                       |
| `outdatedWaitTime`      | 600     | the same if the other host can have newer data, as it was the master or could have become it. With 0 the host never starts alone then, only with `iobroker redundancy takeover`. A master that lost the router and the other host at the same moment waits only 60 seconds, if the router is back within 10 minutes |
| `instanceStartInterval` | 500     | milliseconds between the starts of two instances after a takeover                                                                                                                                                                                                                                                   |
| `copy`                  | false   | this host has no data of its own and cannot become the master before it has got it                                                                                                                                                                                                                                  |
| `copyBackups`           | true    | the slave copies the backups of the master. It has to be the same on both hosts                                                                                                                                                                                                                                     |

`system.hostname` has to be the same on both hosts, so the instances belong to both.

## States

The master writes them to `system.host.<name>.redundancy.*`, e.g. for a visualization or a script:

| State                       | Type    | Meaning                                                                   |
| --------------------------- | ------- | ------------------------------------------------------------------------- |
| `master`, `slave`           | string  | Addresses of the hosts                                                    |
| `sharedAddress`             | string  | Address the devices use                                                   |
| `synchronized`              | boolean | The slave can take over right now. This is the one to watch               |
| `partner`                   | boolean | The slave answers                                                         |
| `mainNetwork`, `directLine` | boolean | It answers there. `directLine` is `null` if there is none                 |
| `router`, `partnerRouter`   | boolean | The master and the slave see the router                                   |
| `behind`                    | number  | Changes the slave does not have yet, `null` if it needs a whole copy      |
| `copying`                   | string  | `objects`, `states`, `files`, `folders`, `adapters`, `backups`, or empty  |
| `progress`                  | number  | How much of it is copied in percent, `null` if this is not known          |
| `problems`                  | JSON    | What does not work, with the reason                                       |
| `notCopied`                 | JSON    | Directories the slave does not get, with the reason                       |
| `devices`                   | JSON    | Serial ports and sticks of both hosts                                     |
| `events`                    | JSON    | The last 100 events, the newest one first                                 |
| `restart`                   | JSON    | The last [restart or update of both hosts](#restart-or-update-both-hosts) |
| `move`                      | button  | Write `true` to make the other host the master                            |

## Limits

- Linux only, and no Docker container as a host of the pair yet
- With Redis or for states the last milliseconds before a failure can get lost. Objects in `jsonl` databases are only confirmed when the slave has them
- Values an adapter has only in its memory are lost if the master fails. `history`, `sql` and `influxdb` are prepared for this, see [Recorded values](#recorded-values). If the role is moved, nothing is lost
- Containers an adapter starts (Docker plugin) have their data on one host only, except the databases of `sql` and `influxdb`, see [Recorded values](#recorded-values)
- Python adapters always work as `cold`, and their environment is created on the host that starts them
- Programs a package stores outside of the directory of ioBroker are not copied, e.g. the browser of `puppeteer`
- Files outside of the data directory are not copied, except [backups](#backups) and adapters

## Try it before the release

Every run of the workflow [Redundancy](https://github.com/ioBroker/ioBroker.js-controller/actions/workflows/redundancy.yml) offers js-controller as the artifact `js-controller`. It is a zip with one `tgz` file. To build it yourself:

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

As long as no release of admin shows the pair, it has to be the one of its branch [`feature/redundancy`](https://github.com/ioBroker/ioBroker.admin/tree/feature/redundancy).
