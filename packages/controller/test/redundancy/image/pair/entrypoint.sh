#!/bin/bash
# Starts a host of the pair as a service manager does it: the agent as root and the controller as a normal user
CONTROLLER=/opt/iobroker/node_modules/iobroker.js-controller
as_user() { setpriv --reuid=node --regid=node --init-groups env HOME=/home/node "$@"; }

if [ ! -f /opt/iobroker/prepared ]; then
    as_user node $CONTROLLER/iobroker.js setup first
    as_user node /pair/configure.mjs
    # 0 is an adapter that knows nothing about the pair, 1 is prepared for it, and 2 only works on one host
    for _ in 0 1 2; do
        as_user node $CONTROLLER/iobroker.js add pairtest --enabled
    done
    as_user node $CONTROLLER/iobroker.js object extend system.adapter.pairtest.1 '{ "common": { "redundancy": { "mode": "hot", "hosts": { "172.30.0.11": { "place": "a" }, "172.30.0.12": { "place": "b" } } } } }'
    as_user node $CONTROLLER/iobroker.js object extend system.adapter.pairtest.2 '{ "common": { "redundancy": { "mode": "none", "host": "172.30.0.11" } } }'
    touch /opt/iobroker/prepared
fi

while true; do
    node $CONTROLLER/build/esm/lib/redundancy/agent/main.js 2>&1 | sed -u 's/^/[agent] /'
    sleep 1
done &

while true; do
    as_user node $CONTROLLER/controller.js
    sleep 1
done
