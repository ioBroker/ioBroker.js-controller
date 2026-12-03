# Audit log

Every host records what happened to the adapters installed on it and to the instances it runs: installations,
upgrades, downgrades and deletions of adapters (and of the js-controller itself), and instances that were created,
deleted, enabled, disabled, moved to another host or reconfigured, with the changed settings.

It answers "what changed, and when?" after an update went wrong or an instance behaves differently since yesterday,
and it keeps the settings of a deleted instance, so that they can be looked up afterwards.

## How changes are found

The host does not hook into `iobroker install`, admin or any other tool. It watches the objects themselves:

- `system.host.<host>.adapter.<name>` — the adapter as installed on this host (`common.installedVersion`,
  `common.installedFrom`)
- `system.adapter.<name>.<n>` — the instances whose `common.host` is this host

So every way of changing them is logged: admin, the CLI on this or another host, a script, the automatic upgrade of
adapters, a restore.

Changes made while the controller was not running (an `iobroker upgrade` with the host stopped, a restore) are found
on the next start: the host keeps a snapshot of what it saw last and compares it with the objects. The same happens
after the connection to the objects DB came back. These entries have `offline: true`, and only the net change is
visible: an instance changed three times while the host was stopped is one entry, and an adapter installed and
deleted again while the host was stopped is none. The first start with the audit log logs nothing — it only takes the
snapshot.

A compact group controller keeps no log; its host does.

## Where it is stored

In the file storage of the objects DB, under the meta object `system.auditLog`, one folder per host:

```
system.auditLog/
  <host>/
    2026-11-30.jsonl   the entries of a day (UTC), one JSON object per line, oldest first
    2026-12-01.jsonl
    snapshot.json      what the host saw last, to find offline changes - internal, its format may change
```

The files belong to `system.user.admin` and the group `system.group.administrator` and are created with the rights
`0x660`: only administrators can read them, and only they can list the folders. Being in the objects DB, the log is
part of every backup and is the same on every host of a multihost installation.

To read it:

- from an adapter or a web UI (as admin does): `readDir('system.auditLog', '<host>')` for the days, then
  `readFile('system.auditLog', '<host>/<day>.jsonl')`
- from the command line: `iobroker file read /system.auditLog/<host>/2026-11-30.jsonl ./audit.jsonl`

Entries are collected for a second before they are written, so that e.g. an adapter deleted with all its instances is
one write.

## Entries

Each line is an `ioBroker.AuditLogEntry` (see `@iobroker/types`):

