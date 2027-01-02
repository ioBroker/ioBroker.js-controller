# Redundancy internals

How a [redundant pair](redundancy.md) works inside, for developers of js-controller. Everything is in `packages/controller/src/lib/redundancy`.

## Processes

```
 host A                                        host B
+----------------------------+                +----------------------------+
| js-controller              |   TCP 9002     | js-controller              |
|   databases, copy      <---+----- copy -----+->   databases, copy        |
|      |  agent.sock         |   (TLS, PSK)   |      |  agent.sock         |
| redundancy agent           |   UDP 9002     | redundancy agent           |
|   election, address    <---+-- heartbeats --+->   election, address      |
+----------------------------+                +----------------------------+
```

- **js-controller** runs as always on the master. On the slave it only opens its databases, which refuse all changes, copies the master and runs the instances with the modes `warm` and `hot`. The programs of all others it only reads, at the start and every 15 minutes: the system then has them in its memory, and they start much faster after a takeover than from a cold hard disk or SD card. This uses at most half of the available memory, and the system takes it back as soon as something else needs it. js-controller starts completely when the host becomes the master. If it loses the role it ends all instances and starts again.
- **The redundancy agent** (`agent/main.ts`) runs next to it as the same user. It sends the heartbeats, decides about the role and sets the shared address. It is a process of its own because the controller can be busy for seconds, and because neither the controller nor the adapters should be able to change addresses. So only its service has the rights `CAP_NET_ADMIN` and `CAP_NET_RAW`, it does not need root. Both talk over `/run/iobroker-redundancy/agent.sock`. If the controller ends, the agent ends all instances that are left.
- **The agent locks Node.js in the memory** (`agent/programLock.ts`). If a host has no memory left, Linux removes the code of running programs from it and reads it again from the disk, just when the disk has the most to do. Then a heartbeat, or `ip` that renews the shared address, can take a second or more, and js-controller can hang for 20 seconds: in a test with a large installation it read its own code 5,492 times. To reserve memory for the service (`MemoryMin`) does not help, as these pages mostly belong to someone else. So a small Perl process locks the files of Node.js, `ip`, `ping`, `arping` and their libraries with `mlockall`. Linux has them only once in the memory for all processes, so js-controller and the instances do not wait for the disk either. An update replaces the files, so the agent looks every minute whether it has to lock new ones. With `MemorySwapMax=0` nothing of the agent can be swapped, and with the real-time priority the service gives it (`chrt`) it does not wait for the processor. If one of these things is not possible, it works without it. If Linux has no memory left at all, it ends the process that uses the most of it, which is the installation in most cases. If js-controller was hanging anyway, it reads the lease file before it believes that the agent does not answer.

| File                                     | What it does                                                                                                   |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `standby.ts`, `redundancyManager.ts`     | Keep the databases of a host up to date until it is the master, connect everything below                       |
| `agent/`                                 | The agent: heartbeats, network, processes that are left                                                        |
| `election.ts`                            | Decides who is the master. No network and no clock, so every failure can be simulated                          |
| `position.ts`                            | Where a database stands, and whether one has changes the other one does not know                               |
| `databases/`                             | The databases of a host, in this process or in Redis                                                           |
| `replication/`                           | The copy: protocol (`frames.ts`), master (`replicationServer.ts`), slave (`replicationClient.ts`), directories |
| `packages/`                              | The copy of the installed adapters                                                                             |
| `adapterPackages.ts`, `osPackages.ts`    | Installs adapters with npm if they cannot be copied, and packages of the operating system                      |
| `standbyInstances.ts`, `programCache.ts` | Instances and programs on the slave                                                                            |
| `pairStatusReporter.ts`, `progress.ts`   | States, events, notifications and details for the user                                                         |
| `page/`                                  | The page at the port of admin while this host is not the master                                                |

## Who is the master

The code and its reasons are in `election.ts`. In short:

