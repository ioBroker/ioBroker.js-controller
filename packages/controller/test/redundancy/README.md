# Redundant pair in containers

Two complete hosts with js-controller, a router and a device, each in a container of its own. The tests pull cables, switch hosts off and let them hang, and check after every failure:

1. exactly one host has the shared address
2. the device never got commands of both hosts at the same time
3. both hosts have the same objects, states and files
4. no object is lost that was confirmed to its writer

It needs Docker on Linux with the plugin `compose`, and the user must be allowed to use it. From the root of the repository:

```bash
npm ci --ignore-scripts && npm run build
npm run test-redundancy
```

The pair keeps running if `KEEP_PAIR=1` is set. `docker logs iob-pair-a-1` shows the log of a host.

| Container | Main network | Direct line |
|---|---|---|
| shared address | 172.30.0.10 | |
| `a` | 172.30.0.11 | 172.31.0.11 |
| `b` | 172.30.0.12 | 172.31.0.12 |
| `device` | 172.30.0.20 | |
| `router` | 172.30.0.254 | |