| Attribute               | Meaning                                                                                                                                                                                   |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ts`                    | When it happened, ms since 1970. For an offline entry the `ts` of the object if it is plausible, otherwise when it was found                                                              |
| `event`                 | What happened, see below                                                                                                                                                                  |
| `host`                  | The host that logged it                                                                                                                                                                   |
| `adapter`               | The adapter, `js-controller` for the controller                                                                                                                                           |
| `instance`              | The instance, e.g. `mqtt.0`                                                                                                                                                               |
| `from`, `user`          | Who wrote the object (`from` and `user` of the object), e.g. `system.adapter.admin.0` and `system.user.admin`. Not known for a deletion                                                   |
| `offline`               | `true` if the change was made while the controller did not run or was not connected                                                                                                       |
| `version`               | The version installed now. For an instance: the version of the adapter it has (`common.version`), the one its settings belong to - for `instanceDeleted` and `instanceMoved` the last one |
| `previousVersion`       | The version installed before                                                                                                                                                              |
| `installedFrom`         | Where it was installed from now, e.g. `iobroker.mqtt@6.1.2` or a GitHub URL                                                                                                               |
| `previousInstalledFrom` | Where it was installed from before                                                                                                                                                        |
| `toHost`                | The host an instance moved to                                                                                                                                                             |
| `fromHost`              | `instanceMoved` logged by the new host: the host the instance left                                                                                                                        |
| `overridden`            | `instanceMoved` logged by the new host: the checks a move with `--force` overrode, e.g. another installed version of the adapter                                                          |
| `changes`               | The changed settings, see below                                                                                                                                                           |
| `settings`              | The settings of a deleted instance: `{ common, native }`, secrets replaced by `***`                                                                                                       |

### Events

| Event                                        | When                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `adapterInstalled`                           | An adapter was installed on this host                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `adapterUpgraded`, `adapterDowngraded`       | Another version was installed. A version semver cannot read counts as an upgrade                                                                                                                                                                                                                                                                                                                                                                                                  |
| `adapterSourceChanged`                       | The same version was installed from another source, e.g. a GitHub branch instead of npm                                                                                                                                                                                                                                                                                                                                                                                           |
| `adapterDeleted`                             | An adapter was deleted from this host (`iobroker del`, or admin)                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `controllerUpgraded`, `controllerDowngraded` | The js-controller of this host was upgraded or downgraded, pre-releases included                                                                                                                                                                                                                                                                                                                                                                                                  |
| `instanceCreated`                            | An instance was created on this host                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `instanceAdded`                              | An instance was found on the start that was not there before: created, or moved here, while the host was stopped                                                                                                                                                                                                                                                                                                                                                                  |
| `instanceDeleted`                            | An instance was deleted, with its last `settings`                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `instanceEnabled`, `instanceDisabled`        | An instance was enabled or disabled                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `instanceMoved`                              | An instance was moved to `toHost`. Logged by the host it left. A move with `iobroker move` or the host command `moveInstance` is logged by the new host as well, with `fromHost`, and with what `--force` overrode in `overridden`                                                                                                                                                                                                                                                |
| `instanceChanged`                            | Settings of an instance were changed, see `changes`                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `instanceRestarted`                          | The object of an enabled instance was written again without a change of its settings, which restarts the instance: the restart button of admin, `iobroker restart <instance>`, `restart_instance` of MCP, a script. Only while the settings are logged (otherwise a changed setting looks the same), and not when the version of the instance changed (the upgrade of the adapter is logged). A restart after a crash or by `restartSchedule` changes no object and is not logged |

A change that disables an instance and changes its settings at once is two entries.

### Who made a change

`from` and `user` are those of the object after the change, as the writer set them:

- an adapter or admin: the instance, e.g. `system.adapter.admin.0`, and the user it acts for. The MCP server marks
  what it writes with `.mcp`, e.g. `system.adapter.web.0.mcp`
- the CLI: `system.host.<host>.cli`. For a command sent to the host with `cmdExec` (installing, upgrading, adding or
  deleting in admin or over MCP) the host tells the CLI who sent it, and the CLI writes that instead: the sending
  instance, or a part of it it names in the message as `from` (`system.adapter.web.0` may name
  `system.adapter.web.0.mcp`, not another instance), and the user it names as `user`. The host passes them in the
  environment variables `IOB_CLI_FROM` and `IOB_CLI_USER`
- the controller itself: `system.host.<host>`, without a user

### Changed settings

`changes` lists every changed setting by its path, `old` and `new` being the values before and after; a setting that
was added has no `old`, one that was removed no `new`:

```json
{
    "ts": 1796032025751,
    "event": "instanceChanged",
    "host": "pi",
    "adapter": "mqtt",
    "instance": "mqtt.0",
    "from": "system.adapter.admin.0",
    "user": "system.user.admin",
    "changes": [
        { "path": ["native", "port"], "old": 1883, "new": 1884 },
        { "path": ["common", "loglevel"], "old": "info", "new": "debug" }
    ]
}
```

- `native` is compared completely. Objects are compared attribute by attribute, arrays as a whole, so that `old` can
  be written back at its path.
- Of `common`, only what a user configures is compared: `loglevel`, `schedule`, `restartSchedule`, `memoryLimitMB`,
  `compactGroup`, `runAsCompactMode`, `tier`, `nodeProcessParams`, `titleLang` and `logTransporter`. What comes from
  `io-package.json` (version, titles, news, ...) changes with every upgrade and is left out; `enabled` and `host` have
  their own events.
- A value larger than 16 KB is not written: the change is `{ "path": [...], "tooLarge": true }`.

### Secrets

The attributes listed in `encryptedNative` and `protectedNative` of an adapter are never written to the log, neither
in plain text nor encrypted. A changed secret is `{ "path": ["native", "password"], "secret": true }`; in the
`settings` of a deleted instance it is `***`.

To tell whether a secret changed, the snapshot keeps a keyed hash of it (HMAC-SHA256 with the secret of the
installation from `system.config`, of the decrypted value, so that a new encryption of the same password is no
change). Attributes below an array (`devices.token`) are masked in every element.

## Settings

In `iobroker.json` of each host:

```json
"auditLog": {
    "enabled": true,
    "settings": true,
    "retentionDays": 365
}
```

| Setting         | Default | Meaning                                                                                                                                                                  |
| --------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `enabled`       | `true`  | Keep the audit log at all                                                                                                                                                |
| `settings`      | `true`  | Log the changed settings (`instanceChanged`, `settings` of `instanceDeleted`). Off: the events are logged, the values are not, and the snapshot keeps no settings either |
| `retentionDays` | `365`   | The files of older days are deleted: on the start, and at most once a day when entries are written. `0` keeps them forever                                               |

When `settings` is switched on again, the settings changed in the meantime are not logged, because there is nothing to
compare them with: the next start only takes them into the snapshot, and the changes after it are logged.

The changes take effect on the next start of the controller.