- A running master stays the master. The role only changes after a failure or if someone moves it, there is no automatic way back.
- Heartbeats go over both networks every 200 ms and carry the answer to the last heartbeat of the other side. So both know whether the connection works in both directions.
- A serial line only transports heartbeats (`agent/heartbeatSerial.ts`), packed like in SLIP and at 115200 bits per second. So a slave whose main network is down does not get the last changes anymore. Then it says in its heartbeats for 5 seconds that it had everything until a moment ago (`hasRecentCopy`), and a master that is cut off from the network gives its role away to such a slave. Without this rule it would stay the master, as it still hears the slave.
- The slave takes over if it does not hear the master for 2 s, sees the router, has all data, and nobody has the shared address. A host sees the router if that answers to `ping` or to a question for its address (ARP). Some routers limit the number of answers to `ping`, but every one answers to the other.
- The master stops after 1 s if it neither gets answers nor sees the router. If only the other host sees the router, it gives its role away. If both hosts still hear each other in the main network, this only happens after 30 seconds (`startWaitTime`), as the devices are most likely still there.
- A host that hangs loses the role by itself: the kernel removes the shared address after 2 s if it is not renewed.
- A virtual machine that is paused does not notice it, as its clock stops too. When it goes on, it still is the master with the shared address, until the first heartbeat of the new master arrives a moment later. So a master that finds another host with the shared address asks once more after a second before it stops. And it announces the address again as soon as the other host is back, as that one may have answered the questions of devices.
- Linux tries to deliver the data of a killed process for more than a minute. If the network cable of the master is pulled and comes back later, a device would still get its last commands, although the other host already controls it. So the agent sets `net.ipv4.tcp_orphan_retries` to 1 as long as its host is not the master.
- If a host stops, its agent tells it the other one, so that does not have to wait.
- Without a master the host with the newer data wins, then the higher `priority`, then the higher address.
- A host remembers in `iobroker-data/redundancy.json` whether the other one can have newer data. If so, it does not start alone after 30 seconds, but only after 10 minutes: after a power failure the other host may just need more time. If the other host is broken, `iobroker redundancy takeover` ends the waiting.
- A master that loses the router and the other host at the same moment stops, as it can be cut off. When the router is back within 10 minutes, it waits only 1 minute: most likely the other host has just failed too. If that one has taken over, it has the shared address, and this host stays off.
- Every host asks the main network every five minutes who else has its own address, and the master also asks for the shared one (`agent/addressWatcher.ts`). The question has no sender like in RFC 5227, so no device changes its mind because of it. This only warns the user, it never changes the role: some WLAN repeaters answer for other devices.
- Each heartbeat has the time of day of its sender, and both hosts compare it with their own clock (`agent/clockWatcher.ts`). A heartbeat only gets later on its way, so the fastest one of five seconds counts. A difference of more than 2 seconds is a warning. Nothing else depends on the time of day, as it can jump.
- A slave without all data never takes over by itself.
- A slave that hears neither the master nor the router for 4 seconds is cut off, and the master may go on without it. When the network is back and the master does not answer, it waits like a host with old data. The time without a network does not count.
- If the user ends the pair, the master says so in its heartbeats (`ended: 'active'`). The slave saves `hasEnded` in `redundancy.json`, stops its controller, answers with `ended: 'passive'`, and gives no controller a role anymore. It only believes a heartbeat that answers its own session, as an old one could be sent again. After the restart the agent of the former master runs in another mode (`agent/endedPair.ts`): it keeps the shared address and tells a host that was off the same.
- While a host waits, `iobroker redundancy status` and the log of the agent say for what and how long.

## The copy of the data

The slave connects to the master, encrypted with the key of the pair (TLS with a pre-shared key).

