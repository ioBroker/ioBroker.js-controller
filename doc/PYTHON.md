# Adapters written in Python

Up from js-controller 8, an adapter may be written in Python instead of JavaScript. This document
is the contract between the three parties involved. It describes what the controller does and what
it expects — everything an SDK or the `py-controller` adapter builds on should be checked against
this page, not against the controller sources.

**The division of labour:**

- **js-controller** starts, supervises and stops Python adapter processes exactly the way it does
  Node.js adapters. It never creates or modifies Python environments — it only checks whether one
  is there.
- **py-controller** (a regular adapter) owns the Python environments: it creates the virtual
  environment, resolves and installs dependencies, and rebuilds environments that have fallen
  behind. It watches for instances the controller refused to start and triggers their restart once
  the environment is ready.
- **The Python SDK** (used by the adapter code itself) talks to the states and objects databases
  directly and implements the adapter-side conventions described below.

## Asking whether the controller can do this

The capability is announced as the feature flag **`CONTROLLER_PYTHON_ADAPTERS`**, so an adapter or
a UI can find out before it offers something that will not work:

```js
if (adapter.supportsFeature('CONTROLLER_PYTHON_ADAPTERS')) {
    // this controller understands common.platform "Python"
}
```

From a browser — admin and anything else built on `@iobroker/socket-client` — the same question is
`await socket.checkFeatureSupported('CONTROLLER_PYTHON_ADAPTERS')`, and from another host
`sendToHost(host, 'checkFeatureSupported', 'CONTROLLER_PYTHON_ADAPTERS')`.

What the flag says is that **this controller implements the Python start path** described here: it
recognises the platform, checks the environment, spawns the interpreter and supervises the process.
It is a statement about the controller, in the same sense as every other feature flag, and it is
deliberately not a statement about the host:

- It does not promise that Python is installed. That is per-host, changes without the controller
  being restarted, and is answered by py-controller.
- It does not promise that an environment has been built for a given adapter. That is per-adapter,
  and py-controller reports it — an instance whose environment is missing is refused with a message
  saying so.
