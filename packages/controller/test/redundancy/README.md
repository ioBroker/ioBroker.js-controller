# Redundant pair in containers

Two complete hosts with js-controller, an ordinary host that uses their databases, a router and a device, each in a container of its own. The tests pull cables, switch hosts off and let them hang, and check after every failure:

1. exactly one host has the shared address
2. the device never got commands of both hosts at the same time
3. both hosts have the same objects, states and files
4. no object is lost that was confirmed to its writer. With Redis, the ones of the last moment can get lost
5. the instance on the ordinary host goes on without a restart

It needs Docker on Linux with the plugin `compose`, and the user must be allowed to use it. From the root of the repository:

```bash
npm ci --ignore-scripts && npm run build
npm run test-redundancy
```

These environment variables change what happens:

| Variable      | Effect                                                                                              |
| ------------- | --------------------------------------------------------------------------------------------------- |
| `DATABASE`    | `jsonl` (default), `redis`, or `mixed`: only the states are in Redis                                |
| `LINE`        | `network` (default), or `serial`: the direct line is a serial one, which only transports heartbeats |
| `REPEAT`      | How often every failure is tested, e.g. `REPEAT=50` for a whole night                               |
| `KEEP_PAIR=1` | The pair keeps running after the tests                                                              |

The title of every test shows for how long the device got no command from an instance that does not know the redundancy (cold), from a prepared one (hot), and from the ordinary host. `docker logs iob-pair-a-1` shows the log of a host.

| Container              | Main network | Direct line |
| ---------------------- | ------------ | ----------- |
| shared address         | 172.30.0.10  |             |
| `a`                    | 172.30.0.11  | 172.31.0.11 |
| `b`                    | 172.30.0.12  | 172.31.0.12 |
| `c`, the ordinary host | 172.30.0.13  |             |
| `device`               | 172.30.0.20  |             |
| `router`               | 172.30.0.254 |             |
