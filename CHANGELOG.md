# Changelog
<!--
	Placeholder for the next version (at the beginning of the line):
	## __WORK IN PROGRESS__
-->
## __WORK IN PROGRESS__
* (@GermanBluefox) Two hosts can work as one system without a third machine and without Redis Sentinel: the master runs all instances, and the slave has the same objects, states, files, adapters and data directories and takes over the role and the shared address if the master fails. Works on Linux with the databases jsonl, file and Redis. `iobroker redundancy setup` sets it up, `status` shows its state and `move` gives the role to the other host; a small agent of its own process decides who is the master, it runs as the same user as the controller and only has the rights to change the network. The states `system.host.<host>.redundancy.*` and the notification `redundancy` tell if the other host could not take over. The notification `redundancyConflict` tells if data was replaced that only the other host had, as both have worked without each other. See `doc/redundancy.md`
* (@GermanBluefox) The slave of a redundant pair gets the installed adapters from the master, with exactly the same packages and without a connection to the internet. `iobroker install`, `upgrade` and `url` wait until it has them, before the new version is used. If the hosts have different systems, npm installs the same versions there. The slave also installs the packages of the operating system the adapters need (`common.osDependencies`). The host command `redundancyDetails` tells what is the same on both hosts and what is being copied, the state `redundancy.events` what has happened to the pair
* (@GermanBluefox) A redundant pair can be ended with admin or `iobroker redundancy disable` on the master: it goes on alone with the shared address, and the other host does not start anymore, also if it was off at this time
* (@GermanBluefox) The slave of a redundant pair answers at the port of admin with a small page: it says what this host does, what it waits for if there is no master, and has a button to admin on the other host
* (@GermanBluefox) A redundant pair finds other devices that use an address of its hosts too, during the setup and later
* (@GermanBluefox) The slave of a redundant pair copies the backups of the master from the directory `backups`, also large ones. Admin shows how far it is
* (@GermanBluefox) Adapters that record values can go on without a gap after a takeover in a redundant pair: `adapter.redundancy.rememberChanges()` and `takeChanges()` give the new master the last changes, and with `receiveCommands()` an instance on the slave gets the ones with `ack: false` too
* (@GermanBluefox) Adapters with a database or files on each host of a redundant pair (`history`, `sql`, `influxdb`, `recorder`) can keep both the same with `adapter.redundancy.syncRecords()`: if a host was off, its instance gets the values of this time from the other one, and a new slave gets everything. The values go through the encrypted connection of the pair. `isHostSpecific()` tells an adapter whether both hosts have another value for a setting, `startContainers()` starts its containers on the slave too, and files in `common.redundancy.ownFiles` are not copied
* (@GermanBluefox) A redundant pair says if the clocks of its hosts differ by more than 2 seconds, e.g. after a virtual machine was paused
* (@GermanBluefox) The service of a redundant pair keeps Node.js in the memory and has a real-time priority, so a host that runs out of memory does not lose its role. The service has to be installed again: `iobroker redundancy service`
* (@GermanBluefox) The hosts of a redundant pair can be connected with a serial line instead of a second network cable, e.g. two Raspberry Pi with three wires: `iobroker redundancy setup --serial /dev/serial0`. It only transports heartbeats. The host commands `redundancySetupInfo`, `redundancyCheckAddresses` and `redundancySetup` let admin set up a pair
* (@GermanBluefox) Both hosts of a redundant pair can be restarted (`iobroker redundancy restart`, e.g. after an update of the kernel) or get a new js-controller one after another, also with admin: first the slave, and the master as soon as the slave has everything again
* (@Schimi1983/@GermanBluefox) A change in a transaction (`MULTI`) of a jsonl or file database gets an answer too if the database refuses it, the client waited forever before
* (@GermanBluefox) Adapters can prepare for a redundant pair with `common.redundancy` in `io-package.json`: with the modes `warm` and `hot` an instance already runs on the slave, and `adapter.redundancy.whenActive()`, `adapter.redundancy.active` and the event `redundancyChange` tell it when it may control its devices. Without it an instance starts after the change of the role (`cold`). The user can bind an instance to one host (`none`) and use other settings on each host, e.g. another serial port
* (@GermanBluefox) Fixed the upgrade of the js-controller from admin failing with `PEM routines::no start line` and leaving ioBroker stopped if the certificates in `system.certificates` are file paths. The certificates are checked before the controller is stopped, and the controller is started again if the upgrade fails after that (#3825)
* (@MAmmaadTehseen) The tab of an adapter in admin disappears after an upgrade to a version without `common.adminTab`: it is removed from the instances too (#3513)
* (@azkhh) Warnings of Node.js in the error output of an adapter or compact group, e.g. for `NODE_TLS_REJECT_UNAUTHORIZED`, are logged as `warn` instead of `error` (#3806)
* (@GermanBluefox) The file database does not save twice at the same time anymore if js-controller ends while it is saving (`Cannot move objects.json.new`)
* (@GermanBluefox) Fixed `iobroker upgrade <adapter>` for repository entries that only have a `meta` URL and no `version`: a successful download of the `io-package.json` was treated as an error, and the error page of the server as its content

## 8.0.5 (2026-12-31)
* (@azkhh) An adapter with `stopBeforeUpdate` has really ended before its files are replaced: the update waits for the end of its processes (at most `stopTimeout` and 5 seconds) instead of only disabling the instances. This also applies to the installation from a URL or GitHub, to the same version again, and to the upgrade with web server. If the installation fails, the instances are started again (#3511)
* (@Voodoo2man) Added optional expected object types to the StateUsage interface for Health checks (#3816)
* (@azkhh) Fixed `ENOENT: no such file or directory, uv_cwd` of processes started by an adapter, e.g. the backup of `backitup`, after `npm install` of another adapter had replaced the directory of the running instance: the instances and the controller enter their working directory again with every status report (#3716)
* (@GermanBluefox) An adapter repository that was not downloaded completely is no longer stored, and one that was stored damaged is downloaded again
* (@GermanBluefox) The schema of `io-package.json` knows `common.redundancy`, so adapters can already say how they work in a redundant pair of hosts. js-controller does not use it yet
* (@GermanBluefox) If the server of an adapter repository cannot be asked whether the repository changed, the stored one is kept. Before, the whole file was downloaded then, and once more at the next check
* (@1Diti1) The schema of `io-package.json` no longer requires `common.tier` for adapters with `common.onlyWWW`, as they have no process to start (#3215)
* (@GermanBluefox) If the CLI could not connect to the databases in time, because the controller was busy, it ended with `States DB is not allowed to start in the current Multihost environment`. The connection that the CLI closes itself is no longer reported as a problem of the multihost environment
* (@GermanBluefox) The end of the temporarily activated multihost discovery no longer writes a wrong backup period (7200000 instead of 120) to `iobroker.json`, which led to the warning `Configured backup period 7200000 is larger than the supported maximum`
* (@Aarpit688) A backup skips sockets and other special files in the data directories of adapters instead of reporting that they could not be copied (#3808)

## 8.0.4 (2026-12-28)
* (@GermanBluefox) Fixed `powershell.exe` processes piling up on Windows without WMIC: the controller and every instance started a PowerShell every 15 seconds only to read their own CPU usage. Node.js provides these values itself, so no process is started for them anymore, and the dependency `pidusage` is gone (#3790)
* (@GermanBluefox) Fixed the loss of all files with the objects database in Redis: deleting or renaming a file, or changing its rights, with an invalid ID (empty, `*` or a reserved name) affected the files of all adapters. Such IDs are refused now
* (@GermanBluefox) `setPassword` of the adapter reports an error, if the new password could not be saved, e.g. because the user has no right to change it. Until now it reported success and the old password stayed valid. The returned promise now waits for the result
* (@GermanBluefox) `system.config` and the user objects are given to users without administrator rights without the internal settings
* (@GermanBluefox) `iobroker del <adapter> --custom` and `iobroker del <adapter>.<instance> --custom` remove the custom settings of the deleted instances from all objects again: the objects database restored every removed entry

## 8.0.3 (2026-12-27)
* (@GermanBluefox) Docker: the container can be updated to the newest image of its tag from admin, through the new [iob-docker-agent](https://github.com/ioBroker/iob-docker-agent) on the Docker host. The controller creates the mailbox `iobroker-data/docker-agent` for it and reports the agent in `system.host.<host>.dockerAgent`; host command `updateDockerImage` (with `backup: true` after `iobroker backup`) asks for the update, `checkDockerImage` for a check, the progress is in `dockerUpdateStatus`, the result in the notifications `dockerImageUpdated` and `dockerImageUpdateFailed`. Feature `CONTROLLER_DOCKER_UPDATE`
* (@GermanBluefox) Host command `upgradeOs` upgrades all OS packages with updates, or with `full: true` the whole system (`apt-get full-upgrade`), with its progress in `system.host.<host>.osUpgradeStatus`; host command `rebootSystem` restarts the system (Linux, not Docker); the states `rebootRequired` and `rebootRequiredPackages` of the host say whether the system has to be restarted, now also on Debian and Raspberry Pi OS (newer or rewritten kernel), and are checked on start and after every OS upgrade; the notification `systemRebootRequired` goes away after the restart. Features `CONTROLLER_OS_UPGRADE` and `CONTROLLER_OS_REBOOT`
* (@GermanBluefox) Adapters can report what is wrong that only they know (a license that ends, a login that is rejected, a script that stopped, ...): `common.supportedMessages.health` and the message `getHealth` (`HealthRequest`, `HealthAnswer` and `HealthFinding` of `@iobroker/types`). admin shows and counts the findings in its system health
* (@GermanBluefox) Renaming a directory in the file or JSONL objects DB no longer moves the files of sibling directories whose name starts the same (renaming `demo` broke `demo-next`) (#3781)
* (@1Diti1) `iobroker object set` and `object extend` accept JSON that contains an equals sign (#3315)
* (@GermanBluefox) Avoid DB closed errors of the controller and compact groups during shutdown (#3783)
* (@GermanBluefox) `setObject` with a user respects the rights of the stored object, as `extendObject` does, and users and groups need the rights for users (`acl.users`) for reading, writing, creating and deleting
* (@GermanBluefox) Object views and `getForeignStates` with a pattern respect the rights of the user
* (@GermanBluefox) Improved the check of the parameters of host commands
* (@GermanBluefox) The objects and states server of the jsonl and file databases looks up subscriptions without wildcard directly instead of testing a regex for each of them on every change. With many aliases, whose source states are all subscribed individually, this took most of the CPU time of the controller (#3785)
* (@GermanBluefox) Fixed states with an expiration in the file and JSONL states DB that never expired if the controller had crashed or the power had failed, e.g. `system.adapter.<instance>.alive`: the instances ended with `already running` at the next start and only came up 30 seconds later
* (@GermanBluefox) An instance with the fence on no longer ends after a lost connection if the objects database is back a moment later than the states database: it tries to confirm its host again until the time is over
* (@GermanBluefox) Fixed the controller waiting for minutes at its end if another host that used its file or JSONL databases was switched off or not reachable anymore
* (@GermanBluefox) Fixed renaming in the file and JSONL objects DB failing with `Cannot convert undefined or null to object` if no file of the same ID was read or written since the start of the controller: the files were renamed on the disk, but their rights and mime types were lost
* (@GermanBluefox) Fixed the file and JSONL objects DB losing the rights and mime types of files written within the last second when an empty directory of the same ID was deleted

## 8.0.2 (2026-12-16)
* (@AlanSRU) **Behaviour change for multihost with Redis Sentinel:** where the fence is on (`system.fence`, else with more than one host) and both databases are Redis Sentinel, a host stops all its instances if a database does not answer for 60 s, also in a network partition that never closes the connection. Before, this needed `system.dbLossTimeout` in `iobroker.json`. The controller logs an info line at start when this default applies; set `system.dbLossTimeout` to `0` for the old behaviour. A value in `iobroker.json` still wins; `fence: false`, a single Redis server and file or JSONL databases are unchanged (#3520)
* (@GermanBluefox) **Breaking** for Python adapters: the start file of a Python adapter is `main` of its `package.json` now, as for every other adapter, and no longer `common.main` of `io-package.json`, which is deprecated. There is no fallback to `common.main`, and the `io-package.json` schema rejects it for `common.platform: "Python"`; no Python adapter was in the repository yet. A missing or malformed `main` is logged when the instance is started. `doc/PYTHON.md` describes what blocking the event loop of a Python adapter does to its heartbeat and stop
* (@AlanSRU) Redis Sentinel: the objects and states clients follow a master switch announced by the Sentinels (ioredis `failoverDetector`). Before, a client stayed on a master that hangs without closing its connections, although the Sentinels had promoted another one; it can be turned off with `failoverDetector: false` in the connection options in `iobroker.json`
* (@arsalankhan786777) Fixed the upgrade of an adapter with web server (admin) failing with `PEM routines::no start line` and leaving the adapter disabled if the certificates in `system.certificates` are file paths (#3760)
* (@GermanBluefox) Host command `upgradeAdapterWithWebserver` installs from a `.tgz` file on the host (`url`), e.g. admin from an uploaded file; feature `CONTROLLER_UPGRADE_FROM_FILE`
* (@GermanBluefox) Fixed the progress page of an adapter upgrade (admin) losing its final answer and starting the adapter twice
* (@AlanSRU) io-package schema: `common.adminTab.name` may be a plain string as well as a multilingual object, as the typings and admin already allow (fixes #3477)
* (@GermanBluefox) Fixed the warning `ERESOLVE overriding peer dependency` for `@opentelemetry/api` at every npm install in the ioBroker folder since 8.0.0, e.g. of an adapter: `@iobroker/plugin-sentry` 3.2.1 installed `@opentelemetry/api` 1.10.0 below itself, and `@opentelemetry/sdk-trace-base` 2.x accepts only versions below 1.10.0. Updated `@iobroker/plugin-sentry` to 3.2.2, which keeps the versions of `@sentry/node` 10.78 (ioBroker/plugin-sentry#398)

## 8.0.1 (2026-12-13)
* (@GermanBluefox) Fixed plugins (e.g. sentry) ignoring `system.adapter.<instance>.plugins.<name>.enabled = false` since 8.0.0: the objects client had lost `extendObjectAsync`, which @iobroker/plugin-base calls; the plugin then fell back to the host setting and logged "Failed to initialize plugin" as error. It is available again as deprecated alias of `extendObject` (#3729)
* (@GermanBluefox) Host command `getStateUsages` runs `common.stateUsagesCollector` of an instance that does not run
* (@GermanBluefox) Restore on the first start: a host with `backup.restoreOnStart: true` in `iobroker.json` - the ready-made images set it, a normal installation does not - restores the newest backup of a folder `iobroker-restore` on a USB stick or a drive below `/media` or `/mnt` (on Windows of a drive letter) before it starts, so a new device takes over the system of the old one. USB sticks that are not mounted are mounted read-only with `sudo -n mount` for the search. It restores only while the system is fresh (local objects database, one host, no instance but `admin.0`, `discovery.0` and `backitup.0`) and switches the flag off after the restore and at the first start at which the system is no longer fresh. A backup of an older js-controller is taken over by the installed one, the adapters of the image stay installed and `setup first` runs afterwards. `iobroker restore` itself is unchanged. See "Restore on the first start" in the README
* (@GermanBluefox) Fixed the progress bar of `iobroker upload` (and of the upload after `iobroker upgrade`) leaving every redraw behind as a long trail instead of drawing over itself, e.g. on Windows Terminal: the bar filled the width the terminal reported, and Node.js reported 120 columns for a window of 110, so each line wrapped and `\r` only went back to the start of its last row. The bar is at most 40 characters wide now
* (@GermanBluefox) Fixed adapters with a TypeScript main file (`"main": "src/main.ts"`): they are transpiled with tsx now instead of `@alcalzone/esbuild-register`, which brought esbuild 0.11 from 2021. That version failed on current syntax such as `import { Foo, type Bar }` or `satisfies` (`Transform failed`), and its binary is only downloaded by an install script, which npm 12 does not run for dependencies, so such an adapter did not start at all. The native type stripping of Node.js is no option, as Node.js refuses it for files in `node_modules`, where every adapter is installed (reported by @ticaki)
* (@GermanBluefox) Adapters can tell where they use states and objects (in scripts, views, scenes, ...): `common.supportedMessages.stateUsages` and the message `getStateUsages` (`StateUsagesRequest`, `StateUsagesAnswer` and `StateUsage` of `@iobroker/types`). admin uses it to show where an ID is used and to warn before it is deleted
* (@GermanBluefox) A release whose publishing failed after its pull request was merged, e.g. on an error of npm, can be published by starting the workflow CI by hand with the commit of the release: it publishes only the packages that are not on npm yet and creates the release on GitHub. If GitHub refuses the tag on the older commit to the token of the workflow, because the workflow files changed since, the run warns and shows the `gh release create` command for it instead of failing. Re-running the failed job did not publish anything, because automerge skips a merged pull request
* (@AlanSRU) `@iobroker/types`: script objects of engines other than javascript are typed: `ScriptCommon.engineType` takes `FBD`, `Python/py` and any `<Language>/<extension>`, and IDs `script.<extension>.*` (e.g. `script.py.*` of the python adapter) resolve to a script or channel object like `script.js.*`. Before, the types only knew the four values of the javascript adapter, so the python adapter and `FBD` scripts of the javascript adapter were typed wrong

## 8.0.0 (2026-12-10) - Nicole
* (@AlanSRU) Fixed a controller that took the whole stop timeout of the service to stop (90 s with systemd, then it was killed) when a database did not answer, e.g. when Redis was stopped before ioBroker at shutdown, the network to it was down or after a lost connection: once the instances were stopped, it waited for the databases without any limit, first to write the audit log and close its connections, then to reset its `alive` and `pid`. It now waits up to 5 s for them, logs `The databases did not answer within 5 s, stopping without them` and exits without resetting `alive`, which expires by itself. A jsonl or file database runs in the controller and writes its data when it is closed, so the controller waits for it as long as that takes, as before. After a lost database (`system.dbLossTimeout`) the controller therefore exits right after stopping the instances, instead of when the database answers again (#3066)
* (@GermanBluefox) Fixed the change of a state reaching an adapter before its own `setState` of that state was resolved, with the jsonl database: since the states server computes `lc` itself (8.0.0-beta), it published the change before it sent the answer, so in 40 to 80 % of the writes the `stateChange` event came first, under 7.2.x never. The mqtt adapter as a client with "Send states (ack=true) too" then sent the values it had just received back to the broker, and these echoes could keep each other alive as a storm of thousands of messages per second with the js-controller at 100 % CPU, e.g. with NSPanels. The server answers first again, as in 7.2.x (ioBroker/ioBroker.mqtt#732)
* (@AlanSRU) Fixed a controller that stopped itself after a lost database connection (also with `system.dbLossTimeout`) or after an uncaught exception and then exited without restarting: it sent the restart as a `cmdExec` host message to itself, which it ignores once it is stopping. It now starts `iobroker _restart` directly. Fixed `iobroker _restart` as well, which did nothing since js-controller 5: it started `restart.js` from the folder of the CLI package, where it does not exist, so the restart after a lost database, after an uncaught exception, after the connection timeout at the start and after `iobroker clean` never happened. On a systemd install the service restarted the controller after it exited, without such a supervisor the host stayed down (#3709)
* (@GermanBluefox) The host command `readDiskDir` (the `diskSelector` of jsonConfig) takes what the selected path is for, `access`: `read` (default, everything listed may be selected as before), `write` or `execute`, and says for every entry and for the listed directory whether it may be selected (`selectable`) and why not (`reason`). To write, a folder or file must be writable and outside the installation of ioBroker (except the data directories of the own instance), the folders of the operating system (`/etc`, `/usr`, `/proc`, ..., on Windows `%SystemRoot%` and the program folders) and `~/.ssh`, and it must not contain one of them, e.g. `/`, `/opt` or the home directory, which an adapter that cleans up its folder would delete; `/tmp`, `/mnt`, `/media` or a folder in the home directory are fine. To execute, only the files the user of ioBroker may execute are listed, and none of the file storage `iobroker-data/files`, to which users upload files. So a user cannot select the installation of ioBroker as the folder for recordings or a temporary folder by mistake
* (@GermanBluefox) A host that installs the adapter of a web extension whose instance runs on another host no longer tries to install it from a local archive or path of that host (`common.installedFrom`, e.g. `/home/pi/iobroker.frigate-2.1.0.tgz` or a `file:` URL): it ran `iobroker url` with that path, which on this host does not exist or is another file, so two attempts failed before the version was installed from npm, or a file of the same name was installed. It installs the version right away now. A URL and the short GitHub form are still fetched from there
* (@GermanBluefox) The used resources of an instance whose adapter does not declare them itself (`common.declareUsedResources` not set) are derived from `native.port` only if the instance also has `native.bind`. Many adapters keep the port of the device or server they connect to in `native.port`, e.g. 23 of a TV or 502 of a Modbus device, and the host listed it as a port the instance occupies: the warnings about a port used twice and the conflicts of `iobroker move` named such instances, although they do not listen at all. An adapter that listens on `native.port` without having `native.bind` is no longer listed and can declare its resources itself with `common.declareUsedResources: true`
* (@GermanBluefox) **Breaking:** the content of the adapter repositories is no longer kept in the object `system.repositories`, but as a gzipped file per repository (`<name>.json.gz`, 17 MB of JSON with the beta repository become 6 MB) of the new meta object `system.repositories.files`. The objects database held the whole content parsed in memory, every client subscribed to all objects (admin) held another copy, and every update sent it to each of them and wrote it into the database again, for a cache that can be downloaded again at any time. `json` of an entry stays `null`; the entry gets `file`, `repoInfo` (`_repoInfo` of the content, with `repoReadTime`), `adapterCount` and `blockedVersions`, so the blocklist check on every start of an instance and the host info no longer read the content. A forced update of the repository downloads the content only if its hash changed. The content of js-controller 7 is moved into the files by `setup first` on the first start, also after restoring an old backup. The files are not part of a backup. Adapters that read `json` of `system.repositories` get the content from the host with `sendTo(host, 'getRepository')`, or read the file named in `file`; the feature flag is `CONTROLLER_REPOSITORY_FILES`, see "Content of the adapter repositories" in the README
* (@AlanSRU) Fixed an instance start that fails taking down the whole host: when the controller started an instance from a timer (at its own start, after the instance ended, after a change of the instance or of its compact group) and the start threw, e.g. `Could not determine controller directory` while npm was replacing the js-controller, the controller stopped all instances of the host and exited. Such a start is now logged and tried again in 30 s; it counts as a crash, so after three failures in a row the instance is not started again (`restartLoop` notification). A pending start is skipped if the instance was disabled or deleted meanwhile. When a compact group controller ended, the new group controller started all of its instances again, but the host registered only the last one of them as running; it now registers all of them (#3705)
* (@GermanBluefox) `iobroker start` no longer starts a second controller next to one that runs without its pids file: `npm install` of a new version replaces the directory of the controller, and with it `pids.txt`, while the controller keeps running. Both controllers then wrote the alive of the same host, each logged "Own alive expired, rechecking instances" every 15 s, and they started the same instances. `start`, `stop` and `restart` also look for a controller of the installation among the running processes now, and `stop` waits until the controller has exited, so that `restart` does not find it still running
* (@GermanBluefox) Fixed a host running out of memory (`JavaScript heap out of memory`) every few minutes and restarting all its instances, when a host of the system ran twice, e.g. a second controller started next to the one of the service. Every message to that host was answered twice, and the host that asked processed the second answer, whose request it no longer knew, as a new request and answered it. The other host did the same, so the messages went back and forth and doubled every time. A host now ignores an answer to a request it does not know
* (@AlanSRU) `iobroker move <adapter>.<instance> <host> [--force]` moves an instance to another host, from any host. The target host checks and does the move (host command `moveInstance`, which admin can use as well): it refuses an adapter that cannot run there (`common.os`, Node.js, dependencies), another installed version of the adapter (with the `iobroker upgrade <adapter>@<version>` that fixes it) and a used resource held by an instance there. `--force` overrides the version and the resources, and the target host writes the move with what it overrode to its audit log (`instanceMoved` with `fromHost` and `overridden`). It warns when the host the instance leaves keeps local files of it in `iobroker-data`, or cannot be asked. The host the instance leaves does not have to run, so an instance of a failed host can be moved this way (#1772)
* (@AlanSRU) Fixed `iobroker upload <adapter>` and `iobroker upload all` on a host without an instance of the adapter: they are meant to let the host of the instance upload its own files, but never found that host and never reached it, so they uploaded the files of this host, which may have another version of the adapter or none. The host of the instance now uploads them and its progress is shown
* (@GermanBluefox) Backup no longer fails on values containing U+2028/U+2029, the error message names the ID and the file path and temp files are kept on validation errors (#3484)
* (@GermanBluefox) The objects and states server of the jsonl and file databases serialize a changed object or state once for all clients subscribed to it, instead of once per client, and not at all if no client subscribed to it. For `system.repositories` with the beta repository each further subscriber, e.g. admin, cost about 28 MB more memory on every update (#3694)
* (@GermanBluefox) The objects and states server of the jsonl and file databases no longer makes an extra copy of every value it sends: a value read from the database was first put into a new string together with the length in front of it, as large as the value, or twice as large with characters beyond Latin-1 (e.g. Cyrillic or Chinese texts). For `system.repositories` with the beta repository (17 MB) this was about 28 MB more memory for every read, e.g. by admin (#3694)
* (@GermanBluefox) Fixed an instance terminating with an unhandled rejection (`Timeout exceeded`) when it sent a message with a `timeout`, e.g. `sendTo` or `sendToHost` with `{ timeout }`, and the timeout elapsed before the message was even stored, e.g. on a busy host. The caller got the timeout as an error as well, but too late to keep the instance alive. `@iobroker/webserver` sends such a message to register its port when a web server starts (#3694)
* (@GermanBluefox) Updated the dependencies before the release to latest. `tar` 8 for `iobroker backup` and `iobroker restore` fixes 18 known vulnerabilities of `tar` 7 (high, e.g. symlinks of a manipulated backup that pointed out of the directory it was extracted to; there is no fix for 7.x). The archives stay the same: backups of js-controller 7 can be restored, and backups of this version can be restored with js-controller 7. `node-forge` 1.4.4 fixes a vulnerability (low), and `axios`, `ci-info`, `cron-parser` and `node.extend` got their bugfix releases. Not updated, as they change too much for this release: `ioredis` 6 (RESP3 and other reconnect defaults), `deep-clone` 4 and `@datalust/winston-seq` 4 (ESM only)
* (@GermanBluefox) Fixed `iobroker upgrade self` and the installation of adapters with npm 12: they failed with `npm error code EUNKNOWNCONFIG`, `Unknown cli flag: --unsafe-perm`. The controller no longer passes `--unsafe-perm` to npm, neither for root nor for a package with `unsafePerm` in its `io-package.json` (the js-controller itself had it): npm 7 and later do not know the flag any more and only warned about it, npm 12 refuses it. `unsafePerm` in `io-package.json` and the `unsafePerm` option of `installNodeModule` have no effect any more. An upgrade from an older version still runs the CLI of that version, which passes the flag as before
* (@GermanBluefox) Audit log: the new event `instanceRestarted` logs a restart of an instance by admin, the CLI, MCP or a script, i.e. its object written again without a change of its settings, with who did it. The restart signals of the controller itself (after a rebuild, for a web extension) now carry `system.host.<host>` and a new `ts` instead of keeping the last writer, and an entry of the controller has no user any more
* (@GermanBluefox) The CLI started for `cmdExec` writes who sent the command as `from` and `user` of the objects it changes instead of `system.host.<host>.cli`: the sending instance, or a part of it named in the message as `from` (e.g. `system.adapter.web.0.mcp`), and the user named as `user`. So the audit log shows that an adapter was installed in admin or over MCP
* (@GermanBluefox) Every host keeps an audit log of the adapters installed on it and of the instances it runs: installations, upgrades, downgrades and deletions of adapters and of the js-controller itself, and instances created, deleted, enabled, disabled, moved to another host or reconfigured, with the changed settings (`native` and the settings of `common` a user configures) as a diff of old and new values and the settings of a deleted instance. The host watches the objects, so a change from admin, the CLI, another host or a script is logged alike, with `from` and `user` of the object; changes made while the controller was stopped are found on the next start by comparing with a snapshot and marked `offline`. Secrets (`encryptedNative`, `protectedNative`) are never written, a changed one is only marked as changed. The entries are files of the meta object `system.auditLog` (`<host>/<YYYY-MM-DD>.jsonl`), readable for administrators only, and are kept for 365 days; `auditLog` in `iobroker.json` switches the log or the settings off and sets the retention. Admin can show them in a later version, see `doc/audit-log.md`
* (@GermanBluefox) `iobroker del <adapter>` deletes the adapter object of the host (`system.host.<host>.adapter.<name>`), which a deleted adapter kept with its last version so far (the cleanup of 6.0 meant to delete it, but had a typo: `adapters`). The audit log needs it to see the deletion
* (@GermanBluefox) Fixed `writeFile` creating every new file with the default rights and owner: the rights given with `mode` and the user and group writing the file were ignored, and the file did not store when it was created (`createdAt`). Checking the rights filled the default rights into the meta data of the missing file, which the write then took for the rights of the file (since js-controller 5.0, as in 4.x again)
* (@AlanSRU) Redis Sentinel: each connection to a master is logged with its address (`Objects DB connected via Redis Sentinel to master 10.0.0.2:6379`), so a failover shows up in the log. A host whose Sentinels refuse the connection, e.g. because a Sentinel password is required, no longer fails silently: it logs a warning, with a hint to `sentinelPassword` / `sentinelUsername` in `options` for NOAUTH/WRONGPASS. The README documents these options and no longer claims that updates are always cached during a failover (with the fence on they fail at once) (#1598)
* (@GermanBluefox) **Breaking:** the js-controller has no install scripts any more, it runs `iobroker setup first` on its first start after an installation or an upgrade instead, before it starts its databases. npm 12 and later skips the install scripts of dependencies by default, so a new version started with the objects, views and settings of the old one, and a fresh installation got no `iobroker.json`. The controller runs the setup if there is no `iobroker.json` yet or if `iobroker-data/controller-setup.json`, which `setup first` writes, names another version; a failed setup does not keep it from starting and runs again on the next start. A tool that installs the js-controller and uses its databases without starting it (e.g. `@iobroker/testing`) has to call `iobroker setup first` itself. The `preinstall` check of npm 5.x is gone, see "Setup on the first start" in the README
* (@GermanBluefox) Fixed adapters not being able to install or uninstall npm packages under 8.0.0, e.g. the custom npm packages of the javascript adapter: `adapter.installNodeModule()` failed with `(0 , import_nano_spawn.default) is not a function`. Adapters load the CommonJS build of the js-controller, which got the CommonJS build of `@alcalzone/pak` 0.12, and that one cannot run a command: it takes the whole ESM-only `nano-spawn` module for its default export. pak is now always loaded as ESM, also from the CommonJS build (7.2.x is not affected, it uses pak 0.11)
* (@GermanBluefox) The host notifies when its operating system no longer gets security updates (`osUnsupported`, alert) or should be upgraded soon (`osOutdated`, notify). On every start it reads `/etc/os-release` and the support dates of the package `distro-info-data` (`/usr/share/distro-info`), which the installer installs with `distro-info`. For Debian and its derivatives (Raspberry Pi OS, DietPi, LMDE, ...) Debian LTS counts as support, for Ubuntu and its derivatives the standard support (ESM needs Ubuntu Pro). A deleted notification comes back on the next start as long as the system is not upgraded. Skipped in Docker, on other distributions and without `distro-info-data` (ioBroker/ioBroker.admin#3535)
* (@AlanSRU) A failover no longer waits for the `alive` of the old copy to expire: if the copy of an instance was started by another host whose `alive` has expired, the controller deletes the stale `alive` of the instance before starting it and logs `alive of ... from dead host ... cleared before start`. Before, the start was refused with ADAPTER_ALREADY_RUNNING and the restart delay came on top (in a test, the moved instance started 34.9 s after the move, now 4.8 s). A frozen copy which resumes later still fences itself. Only affects instances started by another host; `system.fence: false` turns it off (#3520)
* (@GermanBluefox) The host object names the installed js-controller with its pre-release (`common.installedVersion`, e.g. `8.0.0-beta.1-20261129-410230535`), so admin shows a beta or nightly as such instead of `8.0.0`, and can tell one beta from the next. It came from the io-package.json, which only has the release a pre-release leads to; the dependency checks of adapters (`js-controller: ">=8.0.0"`) still use that one, so a beta keeps satisfying them. `iobroker restore` accepts a backup made with either form of the version

## 8.0.0-beta.0 (2026-11-28) - Nicole
* (@GermanBluefox) The adapter objects now keep what was installed before: on an upgrade, a downgrade or an installation of the same version from another source (e.g. a GitHub branch instead of npm), `common.previousVersion` and `common.previousInstalledFrom` get the version and source installed until then, taken from the adapter object of this host. An upload, `iobroker setup` or the same version installed again keep them - #3645
* (@GermanBluefox) The schema of `iobroker.json` allows only 0 or at least 5000 ms for `system.dbLossTimeout` again: the schema is generated on every build, which dropped the rule written into it by hand (missing in 8.0.0-alpha.30). The generator now adds it, and a test compares it with the minimum of the controller
* (@AlanSRU) Fixed a host restarting an instance that was moved to another host while the host was cut off from the database: the recheck after a reconnect skipped an instance whose restart was pending, e.g. after it exited because it could not confirm its host. Also, a failed read of its own `alive` no longer counts as an expired `alive`, which made an adapter terminate with NO_CONNECTION_TO_OBJ_DB right when the connection came back
* (@GermanBluefox) Fixed the detection of the OS packet manager in 8.0.0-alpha, which failed on every Linux system with `No supported packet manager found` and `No dpkg detected`, so the `osDependencies` of an adapter were not installed: a failed command run via `execAsync` or `execFileAsync` keeps its `stdout` and `stderr` on the error again, as in 7.x, and the detection of apt and dpkg reads them (#3577)
* (@AlanSRU) Optional `system.dbLossTimeout` (ms) in `iobroker.json`: the controller reads from both databases every second and stops all instances of the host if one of them did not answer for this time, e.g. in a network partition whose connections never close. The instances stay stopped until the database answers again and the restarted controller starts them. Off by default; see "Stop the instances when the database is lost" in the README, which also describes fencing from outside (VM HA, STONITH, watchdog) as the only way to close the remaining window (#3614)
* (@AlanSRU) An adapter no longer logs one error per status state (`Cannot set cpu state: Reached the max retries per request limit (which is 0)` …) when its connection to the states DB comes back after an outage with the fence on: the status writes in flight fail at once and are written again by the next report, so a lost connection is only logged at debug now
* (@AlanSRU) An instance that the fence terminated because it was moved to another host (or its host could not be confirmed) no longer runs its unload when the controller stops it afterwards: the unload of the stale copy drove the devices and wrote `alive = false` over the copy on the new host
* (@AlanSRU) A host that was frozen (VM paused, stuck in swap) and comes back on its old connections now checks its instances as well: before each renewal of its `alive`, the controller reads it, and if it expired meanwhile - so other hosts may have taken over - it logs a warning and rechecks its instances as after a reconnect. With the fence on (more than one host, or `system.fence`), an adapter does the same with its own `alive` and runs the fence before renewing it, so a stale copy stops within one status interval (#3614)
* (@GermanBluefox) Added `none` to the typings of `common.connectionType` (and `common.dataSource`) for adapters that do not connect to any device or cloud; the schema already accepted it (#3650)
* (@hdering) Fixed the controller blocking for minutes after a web adapter restart with the jsonl objects DB: while the cache of users and groups is empty, every request checked for rights read all users and groups on its own, so hundreds of clients reconnecting at once caused hundreds of scans that each walk all objects. Parallel lookups now share one read, and the cache is replaced only once it is complete (#3648)
* (@GermanBluefox) Fixed the upgrade of OS packages (host command `upgradeOsPackages`, as admin uses it) with apt: the package lists are updated first, otherwise apt asked the mirror for versions it had deleted meanwhile and failed with `404 Not Found`. Only the chosen packages are upgraded now, in one call of `apt-get install --only-upgrade`, while `apt upgrade <name>` upgraded every package of the system. dpkg keeps a locally changed configuration file instead of waiting for an answer, and a running apt (e.g. the automatic updates) is waited for. A package name or version that apt would not accept is refused. With yum, a given version is installed with `-y` now
* (@GermanBluefox) Fixed every installation and upgrade of the js-controller replacing the default certificate with a new one: `setup first`, which npm runs each time, always created a fresh certificate, so a browser or client that trusted the self-signed certificate rejected it after the next update, and a certificate configured as file was replaced as well. Now `setup first` only creates one if there is none or it cannot be read, as on a fresh installation. `iobroker cert create` no longer prints the certificate and its private key, which so far ended up in the output of every upgrade, also in the update dialog of Admin
* (@Gaspode69) The js-controller can be upgraded from Admin on Windows too, if ioBroker runs as a WinSW service under LocalSystem, as the Windows installer sets it up: a temporary helper service runs the upgrade, stops and starts the main service and is removed afterwards, also one left behind by an interrupted upgrade. The temporary status server answers on `/` and on `/controller-upgrade-status` only, so that reconnects of Admin can no longer take the final output away from the update dialog, and on every platform the stderr lines of a successful npm run are shown as warnings instead of as a failed upgrade (#3636)
* (@Gaspode69) The output of a js-controller upgrade, in the log and in the update dialog of Admin, no longer shows certificates and private keys: they are replaced by a placeholder, also when the installed version still prints them during `setup first`
* (@GermanBluefox) Fixed `writeFile` and `readDir` refusing the files of a meta object with `... is not an object of type "meta"` until the process was restarted, when the process had asked for them once before the meta object existed: e.g. web for an instance that `iobroker add` created afterwards. A missing meta object was remembered for good, even when the same process created it later; now it is looked up again
* (@GermanBluefox) Fixed: adapters tested with `@iobroker/testing` could no longer be stopped by the test harness (every `after()` hook timed out), because an instance only obeyed a `sigKill` from the controller of its own host. Now only a `sigKill` from another existing host is ignored, so that a stale copy of an instance moved to another host still cannot stop the new one, but a sender that is no host of the installation, like the harness with "system.host.testing", is obeyed again
* (@GermanBluefox) Backups can be encrypted: a backup contains `system.config` with the secret together with all encrypted passwords of the adapters, so anybody with the file could decrypt them. `iobroker backup --encrypt` encrypts the whole `.tar.gz` into `<name>_backupiobroker.tar.gz.enc` (AES-256-GCM in chunks, a changed or cut off file is detected) with a password from the prompt, `--password`/`-p` (for automated calls, visible in the process list), `--password-file` or `IOB_BACKUP_PASSWORD`; a password given with `-p` encrypts the backup without `--encrypt`. For unattended backups, `iobroker backup keygen --save` creates a key pair and stores the public key in `iobroker.json` (`backup.encryption`): every backup is then encrypted without a password, and only the private key, shown once and not to be kept on the host, can restore it. `restore` and `validate` recognize an encrypted backup and decrypt it completely before extracting, with `--key-file`, `--password-file`, `IOB_BACKUP_PASSWORD` or the prompt; the list of backups shows encrypted ones too. A lost password or private key means a lost backup
* (@foxriver76/@GermanBluefox) Invalid patterns in KEYS/PSUBSCRIBE requests no longer crash the in-memory states/objects server, the request gets an error reply instead. `iobroker list states|objects` checks the pattern before sending it (#3630)
* (@GermanBluefox) A web extension of an instance on another host now works: the web adapter loads every extension that names it in `native.webInstance` from its own host, so an adapter like puppeteer or frigate running as a daemon on host B failed in web on host A with "Cannot find module". The host of the web server now installs such an adapter without an instance, in the version the other host runs, follows its upgrades and restarts the web server once the code is there. An adapter with an instance on the host of the web server is left alone. If the instances run different versions, so that the web server loads the extension in another version than an instance runs, the host warns once. The new host command `getAdapterUsage` tells what an adapter is needed for on a host (its instances there and the web extensions of other hosts it loads), so that admin can delete an adapter on the other hosts where it is no longer needed after deleting it on one; `iobroker del` keeps deleting on its own host only
* (@GermanBluefox) Instances are no longer assigned to a host by an IP address in `common.host`, only by the hostname: the same address can exist on several hosts (e.g. Docker bridges or the same subnet behind NAT), which could start one instance on several hosts. On start, the controller converts an instance assigned to one of its own IP addresses to its hostname and logs this. Whether an instance belongs to a host is decided in one place now (`tools.isInstanceAssignedToHost`) (#3610)
* (@AlanSRU) Fixed `NOSCRIPT` errors of the objects DB, e.g. `Could not execute primary host determination`, after a Redis Sentinel failover, a Redis restart or `SCRIPT FLUSH`: the Lua scripts are loaded again once and the call is retried
* (@GermanBluefox) Instances can get the log level "off" (`common.loglevel` or the state `system.adapter.<name>.<instance>.logLevel`): they log nothing at all, not even errors. The logger of the instance is silenced, `adapter.log.level` stays `error` meanwhile, and the state `logLevel` shows `off`. A Python adapter gets `error` instead, as the SDK does not know `off` yet
* (@GermanBluefox) `setState` needs only one round trip to the states DB: the server computes `lc` itself, which halves its latency
* (@GermanBluefox) `extendObject` of an adapter does not write an object again if nothing changes (apart from `ts`, `from` and `user`): adapters that extend their objects on every poll rewrote all of them each time, which grew `objects.jsonl` and sent an objectChange to every subscriber such as admin. An unchanged object now keeps its `ts` and sends no objectChange; the default value (`common.def`) is still set if the state is missing. `extendForeignObject` writes as before, because extending `system.adapter.<name>.<instance>` with `common.enabled: true` is used to restart a running instance
* (@GermanBluefox) The Redis socket and Sentinel tests run in CI again and fail the build when a test fails (#3613)
* (@GermanBluefox) Fixed the generated default certificate for host names with "_" (Chrome rejected it with ERR_SSL_SERVER_CERT_BAD_FORMAT): names are written as UTF8String, alternative names as punycode and with the IP addresses of the host, and such existing default certificates are regenerated on update (#3615)
* (@GermanBluefox) Added `common.supportedMessages.help` to the `io-package.json` schema and the typings: the adapter answers the message `help` with `{ help, commands? }`, an English description of its messages and states, so that an AI agent such as pi-agent can find the adapters it may ask and learn how; `commands` marks the messages that change something with `write: true`
* (@GermanBluefox) An entry of `common.webComponents` in the `io-package.json` schema and the typings may also be an object: the manifest file with a short form of the manifest (`tag`, `name`, `icon`, `size`), generated from the manifest. It reaches the repository, so that vis-2, devices and Aura can list a component whose adapter is not installed. Settings and description are left out, as `common` is copied into every instance object; a plain path stays valid
* (@GermanBluefox) Fixed a crashed instance not being restarted when it brings a web extension too, like puppeteer or frigate: an instance that names a web instance (`native.webInstance`) was taken as running inside the web adapter, also when it is a daemon of its own, and stayed stopped after a crash with the misleading message "Do not restart adapter ... because disabled or deleted". Only an instance of mode `extension` runs inside the web adapter, as the start of the instances already assumes
* (@FernetMenta) Fixed a host that no longer received host messages, state changes and object changes after the host serving the databases restarted, until it was restarted itself: the pub/sub connections only receive, so they could stay on a connection that is gone without noticing. They now reconnect whenever the main connection reconnects (#3524)
* (@GermanBluefox) A prerelease or nightly build of Node.js (e.g. `27.0.0-alpha.0`, as `node-update.sh --force` installs it) counts by its version now: the controller started not at all with it, and adapters could not be installed and got disabled, even if the required range like `>=22.22.2` allows this version. The controller warns that this is unsupported, and an upper limit of an adapter (`>=22 <27`) still counts
* (@GermanBluefox) `iobroker upgrade <adapter>@<version>`, which admin also uses, checks the dependencies now and refuses an upgrade which cannot run, before any instance is stopped: only `--force` or going back to an older version skips the check. A refused upgrade ends with the exit code `INVALID_DEPENDENCY_VERSION`, and the notification about a failed automatic upgrade names the reason
* (@softwarecrash) Fixed automatic adapter upgrades installing versions with unmet dependencies and reporting success even though the adapter could no longer start
* (@GermanBluefox) Fixed states without object left by a deleted instance: the host stopping it wrote `sigKill`, `alive` and `connected` after the objects were gone, and the instance itself e.g. `info.connection` on unload - the host now deletes these states once the instance ended
* (@GermanBluefox) Fixed instances in mode `once` (e.g. vis) writing `alive`, `connected`, `sigKill`, `logLevel` and `compactMode` without objects - they get the same `system.adapter.<instance>.*` objects as all others now, existing instances at their next start
* (@GermanBluefox) Fixed `iobroker update` writing the number and the list of updates to `system.adapter.admin.0.info.updatesNumber`/`updatesList`, which have no objects, instead of `admin.0.info.updatesNumber`/`updatesList`
* (@GermanBluefox) `zipFiles.readDirAsZip` and `zipFiles.writeObjectsAsZip` of `@iobroker/js-controller-common` return a promise now; a callback still works, but is deprecated. The host commands `readDirAsZip` and `writeObjectsAsZip` now always answer, with the error as text: `readDirAsZip` sent an error as an empty object before, and did not answer at all on an unexpected error. A file that cannot be stringified is left out of the zip instead of being packed unconverted, and if not a single file of the directory can be read, the answer is that error instead of an empty zip; files that were left out are named in `skipped` of the answer
* (@GermanBluefox) Fixed `iobroker upgrade <adapter>@<tag>` and `iobroker upgrade self@<tag>` with an npm dist tag such as `latest` or `next`: the tag was passed to semver as a version, which skipped the upgrade dialog and reported "Invalid Version: latest". The tag is now resolved with npm to the version it stands for, and an unknown tag is reported
* (@GermanBluefox) The states that count the data points of vis projects (`vis-2.0.datapoints.<project>`) of deleted or renamed projects are deleted, and so are those named by the former rule, which replaced the letter "s" instead of the spaces (e.g. `vis-2.0.datapoints.te_t`)
* (@GermanBluefox) Fixed the backup validation reporting only the first invalid optional JSON file under `files/`: now all invalid files are listed in one warning and empty files are skipped (#3561)
* (@GermanBluefox) Updated `@iobroker/plugin-base` to 4.0.0, which `@iobroker/plugin-docker` 1.3 already requires; `@iobroker/plugin-sentry` keeps its own copy of 3.x, which works next to it because the plugin handler does not check the class of a plugin
* (@GermanBluefox) A user who is not an administrator may list a directory now if the file rights (`acl.file`) of the meta object that owns it allow it, e.g. `vis-2.0` for the vis-2 runtime without login. Before, a directory has no rights of its own and was checked against `defaultNewAcl` of `system.config`, which mostly denied it. Writing and creating files are checked as before
* (@GermanBluefox) `readDir` lists for a user who is not an administrator only the files that the user may read, and `acl.read`/`acl.write` of each file consider the owner and the group too. Before, every file was listed, because the check did not apply to files
* (@GermanBluefox) Fixed `iobroker object set` not encrypting an attribute of `encryptedNative` that reaches into `native`, like `cloud.token` or `devices.password`, or, when set alone, one with a single character, like `native.a`. It now encrypts exactly what `adapter.updateConfig()` encrypts and what the adapter decrypts on start: also when the set value is a part of `native` or the whole `native`, and every string of an array. Only the set value is encrypted, the rest of `native` is stored encrypted already
* (@GermanBluefox) Fixed the error `Cannot delete file ... ENOENT` when outdated log files are deleted: writing the "Delete log file" line could start the log rotation, which had already removed the file
* (@GermanBluefox) Added `adapter.fetchAdapterDir({ adapter, path, target, host? })`: it copies a directory of an installed adapter into a local directory, also when the adapter is installed on another host - then the js-controller of that host hands the files out with the new host commands `listAdapterDir`, `readAdapterFiles` (several small files in one answer) and `readAdapterFile` (big files piece by piece), compressed with gzip where it helps (feature flag `CONTROLLER_ADAPTER_FILES`). vis-2 needs it for the widgets of an adapter that runs on another host than vis-2. `node_modules`, hidden files and symbolic links are left out
* (@GermanBluefox) Added the host command `readDiskDir` (feature `CONTROLLER_READ_DISK_DIR`): it lists a directory on the disk of the host, with only the entries the user of ioBroker may read, and optionally never above a root directory (also not through `..` or a symbolic link). The `diskSelector` control of jsonConfig uses it to select a file or a folder on the host where the instance runs. It uses the same checks as the host commands of `fetchAdapterDir`, which keep a path below a directory - see "Files on the disk of another host" in the README
* (@GermanBluefox) Added `iobdisk://` URLs for files in the data directory of an instance, which can be passed to an instance on another host: `adapter.getDiskFileUrl(path)` builds one (e.g. `iobdisk://pi4/telegram.0/video/1.mp4`), `adapter.readDiskFile(url)` and `adapter.createDiskFileReadStream(url)` read it - from the disk on the same host, otherwise in pieces of 1 MB through the new host command `readDiskFile` (feature flag `CONTROLLER_DISK_FILES`), so that e.g. the assistant can read a video that telegram stored on another host. `adapter.deleteDiskFile(url)` (host command `deleteDiskFile`) deletes such a file when it is processed - only a regular file in the data directory of the instance, never a directory or a symbolic link. The pieces, their compression and the path checks are the same as of `fetchAdapterDir` and `readDiskDir`, see "Files on the disk of another host" in the README
* (@GermanBluefox) Fixed `Cannot read disk size` on current Windows versions: the disk size is now read via `statfs` instead of the removed `wmic` command
* (@GermanBluefox) Removed the optional native dependency `diskusage` - it is no longer needed, as `statfs` provides the same information
* (@shrutikbalwan) A repository update drops the downloaded catalogue of every repository that is not active (`json` and `hash`, the entry itself stays). Nothing read it, but it was written with `system.repositories` on every update - with the stable and the beta catalogue several MB more each time. A repository that becomes active again is downloaded anew
* (@GermanBluefox) Added the user context to messages: `sendTo`/`sendToHost`
* (@GermanBluefox) Updated the dependencies to their latest versions that support Node.js 22.22.2 and CommonJS: `chokidar` 6.0.0, `cron-parser` 5.10.3, `fs-extra` 11.4.1, `jszip` 3.10.2, `node-schedule` 2.1.2, `pidusage` 4.1.0, `semver` 7.8.6, `yargs` 18.2.0, `@iobroker/plugin-sentry` 3.2.1 and `promisify-child-process` 5.0.1 (now in all packages)
* (@GermanBluefox) Fixed `iobroker logs --watch` showing no new lines: chokidar matches no glob patterns since version 4, so the pattern `iobroker*` watched nothing. It watches the log directory now
* (@GermanBluefox) An instance or the controller that fails with `EADDRINUSE` now logs which running instance of the host holds the port, according to the used resources of the host, or that another program holds it. Also fixed three checks that never matched, found by @krobipd: the `EADDRINUSE` check of the controller and the fallback of `getPort()` on Windows compared the wrong property, and the notification category `accessErrors` looked for `EACCESS` instead of `EACCES` - it leaves out `EACCES` of a port (`listen`/`bind`) now, as that is no file access problem
* (@GermanBluefox) Updated dependencies with security fixes: `axios` to 1.21.0, `node-forge` to 1.4.3 and `tar` to 7.5.22. Also updated `cron-parser` to 5.10.1
* (@GermanBluefox) `getLogs` accepts an optional `logLevel` now, so a requester can ask for a minimum severity instead of filtering on its own
* (@GermanBluefox) Added the host command `searchLogs` (feature `CONTROLLER_SEARCH_LOGS`): it searches the log files of the host - the rotated and gzipped ones too - by time range, level, source and text and returns only the matching entries, so that admin does not have to transfer every log file of another host
* (@GermanBluefox) Added an optional `--level` filter to `iobroker logs`, e.g. `iobroker logs --watch --level warn`
* (@copilot) `iobroker url <github>` now checks the adapter before it is installed, with its `io-package.json` and `package.json` from GitHub: an adapter with `common.nogit` is refused, as are a not supported operating system (`common.os`) and Node.js version (`engines.node`). So far it was installed and failed later, e.g. because files that only its npm package contains were missing
* (@copilot) Fixed the misleading "Adapter dependency not fulfilled on any host" message of a global dependency: it now names the host whose instance has the wrong version, or says that the required adapter is not installed on any host
* (@GermanBluefox) Added the host discovery and pairing: a host with `multihostService.pairing: true` in `iobroker.json` - the ready-made images set it, a normal installation does not - announces itself via mDNS (optional dependency `bonjour-service`) and can be attached from the Admin of an existing system, without a shell on the new host. The new host messages `multihostBrowse`, `multihostPair` (`join`, `decline`, `identify`) and `multihostConnect` find the hosts, attach or decline them; a master only listens for the announcements once its Admin asks. A join stores the databases of the master, keeps the first `iobroker.json` as `iobroker.json.bak`, switches pairing off and restarts the controller. See "Host discovery" in the README
* (@GermanBluefox) Fixed the answer to `updateMultihost`, which was always empty instead of saying whether the multihost service runs
* (@GermanBluefox) Split the controller (`main.ts`, more than 7000 lines) into a `Controller` class and managers for the host, the instances and the host messages, each with only what it needs handed in, and added unit tests for them. The behaviour stays the same, except that waking up an instance of mode `extension` now does nothing instead of failing, the alive interval is no longer started a second time on every reconnect to the databases, a failed kill of a scheduled instance no longer leaves it marked as scheduled forever, and a missing system config no longer blocks every later `getRepository` of the host
* (@GermanBluefox) Fixed the upgrade of an adapter that has to be stopped before the update (always on Windows, or with `stopBeforeUpdate`) failing with `this.objects.extendObjectAsync is not a function`
* (@GermanBluefox) Added `common.webComponents` to the `io-package.json` schema and the typings: the web components an adapter brings (`@iobroker/web-components`), as manifest files relative to its admin folder, which vis-2, devices and admin show as widgets or tiles
* (@GermanBluefox) Added `sendToHost('checkDocker', { instance })`, which answers whether the instance can use Docker on that host (feature flag `CONTROLLER_CHECK_DOCKER`). If the adapter names a Docker connection of `system.docker` in its plugin config (`iobDockerApi`), that connection is checked, as the instance uses it - with `@iobroker/plugin-docker` 1.3.0 and later also when it is named through a template like `${config.dockerApi}` in the instance settings, as the plugin resolves it itself. The check is done by the `@iobroker/plugin-docker` of the adapter, in a child process; a question that comes in while the same plugin is checking already gets the answer of that check instead of starting another process, and a check that hangs is ended after 20 s together with the processes it started (e.g. a hanging `docker ps`). Admin needs it for the `checkDocker` control when the instance runs on another host than admin - so far it showed the Docker of the admin host
* (@typhosj) Fixed the state that counts the data points of a vis project: a space in the project name is now replaced by `_`, instead of every letter `s`. The state of an affected project gets a new ID (e.g. `vis-2.0.datapoints.New_project` instead of `New project`), the old state stays behind
* (@GermanBluefox) Added `sendToHost('getRepositoryCompact')`, which answers with only the version and the icon per adapter (feature flag `CONTROLLER_REPOSITORY_COMPACT`), and the diagnostics are now collected after the repository requesters got their answer instead of before
* (@GermanBluefox) Added `services` to `common.visWidgets.<set>` and `common.deviceWidgets` in the `io-package.json` schema and the typings: background components that vis-2 and the devices app render once next to the views, whichever view is shown - e.g. for a phone that has to stay registered to ring
* (@GermanBluefox) Fixed the `io-package.json` schema rejecting `common.deviceWidgets.iconsManifest`, which the typings and the devices app already know
* (@GermanBluefox) Added `common.adminTab.proxy` to the `io-package.json` schema and the typings: admin shows such a tab through its own proxy, on its own address and behind its login
* (@GermanBluefox) Fixed the host deleting the objects of its own used-resources registry while starting, which hid the registered resources from every read by pattern
* (@GermanBluefox) Fixed the `io-package.json` schema demanding `common.main` from every adapter in JetBrains IDEs - only Python adapters need it
* (@GermanBluefox) Added `adapter.mayRead({ user, type, id, fileName })`: whether a user may read a state, an object or a file of an adapter, answered with the rules of the database itself - the ACL of the thing, its owner, the groups of the user and the default ACL, with the administrator group not restricted by any of it. A socket server has to ask this before it hands an event to a connection, because a subscription says what a client is interested in and never what it may see, and so far everyone who needed the answer had to rebuild these rules on the side. Two answers follow the database rather than intuition and are documented as such: a state whose object does not exist may be read by anybody, and so may an object that is not there any more
* (@GermanBluefox) Fixed `getSession` method
* (@GermanBluefox) A states database error while reading a session is no longer swallowed, but reported and logged instead of looking like a logged out user
* (@AlanSRU) A host now rechecks its instances after a database reconnect and stops those that were moved, disabled or deleted meanwhile. After a reconnect, an adapter holds its database commands and subscriptions until it has confirmed that it is still assigned to its host, and terminates without unload if it was moved; commands in flight at the loss fail instead of being sent again. Adapters do this only with more than one host, or as set by `system.fence` in iobroker.json. A second stop of an instance that is already stopping now waits for the first one
* (@AlanSRU) Fixed an instance being terminated or shown as offline when the controller of another host stops its own copy of that instance, e.g. after the instance was moved away from a host that was unresponsive for a while
* (@AlanSRU) Fixed a host failing to install an adapter that was installed from a local tarball or path via `iobroker url`, e.g. when an instance of it is moved to that host
* (@GermanBluefox) Added support for adapters written in Python via `common.platform: "Python"` (feature flag `CONTROLLER_PYTHON_ADAPTERS`)
* (@GermanBluefox) Fixed the controller refusing to start after a crash on a busy Windows machine: the check whether the recorded pid still belongs to the controller gave up after 10 seconds, and a check that cannot be answered counts as "the controller is running"
* (@GermanBluefox) Node.js 22.22.2 is now the minimum version - 22.0 to 22.22.1 are no longer supported
* (@GermanBluefox) Fixed `start` refusing to run after an unclean shutdown because of a left over `pids.txt`
* (@GermanBluefox) Fixed the ACL of states restricting members of the administrator group - objects and files already let them through, states only the `admin` user
* (@GermanBluefox) Added `tipsDisabled` to `system.config`, with which the admin remembers that the "Did you know ...?" tips must not be shown at the start
* (@GermanBluefox) Added a progress bar for "iobroker upload" when it runs in a terminal
* (@GermanBluefox) Fixed all Redis object views returning nothing when the Redis server was started with a UTF-8 collation
* (@GermanBluefox) Added a per-host registry of the exclusive resources (serial, TCP and UDP ports, ...) used by the instances; adapters can declare them themselves with `common.declareUsedResources: true` or opt out with `false`
* (@krobipd) Fixed a failed adapter install/update being reported as success on npm >= 10.6.0
* (@krobipd) Fixed the automatic ENOTEMPTY recovery not removing the blocking npm temp directory on npm >= 10.6.0
* (@krobipd) Fixed an occasional "Connection is closed" warning logged when a fast schedule/once adapter shuts down
* (@krobipd) Fixed `info.connection` not being reset when an instance goes offline, which also left a stray state named after the instance namespace
* (@GermanBluefox) Fixed a command handler throwing in the built-in database servers escaping as an uncaught exception instead of failing that one command
* (@GermanBluefox) Fixed a PUBLISH with a payload that is not valid JSON costing the client its connection to the built-in databases
* (@GermanBluefox) Fixed `findObject` crashing when called without options and the search reached an object whose name is translated
* (@GermanBluefox) Fixed a Python instance being started while its environment was being rebuilt, which failed on an import of a package that was there a moment earlier
* (@GermanBluefox) A Python instance no longer gets the `memHeapTotal` and `memHeapUsed` states, which only exist on V8 and stayed empty, and its `eventLoopLag` is no longer described as a Node.js one
* (@GermanBluefox) A memory limit or `nodeProcessParams` set on a Python instance is now reported as ignored instead of silently having no effect
* (@GermanBluefox) Fixed every log line of a Python adapter reaching the log transporters twice: the adapter pushes its own records since SDK 0.8.0, and the copy captured from its stdout is now written to the host log only
* (@GermanBluefox) A Python adapter can now be started on a Redis Sentinel installation: the sentinels are passed to it instead of a fixed address, and the SDK follows the master across a failover (needs the Python SDK 0.9.0)
* (@GermanBluefox) Fixed complex attribute names (e.g. `devices.password`) and arrays in `encryptedNative` not being decrypted when the adapter starts and documented complex attribute names for `encryptedNative` and `protectedNative`
* (@GermanBluefox) Fixed `getEncryptedConfig` dropping entries that are not a string when the attribute resolves to an array
* (@GermanBluefox) Fixed `getEncryptedConfig` decrypting an attribute of `encryptedNative` a second time, which returned garbage because the adapter start already decrypted it
* (@krobipd) Fixed an alias read/write function returning a boolean (e.g. "val < 20") being stored unconverted in a state declared as number
* (@GermanBluefox) Added `common.adminTab.order` and `common.adminTab.icon` to the `io-package.json` schema: admin uses both, but an adapter setting them failed the schema validation
* (@AlanSRU) Added `system.host.<hostname>.isPrimary`, which shows whether a host currently holds the primary host lock
* (@krobipd) Fixed the built-in database servers copying everything received so far for every incoming network chunk: a single large message such as the ~13 MB repository that the host sends to admin cost about 1.3 GB of allocations, and the memory freed afterwards stayed with the controller process (1.4 GB measured on a 6 GB system); the RESP parser of the unmaintained `respjs` package now lives in `@iobroker/db-base` and copies a large value only once

## 7.2.5 (2026-10-05) - Milla
* (@GermanBluefox) Added the user context to messages: `sendTo`/`sendToHost` write the `user`

## 7.2.4 (2026-10-03) - Milla
* (@GermanBluefox) Added support of Node.js 26
* (@GermanBluefox) Fixed storage of the sessions
* (@GermanBluefox) Fixed encryption and decryption of arrays
* (@krobipd) Fixed `info.connection` not being reset when an instance goes offline
* (@krobipd) Fixed an alias read/write function returning a boolean
* (@GermanBluefox) Improved typings

## 7.2.2 (2026-06-16) - Milla
* (@Apollon77) Fixed Sentry session reporting disabling

## 7.2.1 (2026-06-15) - Milla
* (@Apollon77) Updated sentry plugin to 3.1.0

## 7.2.0 (2026-06-14) - Milla
* (@GermanBluefox) Added possibility to send files with cmdExec message (feature flag `CONTROLLER_CMD_EXEC_FILES`)
* (arteck) Added icons to the log for Redis Sentinel reconnects
* (arteck) Optimized Redis `setState` by using MULTI
* (@GermanBluefox) Removed the overriding of the adapter-core dependency
* (@GermanBluefox) Added possibility to check feature by controller directly (feature flag `CONTROLLER_FEATURE_REQUEST`)

## 7.1.2 (2026-05-07) - Milla
* (@GermanBluefox) Corrected typings
* (@GermanBluefox) Provided a default object warning limit for adapters so they can apply an appropriate limit during installation: `defaultObjectsWarnLimit`

## 7.1.1 (2026-04-06) - Milla
* (@GermanBluefox) Corrected typing (@alcalzone/pak)
* (@GermanBluefox) Remove chai tests and replace them with node assert tests (not relevant for end users)
* (@adbecaf) Extended isDocker to support `.conatinerenv` file in Podman or CRI-O
* minor changes in the documentation concerning deprecations

## 7.1.0 (2025-12-06) - Milla
* (@copilot) Fixed adminUI, adminTab, and adminColumns configurations being incorrectly preserved during adapter uploads
* (@foxriver76) Added objects warn limit per instance
* (@Apollon77) Allows only numbers for `ts` and `lc` fields in state when provided for setState
* (@Apollon77) Respect the adapter-specific stopTimeout in all cases instead of a fallback os 4s
* (@Apollon77) Updates the adapter-core override dependency to 3.3.2
* (@GermanBluefox) Added typing for `visIconSets` in `io-package.json`(for vis-2 SVG icon sets)
* (@GermanBluefox) Added typing for `smartName` in the enum objects
* (@GermanBluefox) Added typing for `supportsLoadingMessage` in the instance objects
* (@GermanBluefox) Added creation of JavaScript password to encrypt vendor scripts
* (@GermanBluefox) Added typing for `findForeignObject`
* (@GermanBluefox) Enhanced typing for vis and vis 2 widgets
* (@GermanBluefox) Added typing for `json` in adminUI.tab in `io-package.json`
* (@GermanBluefox) Added typing for `docker-api`
* (@foxriver76) Added external authentication to types for UserCommon
* (@Apollon77) Updated Plugin and Sentry packages

## 7.0.7 (2025-04-17) - Lucy
* (@foxriver76) fixed the edge-case problem on Windows (if adapter calls `readDir` on single file)
* (@foxriver76) fixed setting negative numbers via `state set` cli command
* (@GermanBluefox) corrected typing for `checkPasswordAsync` command and added caching of multi-languages names
* (@GermanBluefox) Added support for the complex attribute names for the encrypted and protected native configuration properties: `encryptedNative` and `protectedNative`
* (@GermanBluefox) Improvement of `adapter.findForeignObject` (typing and optional parameters fixed)
* (@GermanBluefox) Improvement of JSON schema for `io-package.json` and type definitions

## 7.0.6 (2024-12-08) - Lucy
* (@foxriver76) fixed UI upgrade if admin is running on privileged port (<1024)

## 7.0.5 (2024-12-07) - Lucy
* (@foxriver76) fixed UI upgrade for non-systemd systems

## 7.0.4 (2024-12-04) - Lucy
* (@Apollon77) Fixes async usage of extendObject
* (@Apollon77) Makes setObject async save
* (@foxriver76) deprecated `set(Foreign)ObjectAsync` as the non-async methods are now working correctly with promises
* (@foxriver76) allow specifying a version on `iob upgrade self` command

## 7.0.3 (2024-11-13) - Lucy
* (@foxriver76) Introduce "Vendor Packages Workflow" (only relevant for vendors - see README.md)

## 7.0.2 (2024-10-28) - Lucy
* (@foxriver76) the UI upgrade now runs as the same user as the js-controller
* (@foxriver76) fixed `iob validate` command and `setup custom` migration

## 7.0.1 (2024-10-21) - Lucy
* (@foxriver76) fixed crash case on database migration
* (@foxriver76) fixed edge case crash cases if notifications are processed nearly simultaneously

## 7.0.0 (2024-10-06) - Lucy
**Breaking changes**
* Backups created with 7.0.x cannot be restored with a previous version

**Features**
* (@GermanBluefox) Added support for dynamic notification data (with this feature, developers can create interactive notifications in the Admin adapter)
* (@GermanBluefox/@foxriver76) implemented automatic upload on adapter start if version mismatch is detected
* (@foxriver76) improved backup/restore process to work for arbitrary large installations
* (@foxriver76) added notification if new image is available on Docker Hub (for official docker systems)

**Optimizations and fixes**
* (@foxriver76) extend the time to wait until the controller is stopped on controller UI upgrade
* (@foxriver76) enhanced translations for the `diskSpaceIssues` notification category
* (@foxriver76) enriched logging on upload with version information

**Developer relevant new features**
* (@GermanBluefox) On `registerNotification` developers can now pass additional context data 
e.g. for dynamic notifications with Admin adapter

**Developer relevant Optimizations and Fixes**
* (@foxriver76) updated plugin base and sentry plugin to version 2
* (@GermanBluefox/@foxriver76) multiple improvements on type level

## 6.0.11 (2024-08-21) - Kiera
* (foxriver76) only generate `packageUpdates` notification, if new updates detected

## 6.0.10 (2024-08-05) - Kiera
* (foxriver76) fixed "alias subscription error" log 
* (foxriver76) do not check for OS updates on Docker installations
* (foxriver76) clear package update notification if no updates are present anymore
* (Gaspode69) fixed restarting controller on Windows systems

## 6.0.9 (2024-07-20) - Kiera
* (foxriver76) provide method `getAdapterScopedPackageIdentifier` for adapters

## 6.0.8 (2024-07-13) - Kiera
* (foxriver76) fixed problem with Sentry plugin

## 6.0.7 (2024-07-12) - Kiera
* (foxriver76) added auto upgrade information to cli `list adapters` and `repo show`
* (foxriver76) do not show the stack trace if user does not exist on `iob user check`
* (foxriver76) prevent `iob logs --watch` logging the entries two times

## 6.0.6 (2024-06-30) - Kiera
* (foxriver76) fixed Windows installation
* (foxriver76) fixed issue on package updates (e.g., Admin Node.js update)

## 6.0.5 (2024-06-16) - Kiera

**Breaking changes**
* Support for Node.js 16 is dropped!
* Binary states have been removed
* Let's encrypt has been removed

**Features**
* (foxriver76) Added possibility to automatically upgrade adapters (see https://github.com/ioBroker/ioBroker.js-controller?tab=readme-ov-file#automatic-adapter-upgrade)
* (foxriver76) if updates for OS packages are available, a notification is generated (Linux only)
* (foxriver76) the controller creates a notification if free disk space is critical (see https://github.com/ioBroker/ioBroker.js-controller?tab=readme-ov-file#disk-space-warnings)
* (foxriver76) allow ignoring specific adapter versions (see https://github.com/ioBroker/ioBroker.js-controller?tab=readme-ov-file#ignoring-specific-adapter-version)
* (foxriver76) if an adapter is blocklisted and thus stopped, the controller now generates a notification
* (foxriver76) allow configuring redis tls during `setup custom`

**Optimizations and fixes**
* (foxriver76) we now send `SIGKILL` instead of `SIGTERM` if adapter does not stop in normal time to prevent ghost processes
* (foxriver76) prevent a crash case if an invalid pattern is scanned in the database
* (foxriver76) we now log the pid if an adapter process is stopped
* (foxriver76/Apollon77) fixed crash case on file rotation
* (foxriver76) optimized error messages and help text for cli commands `url` and `install`
* (foxriver76) if users want to install non-existing adapters, we now hint to the `url` command instead of recommending the use of npm
* (foxriver76) when interacting with aliases, we no longer check permissions of the alias and the original object, we now only check the alias
* (foxriver76) host object is now already created during `setup first` run, allowing e.g., to disable sentry globally before first start of ioBroker
* (foxriver76) if the user sets a custom title for instances, this is now preserved during upload
* (foxriver76) on re-installation of adapters we uninstall the package manually first to ensure a correct reinstalling
* (foxriver76) fixed problem on multihost discover
* (foxriver76) if `getState` is called on a non-existing or non-linked alias we return `null` like for all other non-existing states
* (foxriver76) optimize alias subscribe performance for non-redis dbs
* (foxriver76/bluefox/Apollon77) updated dependencies
* (foxriver76/bluefox/Apollon77) minor fixes and stability improvements

**Developer relevant DEPRECATIONS/WARNINGS**
* (foxriver76) adapters need to specify `adapter-core` version 3.1.4 or higher or allow an upgrade to this version by specifying e.g. `^3.x.x`
* (foxriver76) it is now validated that `obj.native` is of type `Record<string, unknown>`
* (foxriver76) Let's encrypt has been removed (`@iobroker/webeserver` should be used instead)
* (foxriver76) deprecated `delete`/`createState/channel/device` methods
* (foxriver76) deprecated ioPack `common.license` which is replaced by the new object `common.licenseInfo`
* (foxriver76) ioPack mode `subscribe` has been removed as you can achieve the same with mode `once` and setting `system.adapter.xy.alive` state (also removed `common.wakeup` and `common.subscribe` because of this)

**Developer relevant new features**
* (foxriver76) js-controller (and thus the whole ioBroker) is now running as an ESM module internally while staying a 100% backward compatible with adapters written in cjs
* (foxriver76) adapters can now be written as ESM modules having full support (including compact mode)
* (foxriver76) we provide all exports as ESM and as CJS to allow adapter developers to choose what to use
* (foxriver76) added convenient methods to manage node modules (see https://github.com/ioBroker/ioBroker.js-controller?tab=readme-ov-file#managing-node-modules)
* (foxriver76) allow specifying reason and exit code on `adapter.stop`
* (foxriver76) if you blocklist a version in your `io-package.json` the controller won't start it anymore and will generate a notification 
* (foxriver76) for adapters of type `schedule` and `connectionType` set to `cloud` the schedule will be automatically delayed by up to 60 seconds randomly per user if the CRON does not contain a seconds argument, this is to prevent DDoS attacks

**Developer relevant optimizations and fixes**
* (foxriver76) fixed crash case if a malformed object was defined in ioPack instanceObjects
* (foxriver76) when interacting with aliases, we no longer check permissions of the alias and the original object, we now only check the alias
* (foxriver76) if `getState` is called on a non-existing or non-linked alias we return `null` like for all other non-existing states
* (foxriver76/bluefox) multiple improvements on type level

## 5.0.19 (2024-01-30) - Jana
* (foxriver76) fixed issue on `getStates` with aliases

## 5.0.18 (2024-01-30) - Jana
**BREAKING CHANGES**
* Support for Node.js 12 and 14 is dropped! Supported are Node.js 16.4.0+ and 18.x
* Backups created with the new js-controller version cannot be restored on hosts with a lower js-controller version!
* Update recommended npm version to 8
* Deprecate binary states, Adapters will change to use Files instead!

**Features**
* (foxriver76) added method `sendToUserInterfaceClient` to push messages to the UI client
* (foxriver76) Show npm error message on failing adapter installations and update also without a debug parameter
* (bluefox/Apollon77/foxriver76) Try to solve `ENOTEMPTY` errors automatically on adapter upgrades/installations
* (foxriver76) Introduce iobroker setting (dnsResolution) to choose between verbatim and ipv4 first dns resolution order
* (foxriver76) Add support for windows for `iob fix`
* (bluefox) Added CLI option to restart/start/stop all instances of an adapter (e.g. `iob stop admin` now also works)
* (foxriver76) Allow to use `iob host oldname` command when new host already exists but has no instances
* (foxriver76) Added an admin notification if redis is misconfigured and info how to fix it
* (foxriver76/buanet) Enable upgrade of js-controller via Admin UI (Linux/Docker only)
* (foxriver76) automatically reset `info.connection` if adapter instance is stopped
* (foxriver76) automatically reset instance statistics like `cputime` when instance is stopped

**Optimizations and Fixes**
* (foxriver76) Speedup "getStates" calls with many IDs often used by visualizations: JSONL 17 times faster, Redis 23 times faster
* (foxriver76) significantly reduce backup size
* (foxriver76) Enhance CLI help for list command to show all possible types to list
* (foxriver76) Also stop instances before updating from GitHub
* (foxriver76) Conversion of big parts of the js-controller codebase to typeScript and address all found issues
* (Apollon77) Only log error on "enable/disable via .alive" if there is an error
* (foxriver76) Optimize adapter unload and stop handling for edge cases
* (AlCalzone) Carefully normalize jsonlOptions
* (bluefox) Do not show warning on a requested adapter stop/termination
* (bluefox) Make sure that the first log line is not missing in Admin
* (foxriver76) Fix wrong formatting of cli get binary state if no encoding is passed
* (foxriver76) Fix restoring backups from pre js-controller 4.x which were created without `config.system`
* (foxriver76) Preserve tier setting on adapter upload
* (foxriver76) update apt sources before installing os dependencies
* (foxriver76) Only skip the erasing on upload if opted out explicitly to always clean up unneeded files
* (foxriver76) Try to fix strange alias errors, inform us if it happens again!
* (foxriver76) Remove windows bat files completely, installer will create them when needed
* (AlCalzone/Apollon77) Update JSONL db to prevent locking issues
* (foxriver76) Fixes `iob file sync` not working for JSONL
* (foxriver76) Do not crash if we cannot initialize db backup directory on start
* (foxriver76) Fixed issue with certificate validity on leap years
* (Apollon77/foxriver76) Make sure that all relevant files are removed when eraseOnUpload is used
* (foxriver76) fix wrong hostname after backup restore
* (bluefox) allow CLI vendor update without explicitly specifying a vendor file (a default file is used)
* (foxriver76) fix backup restore restoring to an old database and using new one afterwards
* (foxriver76) fix that memory limit of instance was not applied
* (foxriver76) validate cron jobs before executing them for `schedule` adapters
* (bluefox) new notification category `securityIssues`
* (foxriver76) no longer assume all states ending with `.logging` are actual log subscribers
* (Apollon77, foxriver76, bluefox, AlCalzone) Several fixes and refactorings to prevent potential crash cases reported by Sentry and other sources

**Developer relevant DEPRECATIONS/WARNINGS**
* Deprecate binary states, Migrate your adapters to use Files instead!
* If you need to access special js-controller common tools, please use adapter-core instead of js-controller directly - see https://github.com/ioBroker/adapter-core#commontools
* Parameter that contain patterns (e.g. `mqtt.*`) are now checked for allowed characters and general correctness!

**Developer relevant new Features**
* (bluefox) Added options to subscribe to file changes: subscribeForeignFiles, unsubscribeForeignFiles, onAdapterFileChanged (event contains id, fileName, size and not the whole content of the file!)
* (foxriver76) Introduce on("install") handler for adapter which is automatically called when an adapter process is started with --install
* (foxriver76) Introduce `io-package` flag common.nodeProcessParams to allow passing the adapter-specific Node.js process parameters (disables compact mode for the adapter!)
* (foxriver76) Respect dns resolution (ipv4/ipv6 first) from config internally and provide relevant methods via adapter-core
* (foxriver76) Add JSON-Schema for iobroker.json
* (bluefox) Allowed export of password.js (to be used with adapter-core)
* (bluefox) Added _design/chart to the system designs
* (foxriver76) Automatically generated Code-Docs for Adapter class https://github.com/ioBroker/ioBroker.js-controller/tree/master/packages/controller/doc 
* (foxriver76) Added (foreign)objectExists to adapter methods
* (bluefox) Extend getSuitableLicenses to look for other licenses
* (buefox/foxriver76) Added new category for notifications: blocked and respect js-controller common.blockedVersions to block versions from starting
* (bluefox) Added new system view "custom-full" to return the full objects for objects with a custom part and not only the custom details
* (foxriver76) Added support for getForeignObjects with an array of strings as a pattern
* (AlCalzone) Preparations to allow js-controller Dev version to be used with dev-server
* (foxriver76) Validate max timeout value (max 32bit max number) on setTimeout/setInterval and throw on error to prevent issues
* (foxriver76) new `io-package` flag `common.supportedMessages` to replace `messagebox` and other messagebox-related properties
* (foxriver76) `adapter.sendTo` now accepts an optional `timeout` argument

**Developer relevant Optimizations and Fixes**
* (foxriver76) Ensure setObjectNotExists returns id on success
* (foxriver76) Fix Typings for sendTo/sendToHost
* (Bluefox) Add User permission check to requireLog
* (foxriver76) added `nonEdit` property of objects to types and document functionality
* (foxriver76) introduced constants for state quality
* (foxriver76) `subscribeStates` now also accepts an array of ids
* general dependency updates
* code style optimizations and streamline code

## 4.0.24 (2022-12-16)
* (Bluefox) Excluded iot and cloud from masking special properties
* (AlCalzone) Added time-based JSONL compaction (once a day)
* (Apollon77/foxriver76) Optimized message sequence id generation
* (Apollon77) Used ipv4 as a primary DNS lookup option also in Node.js 18+
* (buanet) Extended Docker detection to prevent issues in new Debian

## 4.0.23 (2022-04-19)
* (AlCalzone) normalize JSONL options to prevent issues because of admin adding empty setting objects
* (Apollon77/foxriver76) Prevented some crash cases reported by Sentry

## 4.0.21 (2022-03-12)
* (Apollon77) Fixed Backup Restore crash case

## 4.0.20 (2022-03-12)
* (foxriver76) Added missing axios dependency
* (Apollon77) Only log an error if an error is happening when activating/deactivating adapter via `.alive` states
* (foxriver76) Fixed edge case in redis simulator MULTI/EXEC logic
* (Apollon77/foxriver76) Prevent some crash cases reported by Sentry

## 4.0.19 (2022-03-05)
* (foxriver76) Fix Adapter restarting on install/update
* (foxriver76) Really fix invalid backup period warning

## 4.0.18 (2022-03-04)
* (foxriver76) Also stop instances before GitHub installs on Windows
* (Apollon77) Fix eraseOnUpload logic
* (Apollon77) Fix invalid backup period warning
* (Apollon77) Fix maxSize property for logging in a dist file
* (Apollon77/foxriver76) Prevent some crash cases reported by Sentry

## 4.0.15 (2022-02-03 - 2022-02-20) Release Isabelle
**BREAKING CHANGES**
* Support for Node.js 10 is dropped! Supported are Node.js 12.x, 14.x and 16.x
* CLI command `iob update --updateable` changed to `iob update --updatable`
* CLI command `iob update http://download.iobroker.net/sources-dist.json` is not supported anymore
* CLI command `iob rebuild adaptername` is no longer supported because of the new way of automatic rebuilds and some unwanted side effects
* CLI command `iob state get <id>` will no longer handle binary state values (which was never really working before). We added `iob state getBinary <id> <encoding>` as new way.
* Ensure that on a backup-restore the same adapters and adapter versions are restored as existing on backup time. Also check js-controller version and error on mismatch (is allowed to be forced accepted by --force parameter for restore)
* The "file" database will be automatically converted into JSONL and the database types that use "file" are adjusted to "JSONL" on installation (and backup restore). This means that a rollback of js-controller is only possible to 3.3 after 4.0 was installed! Rollback to former versions requires a manual migration to "file" DB before the downgrade! (COMMUNICATION, TESTFOKUS)

**Features**
* (bluefox) Added complexity rules for user passwords: New created passwords need to follow the following rules (TODO ADMIN UI INFO ISSUE):
  * minimum length is 8
  * contains at least one digit
  * contains at least one lower case letter
  * contains at least one upper case letter 
* (foxriver76) Introduce option "--custom" when deleting instances or adapter to also clean up relevant custom entries from all objects (TODO ADMIN ISSUE ADD CHECKBOX!, TESTFOKUS)
* (foxriver76) Added new host objects to provide Node.js version and PID
* (foxriver76) Updated the Linux capabilities on js-controller start when a Node.js version change was detected (and initial on first run)
* (AlCalzone/foxriver76) Further optimize strategy for required Node.js module rebuilds. We first try to run rebuild in root package and if still packages are left (or it fails) we try to rebuild the really affected modules alone. Should give better results then former strategy (TESTFOKUS)
* (bluefox) Added support for configuring multiple repositories (TODO LINK+INFO FLAG)
* (Apollon77) Streamline logging configuration for all available transports: A set Loglevel in config means that this loglevel is pinned for the transport for all cases. An Empty/not set level ("Default" in Admin) means that logging is dynamic and can be adjusted per Instance controller or loglevel state on the fly.
* (foxriver76) Added installedFrom info to adapter start log line when not installed from npm normally

**Optimizations and Fixes**
* (Apollon77/foxriver76) Improve performance of object deletions (also when deleting instances or adapters) significantly (file-db 4x faster, jsonl-db 14x faster, redis 360x% !! faster)
* (foxriver76/Apollon77) Improve performance for redis object searches by up to 2,5x by using lookup structures for object types and custom object properties. This optimization is only active for single host redis systems automatically, but can be activated for multihost redis systems too after all hosts are (and stay!) on js-controller 4.0! (TODO DOCS)
* (foxriver76/Apollon77) Improve performance for object searches in general by limiting search namespaces to the relevant ones automatically
* (foxriver76) Improve handling of backup restores when custom hostnames were used (especially relevant for Docker usage)
* (foxriver76) Optimize backup to make sure invalid user-generated JSONs do not prevent backups from being considered valid
* (foxriver76/klein0r) Improved CLI help
* (foxriver76) Preserve changed instance names also when updating adapter (name was reset before)
* (foxriver76) stop adapters on Windows prior update to prevent EBUSY
* (foxriver76) Prevent crashes for uploads with invalid adapter installations
* (bluefox) Removed news from instance/adapter objects on install/update because taken from repository in Admin5 (TODO CHECK ADMIN4 EFFECTS)
* (AlCalzone) Removed extraneous "npm install" inside adapter directory
* (foxriver76/AlCalzone) reduce `JSONL` compression frequency to reduce I/O (relevant when experimental `JSONL` database modules are used)
* (foxriver76) prevent uploading js-controller (creating system.adapter.js-controller object) and remove existing cases on setup first
* (foxriver76) prevent crash when multihost password is invalid and multihost active
* (bluefox/foxriver76) bigger internal refactorings in cli commands (TESTFOKUS)
* (foxriver76) made logging of not fulfilled adapter dependencies more user-friendly
* (foxriver76) Check user and group assignments and remove unknown users from groups (could have happened in earlier versions) in setup first
* (foxriver76) Prevent crash on adapter install/update if version string in repo is invalid
* (AlCalzone) Update and optimize JSONL database integration and configuration options
* (foxriver76) make sure that settings for file/JSONL DB in configfile are also respected
* (foxriver76) Update seq integration for logging
* (foxriver76) If logging can not be initialized because of a fatal error do not start js-controller
* (foxriver76) Prevent the start of a debug session for an instance that is already running
* (Apollon77) Fixed an edge case for file db which could lead to the main and backup file being broken in strange situations with multiple crashes in a row
* (foxriver76) make sure that admin, backitup and discovery instances are created when update of controller happens if installed and no instance exists
* (Apollon77) Optimize Stop Handling to prevent errors
* (Apollon77) Optimize Adapter process initialization to prevent edge case errors
* (foxriver76) Optimize meta object sync
* (Apollon77) make sure to really end CLI process when they should end in error cases
* (Apollon77) catch error when streaming data to stdout and this is closed already
* (Apollon77) Optimize some special cases on adapter start
* (AlCalzone) Prevent issues when a backup interval is configured with invalid values
* (AlCalzone) Prevent db-file-locking issues for JSONL database; the connectTimeout for databases is now minimum 5s (overrides lower values from configuration)
* (foxriver76) allow instance deletion when executed from another host
* (foxriver76) stop the database before executing upgrade self; Will be effective for all upgrades >4.0.5
* (Apollon77/foxriver76) Optimize database initialization and destroys
* (Apollon77) Update winston-syslog to prevent errors
* (Apollon77, foxriver76, bluefox, AlCalzone) Several fixes and refactorings to prevent potential crash cases reported by Sentry and other sources

**Developer relevant DEPRECATIONS/WARNINGS**
* **js-controller is no longer installable from GitHub because it is now a monorepo. Use `@dev` tag on npm to get the nightly build of master js-controller!**
* log info when `setState` is used for an object of type file - use `setBinaryState` instead!
* log info when the default value of an object is invalid (e.g., does not match object type)
* log info when `common.states` is used and not an object (deprecate String usage)
* log info when `common.min`/`common.max` exists on non-numbers and contain invalid values/types
* add get/setForeignBinaryState methods as copy from get/setBinaryState allow adapter to migrate; get/setBinaryState will be changed in 4.1 to be "non Foreign"
* Enhanced object checks: adapter needs to have a name as string
* Decline calls for getForeignObjects with a non-string pattern (was pot. crashing before)
* `adapter.tools` is deprecated and replaced by a shim. Use methods in adapter class or adapter-core instead or open issues if you need more internal functions
The object view definition "custom/state" is now removed from js-controller after being replaced by "system/custom" in js-controller 3.3. All relevant adapters are updated (COMMUNICATION)
* remove all *Fifo* Methods from adapter.js because deprecated since 1.x
* remove adapter.objects.* methods because deprecated since 2.x

**Developer relevant new Features**
* (jogibear9988) Add new "unload-safe" promise based "adapter.delay" method to delay further code execution, but still make sure code does not continue after unload was called. This method can **not** be used inside the "unload" method itself!
* (jogibear9988/AlCalzone/foxriver76/Apollon77) Revamp adapter.*Timeout and adapter.*Interval methods to be "unload-safe" and also clear missing timeouts without warnings for more developer convenience! The methods to set a timeout or interval can **not** be used inside the "unload" method itself!
* (foxriver76) Allow to set "null" for `common.states` and not log error for an object (also for extend)
* (AlCalzone) Introduce new methods in tools for Node.js module management: installNodeModule, uninstallNodeModule (TODO Issues adapter that use npm install -> Move))
* (bluefox) Add license management functionality to host. Adapters can use adapter.getSuitableLicenses to get available relevant licenses (TODO DOCS)
* (AlCalzone) Switch NPM relevant handling to library pak to be more flexible for the future which package manager we want to use. Important: There are still parts that rely on npm for now!
* (bluefox) Also report docker info when sending diag data
* (foxriver76) Add server time to getHostInfo message
* (foxriver76) For multihost clusters with js-controller 4.0+ the hosts automatically determine a "primary" host that can be used js-controller internally (right now, preparation for future topics)
* (Apollon77) Add database types to crash data reported to sentry

**Developer relevant Optimizations and Fixes**
* (foxriver76) fixed permissionError on setBinaryState
* (foxriver76) preserve "native" content for instanceObjects when updating the objects on adapter start
* (Apollon77/foxriver76) Limit the search scope for object types host, adapter, instance, instanceStats, enum, script, group, user, config to the relevant namespaces when no search start/end is provided to speedup these calls in general
* (foxriver76) Optimize deleteDevice/deleteChannel methods to just delete all objects the relevant device/channel
* (foxriver76) Removed some magic path lookups  to be compatible to npm 7/8. `Appname` of controller is now always "iobroker" ("ioBroker" in dev cases)
* (foxriver76) Also use Sentry (if enabled/allowed) in CLI commands whenever database is initialized to report crashes from CLI if they happen
* (foxriver76) Introduce a database protocol version number to allow detection of the available database features in multihost environments
* (bluefox) Prevent issues when using adapter.addChannelToEnum because of missing callback
* (foxriver76) make sure autoSubscribe works as expected in all cases
* (Apollon77) Correctly return null when a session is expired 
* general dependency updates
* code style optimizations and streamline code

## 3.3.22 (2021-12-20)
* (bluefox) Fixed addChannelToEnum function

## 3.3.21 (2021-11-28)
* (Apollon77/foxriver76) we fixed issues with multihost setup, that existed in 3.3.19/3.3.20

## 3.3.19 (2021-07-26 - 2021-11-17) Release Hannah
**BREAKING CHANGES**
* None, Supported are Node.js 10.x, 12.x and 14.x (Node.js 16.x is also working WHEN USED WITH npm 6!!, but officially not yet supported because we do not have enough results)
* The experimental `JSONL` db libraries are now included in js-controller directly too
* (Apollon77) Do not install info adapter by default
* (foxriver76) changed default behaviour of cli update command -> only list installed, allow --all as parameter to see all again

**Features**
* (foxriver76) start instances ordered by their defined tiers (details see https://github.com/ioBroker/ioBroker.js-controller#tiers-start-instances-in-an-ordered-manner)
* (foxriver76) respect adapter dependencies on "upgrade" CLI command
* (Apollon77) Create a `backitup` instance on initial installation
* (Apollon77) Also allow `iobroker url iobroker.adaptername[@version]` as command

**Optimizations and Fixes**
* (foxriver76) correctly encrypt native attributes from instances when set via cli
* (Apollon77) give DB a bit more time to startup for CLI
* (foxriver76) fixed logging undefined w/o meta data when deleting log files
* (Apollon77/oweitman) prevent errors when listening for multihost messages
* (Apollon77) made sure to await the database destroy in all places
* (Apollon77) fixed crash case when Lets encrypt config is not provided but LE is activated
* (AlCalzone) understand .tar.gz as a valid extension for GitHub URLs
* (foxriver76) only renew Let's encrypt when configured that way
* (foxriver76) if free memory reaches the threshold, also add a notification
* (bluefox) fixed applyViewFunc if the name is a localized object
* (Apollon77) optimize db initialization for fileDB and enhance error case handling
* (bluefox/Apollon77) made sure all object types are deleted on recursive object deletion
* (Apollon77/foxriver76) several optimizations and fixes in database modules and update
* (foxriver76) Made sure getStates uses write attribute of aliases instead of read
* (Apollon77) prevent crash in disconnect cases on startup
* (foxriver76) allowed defaultNewAcl updates on the fly
* (Apollon77) initialize new default ACLs in any case, only controller sets it for all objects
* (foxriver76) do not send null as diag info in error cases or if user has selected none
* (foxriver76) revive config.dataDir if deleted via bug in admin5 config editor
* (foxriver76) fixed a bug which lead to an infinite loop if the repo was invalid and no cached sources available
* (foxriver76) check host existence before adding instance
* (Apollon77) Check that password is provided when multihost discovery server should be started in secure mode
* (foxriver76) only send diagnose data if license and diag dialog has been confirmed on new installations
* (foxriver76) made sure adapters are added only once to upgrade queue if it has no dependencies
* (Apollon77) Optimize Database save handling on write
* (Apollon77) Optimize restart logic
* (foxriver76) optimize cli help
* (AlCalzone) Optimize search for adapter start file to also respect main property from package.json
* (Apollon77/foxriver76) Optimize Database storage behaviour for file database
* (Apollon77/Stabilostick) Try to fix restart on Windows
* (bluefox) Do not delete objects recursively that have dontDelete flag
* (AlCalzone) Fixed restart logic for linux systems to prevent processes started aside systemd
* (Apollon77) "upgrade self" CLI command should not start controller because we require it to be stopped before (will be effective for all upgrades from 3.3.2 to higher versions only)
* (Apollon77) fixed "iobroker upgrade" call that crashed when no updates were available
* (foxriver/Apollon77) fixed invalid logging in package manager
* (foxriver76) avoid deleting too many metaobjects starting with the same name as adapter
* (foxriver76) we fixed a crash due to multilingual instance objects
* (bluefox) Fixed compact group host check

* (Apollon77, foxriver, bluefox, AlCalzone) Several fixes and refactorings to prevent potential crash cases reported by Sentry and other sources

**Developer relevant DEPRECATIONS/WARNINGS**
* (foxriver76) added new checks for setState:
  * if strictObjectChecks are activated we now perform additional checks 
  * require `common.type` on state objects
  * if state is read only, and we get ack false -> not allowed
  * check type of the state.val matching the `common.type` of the obj
  * if it's a number and min/max is defined on object we perform additional checks for min and max
* (bluefox) checkPassword(Async) is now returning two parameters in callback/resolve (first is boolean if password/user are valid, second is the final internal username in form system.user.xxx)
* (bluefox) added _design/custom to the controller objects - this should deprecate the own custom view over time, please update if relevant!
* (bluefox) Adjust generation of installation UUID

**Developer relevant new Features**
* (AlCalzone) support executing TypeScript adapters: If the adapter main file ends with ".ts" we automatically transpile the typeScript file before starting the adapter
* (bluefox) Implemented chownFile in adapter.js
* (foxriver76) introduce `common.step` attribute of states and round state value if needed
* (bluefox) Added restartController sendToHost command
* (bluefox) Allowed npm install to be executed with debug flag
* (bluefox) Added messages to read logs
* (bluefox) Added location of ioBroker as information to getHostInfo
* (bluefox) Added new system config values to set a default loglevel for new created instances

**Developer relevant Optimizations and Fixes**

* general dependency updates
* code style optimizations

## 3.2.16 (2021-02-01) Release Grace
**BREAKING CHANGES**
* None, Supported are nodejs 10.x, 12.x and 14.x (Node.js 15.x is also working WHEN USED WITH npm 6!! in the automated tests, but formally not supported)
* If you have enabled Multihost Discovery please disable and enable it again if you really need it persistent running. By re-enabling it you update the used passphrase with a better encryption mechanism.
* (Foxriver76) Harmonize username handling between admin and js-controller by transforming the object id to lowercase. With these usernames will be treated case-insensitive from now on!

**Features**
* (raintonr) Updated Let's encrypt implementation; all relevant adapters (web and such) need updates to use it! NEEDS NODE.JS 12.x+! (see DOCS LINK TODO)
* (bluefox) Restart adapters that use Let's encrypt after certificates were updated
* (bluefox) Provide min/max for convert alias functions
* (foxriver76) handling major adapter upgrades more carefully (CLI on upgrade will show if it's a major upgrade  and major upgrades will be skipped on upgrade all when executed by admin
* (AlCalzone) detect and allow short GitHub URL format when (auto-)installing adapters (`iobroker url User/repo#branchorcommit`)
* (AlCalzone) Support more GitHub URL formats for `iobroker url` command
* (AlCalzone) support GitHub branch names with slashes on adapter install
* (foxriber76) Added notification system (see DOCS LINK TODO)
* (foxriver76) enhance setup (and setup first) with redis to all port configuration
* (foxriver76) set connectionName for redis connections and simulator support
* (bluefox) Added "http" and "stream" options for logs
* (Apollon77) added seq logging support to js-controller
* (foxriver76) Fixed wrong logger pattern that caused issues on Windows
* (Apollon77) fixed potential crash when restoring backup
* (Apollon77) restore old logfile deletion logic because rotator library do not work as expected
* (Apollon77) Optimize File DBs to lower write i/o by 50% (backup file is now renamed instead of rewritten)
* (AlCalzone/Apollon77) Restructure DB code to allow easier new DB types
* (Apollon77) enhance letsencrypt to also allow to specify alternative names for certs

**Optimizations and Fixes**
* (foxriver76) Detect adapter restart loops and stop restarting after 3 crashes (an adapter is considered "working" when no crash by an exception happens within 10 minutes)
* (foxriver76) Fixed failed logins if username is uppercase, be reworking user logic and caching
* (bluefox) Set for def states the quality: QUALITY_SUBS_INITIAL
* (AlCalzone) fixed npm uninstall loglevel argument
* (foxriver76) delete `pids.txt` when iobroker was stopped
* (bluefox) Added missing attributes by multihost if Redis is used for objects/states, Remove unused settings from iobroker-dist.json, Remove pass and user from connection settings. Use options.auth_pass
* (AlCalzone) Package-Manager: log which packages were (already) installed
* (foxriver76) replace redis "KEYS" command by "SCAN" to optimize redis access performance
* (foxriver76) optimize redis library usage to prevent errors on redis outages
* (bluefox) Catch errors when plugins initialize. At least log will work and could be checked for errors.
* (foxriver76) allowed migration of instances to already existing host 
* (foxriver76) also allow <adapter>.<instance-nr> for install/add cli command
* (AlCalzone) buffer streams that are piped to stdout to fix weird Windows logging cases
* (foxriver76/AlCalzone) Optimize upgrade/downgrade logic for adapters, ask for a downgrade only if lower version is to be installed
* (foxriver76) allowed redis<->redis migration when changing host of redis - fix bug where process crashes when controller is running when migrating
* (bluefox) Catch errors for subscribe on alias without target
* (foxriver76) only perform auto-scaling on alias if not null
* (foxriver76) if repository request fails also use cached sources on updating repository
* (foxriver76) prevent host deletion from same host - otherwise it will remove the `system.host` states but instances will still be on the removed host, because transfer happens to itself
* (foxriver76) use instanceObjects from system.adapter.* object instead from io-package.json
* (foxriver76) notify of errors on readFileCertificates to show permission problems etc.
* (foxriver76) multihost discovery now logs ignored messages on debug and also logs the senders address
* (foxriver76) sync up created objects on instance start and instance creation by using helper function in tools.js, e.g. `.loglevel` was missing on instance creation
* (bluefox) Package-Manager: Filter empty packets out to suppress error message
* (foxriver76) rename repository names for new installations and on updates to beta/stable
* (foxriver76) rewrite collectDiagInfo to Promises and fix minor issue with it
* (foxriver76) only scale aliases if target or source is represented by unit %
* (foxriver76) create `meta.user` on file sync cli, if not existing
* (Apollon77) also create `meta.user` on setup first if not existing
* (foxriver76) fixed enumInstances used by CLI commands
* (foxriver76) when missing rights to access log dir do not crash hard anymore, instead fallback to default directory
* (bluefox) Fixed error if type of native data changed in the new version from basic type e.g. 'string' to 'object'.
* (AlCalzone) Removed hardcoded references to GitHub master branch because newer repositories use "main"
* (Apollon77) updated `_design` objects also on js-controller `upgrade/setup` first
* (Apollon77) optimize deletion of files in ioBroker file storage
* (foxriver76) do not return an error if object does not exist on del*Object
* (Apollon77) optimize logs when instance is restarted
* (foxriver76) Preserve name field on instance object creation/update
* (foxriver76) optimize parameters and flags on CLI
* (foxriver76) Use yargs helper instead of building our own string output to allow showing --help for a specific command instead of the whole output and allow support for auto completion (`iobroker _createCompletion >> ~/.bashrc`)
* (foxriver76, Apollon77) also accept pre-release version in some semver checks for dependencies
* (foxriver76) replace outdated encryption mechanism of multihost
* (Apollon77) prevent an endless loop when lua script initialization was not possible
* (Apollon77) catch semver errors in upgrade commands
* (foxriver76) ensure setAdapterInstanceEnabled can not hang
* (Apollon77, foxriver, bluefox, AlCalzone) Several fixes and refactorings to prevent potential crash cases reported by Sentry and other sources

**Developer relevant DEPRECATIONS/WARNINGS**
* (foxriver76) we warn if object not exists when setting a state via `adapter.setState`. Adjust your code that a state value is NOT set before the object is successfully created. If this deep check is NOT wanted for performance reasons the adapter needs to be initialized with strictObjectChecks = false!!  (see DOCS LINK TODO)
* (foxriver76) readFile should not validate metaobject, we now throw on writeFile if id is no valid metaobject
* (AlCalzone) updated Forbidden ID Characters: use Unicode properties to define which characters are allowed instead of blacklisting. For ASCII the allowed characters are the same as before - for other languages mainly character class of Unicode are allowed! (see DOCS LINK TODO)
* (foxriver76) Throw on invalid setState objects; was logged as deprecated before
* (foxriver76) removed getMessage shim, no adapter uses it anymore; was logged as deprecated before

**Developer relevant new Features**
* (foxriver76) use aes-192-cbc as encryption - backward compatible with current encryption, nothing to do for adapter-developers (see DOCS LINK TODO)
* (bluefox) Added system view to filter for "folder" objects
* (bluefox) added set/clearTimeout and set/clearInterval to adapter methods and check on unload that they were all cleared and clear if needed with logging, so developers are reminded to clean up!
* (AlCalzone) Added ...Async version for getChannels - make sure to check before using or use correct js-controller version dependency!
* (Apollon77) modularize databases into own npm packages and basically support adding new types of databases; add deprecation infos and logging to "old legacy" files in lib/states and lib/objects to not be used anymore; requires mostly updates in testing (see DOCS LINK TODO)
* (foxriver76) allowed to specify the instance for debug starts (`iobroker debug adaptername.1`) 
* (foxriver76) Enhance extendObject to allow to preserve specified fields (e.g. common.name)
* (foxriver76) added adapter method getUserId

**Developer relevant Optimizations and Fixes**
* (foxriver76) implemented maybeCallback and maybeCallbackWithError and use it in adapter.js
* (AlCalzone) use fs-extra instead of mkdirp
* (AlCalzone) read JSON files using fs-extra's readJSONSync
* (AlCalzone) fixed callback definitions in adapter.js, We have signatures for (almost) everything in @types/iobroker, and we should use them
* (AlCalzone) move from Promises to async/await in some places, use a single readyPromise instead of an array
* (foxriver76) migrated ci tests to GitHub actions
* (foxriver76) resolve adapter main file as tools.js method
* (foxriver76) optimize extendObject with def value
* (AlCalzone) Handle existing, but undefined properties in validateSetStateObjectArgument
* (foxriver76) also escape + char on regex, it's not forbidden
* (bluefox) Set default state only for objects of type "state"
* (AlCalzone) include folders in the result of getAdapterObjects
* (Apollon77) Made sure to not trigger subscribes or messages when unload is called
* (Apollon77) deleting a not existing object is handled as success instead of Not-Exists error
* general dependency updates
* code style optimizations

## 3.1.6 (2020-06-18) Release Francesca
* (foxriver76) fixed output of `iobroker plugin status` command
* (foxriver76) fixed deletion of states on instance-deletion
* (Apollon77) added additional checks to prevent Errors (Sentry)
* (Apollon77) Made sure Sentry activation info is also shown on `upgrade self` command
* (Apollon77) Upgrade winston-daily-rotate-file library to prevent a crash case

## 3.1.5 (2020-06-05) Release Francesca
* (Apollon77) Return empty array on non-existing directory for readDir
* (foxriver76) fixed "host this" command

## 3.1.4 (2020-05-10) Release Francesca
* (Apollon77) Updated Sentry plugin to be more transparent on temporary disabling reasons
* (foxriver76) fixed error when writing binary States

## 3.1.3 (2020-05-09) Release Francesca
* (foxriver76) catch error on alias ids with empty objects
* (Apollon77) made sure promise rejections without error are not crashing the controller 
* (bluefox) Added Controller messages to allow read and write controller base settings (iobroker.json); introduce adapter feature flag CONTROLLER_READWRITE_BASE_SETTINGS
* (Apollon77) handle edge case where hostName is not a string when sending messages (Sentry IOBROKER-ADMIN-B)
* (Apollon77) handle case where letsencrypt directory can not be created (Sentry IOBROKER-ADMIN-C/IOBROKER-WEB-B)
* (bluefox) added IDs to some log messages
* (foxriver76) fixed some logging in objects lib
* (Apollon77) made sure to catch error when reading log directory (Sentry IOBROKER-JS-CONTROLLER-1F)
* (foxriver76) Made decrypt and encrypt methods available in adapter object for developers. System secret is read automatically so only the value is passed to the function
* (AlCalzone) Added adapter exit code 13 (ADAPTER_REQUESTED_REBUILD) to also allow to tell js-controller to rebuild this adapter.
* (Apollon77) changed logging for invalid readFile actions to debug because ca be triggered also by other cases then planned ones. Update objects lib
* (Apollon77) made sure command on cmdExec is a string (Sentry IOBROKER-JS-CONTROLLER-1H)
* (Apollon77) Check more cases for existence of variables before accessing them (Sentry IOBROKER-JS-CONTROLLER-E)  
* (Apollon77) Added a node.js version check and output special error message if node.js version is not satisfied
* (AlCalzone) Added missing parameter `digest` to crypto calls
* (AlCalzone) further code optimizations
* (AlCalzone) Allowed reverse lookup of exit codes (exit code -> error name)
* (Apollon77) made sure Objects/States backup files are deleted correctly according to backup settings
* (foxriver76) Made sure default state value is only set if state is not existing also in setObject
* (foxriver76) check that alias is of type state when adding subscribing pattern
* (Apollon77) Made sure error are checked correctly (Sentry IOBROKER-JS-CONTROLLER-1N) 
* (Apollon77) Inform about sentry activation if not configured on "iobroker setup first"
* (bluefox) implemented maintenance mode for adapter methods
* (bluefox) store for binary states the binary flag in objects  
* (Apollon77) updated Plugin system
* (Apollon77) updated Sentry plugin to respect all options to disable reporting including new disableDataReporting flag ( will be integrated into Admin later)
* (AlCalzone) Added Plugin CLI commands to enable/disable plugins

## 3.0.20 (2020-04-28) Release Elena
* (Apollon77) made sure disabling instances while installation is running do not crash the controller (Sentry IOBROKER-JS-CONTROLLER-Z) 
* (From Forum) prevent error on backup restore
* (Apollon77) Made sure error handing do not throw exception
* (Apollon77) Catch all errors when trying to store the File DB (Sentry IOBROKER-JS-CONTROLLER-14/15)
* (Apollon77) Made sure also edge cases on start adapter are handled correctly (Sentry IOBROKER-JS-CONTROLLER-12)
* (Apollon77) Use 3.3.4 of objects library to prevent an error from 3.3.3

## 3.0.19 (2020-04-26) Release Elena
* (Apollon77) made sure to correctly create empty logfile on "delLogs" (Sentry IOBROKER-JS-CONTROLLER-Q) 
* (foxriver76) made callback consistent when client has closed connection (Sentry IOBROKER-JS-CONTROLLER-R)
* (foxriver76) added missing Error for DB closed, which was used but undefined in tools.js
* (foxriver76) if buffer is of type object and not a buffer object log a warning - also bufferFrom null will also result in an error, prevent it (Sentry IOBROKER-JS-CONTROLLER-S)
* (foxriver76) in edge cases def can be an object, we also support this on extend*Object*
* (foxriver76) made sure stacktrace is there on validateId
* (foxriver76) avoid error on installAdapters function due to downloadRetry (Sentry IOBROKER-JS-CONTROLLER-V)
* (Apollon77) made sure Logfile is rewritten with empty content (Sentry IOBROKER-JS-CONTROLLER-Q)
* (Apollon77) Updated Sentry Plugin to 1.0.0, adds pathBlacklist option, fixes pot. crash reason
* (foxriver76) ensure backward compatibility with auto decrypt function
* (Apollon77) Re-allow states to be set with no val property but check that there is at least one property
* (foxriver76) also call enumerateAdapterDocs when deleting all instances

## 3.0.18 (2020-04-23) Release Elena
* (Apollon77) correct error handling for letsencrypt challenge server
* (foxriver76) fixed default value of extend*Object
* (AlCalzone) Added 'CONTROLLER_NPM_AUTO_REBUILD' to supported features

## 3.0.17 (2020-04-22) Release Elena
* (Apollon77) made sure system.config objects has correct type
* (foxriver76) made sure that callback of extend*Object returns object as before (was broken in 3.0.15)

## 3.0.16 (2020-04-22) Release Elena
* (Apollon77) made sure error cases are handled on zip file creation for objects (Sentry IOBROKER-JS-CONTROLLER-J)
* (Apollon77) made sure to check id when iterating over it (Sentry IOBROKER-WEB-3)
* (foxriver76) fixed path on getInstalledInfo (was broken in 3.0.15)

## 3.0.15 (2020-04-21) Release Elena
* (Apollon77) Adjust ID checking to allow numbers for non-foreign id's for now but log warn
* (foxriver76/Apollon77) Adjust extendObject logic and only set state when state was not defined before
* (Apollon77) check that path is found before using it on rebuild CLI command (Sentry issue)
* (foxriver76) fixed error on caught process exceptions
* (foxriver76)  made sure that `procs[id]` is not undefined in some cases (Sentry IOBROKER-JS-CONTROLLER-E/G)
* (foxriver76/Apollon77) handle weird case where io-package.json from controller is not on normal place when getInstalledInfo is called (Sentry IOBROKER-JS-CONTROLLER-B/C/D/F/H)
* (foxriver76) fixed bug for some cases where `common.def` is used on creation of foreign objects
* (Apollon77) made sure error cases are handled on zip file creation for objects (Sentry IOBROKER-JS-CONTROLLER-J)

## 3.0.14 (2020-04-20) Release Elena
* First version for latest repository
* (Apollon77) catch errors when letsencrypt server can not bind to port 80 (Sentry IOBROKER-WEB-1)

## 3.0.13 (2020-04-18) Release Elena
* (Apollon77) fixed in objects lib when db connection closes while loading view results
* (bluefox) fixes and optimizations

## 3.0.12 (2020-04-17) Release Elena
* (Apollon77) prevent logged error from file DB where it ws tried to write meta file for already deleted folders
* (Apollon77) display errors on npm uninstall
* (foxriver76) delete adapter and adapter.admin folders even if no corresponding meta objects exist
* (foxriver76) streamline dependencies/globalDependency checks in all places and allow different versions

## 3.0.11 (2020-04-15) Release Elena
* (Apollon77) fixed crash when system views are not correctly initialized (Sentry IOBROKER-JS-CONTROLLER-9)

## 3.0.10 (2020-04-15) Release Elena
* (Apollon77) consider the Adapter Stop Timeout also for adapter restarts to give adapters enough time to stop before restarting

## 3.0.9 (2020-04-15) Release Elena
* (Apollon77) fixed reported crash on obsolete object deletion (Sentry IOBROKER-JS-CONTROLLER-8)
* (Apollon77) fixed reported crash when a new process can not be started because of ENOMEM (Sentry IOBROKER-JS-CONTROLLER-7)
* (foxriver76) made sure errors are return the same in two places

## 3.0.8 (2020-04-14) Release Elena
* (foxriver76/bluefox/Apollon77) small code optimizations
* (Apollon77) dependency updates

## 3.0.7 (2020-04-12) Release Elena
* (foxriver76) also allow to set user property for states
* (Apollon77) changed FeatureFlag for Auto decrypt to ADAPTER_AUTO_DECRYPT_NATIVE

## 3.0.6 (2020-04-11) Release Elena
* (bluefox) Fixed vis debug
* (foxriver76/Apollon77) optimize and fix dependency checks to consider all dependencies correctly on install, upgrade and adapter start
* (AlCalzone) added `iobroker object extend` command
* (AlCalzone) optimize performance when objects are duplicated and checked internally
* (AlCalzone) Added command `iobroker debug adapter` to start Node.js debug sessions for an adapter
* (foxriver76) validate id also has to allow objects with correct properties (device, channel ...)
* (Apollon77) prevent crash if udp membership can not be added (Sentry IOBROKER-JS-CONTROLLER-5)
* (Apollon77) changed object type for compact groups to "folder"
* (Apollon77) added adapter flag ALIAS_SEPARATE_READ_WRITE_ID

## 3.0.5 (2020-04-09) Release Elena
* (foxriver76) Removed mock for adapter.states.getState again, fixed two adapters
* (foxriver76) fixed crash of redis setState when undefined is passed and refuse undefined as value in general
* (Apollon77) Made sure objects update from/ts/user when extending objects in all cases

## 3.0.4 (2020-04-07) Release Elena
* (Apollon77) Added "lc" property to list of allowed properties to set (prevent false positive errors with hm-rpc adapter)
* (Apollon77) Added mock for adapter.states.getState to prevent crashed with `Soef` Adapters
* (Apollon77) Made sure extendObject is checking object parts differently, prevent false positive logging

## 3.0.3 (2020-04-07) Release Elena
**BREAKING CHANGES**
* Nodejs 8.x will be no longer officially supported! Supported are nodejs 10.x, 12.x and (most likely) 14.x

**Features**
* (Apollon77) Enable zip Archive setting that it is on by default again. All Logs on Linux will be packaged to .gz on rotation. This can be deactivated by configuration ([see Documentation](https://GitHub.com/ioBroker/ioBroker.js-controller/blob/master/README.md#file-based-logging))
* (Apollon77) Introduce CLI command "iobroker rebuild <adaptername>" or "iobroker rebuild self" (for controller) to execute a npm install/rebuild for the specified adapter
* (Apollon77) Detect the need for a rebuild because of a nodejs update by checking adapter crash error message and execute the "iobroker rebuild" command for the affected adapter up to 3 times.
* (foxriver76) Added ability to define separate read and write id for aliases ([see Documentation](https://github.com/ioBroker/ioBroker.js-controller/blob/master/README.md#object-and-state-aliases))
* (foxriver76) Made file write intervals of objects and state file dbs configurable ([see Documentation](https://github.com/ioBroker/ioBroker.js-controller/blob/master/README.md#iobroker-in-memory-database-with-json-file-storage))
* (foxriver76) Check available RAM of the system before a new adapter process is started. If it is below 50/100MB log an error/warn and make it configurable via iobroker.json ([see Documentation](https://GitHub.com/ioBroker/ioBroker.js-controller/blob/master/README.md#check-available-ram-before-adapters-are-started))
* (Apollon77) Added plugin system for js-controller and adapters ([see Documentation](https://github.com/ioBroker/ioBroker.js-controller/blob/master/README.md#plugin-system-for-adapters-and-js-controller))
* (Apollon77) Added and automatically enable Sentry as plugin for js-controller (see infos in README.md), can be disabled per host via system.host.name.plugins.sentry.enabled ([see Documentation](https://GitHub.com/ioBroker/ioBroker.js-controller/blob/master/README.md#error-reporting-via-iobroker-sentry))

**Optimizations and Fixes**
* (bluefox) Show options for start/stop/restart if more than one instance exists for the adapter
* (AlCalzone) Validate arguments for `iobroker del ...` CLI command
* (bluefox) Log js-controller version by start of adapter too
* (Stabilostick) Set default certificate validity to 12 months, according to new Apple rules! Existing certificates will be recreated on controller installation if no custom certificate is used
* (bluefox) Also initialize objects with local redis connection details if setup command is called with "useRedis" parameter
* (foxriver76) Increase timeout of `hostinfo` command to prevent errors on systems with low CPU
* (foxriver76) The end of schedule adapters is no longer logged as error
* (foxriver76) Allowed CLI commands to check status of an adapter instance
* (foxriver76) Enhancements and fixes for `iobroker list files` command, allow to specify exact meta folder name as parameter and not only the adapter
* (foxriver76) Added forced repository update to help, add logging to show that it is used
* (foxriver76) Also delete uploaded vis widgets on adapter deletion
* (foxriver76) Restart referenced restart-adapters after uninstall also
* (foxriver76) Prevent dot as last char of an object or state id
* (foxriver76) Improve performance on filter actions (getObjectView) when redis is used as objects database
* (Apollon77) Optimize sigKill handling to prevent restart loops for edge cases and slow system
* (Apollon77) Optimize errormessage for invalid protocol on database connection and make easier understandable
* (Apollon77) Also catch unhandled promise rejections in adapters and handle like exceptions to allow error detection and automatic restart
* (foxriver76) Also remove objects from Enums on object deletion
* (foxriver76) Fixed adapter exiting with wrong exit codes
* (bluefox) Fixed restart CLI command
* (foxriver) Updated cache manifest correctly on visdebug and fix process exit on non-existing vis dir
* (foxriver76) No longer require restart of instance after alias object changes and other alias optimizations
* (foxriver76) Made sure files in internal file storage are always stored with correct path and also  automatically fix existing entries

**Developer relevant DEPRECATIONS/WARNINGS**
* (foxriver76) Do not allow access to `adapter.states` and `adapter.objects` anymore and add warning logs to deprecate the usage. js-controller 3.1+ will remove these methods. Please adjust your adapters
* (foxriver76) Verify that a proper object of type "meta" exists when files are accessed in the internal ioBroker storage and output deprecation logging, these actions will be declined in js-controller 3.1+
* (AlCalzone) Validate the object argument to set[Foreign]State[Changed] and log warnings, such invalid set commands will be declined with js-controller 3.1
* (Apollon77) Move deprecation of getMessage to next controller version (3.1+)
* (foxriver76/Apollon77) Validate that id in several state and object methods is of type string and log warnings
* (foxriver76) Added basic checking for `obj.common` properties including logging. Please check logs and fix them, such invalid objects will be declined with js-controller 3.1

**Developer relevant new Features**
* (bluefox/foxriver76) Automatically encrypt all config attributes that are listed in common.encryptedNative in io-package, introduce ADAPTER_AUTO_DECRYPT_NATIVE ([see Documentation](https://GitHub.com/ioBroker/ioBroker.js-controller/blob/master/README.md#automatically-encryptdecrypt-configuration-fields)) **Admin support missing as of now!**
* (bluefox) Introduce new dependency field for io-package called common.globalDependencies to check for global dependencies ([see Documentation](https://GitHub.com/ioBroker/ioBroker.js-controller/blob/master/README.md#define-adapter-dependencies-to-other-adapters)). **Admin support missing as of now!**

**Developer relevant Optimizations and Fixes**
* (Apollon77) Made sure that all places in adapters for states and objects that can return "really async" (e.g. because of DB communication) ALWAYS return async! (else callback !--count constructs can fail)
* (foxriver76) Also set default values of instanceObjects defined in io-package.json
* (bluefox) Improve extension mode for web extensions
* (foxriver76) Optimize extendObjects function of adapter.js (use from and ack)
* (foxriver76) Use from and ack when creating instanceObjects on installation of an instance
* (Apollon77) Fixed potential crash where name is no string in some file object operations
* (foxriver76) Fixed `this.stop` being undefined on daemon adapters 
* (foxriver76) Also respect def values of io-package.json on automatic object recreation due to instance start
* (foxriver76) Respect `state.from` if provided on setState
* (Apollon77) Enhance checks for getObjectsView response
* general dependency updates
* code style optimizations

## 2.2.10 (2020-03-08) Release Dina - Windows Edition
**This version is especially for the new Windows Installer and will be used by it. It is not offered as normal update for the users on Linux (will not break, but not needed)!**
* (AlCalzone) do not execute npm installs with --prefix but inside a given directory on Windows

## 2.2.9 (2020-02-12) Release Dina
* (Apollon77) fixed pot. crash for edge cases
* (Apollon77) allowed to deactivate logfile zipping by iobroker.json (for non-windows systems)
* (Apollon77) made sure sigKill state only handles number values (fixes #638)
* (bluefox) added better checks for file CLI commands
* (Apollon77) made sure directory is created before writing metadata and send redis error correctly, prevent controller crash (fixes #644)
* (foxriver76) optimize package manager handling  (fixes #631)
* (Apollon77) made sure deleting running instances does not crash js-controller (fixes #658)
* (Apollon77) Downgrade semver to stay compatible with nodejs 8

## 2.2.8 (2020-01-24) Release Dina
* (bluefox) Added for delObject the recursive flag to recursively delete objects; use feature flag ADAPTER_DEL_OBJECT_RECURSIVE in your adapter code to detect if the js-controller supports it or not!
* (bluefox) added check for sudo for package manager
* (Apollon77) Fixed error on restore/validate when no name is provided
* (Apollon77) added/changed checks for some calls (fixes #611 too ;-))
* (Apollon77) Added feature flag ADAPTER_DEL_OBJECT_RECURSIVE
* (Apollon77) `adapter.restart` used "terminate" directly which do not call unload and broke compact mode, changed to use stop()
* (foxriver76) Fixed bug in nodejs version check and really disable adapter when requiring unsupported nodejs version
* (foxriver76) fixing issues in backup validation + add some missing commands to cli help
* (Apollon77) Do not have ioredis autoResubscribe because we do it by our own
* (Apollon77) changed stopTimeout to prevent killing wrong process for long-running "stopTimeouts" that were then fast in the end
* (bluefox) added CLI command "file rm" to delete files from ioBroker storage via command line
* (AlCalzone) fixed some errors
* (AlCalzone) made sure repository hash is always checked correctly
* (Apollon77) made sure scheduled starts are also removed when a scheduled instance is stopped
* (Apollon77) made sure Multi-host discovery server does not unexpectedly restart  when trying to stop ioBroker Master
* (Apollon77) added feature flag ADAPTER_SET_OBJECT_SETS_DEFAULT_VALUE for adapter class
* (Apollon77) allowed sessions to run longer then 24days (fixes #618, addresses ioBroker/ioBroker.admin#467)
* (Apollon77) Check a wrong check for os on installation
* (Apollon77) Also check nodejs minimum version on adapter install
* (bluefox) fixed CLI "state set"
* (Apollon77) Added some more logging to Objects/States DB
* (foxriver76) check if controller is running on `upgrade self` before controller upgrade (fixes #511)
* (bluefox) Restart ioBroker after applying vendor information
* (Apollon77) fixed pot. crashes happening while logs are rotated or packaged (thanks @mattberther and @rogerc)

## 2.2.7 (2020-01-03) Release Dina
* (Apollon77) Updated deps
* (bluefox) disabled log-symlink on Windows because only admins are allowed to create symlinks here
* (foxriver76) fixed async version of getEncryptedConfig
* (bluefox) obj type 'adapter' not set if installing adapter via `octocat` (#539)
* (bluefox) fixes Change settings of onlyWWW adapter cause exception (#549) 
* Note: In order to remove custom settings you need Admin 3.7.6+

## 2.2.6 (2020-01-01) Release Dina
* (Apollon77) fixed some more places where checks for not connected objects db were not triggered

## 2.2.5 (2019-12-31) Release Dina
* (Apollon77) added certificate handling if a local file is specified and do not overwrite if invalid in `setup first`
* (Apollon77) added check in objects lib
* (Apollon77) only initialize PacketManager when needed to prevent error messages shown when not relevant
* (Apollon77) changed logging when no packet manager found to info
* (Apollon77) disabled gz-log-rotation on Windows; remove added logging from debugging
* (Apollon77) made sure adapters and instances can be deleted again
* (Apollon77) made sure Redis simulator only set object data, all other logic is done in objects lib

## 2.2.4 (2019-12-29) Release Dina
* (Apollon77) create symlink to current logfile (fixes #578)

## 2.2.3 (2019-12-29) Release Dina
* (Apollon77) added some logging for archiving logfiles on Windows
* (Apollon77) added warning message for getMessage method to make deprecation more visible
* (bluefox) Fixed wrong error handling for adapter deletions; should work again! Fixes #576
* (bluefox) Added Package installation by js-controller for Linux based systems (apt/yum package managers) via io-package common.osDependencies[process.platform]

## 2.2.2 (2019-12-27) Release Dina
* (Apollon77) readd getMessages to adapter.js and remove in controller 2.4 later to prevent to many adapter incompatibilities now

## 2.2.1 (2019-12-27) Release Dina
* (bluefox) CLI: check if object exists by "state set" command and other fixes
* (Apollon77) Made sure adapter with longer stopTimeouts can be restarted as usual; the "stopping" flag was blocking the restart logic
* (Apollon77) made sure adapters can be stopped again with setting .alive to false
* (Apollon77) optimize questions on `setup custom`
* (Apollon77) fixed log file rotation; additionally old logs are now packed with gz
* (bluefox) Fixed rights by object creation
* (bluefox) Added support for vendor specific logic and database initialization
* (Apollon77) made sure restart of instances work in all cases
* (AlCalzone) fixed `iobroker start all` to not hang after starting all instances
* (Apollon77) made sure auto-rotation for logs work now with winston and make sure "old style manual cleanup" too
* (Apollon77) fixed error when 'iobroker url' is called without any parameter
* (Apollon77) separate system and user/adapter subscribes, introduce "changeUser" trigger for States and Objects
* (Apollon77) Also allow ÄÖÜäöüа-яА-Я as characters for first character
* (Apollon77) Also log exceptions for compact group controller
* (Apollon77) Updated dependencies
* (bluefox) removed getMessage and lenMessage from adapter methods because deprecated since long time
* (Apollon77) Removed Socket.io compatibility layer - master/slave systems coming from 1.5 need to update to 2.0 or manually!
* (Apollon77) made options parameter for getObjectList optional again

## 2.1.1 (2019-11-22) Release Christina
* (bluefox) Fixed host deletion
* (Apollon77) updated objects lib to prevent one crash case and make sure extendObject works as intended also for JavaScript adapter
* (Apollon77) made sure adapters are also reinstalled correctly when used in compact groups

## 2.1.0 (2019-11-15) Release Christina
* (Apollon77) Stable Release as minor update to separate from development/testing phase

## 2.0.44 (2019-11-14) Release Bella Stable-RC5
* (Apollon77) optimize stopping and restarting behaviour (again)

## 2.0.43 (2019-11-12) Release Bella Stable-RC4
* (Apollon77) enhance backup error handling for invalid files - they now display errors and not break the backup process
* (Apollon77) made sure new enabled/moved instances are started directly
* (Apollon77) increase object init timeout for adapter starts before complaining/stopping
* (Apollon77) fixed file read/write to not allow invalid locations and add some more checking
* (Apollon77) added some more logging for ioredis initializations

## 2.0.42 (2019-11-10) Release Bella Stable-RC3
* (Apollon77) Correct error message if certificate can not be parsed
* (bluefox) Fixed upload of material adapter
* (Apollon77) prevent crash when adapter instance is deleted which is also running currently and if stopped by deletion
* (bluefox) made sure getForeignStates do not modify the input ids list
* (Apollon77) enhance `list instances` and only show compact infos if adapter supports it

## 2.0.41 (2019-11-08) Release Bella Stable-RC2
* (Stabilostick) enhance certificate methods and add certificate checks in setup first
* (Stabilostick) added `iobroker cert view <name>` CLI command
* (Apollon77) fixed problems in stop controller handling

## 2.0.40 (2019-11-08) Release Bella Stable-RC1
* (Apollon77) made sure multiple instances of same adapter do not disturb each other in compact mode, finalize compact mode
* (AlCalzone) correctly handle git commits and branches as custom install sources
* (Apollon77) made sure callbacks with setImmediate return the real values from code execution and not pot. changed values from other actions (fixing file content being undefined when write/read happen in parallel)
* (Apollon77) handle more cases for aliases automatically (On/Ein is converted to true case insensitive now)
* (bluefox) getForeignStates() return correct ids when used with aliases
* (Apollon77) optimize controller group stopping
* (Apollon77) when target state is deleted also emit "null" onChange events to adapters for alias states
* (Apollon77) optimize controller stop behaviour with compact groups
* (Apollon77) made sure that schedules instances can start even after a "once" run that set a sigKill value
* (Apollon77) added method to synchronize file directories with file DB storage
  * add new CLI command "iobroker file sync <id>" to do the sync
  * integrate the sync with "iobroker setup first"

## 2.0.39 (2019-10-29) Release Bella
* (Apollon77) "upgrade name" for a controller will return an error to use "upgrade self"
* (Apollon77) "upgrade all" will no longer update controller too
* (Apollon77) added some more checks in adapter.js for existence of states/objects
* (Apollon77) enhance `iobroker setup custom` for Redis sentinel usage
* (Apollon77) made sure flot store works again also with objects with empty names

## 2.0.38 (2019-10-26) Release Bella
* (Apollon77) Added some more logic to prevent access with invalid ids
* (Apollon77) changed "enhancedLogging" to not be global but "per DB"
* (Apollon77) Fixed compact mode on Windows systems
* (Apollon77) made sure multiple callbacks to "unload" will be ignored
* (bluefox) Rise all user in admin group to administrators
* (Apollon77) Allowed buffers to be passed in messages again
* (bluefox) Fixed session storage
* (Apollon77) Introduce 0_userdata as new home for user specific files, objects and states
* (Apollon77) Enhance logging
* (bluefox) fixed letsencrypt (was broken n 2.0.35)
* (Apollon77) fixed install adapter starts like vis installation when db is not available
* (Stabilostick) Auto generated self-signed certificates need to have a max duration of 2 years according to new Apple rules

## 2.0.35 (2019-10-19) Release Bella
* (Apollon77) Allowed to use Redis password as "pass" parameter for States and Objects
* (Apollon77) Prevent hangs on "iobroker upgrade self" from 1.5 to 2.0
* (bluefox) Updated IPs information periodically
* (bluefox) Removed safe-replace, bluebird, pyconf packages
* (paul53/AlCalzone/Apollon77) Fixed datatype of system.host.cpu and system.adapter.XY.Z.cpu
* (Apollon77) Made sure alias.0 and other controller objects are also checked and created if needed on setup first when updating
* (bluefox) Allowed one state to multiple aliases connections
* (Apollon77) Made sure required adapters are also checked correctly when using compact mode and groups
* (Apollon77) Enhance logging for unsupported (should not happen) commands

## 2.0.34 (2019-10-17) Release Bella
* (Apollon77) Allowed custom settings to be removed again if objects are "file"
* (Apollon77) Removed default value for "switch" and "level.dimmer" roles
* (bluefox) fixed user authentication

## 2.0.33 (2019-10-15) Release Bella
* (Apollon77) Sync objects and states retry max delay defaults
* (Apollon77) Re-Add the certificate check and automatic re-creation for old certificates as in 1.5.14

## 2.0.32 (2019-10-15) Release Bella
* (Apollon77) Also restart controller if only states connection disconnects

## 2.0.31 (2019-10-14) Release Bella
* (Apollon77) fixed undefined variable on one place

## 2.0.30 (2019-10-14) Release Bella
* (Apollon77) enhance reconnection handling (system tries to reconnect up to 40s including re-sending all data changes  before restart happens, on no connection to db on start a restart is tried every 30s)
* (Apollon77) fixed file handing issue
* (bluefox) handle empty states correctly in Redis scenarios

## 2.0.29 (2019-10-13) Release Bella
* (Apollon77) fixed backup on empty/null states

## 2.0.28 (2019-10-13) Release Bella
* (Apollon77) Correct meta data return for some special cases

## 2.0.27 (2019-10-13) Release Bella
* (Apollon77) Correct some potential object issues

## 2.0.26 (2019-10-13) Release Bella
* (Apollon77) Made sure Logs are only streamed to admin for selected loglevel
* (Apollon77) Fixed "iobroker file write"
* (Apollon77) Made sure invalid ids are handled correctly without throwing errors
* (bluefox) Added alias.0 as object to be added
* (bluefox) Allowed Arrays as state values
* (bluefox) Translate object names

## 2.0.25 (2019-10-09) Release Bella
**This is the First version which is released into Latest Repository.**

**[Discussion Thread in Forum](https://forum.iobroker.net/topic/25692/js-controller-2-0-ab-sofort-im-latest-repo)**
* (Apollon77) Also allow states/objects with capital letters as first letter
* (Apollon77) fixed adapter/instance deletion
* (AlCalzone) fixed CLI get state getValue
* (Apollon77) increase LUA script timeout
* (Apollon77) updated in objects lib, also update other dependencies
* (bluefox) small logging optimization

## 2.0.24 (2019-10-02) Release Bella
* (Apollon77) optimize performance, especially for file/file systems
* (Apollon77) enhance path sanitization
* (Apollon77) hopefully prevent Redis errors on connection close
* (Apollon77) fixed adapter logging with --debug flag
* (Apollon77) fixed Adapter Restarts also for widgets

## 2.0.22 (2019-10-02) Release Bella
* (Apollon77) work on some performance optimizations
* (Apollon77) Fixed binary state handling

## 2.0.21 (2019-10-02) Release Bella
* (Apollon77) made sure also states starting with "io" will be notified on stateChange
* (Apollon77) fixed Loglevel change via instance state
* (Apollon77) made sure subscribes for instances states are correctly passed through to adapter for all cases he subscribed them (also for special states like logLevel or sigKill)
* (Apollon77) made sure id filtering also works correct for >10 instances of the same adapter
* (Apollon77) some more small fixes and optimizations
* (Bluefox) Do not kill instance in debug mode on PID mismatch

## 2.0.19 (2019-10-02) Release Bella
* (Apollon77) fixed migration
* (Apollon77) fixed potential cases where objects/states files were not stored

## 2.0.18 (2019-10-01) Release Bella
* (Apollon77) allowed to specify network family for redis library, defaults to 0 (IPv4 and IPv6)

## 2.0.17 (2019-10-01) Release Bella
* (Apollon77) delay parallel start of scheduled instances to prevent system overload scenarios (same rules asd for adapter start, basically 4s delay)
* (Apollon77) Optimize some Migration questions
* (Apollon77) smaller fixes and optimization

## 2.0.16 (2019-09-30) Release Bella
* (Apollon77) streamline redis vs file States handling which was different also before controller 2.0:
  * not set states will always return null now
  * States will set to null completely (not only value) when they expire
  * States will also be published to onChanged handlers when states are in Redis
* (Apollon77) rework expiry handling for File-States to use Timeouts

## 2.0.14 (2019-09-29) Release Bella
* (Apollon77) fixed checking if ioBroker is running (bug in 2.0.13)
* (Apollon77) upgrade socket-io deps
* (Stabilostick) Randomize Certificate Serial numbers

## 2.0.13 (2019-09-28) Release Bella
* (Apollon77) optimize `iobroker status` CLI command
* (Apollon77) some other small fixes
* (Apollon77) removed clearAllLogs logic

## 2.0.12 (2019-09-27) Release Bella
* (Apollon77) Correct selections with wildcards at the beginning, should solve the admin issues

## 2.0.10 (2019-09-26) Release Bella
* (Apollon77) Optimize Compact mode CLI commands (fixes #468, fixes #471, fixes #470)
* (Apollon77) fixes #475, #476
* (Apollon77) only use quit from redis and let ioredis handle the disconnect, hopefully fixes #472, update objects-ha-lib to 1.1.20
* (Apollon77) object changes are only logged as debug from now on, fixes #473
* (Apollon77) Some adapter tweaks when running in "--install" mode (no reporting, don't check sigKill)

## 2.0.9 (2019-09-24) Release Bella
* (Apollon77) Optimize Adapter and Controller stopping processes further
* (Apollon77) Optimize redis connection handling on exit
* (Apollon77) Updated objects-ha lib to 1.1.19

## 2.0.8 (2019-09-23) Release Bella
* (Apollon77) Optimize Adapter and Controller stopping processes

## 2.0.7 (2019-09-22) Release Bella
* (Apollon77) Correct file based internal structure to prevent entries with "//" in the path
* (Apollon77) Check for existing of states DB in some more places to prevent problems in compact end scenarios
* (Apollon77) try to add a better retry logic on disconnect to the DBs, restart after 30s
* (Apollon77) made some file operations with Paths more compatible to former versions

## 2.0.6 (2019-09-21) Release Bella
* (Apollon77) prevent "keys Not found" error in log, be more redis compatible, fixes #461
* (Apollon77) prevent "invalid instance object" errors for channel objects, fixes #462
* (Apollon77) optimize further on compact- and general adapter starting mechanisms to better prevent multi-starts
* (Apollon77) updated objects-ha lib to 1.1.17 to normalize filenames to prevent problems on double-slashes

## 2.0.5 (2019-09-20) Release Bella
* (Apollon77) fixed some error while accessing custom directories, fixes #455
* (Apollon77) Added more logic to better handle migration edge cases (especially slaves vs migrations), fixes #458
* (Apollon77) Made sure invalid alias values do not crash controller process (logger was missing), fixes #456
* (Apollon77) Added better error and fallback handling for compact mode, fixes #460

## 2.0.4 (2019-09-19) Release Bella
* (Apollon77) fixes #434, host command
* (Apollon77) Added one more confirmation question when migrating objects

## 2.0.3 (2019-09-19) Release Bella
* (Apollon77) Log Process-ID for all adapter log messages
* (Apollon77) When Objects/States connection dies and is no longer able to be restored for adapters we end the adapter process. This prevents us from hanging processes
* (Apollon77) End adapters with code 11 when they decide to end itself because they are not the current process, so that no additional restarts happen

## 2.0.2 (2019-09-17) Release Bella

### Breaking changes
* Minimum requirement for js-controller 2.0 is nodejs 8.x
* Manually uploaded files into `iobroker-data/files/...` may no be fully supported. Please make sure to put them into officially allowed directories, e.g. vis.0
* The following Adapters needs to be updated to the listed versions to be compatible with js-controller 2.0
  * simple-api 2.1.2 or higher
  * email 1.0.5 or higher
  * pushover 1.1.1 or higher
  * hue 1.2.4 or higher
  * node-red 1.10.1 or higher
  * vis 1.2.1 or higher
  * iqontrol 0.2.6 or higher
  * socketio 2.1.2 or higher
  * radar2 1.0.9 (1.2.0 from GitHub needs a manual fix!)
  * ring 1.0.5 or higher

### New user features
* **(Bluefox/Apollon77) Added Compact Mode and compact groups, see [Compact Information in README](https://GitHub.com/ioBroker/ioBroker.js-controller/blob/master/README.md#start-adapter-instances-in-compact-mode)** (Technology Preview)
* **(bluefox) Added build-in Alias handling for Objects/States, see [Alias Information in README](https://GitHub.com/ioBroker/ioBroker.js-controller/blob/master/README.md#object-and-state-aliases)** (Technology Preview)
* **(Bluefox/Apollon77) Added support to also use Redis for Objects and Files, see [Redis Objects Information in README](https://GitHub.com/ioBroker/ioBroker.js-controller/blob/master/README.md#using-redis-as-objectsfile-db)**
* **(Apollon77) Added Redis sentinel support, see [Redis Sentinel Information in README](https://GitHub.com/ioBroker/ioBroker.js-controller/blob/master/README.md#using-redis-sentinel-as-objectsfile-db)**
* (Apollon77) Allowed dynamic change of Loglevel for adapter instance and js-controller hosts processes, see [Dynamic Loglevel changes Information in README](https://GitHub.com/ioBroker/ioBroker.js-controller/blob/master/README.md#dynamic-loglevel-changes)
* (Bluefox) Added optional migration for State and/or Objects values when using `setup custom`.
* (Apollon77) added monitoring for event-Loop-Lag as host and adapter objects. This can be used to analyze if an node.js process is blocked too much
* (foxriver76) added possibility to validate backup files
* (alcalzone) Support command `iobroker logs`
* (Stabilostick) `cert create` CLI commands
* (Apollon77) Remember installation location for re-installations. For GitHub installs it gets the exact commit hash to reinstall really the correct version
* (Apollon77) Use remembered installation location for automatic adapter installs (e.g. if missing, host move cases)

### New adapter developer features
* (Apollon77) added adapter.supportsFeature('NAME') method to check if a certain feature exists. fixes #244, see  [Adapter Feature Detection Information in README](https://GitHub.com/ioBroker/ioBroker.js-controller/blob/master/README.md#adapter-feature-dtection) for information and the full list of allowed features
* (foxriver76) Ability to define secured objects in io-pack access only via own adapter and admin, details see #287
* (foxriver76) added getObjectView and getObjectViewAsync on adapter object
* (foxriver76) added getObjectList and getObjectListAsync on adapter object
* (bluefox) allowed the deletion of multiple objects with wildcard
* (foxriver76) setObject/setObjectNotExists now also sets default value of state after object creation
* (Apollon77) allowed getPort to check for the port optionally on a certain host/IP
* (Apollon77) Streamline redis vs file States handling which was different also before controller 2.0:
  * not set states will always return null now
  * States will set to null completely (not only value) when they expire
  * States will also be published to onChanged handlers when states are in Redis

### Further changes
* **(Apollon77) Rewrite InMem databases (States & Objects) to TCP (redis compatible) protocol and deprecate socket.io version; will be removed approx. in v2.1. This change should prevent us from "Reconnection to DB" errors**
* (bluefox) Added adapter handling to prevent "error 7" (adapters will stop itself as soon as PID is not as expected)
* (Apollon77) upgrade all dependencies, means: 0 vulnerabilities :-)
* (AlCalzone) Don't chmod 777 after controller upgrade
* (alcalzone) refactoring of many CLI commands
* (bluefox) added possibility to return zip file as a link and not as base64
* (bluefox) standardize error codes
* (alcalzone) Root should always npm install with --unsafe-perm
* (bluefox) enabled gzip to read repositories
* (bluefox) read hash of sources.json before read the whole file
* (bluefox) Added some information to user-agent, like chrome, IE and Firefox do by update checks - the information is absolutely anonymous
* (bluefox) verified the version of node.js by start of the instance
* (bluefox) hide cmd window on Windows
* (AlCalzone) Include certificate creation in `setup first`
* (bluefox) suppressed warning by npm install
* (bluefox) allowed optional dependencies being installed
* (Apollon77) optimize `setup custom`and add more user guidance
* (Apollon77) Added Feature overview to README
* (bluefox) forward upload console outputs from slave to master
* (Apollon77) made sure to upload and upgrade all relevant objects on installations and updates of adapters
* (Apollon77) always upgrade instance objects after successful installs or upgrades
* (Apollon77) optimize adapter start processes and such, especially when combined with needed automatic installations of adapters, also for error cases
* (Apollon77) after 2 installation tries with "last-installedFrom" use the installedVersion field to try to install from npm
* (Apollon77) hosts now ignore object changes when the affected instances is still in installQueue
* and much more code refactoring and optimizations in various places

### Bugfixes
* (Apollon77) log scheduled restarts as info only (fixes #315)
* (Apollon77) fixes #340 to maintain restartSchedule on updates
* (Apollon77) fixed bug where "ack" was possible to set to any value via cli
* (alcalzone) Enable ESLint and fix most issues
* (bluefox) optimize multi host upload
* (Apollon77) Restart stopped adapters at the end of the upload and not before to make sure to not have two adapter restarts on upgrade cases
* (Apollon77) Enhance checks for failed installations in cli and controller
* (Apollon77) also update adapter instance statistic objects when no instanceObjects are defined
* (Apollon77) "alive" state values are only checked on adapter start if ack=true to allow to start a process if not running
* (Apollon77) fixes for multi-host detection
* (Apollon77) fixed backup of states
* (bluefox) Made sure also VIS global CSS is included in backup and restored
* and many more fixes in various places

## 1.5.13 (2019-06-12) Evolution release (Ann)
* (Stabilostick) Made sure Info Adapter Tab is displayed automatically on install
* (Stabilostick) Added CLI host commands to CLI usage help
* (Stabilostick) Replace winston-syslog dependency to prevent build errors on node.js 10+ when installing or updating ioBroker (not needed in 2.0.0)
* (Stabilostick) Replace default self signed SSL certificate to prevent errors in Node.Js 10.16+
* (Apollon77) Also replace default certificate used for all Web and Admin instances if the old certificate was used, so restart will use the new certificate

## 1.5.12 (2019-06-01) Evolution release (Ann)
* (Apollon77) Install instance of info adapter too on first setup of controller

## 1.5.11 (2019-05-26) Evolution release (Ann)
* (Apollon77) Allowed to install specific versions/fix installing specific versions

## 1.5.9 (2019-05-16) Evolution release (Ann)
* (bluefox) Read cache of repository before download the whole file
* (AlCalzone) if npm returns code 1 it is OK
* (AlCalzone) fixed instances enumeration
* revert greenlock version to 2.7.1

## 1.5.7 (2019-02-12) Fixes for Evolution release (Ann)
* Required version for normal functionality: javascript 3.6.5, dasWetter: 2.7.1, upnp: 1.0.0
* (bluefox) Fixed let's encrypt
* (bluefox) Fixed "iob" script
* (Dominic Griesel) Revert the changes to `del[Foreign]State`, so the object is not deleted.
* (bluefox) always install the version from repository and not the latest from npm
* (Ingo Fischer) Root should always npm install with --unsafe-perm
* (bluefox) fixed iobroker stop
* (bluefox) fixed Empty ID error
* (bluefox) fixed error with formatDate

## 1.5.3 (2018-09-15) Evolution release (Ann)
* (bluefox) disabled the auto-control of quality codes

## 1.5.2 (2018-09-14) Evolution release (Ann)
* (bluefox) Let's encrypt fixes
* (bluefox) Fixed SSL issue with authentication

## 1.5.1 (2018-09-14) Evolution release (Ann)
### Breaking changes:
* (bluefox) Breaking changes: "][*,;'"`<>?" are no more allowed in IDs

### Feature changes:
* (bluefox) the user by changing of states and objects is logged
* (bluefox) install specific version of missing adapter
* (bluefox) added disk info
* (bluefox) added memAvailable state
* (bluefox) added noChmod experimental settings
* (bluefox) stop instances only if they belong to current host
* (bluefox) delete adapter only on current host and leave it on others
* (bluefox) Combine States and Objects (#203)
* (bluefox) Implemented adapter.terminate('Because I need it') (#197)
* (alcalzone) added restart, disable, updateConfig methods to Adapter class
* (bluefox) added reinstall.js
* (bluefox) added "iob" as shortcut
* (bluefox) added getInterfaces to sendToHost
* (bluefox) implemented backup of data folders via dataFolder flag
* (alcalzone) Added a wrapper method to safely expose ES6 classes to legacy code
* (bluefox) added information if instance is alive in "list instances"
* (stabilostick) added 'pidusage' for information about cpu and new states per adapter instance
* (bluefox) added support of new mime types: pdf, doc, xls, ppt
* (bluefox) implemented flag common.eraseOnUpload
* (bluefox) set quality codes on connection lost and adapter disconnect
* (alcalzone) Give adapters a chance to handle their own uncaught errors
* (alcalzone) Added call stack information to trace error logs
* (bluefox) added pattern2RegEx to tools

### Fixes and Optimizations:
* (apollon77) the node10 testing was added
* (bluefox) the read file function was protected
* (bluefox) possible access rights problem was closed
* (bluefox) refactoring of memory calculations
* (bluefox) set default values of states by creation of new instances
* (alcalzone) Fixed "install npm" messages, upgrade node typings to v6
* (bluefox) check if mem file could be read
* (buzzy1337) fixed calculation of kilobyte to megabyte and fix reading /proc/meminfo
* (bluefox) Fix: Access to log files through admin does not work
* (bluefox) fixed redis disconnect
* (bluefox) Updated acme to V2 (#199)
* (bluefox) Improve deleteDevice (#186)
* (bluefox) fixed cookie expiration
* (alcalzone) several async and testing fixes
* (bluefox) timeout for npm check added
* (bluefox) fixed "object chmod 777 777 javascript.0.*" command
* (bluefox) do not send ready second time on reconnect db
* (Apollon77, Bluefox) prevent defaultObj to be overwritten with normal common details
* (bluefox) fixed error if ID is empty
* (bluefox) check id by setObject
* (apollon77) Added amazon-dash to list of adapter to be installed with unsafe-perm
* (bluefox) leave backitup enabled after restore

## 1.4.2 (2018-04-12)
Main changes: add instance with desired number, Force using of socket.io 2.1.0, Bugfixes

* (bluefox) fixed error with letsencrypt debug output
* (bluefox) fixed delObject
* (bluefox) fixed restore of backup
* (bluefox) allowed to add instance with desired number
* (apollon77) fixed auto multi-host
* (bluefox) fixed for adapter update
* (bluefox) Force using of socket.io 2.1.0

## 1.4.0 (2018-04-03)
Main changes: uninstall via npm, downgrade winston-syslog, refactored deleteAdapter, object.json auto-backups

* (AlCalzone) fixed npm version pre-install check
* (bluefox) removed winston-syslog 2.0 and replace it with 1.2.6
* (AlCalzone) refactored and promisified `deleteAdapter` and `deleteInstance`
* (bluefox) removed controller from the adapters list in admin
* (bluefox) also uninstall adapters using npm
* (bluefox) backup object.json files every 2 hours for last 48 hours (warning! Disk usage)
* (bluefox) added cli command to update/add the vis/knx license

## 1.3.0 (2018-03-11)
Main changes: socket.io Version downgraded because of bug. Better npm5 support

* (AlCalzone) Removed the outdated npm package and disable package-lock before installing (#175)
* (AlCalzone) reworked npm adapter version check without `npm` package
* (AlCalzone) ignore local NPM for version check
* (AlCalzone) don't modify the parent's process PATH variable
* (AlCalzone) check npm version before installing and potentially disable package-lock
* (AlCalzone) don't cancel installation, or we're breaking ioBroker anyways
* (AlCalzone) ignore local npm version for preinstall check
* (bluefox) move socket.io from 2.0.4 to 1.5.1 because of bug
* (bluefox) added intro to default tabs

## 1.2.7 (2018-03-06)
Main changes: support of npm5, Multihost fixed, added promises to adapter.js

* (bluefox) fixed multi-host connect
* (bluefox) added "multi-host status" command
* (bluefox) made statistics interval adjustable
* (bluefox) better scan of installed adapters
* (bluefox) better deletion of adapters
* (bluefox) fixed requests like getStates('*.info.connection')
* (bluefox) create instance's objects by start.
* (AlCalzone) Added promisified methods to the adapter class
* (AlCalzone) enabled basic type-checking and fix found error
* (Apollon77) fixed potential error and check if that.log exists
* (bluefox) updates npm packets
* (Apollon77) log an error when npmInstallWithCheck throws
* (AlCalzone) [npm5] Disable package-lock.json before installing anything
* (Apollon77) use stable tag from admin in dependencies
* (bluefox) fixed empty ID error

## 1.2.5 (2018-01-27)
* (bluefox) move buildRepository.js to ioBroker.repositories
* (bluefox) fixed adapter download
* (Apollon77) also include npm5 fix into reinstall.sh
* (bluefox) added functions to standard enums
* (bluefox) check if pattern is valid
* (bluefox) catch error by deleting of adapter.
* (bluefox) better adapter directory search
* (Apollon77) another fix for reinstall.sh, add --unsafe-perm
* (Apollon77) exit mocha tests explicitely when completed, needed pot. with most current version of mocha
* (Apollon77) added npm5 check and "Block" to "iobroker install" commands

## 1.2.4 (2017-12-15)
* (bluefox) The fix for npm5

## 1.2.3 (2017-11-24)
* (bluefox) fixed Windows problem and storing of error messages
* (bluefox) fixed logging level: silly
* (bluefox) fixed dependency check
* (bluefox) fixed small errors
* (bluefox) added repo commands to cli
* (bluefox) setTimeout(0) => setImmediate
* (bluefox) added timestamp and "from" information object
* (bluefox) allowed to enable redis by setup
* (bluefox) catch backup errors
* (bluefox) ignore errors by setup first
* (bluefox) fixed generate repository
* (bluefox) calculate number of datapoints in vis and deliver it in statistics
* (bluefox) fixed restoring of backup
* (AlCalzone) fixed install urls ending with ".git"

## 1.2.0 (2017-09-24)
* (bluefox) fixed upgrade command
* (bluefox) allowed to install from custom repositories
* (bluefox) removed online and sources repositories
* (bluefox) fixed multihosts command
* (bluefox) catch the error outputs of instances if they die
* (bluefox) no more support for node.js 0.10/0.12
* (bluefox) added new logging level: silly

## 1.1.3 (2017-08-13)
* (bluefox) Extend statistics (node.js versions and some HW parameters will be reported)
* (bluefox) Updated npm packets
* (bluefox) caught semver error
* (bluefox) changed interface of getDevices functions
* (bluefox) changed interface of createChannel functions
* (bluefox) working on multi-host service
* (bluefox) fixed users cli
* (bluefox) implemented defaultNewAcl
* (bluefox) removed 0.10 and add 8 by tests
* (bluefox) fixed restart of adapters

## 1.1.2 (2017-07-13)
* (bluefox) Close sockets by default for external connects

## 1.1.1 (2017-06-29)
* (jens-maus) allowed redis connections via unix sockets by specifying host as e.g. '/var/run/redis/redis.sock' and setting port to 0. This should slightly improve performance on busy installations.
* (Apollon77) optimizations for permission handling

## 1.1.0 (2017-06-08)
* (bluefox) BREAKING Changes: For multi-host systems the user MUST explicit allow connections from other IPs in /opt/iobroker/iobroker-data/iobroker.json

```
"host": "127.0.0.1",
=>
"host": "0.0.0.0",
```

for objects (line 11)  and for states (line 21).

## 1.0.3 (2017-06-01)
* (bluefox) getHostInfo for new admin
* (bluefox) allowed using of files for certificates
* (bluefox) always install zwave with unsafe-perm option
* (apollon77) added handling for undefined
* (apollon77) uptime is a number only and no String/List/Array beside the fact that also with a number a "toString" should exist, or it's undefined because an old host is listed with no value ...

## 1.0.1 (2017-05-03)
* (bluefox) Change repository generation (not relevant for users)
* (bluefox) small change for install process (not relevant for users)

## 1.0.0 (2017-04-23)
* (bluefox) No big changes, just version
* (bluefox) removed warning about iDs
* (bluefox) fixed tests
* (bluefox) try to ignore npm error 1
* (bluefox) fixed possible error.
* (bluefox) create states with ack=true by default

## 0.17.2 (2017-03-25)
* (bluefox) do not store logs and messages and just publish it
* (bluefox) removed mochawsome

## 0.17.1 (2017-03-15)
* (bluefox) added stable repository
* (bluefox) fixed bug with user=>users (required for user rights)
* (bluefox) install discovery adapter too if exists at first start
* (bluefox) extend configuration with city, country and GPS coordinates
* (bluefox) send city and country in statistics and allow to disable it

## 0.16.2 (2017-03-08)
* (bluefox) fixed "iobroker passwd username"

## 0.16.1 (2017-02-27)
* (bluefox) use SHA256 instead of SHA1 (All passwords must be reset via "iobroker passwd username")
* (bluefox) changed cli commands for user: user add, user del, user set, user enable...
* (bluefox) replace letsencrypt with greenlock
* (bluefox) try to fix sha256 issue with node.js 0.10.x
* (bluefox) added uniti
* (Apollon77) changed reinstall.sh script
* (bluefox) added setStateChanged
* (bluefox) implemented event counters
* (bluefox) read values from cache if possible in adapter
* (bluefox) added parser adapter, smartmeter, fakeroku, wetty, fronius, Worx Landroid Rasenmäher
* (bluefox) fixed log sources
* (bluefox) fixed callbacks calls by setObjectNotExists
* (bluefox) fixed getForeignObjects
* (bluefox) write tests
* (Patrick) `adapter.namespace` now always int (was int or string mixed)
* (Patrick) _fixId better results for empty obj and string (return namespace + '.')
* (bluefox) small fixes for multi-host
* (bluefox) added getInstalledAdapter for autodiscovery

## 0.15.3 (2017-01-20)
* (bluefox) fixed of autoSubscribe
* (bluefox) no extra upload if install of adapters from GitHub

## 0.15.1 (2017-01-14)
* (bluefox) documentation of adapter
* (bluefox) support of autoSubscribe
* (bluefox) added `innogy-smarthome`, `vis-players`
* (bluefox) fixed error with `preserve` settings
* (bluefox) restart adapter immediately if desired
* (bluefox) support of web extensions

## 0.14.0 (2016-12-17)
* (bluefox) added debug information for logging
* (bluefox) removed occ
* (bluefox) added `mpd`, `icons-fatcow-hosting`
* (bluefox) updated node-schedule
* (bluefox) added cli command `show uuid`
* (bluefox) try to fix issue with npm3
* (bluefox) added console command `repo [name]`
* (bluefox) try to extract the information from local sources-dist.json it online not reachable
* (bluefox) added host remove
* (bluefox) install non enabled adapters
* (bluefox) install icons on backup too
* (bluefox) fixed some sporadic errors

## 0.13.3 (2016-11-26)
* (bluefox) support of getLocationOnDisk message for admin
* (bluefox) allowed upgrade to specific version, like adapter@0.1.0
* (bluefox) you can change any native parameter of instance with set
* (bluefox) added support of syslog (see iobroker.json to enable)
* (bluefox) added radar
* (bluefox) do not change title of instance by upload and update

## 0.13.2 (2016-11-04)
* (bluefox) fixed new installation

## 0.13.1 (2016-10-31)
* (bluefox) fixed renaming of host by start
* (bluefox) implemented auto-objects and auto-states for adapter
* (bluefox) recursive deletion of folders with objects.unlink
* (bluefox) support of tarballs as install path
* (bluefox) rename rpi to rpi2, homekit to homekit2
* (bluefox) added upnp
* (bluefox) fixed fileName of log file
* (bluefox) removed peerDependencies

## 0.13.0 (2016-10-21)
* (bluefox) fixed letsencrypt to use `fullchain.pem`
* (bluefox) fixed error with emitter
* (bluefox) fixed formatDate for russian month
* (bluefox) backup letsencrypt files too
* (bluefox) install missing adapters one after other and not parallel.
* (bluefox) let remove UUID to prepare images with ioBroker
* (bluefox) using peerDependencies
* (bluefox) rename host automatically if single host
* (bluefox) added write/read properties to alive variable
* (bluefox) fixed creation of package.json for npm 3
* (bluefox) try catch for parse of states
* (appolon77) added possibility to send messages with json
* (bluefox) updates some packages
* (bluefox) print node.js version at start
* (bluefox) force logger to use local time
* (appolon77) fixed multi instance messaging
* (bluefox) using peerDependencies
* (bluefox) rename host automatically if single host
* (bluefox) updated artnet
* (bluefox) added vis-canvas-gauges
* (bluefox) added rflink
* (bluefox) added foobar2000
* (bluefox) added mqtt client
* (bluefox) added lgtv
* (bluefox) added pushsafer

## 0.12.2 (2016-09-04)
* (bluefox) fixed read versions by multi-host
* (bluefox) added `owntracks`
* (bluefox) added `amazon-dash`
* (bluefox) control enabled for instance over system.adapter.NAME.INSTANCE.alive variable

## 0.12.1 (2016-09-02)
* (bluefox) fixed letsencrypt file

## 0.12.0 (2016-08-27)
* (bluefox) working on objects in redis
* (bluefox) added `botvac` adapter
* (bluefox) better multi-host
* (bluefox) fixed formatDate

## 0.11.3 (2016-08-24)
* (PArns) fixed upgrade of adapters
* (bluefox) updated `_design/xyz` by upgrade

## 0.11.2 (2016-08-13)
* (bluefox) fixed upgrade of adapters

## 0.11.1 (2016-07-30)
* (bluefox) fixed dependency if depend on js-controller

## 0.11.0 (2016-07-27)
* (bluefox) implemented auto-restart of adapters (expert mode)
* (bluefox) added rights check for getBinaryState/setBinaryState
* (bluefox) support of default ttl for sessions
* (bluefox) fixed custom setup
* (bluefox) fixed upload binary files
* (bluefox) fixed list of files in subdirectories

## 0.10.1 (2016-07-06)
* (bluefox) support of chained certificates
* (bluefox) added nut
* (bluefox) added vis-map

## 0.10.0 (2016-07-01)
* (bluefox) support of export and import
* (bluefox) activate redis for states
* (bluefox) fixed the installation of adapter with `singletonHost`
* (bluefox) issue event if state deleted (redis)
* (bluefox) fixed error with administrator users
* (bluefox) do not store repository if with errors
* (bluefox) fixed checkPassword and setPassword
* (bluefox) updated wrong SSL certificates
* (bluefox) added freemem state to host
* (bluefox) added milliseconds to formatDate
* (bluefox) updated tar.gz

* (bluefox) added fhem
* (bluefox) added netatmo
* (bluefox) added tankerkoenig
* (bluefox) added vis-history
* (bluefox) added homepilot
* (bluefox) added cloud

## 0.9.0 (2016-05-23)
* (bluefox) made from seconds the ms
* (bluefox) added console command "isrun"
* (bluefox) added `--timeout 5000`
* (bluefox) fixed small errors
* (bluefox) changed function formatValue
* (bluefox) fixed stop of scheduled adapters
* (bluefox) added "--logs" flag for adapter start (required by adapter debugging)
* (bluefox) made hostname configurable
* (bluefox) fixed update of adapters and settings

## 0.8.10 (2016-04-25)
* (bluefox) fixed restart script
* (bluefox) updated default certificates

## 0.8.9 (2016-04-23)
* (bluefox) do not handle exceptions in logger
* (bluefox) changed logger
* (bluefox) set valid mimeType for *.manifest
* (bluefox) added noolite adapter
* (bluefox) changed download script
* (bluefox) changed rename script
* (bluefox) added starline
* (bluefox) changed repository building
* (bluefox) added 'delete' objects
* (bluefox) changed behavior by exceptions
* (bluefox) workaround for DHCP delay
* (bluefox) fixed passwd command
* (bluefox) do not write error under Windows: "cannot delete log file"

## 0.8.8 (2016-02-29)
* (bluefox) replace winston with the latest module
* (bluefox) added syslog support
* (bluefox) fixed some LINT warnings
* (bluefox) added "host self" command (identical to "host this")
* (bluefox) fixed error with npm 3 if no node_modules directory found
* (bluefox) support of noCache flag
* (bluefox) fixed error if _data.json file broken
* (bluefox) support of file uploading: iobroker fileName /adapter/fileName

## 0.8.7 (2016-02-24)
* (bluefox) fixed getForeignObjects
* (bluefox) added telegram
* (bluefox) enabled OEM naming
* (bluefox) fixed small error if multi-host not available
* (bluefox) added reinstall script
* (bluefox) added vis-justgage adapter
* (bluefox) added `mysensors`

## 0.8.6 (2016-02-04)
* (bluefox) added text2command adapter
* (bluefox) fixed upload problem
* (bluefox) use node-schedule 1.0.0
* (bluefox) extend node node_modules/iobroker.js-controller/lib/buildRepository.js command

## 0.8.5 (2016-02-01)
* (bluefox) updated version of node-schedule to fix problem with Februar.2016
* (bluefox) updated socket.io version
* (bluefox) added logo image
* (bluefox) added buildRepository.js
* (bluefox) If desired, that adapter must be terminated
* (bluefox) use isFloatComma in formatValue
* (soef)    formatDate extended and formatValue added
* (soef)    formatDate extended to use seconds as duration
* (soef)    formatValue added to convert a value to a string with a thousand separator....
* (bluefox) added `homekit` and `miele`
* (bluefox) fixed upload of files

## 0.8.4 (2016-01-22)
* (bluefox) fixed version
* (bluefox) fixed log outputs

## 0.8.3 (2016-01-21)
* (bluefox) added commands like "npm start"
* (bluefox) check singletonHost one on host
* (bluefox) added memoryLimitMB for controller and adapters
* (bluefox) made install from NON-git sources possible again.
* (bluefox) added rpi, weatherunderground, chromecast, geofency, samsung, squeezebox, vcard, yamaha
* (husky-koglhof) occ und rpi Adapter
* (angelnu) visdebug - check for different adapter directories
* (bluefox) enabled install of icons-open-icon-library-png

## 0.8.2 (2015-12-14)
* (bluefox) fixed upgrade.

## 0.8.1 (2015-12-14)
* (bluefox) fixed permissions for administrator group, but not admin user.
* (bluefox) support of getHistory command and defaultHistory
* (bluefox) implemented "iobroker restart adapter"
* (bluefox) enabled write dependencies as an object
* (bluefox) removed directory adapter and move example to iobroker.template
* (bluefox) prepare support of syslog
* (bluefox) added ioBroker.sql
* (bluefox) added ioBroker.influxdb
* (bluefox) removed example adapter (it is replaced with iobroker.template)
* (bluefox) start of renaming of js-controller to enable branding

## 0.7.15 (2015-11-10)
* (bluefox) added command `visdebug`
* (bluefox) added flag `preserveSettings`
* (bluefox) added `vis-keyboard`
* (bluefox) fixed error with host rename
* (bluefox) fixed `sendTo` and `sendToHost` with callback.
* (bluefox) updated objects by upload of adapter (important for community adapters)
* (bluefox) added `vis-google-fonts`
* (bluefox) added support of quality in setState
* (bluefox) added adapter mobile

## 0.7.14 (2015-10-13)
* (bluefox) fixed restart under linux
* (bluefox) added wolf adapter to repository
* (smilingJack) increase timeout by update of repository
* (bluefox) fixed set --ssl
* (bluefox) added "connectTimeout" parameter to iobroker.json. Try to fix EADDRINUSE error under raspi.

## 0.7.13 (2015-09-30)
* (bluefox) added `vis-jqui-mfd`
* (bluefox) allowed to install direct from GitHub in admin
* (bluefox) added `vis-fancyswitch`, `vis-rgraph`
* (bluefox) fill state by createState even if no default value set
* (bluefox) added modbus

## 0.7.12 (2015-09-15)
* (bluefox) added terminal adapter
* (bluefox) implemented "iobroker url xxx"
* (bluefox) fixed restore
* (bluefox) fixed _failCounter entry in Adapters
* (bluefox) fixed log outputs

## 0.7.11 (2015-08-23)
* (bluefox) fixed installation of adapter

## 0.7.10 (2015-08-22)
* (bluefox) fixed first installation

## 0.7.9 (2015-08-20)
* (bluefox) fixed broker upgrade
* (bluefox) improve vis upload
* (bluefox) fixed adapter.deleteChannel
* (bluefox) use regex by deleting of channel or instance
* (bluefox) fixed delete instance errors
* (bluefox) added new console commands: set, host. To set settings of instance from console and change host name.

## 0.7.8 (2015-08-12)
* (bluefox) fixed error with node-red
* (bluefox) move setup files into directories

## 0.7.7 (2015-08-11)
* (bluefox) added harmony to repository

## 0.7.6 (2015-08-06)
* (bluefox) changed log file extension to .log
* (bluefox) enabled destroyDB, but check before if ioBroker is running
* (bluefox) updated packages
* (bluefox) added bars, plumbs, scenes

## 0.7.5 (2015-07-27)
* (bluefox) added `iobroker upload all` and `iobroker start all` commands
* (bluefox) fixed `iobroker package`
* (bluefox) made it possible to allow OBJECTS and STATES only on localhost
* (bluefox) added new adapter pushbullet
* (bluefox) fixed restart by installing.

## 0.7.4 (2015-07-19)
* (bluefox) fixed restartAdapters flag. (for `vis-metro` and co)
* (bluefox) added `vis-hqWidgets`
* (bluefox) added `vis-colorpicker`
* (bluefox) normalized paths in backup
* (bluefox) added better backup

## 0.7.3 (2015-07-12)
* (bluefox) added flot to repository
* (bluefox) added chmodFile for adapter
* (bluefox) implemented rm
* (bluefox) fixed permissions problem
* (bluefox) set permission by creation of file
* (bluefox) made possible upload of subtree
* (bluefox) fixed user name
* (bluefox) fixed update function

## 0.7.2 (2015-06-29)
* (bluefox) removed _failCounter from adapter list
* (bluefox) updated license

## 0.7.1 (2015-06-28)
* (bluefox) support of permissions
* (bluefox) fixed backup
* (bluefox) fixed error with noFileCache
* (bluefox) added unsubscribeForeignObjects to adapters
* (bluefox) added icon sets to repository
* (bluefox) implemented list: objets, states, instances, adapters
* (bluefox) support of "list hosts"
* (bluefox) verified version by install and start
* (bluefox) fixed error with dependencies
* (bluefox) fixed delete of logs
* (bluefox) fixed getPort function in adapter.

## 0.7.0 (2015-05-07)
* (bluefox) support of permissions

## 0.6.6 (2015-05-07)
* (bluefox) implemented daily rolling files.
* (bluefox) fixed addChannelToEnum, deleteChannelFromEnum, deleteChannel if no device name
* (bluefox) fixed "state set", "message" console commands
* (bluefox) fixed errors in adapter.js

## 0.6.5 (2015-04-27)
* (bluefox) added default certificates

## 0.6.4 (2015-04-17)
* (bluefox) optimize install call
* (bluefox) backup/restore

## 0.6.3 (2015-04-16)
* (bluefox) use system npm for update and install
* (bluefox) generate uuid as hash of MAC
* (bluefox) delete empty adaptors from repository

## 0.6.0 (2015-03-22)
* (bluefox) try to implement backup/restore
* (bluefox) support of `--install` flag for sayIt
* (bluefox) added `megad` to repository
* (bluefox) enabled subscribeStates() same as subscribeStates('*')
* (bluefox) replace "silent" mode with "install" mode

## 0.5.14 (2015-03-11)
* (bluefox) enabled silent mode

## 0.5.14 (2015-03-08)
* (bluefox) updated utils.js (silent mode)
* (bluefox) fixed error by setup.js

## 0.5.12 (2015-03-07)
* (bluefox) fixed error with sendTo('email')
* (bluefox) increase timeout for npm to 5000 ms

## 0.5.11 (2015-02-26)
* (bluefox) fixed function deleteDevice in adapter.js

## 0.5.10 (2015-02-26)
* (bluefox) do not start more times the scheduled task after a long sleep

## 0.5.9 (2015-02-21)
* (bluefox) fixed error with trimFifo (used for history adapter)
* (bluefox) use system "npm" by updating of js-controller

## 0.5.8 (2015-02-18)
* (bluefox) added start/stop/restart adapter from console.
* (bluefox) better wakeup of adapters.

## 0.5.7 (2015-01-14)
* (bluefox) added sayit adapter
* (bluefox) fixed clear of log file

## 0.5.4 (2015-01-27)
* (bluefox) fixed restart under Windows

## 0.5.5 (2015-01-30)
* (bluefox) added yr as npm
* (bluefox) extend adapter.js with formatDate

## 0.5.6 (2015-02-06)
* (bluefox) added simple-api

## 0.5.3 (2015-01-27)
* (bluefox) fixed log for restart

## 0.5.2 (2015-01-27)
* (bluefox) removed node-windows from dependencies

## 0.5.1 (2015-01-26)
* (bluefox) fixed log
* (bluefox) show npm version and not git version
* (bluefox) use npm packet to install and not the exec npm

## 0.5.0 (2015-01-23)
* (bluefox) made it possible to install ioBroker with "npm install iobroker"

## 0.4.6 (2015-01-21)
* (bluefox) added developing flag "noFileCache" to do not cache web files.
* (bluefox) improve "adapter.getPort" on Windows.
* (bluefox) create iobroker.sh with 0777 by install

## 0.4.5 (2015-01-20)
* (bluefox) fixed problem with no objects after "setup" started

## 0.4.4 (2015-01-20)
* (bluefox) move "data" directory by "npm install" to `../../iobroker-data`

## 0.4.3 (2015-01-18)
* (bluefox) restart objects socket if some exception occurs

## 0.4.2 (2015-01-14)
* (bluefox) fixed error in objectsInMemClient and objectsInMemServer

## 0.4.1 (2015-01-10)
* (bluefox) fixed first setup

## 0.4.0 (2015-01-10)
* (bluefox) support of multiple hosts

## 0.3.17 (2015-01-10)
* (bluefox) fixed problem with "hosts are not shown in admin"

## 0.3.16 (2015-01-09)
* (bluefox) support of multiple hosts

## 0.3.15 (2015-01-09)
* (bluefox) "chmod 777 * -R /opt/iobroker" => "chmod 777 -R /opt/iobroker"

## 0.3.14 (2015-01-09)
* (bluefox) fixed error update of js-controller under linux/osx

## 0.3.13 (2015-01-08)
* (bluefox) fixed error with publish/subscribe

## 0.3.12 (2015-01-07)
* (bluefox) support of "onlyWWW" flag

## 0.3.11 (2015-01-06)
* (bluefox) fixed error if state is null or undefined
* (bluefox) store fifos from states in file

## 0.3.10 (2015-01-06)
* (bluefox) support of file manager in vis

## 0.3.9 (2015-01-04)
* (bluefox) try to fix update of controller

## 0.3.8 (2015-01-04)
* (bluefox) fixed error with subscribes
* (bluefox) fixed error with extendObject
* (bluefox) fixed error with delete adapter
* (bluefox) fixed error in deleteChannelFromEnum

## 0.3.7 (2015-01-03)
* (bluefox) fixed upload problem

## 0.3.6 (2015-01-03)
* (bluefox) fixed package.json

## 0.3.1 (2015-01-02)
* (bluefox) enabled npm install

## 0.3.0 (2014-12-28)
* (bluefox) no redis anymore

## 0.2.9 (2014-12-20)
* (bluefox) fixed problem with restart controller
* (bluefox) check flag supportStopInstance before send signal to adapter

## 0.2.8 (2014-12-20)
* (bluefox) fixed problem with upgrade adapter

## 0.2.7 (2014-12-19)
* (bluefox) fixed problem with upload adapter

## 0.2.6 (2014-12-19)
* (bluefox) implemented getConfigKeys in redis.
* (bluefox) new running mode: `once`

## 0.2.5 (2014-12-14)
* (bluefox) enabled start of `no-daemon` adapters like `rickshaw` or `vis`.

## 0.2.4 (2014-12-10)
* (bluefox) fixed delObject function
* (bluefox) removed unused log message

## 0.2.3 (2014-12-08)
* (bluefox) optimize start/stop/restart.

## 0.2.2 (2014-12-06)
* (bluefox) fixed error in redis.

## 0.2.1 (2014-12-06)
* (bluefox) fixed error in redis.

## 0.2.0 (2014-12-04)
* (bluefox) removed couchDB and store everything in redis.

## 0.1.6 (2014-11-29)
* (bluefox) use npm to install some adapters.

## 0.1.5 (2014-11-26)
* (bluefox) fixed log in controller.js one more time

## 0.1.4 (2014-11-26)
* (bluefox) fixed log in controller.js

## 0.1.3 (2014-11-24)
* (bluefox) fixed some errors and add restart.js

## 0.1.2 (2014-11-24)
* (bluefox) fixed messageboxes

## 0.1.1 (2014-11-23)
* (bluefox) fixed log output in admin.

## 0.1.0 (2014-11-22)
* (bluefox) new naming concept. No children and parents set extra.

## 0.0.37 (2014-11-16)
* (bluefox) fixed adapter.js
* (bluefox) call `chmod +x iobroker` after upgrade of controller

## 0.0.36 (2014-11-15)
* (bluefox) fixed adapter.js

## 0.0.35 (2014-11-09)
* (bluefox) added logging to controller

## 0.0.34 (2014-11-08)
* (bluefox) create restore/backup (from console)

## 0.0.33 (2014-11-04)
* (bluefox) support of node-red as adapter and defined exit codes for errors

## 0.0.32 (2014-11-04)
* (bluefox) support of node-red as adapter

## 0.0.31 (2014-11-02)
* (bluefox) fixed error with binary states

## 0.0.30 (2014-11-01)
* (bluefox) fixed error in "support of listDevices for configuration"

## 0.0.29 (2014-10-30)
* (bluefox) (bluefox) fixed creatChannel for adapter

## 0.0.28 (2014-10-30)
* (bluefox) support of listDevices for configuration

## 0.0.27 (2014-10-30)
* (bluefox) check common.os (e.g. to install adapter only on linux)
* (bluefox) support of common.install adapter settings.

## 0.0.26 (2014-10-25)
* (bluefox) changed state names to 'io.*'

## 0.0.25 (2014-10-24)
* (bluefox) show version in log

## 0.0.24 (2014-10-22)
* (bluefox) fixed dependencies of packets

## 0.0.22 (2014-10-20)
* (bluefox) fixed error in adapter.js

## 0.0.21 (2014-10-19)
* (bluefox) store repository in the DB

## 0.0.20 (2014-10-19)
* (bluefox) changed example adapter for emitEvent
* (bluefox) support of certificates
* (bluefox) fixed names for states

## 0.0.19 (2014-10-02)
* (bluefox) fixed add/delete adapter
* (bluefox) fill source-dist.json with grunt
* (bluefox) call "npm install" after adapter updated

## 0.0.18 (2014-09-27)
* (bluefox) new concept of updates and repositories

## 0.0.17 (2014-09-04)
* (hobbyquaker) trimFifo calls callback with trimmed data
* (hobbyquaker) fixed instance restart

## 0.0.16 (2014-08-22)
* (hobbyquaker) admin-ui: enums
* (hobbyquaker) admin-ui: ...
* (hobbyquaker) fixes

## 0.0.15 (2014-08-17)
* (hobbyquaker) admin-ui: adapter-settings
* (hobbyquaker) admin-ui: add instance
* (hobbyquaker) admin-ui: cmd execution

## 0.0.14 (2014-08-11)
* (bluefox) adapter admin: https
* (bluefox) adapter admin: auth
* (bluefox) admin-ui: user and group management
* (hobbyquaker) fixes
* (hobbyquaker) added adapter cul to sources-dist.json

## 0.0.13 (2014-07-31)
* (hobbyquaker) new object types user and group
* (hobbyquaker) iobroker setup: create user and group admin. Default password: iobroker

## 0.0.12
* (hobbyquaker) setup.js fixes
* (hobbyquaker) setup.js create multiple system objects

## 0.0.11
* (hobbyquaker) admin ui: instances

## 0.0.10
* (hobbyquaker) refactoring controller.js and setup.js
* (hobbyquaker) iobroker.js command line options
* (hobbyquaker) iobroker with shebang (needs chmod +x)
* (hobbyquaker) added `dbdump.js`
* (hobbyquaker) fixes and other stuff...

## 0.0.9
* (hobbyquaker) Javascript Script Engine
* (bluefox) Gruntfile.js
* (bluefox) SCHEMA.md

## 0.0.8
* (hobbyquaker) ctrl: instance mode schedule
* (hobbyquaker) iobroker.js add: set instanceObjects (new attribute in io-package.json)
* (hobbyquaker) added meta attribute to sources.json
* (hobbyquaker) added adapter yr to sources.json

## 0.0.7
* (hobbyquaker) fixed Admin UI - handle IDs with spaces

## 0.0.6
* (hobbyquaker) download adapters via `iobroker.js add <adapter-name>` (has to be defined in conf/sources.json)
* (hobbyquaker) automatically install node dependencies on `iobroker.js add`
* (hobbyquaker) restructuring
* (hobbyquaker) history adapter
* (hobbyquaker) renamed adapter web to admin (this adapters purpose is to do only the admin-ui)
* (hobbyquaker) renamed adapter legacy to web (this adapter should provide a ccu.io-like webserver for easy porting of dashui, scriptgui, yahui, ...)
* (hobbyquaker) renamed adapter dummy to example

## 0.0.5
* (hobbyquaker) hm-rpc Adapter checks Datapoint-Type and warns if readonly
* (hobbyquaker) Admin-UI - gridStates update on stateChange

## 0.0.4
* (hobbyquaker) hm-rega Adapter
* (hobbyquaker) ctrl restarts crashed adapters automatically

## 0.0.3
* (hobbyquaker) Adapter web
* (hobbyquaker) Admin UI

## 0.0.2
* (hobbyquaker) Installation/instancing of adapters via `iobroker.js add`
* (hobbyquaker) Adapter command line param instead of IPC
* (hobbyquaker) Config-file iobroker.json

## 0.0.1
* (hobbyquaker) first release