- It does not promise that the database configuration allows it. A database on a unix socket
  cannot be passed to a Python adapter yet (see
  [How an instance is started](#how-an-instance-is-started)), and such an instance is refused with
  that reason at start.

So: use the flag to decide whether Python adapters are a thing on this system at all — whether to
show them in a list, whether to offer the platform in a wizard. Use the objects and states
py-controller maintains to decide whether a particular instance can run right now.

## Declaring a Python adapter

In `io-package.json`:

```json
{
    "common": {
        "platform": "Python",
        "mode": "daemon",
        "dependencies": [{ "js-controller": ">=8.0.2" }, { "py-controller": ">=0.1.0" }]
    }
}
```

In `package.json`:

```json
{
    "main": "python/pyexample/__main__.py"
}
```

- `common.platform: "Python"` is what selects the Python start path. The default
  `"Javascript/Node.js"` keeps everything exactly as it was. (The controller compares the value
  case-insensitively, because the field is hand-written and wrong casing already exists in the
  wild; the schema only accepts the exact spelling.)
- `main` in `package.json` names the start file, as for a Node.js adapter, and must follow the
  layout `python/<module>/__main__.py`. The controller starts the module with `python -m <module>`
  from the adapter's `python/` directory — started by module rather than by file path, because a
  file started directly is not part of a package and its relative imports fail. Nested packages
  (`python/a/b/__main__.py`) are rejected. A missing or malformed `main` is logged when the
  instance is started, and the instance is not started.
- `common.main` is **not** read for a Python adapter: it is deprecated for every adapter, and there
  is no fallback to it. Up to js-controller 8.0.1 the controller took the start file from
  `common.main` instead, so a Python adapter that drops it needs js-controller 8.0.2 or newer.
- **`common.dependencies` must list `py-controller`.** Every Python adapter needs it, and it is a
  hard requirement rather than a convenience: the controller only ever *checks* for an environment,
  so without py-controller none is ever built and the instance is never started — it just logs
  `Python environment is missing … Install the "py-controller" adapter`. It belongs in
  `dependencies` (same host) and not in `globalDependencies` (any host), because the environment is
  host-local state, exactly like `node_modules`. See [The environment on disk](#the-environment-on-disk).
- **All Python code, and `pyproject.toml` with it, live in the adapter's `python/` directory.** That
  directory is the Python package: py-controller builds the environment by running its installer
  with `python/` as the working directory and hashes `python/pyproject.toml` to notice dependency
  changes. A manifest in the adapter's root is not found, and the environment build fails before it
  starts. The layout is therefore:

  ```text
  iobroker.<name>/
  ├── io-package.json
  ├── package.json
  └── python/
      ├── pyproject.toml       # dependencies and build backend
      └── <module>/
          └── __main__.py      # main of package.json points here
  ```

  `pyproject.toml` must declare a `[build-system]`. Without one the installer falls back to
  setuptools' legacy auto-discovery, which decides what the package contains by guessing.
- Adapters are still distributed as npm packages (`iobroker.<name>`) and installed the usual way;
  the `python/` directory simply ships inside the package.

The `io-package.json` schema enforces for Python adapters: `main` must be absent (the start file
is `main` of `package.json`, which this schema cannot see), `compact` must not be `true`, and
`nodeProcessParams` must be absent. The following
`common` attributes are meaningless for Python and ignored (or rejected by the schema):

| Attribute                                     | Why                                                                                                                                                                                                                                                                                     |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `compact`, `compactGroup`, `runAsCompactMode` | Compact mode loads an adapter into a running Node.js process. A mistakenly set `compact: true` is cleared with a warning before anything reads it.                                                                                                                                      |
| `nodeProcessParams`                           | Arguments for the Node.js runtime.                                                                                                                                                                                                                                                      |
| `engines.node` (package.json)                 | The Python equivalent, `requires-python` in `pyproject.toml`, is enforced by the tool that builds the environment.                                                                                                                                                                      |
| `mode: "extension"`                           | Web extensions are loaded into the Node.js process of the hosting web server. Not rejected by the schema, because running extensions out of process (over an internal socket) is a possible later addition — the controller refuses to start such an instance with a clear log message. |

`common.memoryLimitMB` currently has no effect either — it translates to a V8 heap flag.

## The environment on disk

Each Python adapter gets **one environment per adapter** (not per instance) below the data
directory:

```text
<iobroker-data>/py/<adapterName>/
├── venv/                  # the virtual environment
│   └── bin/python         # Scripts/python.exe on Windows
└── environment.json       # stamp written by py-controller
```

`environment.json` records what the environment was built for:

```json
{
    "adapterVersion": "1.2.3",
    "dependencyHash": "…",
    "builtAt": "2026-08-31T12:00:00Z",
    "pythonVersion": "3.12.4"
}
```

- `adapterVersion` (required) — `common.version` of the adapter the environment was built for.
- `dependencyHash` (optional) — hash over `python/pyproject.toml`, so dependency edits without a
  version bump are noticed too.
- `builtAt`, `pythonVersion` (optional) — informational.

Before starting an instance, the controller checks that the interpreter exists and that
`adapterVersion` matches the installed `common.version`. If the environment is missing or stale,
the instance is **not** started and the reason is logged — that log line is py-controller's signal
to build or rebuild the environment and then restart the instance. An environment without a stamp
file is accepted as-is (environments built by hand or before the stamp existed) and left to
py-controller to bring up to date.

The environment is host-local state like `node_modules`: `iobroker del <adapter>` removes it
together with the npm package, and it is not part of backups — after a restore, py-controller
rebuilds it.

## How an instance is started

```text
<venv>/python -u -m <module> --instance <n> --loglevel <level>
```

- Working directory: the adapter's `python/` directory.
- `-u` disables Python's output buffering, so forwarded log lines arrive when they are written.
- The command line carries **no credentials**. Database connection settings are passed through the
  environment instead, because `/proc/<pid>/cmdline` is readable by every user on the machine
  while the environment of a running process is not:

| Variable                               | Content                                                                                                                                                        |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `IOB_STATES_HOST` / `IOB_OBJECTS_HOST` | Database host                                                                                                                                                  |
| `IOB_STATES_PORT` / `IOB_OBJECTS_PORT` | Database port                                                                                                                                                  |
| `IOB_STATES_TYPE` / `IOB_OBJECTS_TYPE` | `redis`, `file` or `jsonl` — for `file`/`jsonl` the controller itself serves the Redis protocol on the given port, so the SDK always speaks the Redis protocol |
| `IOB_STATES_DB` / `IOB_OBJECTS_DB`     | Redis database number (only when configured)                                                                                                                   |
| `IOB_STATES_PASS` / `IOB_OBJECTS_PASS` | Redis password (only when one is configured)                                                                                                                   |
| `IOB_STATES_SENTINELS` / `IOB_OBJECTS_SENTINELS` | `host:port,host:port` — the sentinels, **instead of** `…_HOST` and `…_PORT` (only for a Sentinel setup). An IPv6 literal is bracketed: `[::1]:26379` |
| `IOB_STATES_SENTINEL_NAME` / `IOB_OBJECTS_SENTINEL_NAME` | Name of the master group, `mymaster` unless configured otherwise                                                                  |
| `IOB_INSTANCE`                         | Instance number, e.g. `0`                                                                                                                                      |
| `IOB_LOGLEVEL`                         | Log level for this instance (only when configured); the instance level `off` is passed as `error`, also in `--loglevel`                                        |

The SDK must read these variables instead of parsing `iobroker.json`. The database, instance and
log-level `IOB_*` variables listed above are cleared from the controller's inherited environment
before configured values are set, so those settings are decided by the configuration alone.

**Redis Sentinel.** A redundant installation has no fixed database address, so there is nothing
to put in `…_HOST` and `…_PORT`: the sentinels are passed instead, and the SDK asks them for the
master whenever it connects. A failover therefore reaches an adapter as a dropped connection — its
pumps reopen it and replay their subscriptions, so nothing has to be restarted. Sentinels with
their own password are not supported on either side; js-controller passes ioredis a `password` and
no `sentinelPassword`.

This needs the Python SDK **0.9.0**. An environment built with an older one has no idea what these
two variables mean, finds no `…_PORT`, falls back to reading `iobroker.json` and fails there — so
on a Sentinel installation such an environment has to be rebuilt once (py-controller,
"Rebuild environments").

**Limitations:** A database on a **unix socket** (port `0`, host being the socket's path) cannot
be expressed through these variables yet. Redis **TLS** configurations cannot be expressed either,
because the environment does not carry their CA/key/cert settings. The controller refuses to start
Python adapters for either configuration and logs the reason.

All `common.mode` values except `extension` behave as for Node.js adapters: `daemon` is kept
running, `schedule` is started by CRON, `once` runs on start and on configuration changes
(`allowInit`).

## Logging

A Node.js adapter logs exclusively through the states database and its process output is
discarded. For Python both output streams are captured instead of discarded, because `print()` and
libraries writing to stdout, as well as tracebacks and the `logging` module's default handler on
stderr, would otherwise be lost:

- **stdout** → controller log at level `info`, prefixed with the instance id
- **stderr** → controller log at level `error`

Output is re-assembled into whole lines before logging (a traceback must not arrive torn across
log entries), and whatever is still buffered when the process exits is flushed to the log.

This forwarding is a safety net, not the logging mechanism. A well-behaved adapter logs through
the states database (`log.<hostname>` conventions) like a Node.js adapter does, honouring
`IOB_LOGLEVEL`.

## Stopping, exit codes, restarts

The stop protocol is the same as for Node.js adapters and is driven through the state
`system.adapter.<name>.<instance>.sigKill`:

1. When the controller starts a `daemon` instance, it sets `sigKill` to the process PID
   (`ack: true`). The SDK **must subscribe** to this state. If its value ever differs from the
   process's own PID, another supervisor took over and the adapter must exit.
2. To stop an instance, the controller sets `sigKill` to `-1` (`ack: false`). The adapter is
   expected to shut down gracefully on its own.
3. If the process has not exited after `common.stopTimeout` milliseconds (default 1000), it is
   killed with `SIGKILL`. Adapters that need longer to shut down declare a larger `stopTimeout`.
4. Alternatively an adapter can declare `common.supportedMessages.stopInstance` and receive a
   `stopInstance` message through the messagebox instead.

Exit codes the controller gives meaning to (from `EXIT_CODES` in
`@iobroker/js-controller-common-db`):

| Code | Name                            | Controller reaction                                                                                                                                                                              |
| ---- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 0    | `NO_ERROR`                      | For `schedule`/`once`: normal end. An enabled `daemon` is restarted after 30 s (a daemon is not supposed to exit).                                                                               |
| 6    | `UNCAUGHT_EXCEPTION`            | Restarted, and counted towards restart-loop detection: three such exits without 10 quiet minutes in between stop further restarts. The SDK should exit with this code on an unhandled exception. |
| 11   | `ADAPTER_REQUESTED_TERMINATION` | Planned stop, instance is **not** restarted.                                                                                                                                                     |
| 156  | `START_IMMEDIATELY_AFTER_STOP`  | Instance is restarted after 1 s.                                                                                                                                                                 |

Every other exit code of an enabled daemon also leads to a restart. (`ADAPTER_REQUESTED_REBUILD` =
13 triggers an `npm rebuild` of native Node.js modules and is meaningless for Python.)

Telemetry (`alive`, `connected`, `uptime` etc.) is written by the SDK the same way the Node.js
adapter framework does; process-level CPU/memory monitoring by the controller works on the PID and
needs nothing from the adapter. The two states that only mean something on V8 — `memHeapUsed` and
`memHeapTotal` — are not created for a Python instance at all; `eventLoopLag` is, and says `asyncio`
rather than Node.js.

## Blocking the event loop

The SDK runs every hook and every call of an adapter in **one asyncio event loop**. Whatever blocks
that loop stops everything else in the process for as long as it blocks, including what the
controller relies on:

- The heartbeat stops. `alive`, `connected` and the other status states are written every 15 s
  and expire after 25 s, so a loop blocked for longer makes admin show the instance as not
  running, while its process is plainly there. `eventLoopLag` is what names that cause afterwards.
- `sigKill` is not answered. A stop requested while the loop is blocked is not seen, the process
  is killed with `SIGKILL` after `common.stopTimeout`, and `on_unload()` never runs.
- Messages (`sendTo`) and state changes are not delivered until the loop runs again.

Typical culprits are synchronous libraries: `requests`, `time.sleep()`, serial or socket reads
without timeout, long computations. They belong in a thread, with
`await asyncio.to_thread(func, *args)`, or are replaced by their asyncio counterparts
(`aiohttp`/`httpx`, `asyncio.sleep()`).

The SDK itself is **not thread-safe**. Code running in another thread — a function handed to
`asyncio.to_thread()`, or a callback a library calls from its own thread (MQTT clients, serial
readers, BLE stacks) — must not call SDK methods directly. It returns its result to the loop, or
hands the call over with `asyncio.run_coroutine_threadsafe(coro, loop)` or
`loop.call_soon_threadsafe(...)`.

## Messaging (`sendTo`)

There is no IPC channel between the controller and a Python adapter process (nothing is ever sent
over one for Node.js adapters either). `sendTo` messages travel through the states database: the
SDK subscribes to `messagebox.system.adapter.<name>.<instance>` and answers to the messagebox of
the sender. Declare `common.messagebox` / `common.supportedMessages` as usual.

## ACL — what the SDK must implement

ioBroker access control is **not** enforced by the databases; it is enforced cooperatively by the
client libraries (in the JS stack: the objects client and the adapter framework). A Python adapter
talks to the databases directly, so the SDK has the same abilities — and the same obligations — as
the JS libraries:

1. **Stamp new objects with the default ACL.** `system.config.common.defaultNewAcl` defines owner,
   group and permission bits for newly created objects. The JS objects client applies it (and
   tracks changes to it via a subscription on `system.config`); an SDK that creates objects
   without an `acl` produces objects that admin displays and treats differently.
2. **File rights.** If the SDK offers `readFile`/`writeFile` style APIs, the permission checks the
   JS client performs (`acl.file` of the corresponding meta object) are its job too.
3. **User-scoped operations.** If a Python adapter executes requests on behalf of a user (the way
   web or admin do), the SDK needs an equivalent of the adapter framework's
   `calculatePermissions` — resolving the user's groups and checking the requested operation
   against object/state ACLs before performing it.

   Implemented since SDK 0.9.0: every command that reads or writes takes an optional `user`, and
   `iobroker.permissions` mirrors `calculatePermissions`, `_checkState`, `checkObject` and
   `checkFile` — including the rule js-controller 7.2.3 had to fix for states, that members of
   `system.group.administrator` are not restricted by an ACL. A refused operation raises
   `PermissionDenied`. Without a `user` nothing is checked, which is the same position a Node.js
   adapter is in when it acts as itself.

None of this makes the process less privileged: like every Node.js adapter, a Python adapter holds
full database credentials. The ACL layer is about behaving correctly towards the rest of the
system, not about restricting the adapter itself.