- **jsonl and file:** every change of an object, a state or a file gets a number. The slave says its position and gets what it is missing. After a longer interruption, a crash or if both hosts have different data it gets a whole copy. Only what is different is written, and everything that is replaced goes to `iobroker-data/backup-redundancy`. An object is only confirmed to its writer when the slave has it, or if there is no slave that could take over. States are confirmed at once, so the last milliseconds can get lost if the master fails.
- **Redis:** every host has its own Redis server, js-controller switches its replication (`REPLICAOF`). The data goes through the connection of the pair, so Redis does not have to be reachable from outside. Both servers need the same password. Everything in the server is copied, also what does not belong to ioBroker. Redis confirms objects at once too, so the last ones can get lost if the master fails. js-controller uses `CONFIG`, it must not be renamed.
- **If both hosts have worked without each other**, one of them has changes the other one does not know, and they are replaced. The notification `redundancyConflict` tells it. The replaced data is kept in `iobroker-data/backup-redundancy/conflicts` on the host that had it, with Redis too (objects and states, but not the files).
- **Directories of the instances:** every 10 seconds and before the role is moved, with very many files less often. The directories with the least to copy are the first ones, and after 20 seconds the slave asks what has changed meanwhile. So the devices of Zigbee do not have to wait until years of values are copied. Files larger than 64 MB and directories outside of `iobroker-data` are not copied. The directory of an instance can be a link to another disk, on both hosts independently of each other, but links in it are not copied. If the master cannot read a directory or a file, the slave keeps what it has. `iobroker redundancy status` shows all of this.

- **Backups:** every 30 seconds the master sends a list of `/opt/iobroker/backups` on the connection of the directories (message `backups`, an older slave ignores it). The slave requests what it is missing in parts of 256 KB, one after another, so everything else on the line gets through between them. A backup younger than 30 seconds is not listed yet, as somebody may still write it. The slave writes into `.redundancy-backup.tmp` and renames it at the end, and if it becomes the master meanwhile, it does not wait for it. `iobroker-data/redundancy-backups.json` says which backups both hosts had. Only these are removed on the slave if the master does not have them anymore.

### Recorded values

An instance with a database or files on each host gives js-controller access to it (`adapter.redundancy.syncRecords()`), and `RecordSync` in the package `adapter` does everything else. Both instances do the same, whoever is the master.

- **What is missing:** `iobroker-data/redundancy-records/<instance>.json` holds until when everything is stored, every minute and at the end. At the start the time from 10 seconds before that until 5 seconds after the start is missing. So both hosts have the last seconds, and no value is missing that was on its way. The slave needs everything if there is no such file or if it is from another pair, and so does a host with a new database or directory. The file also has the changes by messages the other host does not know yet.
- **The clock** of a host can be behind after the start, e.g. a Raspberry Pi without a battery goes on with the time of the power failure until it gets the right one from the network. So the end of the missing time comes from the clock that is the furthest: the one of this host, also if it is corrected later, or the one of the other host. How long an instance runs is measured without the clock.
- **Intervals:** an instance that stores mean values does not know the beginning of the interval in which it was started (`getCompleteFrom()`). It gets this interval later, when it is over, but only if the other instance was started before.
- **How it gets it:** the list of the states, then their values in parts of 2000, one part after another. It waits as long as the last part has taken, but not more than 200 ms, so the instance on the other host has half of the time for its work. A state that is done is not asked for again if the connection is interrupted. If it does not work, it tries again every 5 seconds.
- **The way:** the instance sends a request to its js-controller, the channel of the process carries it (`PartnerInstance`). `InstanceLink` sends it on a connection of its own (`helloInstances`) to the other js-controller, which gives it to the same instance there. The slave opens this connection, but both sides can ask. js-controller does not look into the requests.
- `redundancyDetails` contains the progress of all instances on both hosts (`records`).
- `ownFiles` of the adapter are not in the directories that are copied, as long as the instance has the mode `warm` or `hot`. If an instance with the mode `cold` uses the same directory, it is not copied for that one either, and `iobroker redundancy status` says so.
- **`history`:** js-controller knows its storage directory from the settings. If `history` is one of its `ownFiles`, the directory of the settings is an own one as well. The instance reads whole days, as every day has its own file, and gives up to 20 000 values at once.

### Installed adapters

The slave gets the packages of the master, not only the same versions of the adapters: npm resolves the ranges of the dependencies on the day of the installation, so two hosts with the same adapters can have many different packages.

