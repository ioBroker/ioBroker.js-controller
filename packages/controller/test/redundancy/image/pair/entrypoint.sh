#!/bin/bash
# Starts a host of the pair as a service manager does it: the agent as root and the controller as a normal user
CONTROLLER=/opt/iobroker/node_modules/iobroker.js-controller
as_user() { setpriv --reuid=node --regid=node --init-groups env HOME=/home/node "$@"; }

if [ ! -f /opt/iobroker/prepared ]; then
    as_user node $CONTROLLER/iobroker.js setup first
    as_user node /pair/configure.mjs
    as_user node $CONTROLLER/iobroker.js add pairtest --enabled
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
