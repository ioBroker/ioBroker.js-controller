# Redundant pair

> This is a work in progress in the branch `feature/redundancy`. Do not use it for a real system yet.

Two hosts work as one system. The **master** runs all instances and sends every change to the **slave**. If the master fails, the slave takes over its role and the shared address, and starts the instances with the same data. There is no third database and no Redis Sentinel: two hosts and the router of the network are enough.

It works with the databases `jsonl` and `file` and only on Linux yet.

## What is needed

| Address | Example | Use |
|---|---|---|
| shared | 192.168.1.10 | all devices use it, it is always on the master |
| host A, main network | 192.168.1.11 | maintenance, copy of the databases, heartbeats |
| host B, main network | 192.168.1.12 | maintenance, copy of the databases, heartbeats |
| host A, direct line | 10.10.10.1 | heartbeats, copy if the main network fails |
| host B, direct line | 10.10.10.2 | heartbeats, copy if the main network fails |

The direct line is a network cable between both hosts. It is optional, but without it a broken switch looks like a failed host.

Both hosts need the same version of js-controller and the same adapters, and the packages `iproute2`, `iputils-ping` and `iputils-arping`.

## Settings

In `iobroker.json` of both hosts. `system.hostname` has to be the same, so the instances belong to both:

```json
{
    "system": { "hostname": "iobroker" },
    "redundancy": {
        "enabled": true,
        "key": "<64 hexadecimal digits, the same on both hosts: openssl rand -hex 32>",
        "sharedAddress": "192.168.1.10/24",
        "router": "192.168.1.1",
        "main": { "address": "192.168.1.11", "partner": "192.168.1.12" },
        "direct": { "address": "10.10.10.1", "partner": "10.10.10.2" }
    }
}
```

| Setting | Default | Meaning |
|---|---|---|
| `port` | 9002 | TCP for the copy of the databases, UDP for the heartbeats |
| `priority` | 0 | if both hosts start with the same data, the higher one becomes the master |
| `startWaitTime` | 30 | seconds a host waits for the other one before it starts alone |

## Processes

- **js-controller** runs as always. On the slave it only opens its databases, which refuse all changes, and copies the master. It starts completely when the host becomes the master. If it loses the role it stops all instances and starts again.
- **The redundancy agent** (`build/esm/lib/redundancy/agent/main.js` of js-controller) runs as root next to it. It sends the heartbeats, decides about the role and sets the shared address. It is a process of its own because the controller can be busy for seconds, and because the controller must not change addresses. Both talk over `/run/iobroker-redundancy/agent.sock`.

As a systemd service:

```ini
[Unit]
Description=ioBroker redundancy agent
After=network-online.target
Before=iobroker.service

[Service]
ExecStart=/usr/bin/node /opt/iobroker/node_modules/iobroker.js-controller/build/esm/lib/redundancy/agent/main.js
Restart=always
RestartSec=1
Nice=-10

[Install]
WantedBy=multi-user.target
```

## Who is the master

The code and its reasons are in `election.ts`. In short:

- A running master stays the master. The role only changes after a failure or if someone moves it, there is no automatic way back.
- Heartbeats go over both networks every 200 ms and carry the answer to the last heartbeat of the other side. So both know whether the connection works in both directions.
- The slave takes over if it does not hear the master for 2 s, sees the router, has all data, and nobody has the shared address.
- The master stops after 1 s if it neither gets answers nor sees the router. If only the other host sees the router, it gives its role away.
- A host that hangs loses the role by itself: the kernel removes the shared address after 2 s if it is not renewed.
- If a host stops, its agent tells it the other one, so that does not have to wait.
- Without a master the host with the newer data wins, then the higher `priority`, then the higher address.
- A slave without all data never takes over by itself.

## The copy of the databases

Every change of an object, a state or a file gets a number. The slave connects to the master once for each of the three, says its position and gets what it is missing. After a longer interruption, a crash or if both hosts have different data it gets a whole copy. Only what is different is written, and everything that is replaced goes to `iobroker-data/backup-redundancy`.

The connection is encrypted with the key of the pair (TLS with a pre-shared key).

An object is only confirmed to its writer when the slave has it, or if there is no slave that could take over. States are confirmed at once, so the last milliseconds can get lost if the master fails.

## Tests

- `packages/controller/src/lib/redundancy/election.test.ts` simulates the pair, its network and its clocks. `REDUNDANCY_SEEDS=1000` repeats everything with other times, `REDUNDANCY_FIRST_SEED` repeats a failed one.
- `packages/controller/src/lib/redundancy/replication/replication.test.ts` copies real databases over a connection that breaks.
- `npm run test-redundancy` runs two complete hosts in containers, see `packages/controller/test/redundancy`.

## Not done yet

- modes of the adapters (`common.redundancy`) and the API for them. Until then every instance is started after the change of the role
- Redis
- status and settings in admin, `iobroker` commands, installation of the agent
- the same versions of the adapters on both hosts, and their files outside of the databases
- other hosts of a multihost system that use the databases of the pair