- npm keeps a list of everything it has installed in `node_modules/.package-lock.json`, with a checksum for each package. The master sends it at the start, when the CLI asks for it (message `redundancySyncAdapters` to the host) and 10 seconds after it has changed otherwise. Nothing is sent while npm is running. Before the list is sent, everything npm has written goes to the disk (`sync -f`). Without it a power failure could leave the list, but empty files, and the host would look like it had the same packages as the other one.
- The slave compares it with its own list and with what is really there, and requests the packages that are different. The master sends each one as a tar stream without the packages in it, as they are in the list too. js-controller itself (`iobroker.js-controller`, `@iobroker/js-controller-*`, `@iobroker/db-*`) is left out, but not the packages in its directory.
- Everything goes to `.redundancy-packages` in the root directory of ioBroker. There the slave completes each directory of `node_modules` that has a change: what is the same gets a hard link. Then nothing has to be copied anymore for the replacement, it only renames directories.
- It waits until the instances in the database have the versions of the new packages. If the master fails before, the old packages still fit to the old database. A host that becomes the master looks once more, and replaces them before it starts an instance.
- `swap.json` in the same directory says what is replaced. If the host crashes meanwhile, this is finished at the next start, before anything is loaded. If a directory cannot be replaced, all others go back.
- `package.json` and the two lists of npm are copied too, so the next `npm install` on this host starts from the same state. What they say about js-controller stays.
- If the hosts do not have the same operating system, processor, ABI of Node.js or C library, the slave gets the lists only and runs `npm install` with them. So npm installs the same versions and builds native modules. If this does not work or js-controller has another version, `adapterPackages.ts` installs every adapter in the version of the master, from npm or from where the master has it.

### What the user sees

The slave sends two messages on the connection for the directories: `info` every 5 seconds (versions, devices, problems, load) and `progress` every 0.5 seconds if it has changed. The master writes the most important values to the states of the pair. Everything else changes too often for a state, as that would be written to the disk and copied to the slave again. So admin asks for it with the message `redundancyDetails` to the host, every second as long as its dialog is open. The answer is `PairDetails` in `progress.ts`.

Other messages to the host are `redundancyMove`, which gives the role away, `redundancyRestart` with `{ hosts: 'both' | 'master' | 'slave' }`, `redundancyUpgrade` with `{ version, adminInstance }` for js-controller, and `redundancySyncAdapters`, which answers when the slave has the packages of the master or says why not.

### Restart and update of both hosts

`PairRestart` in `pairRestart.ts` belongs to the master. It sends `restart` with the action to the slave on the connection for the directories, and the slave answers with `restartAnswer` before it runs `reboot` or the upgrade manager, the same one as on a single host. Nobody asks that one for its progress, so it starts js-controller 10 seconds after the end of npm.

Whether a host is back is known from an ID in `info`: the one in `/proc/sys/kernel/random/boot_id` for a restart of the system, and the one of the process of js-controller for an update. So a connection that was only interrupted does not count. After an update the version has to be the new one too.

Every step is stored in the state `redundancy.restart`, which is copied to the slave like every other state. The last step of the master is its own restart or update. js-controller gives the role away when it ends, and the new master reads this state and goes on with it. If the state does not fit, e.g. because the master has failed while the slave was restarting, it ends there.

## Tests

- `packages/controller/src/lib/redundancy/election.test.ts` simulates the pair, its network and its clocks. `REDUNDANCY_SEEDS=1000` repeats everything with other times, `REDUNDANCY_FIRST_SEED` repeats a failed one.
- `packages/controller/src/lib/redundancy/recovery.test.ts` checks every row of the table [Failures, and how the hosts come back](redundancy.md#failures-and-how-the-hosts-come-back) with the same simulation. Change both together.
- `packages/controller/src/lib/redundancy/**/*.test.ts` copy real databases over a connection that breaks.
- `packages/packages.test.ts` copies packages between two directories, with crashes and broken connections in between.
- `npm run test-redundancy` runs two complete hosts and an ordinary one in containers, see `packages/controller/test/redundancy`. `DATABASE=redis` or `DATABASE=mixed` uses Redis, `LINE=serial` a serial line.
