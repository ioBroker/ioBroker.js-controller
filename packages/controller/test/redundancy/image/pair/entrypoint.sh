#!/bin/bash
# Starts a host of the pair as a service manager does it: the agent and the controller as the same normal user, and the
# agent with the rights its service gives it
CONTROLLER=/opt/iobroker/node_modules/iobroker.js-controller
USER_OPTIONS="--reuid=node --regid=node --init-groups"
as_user() { setpriv $USER_OPTIONS env HOME=/home/node "$@"; }

# the installer of ioBroker does the same
setcap cap_net_admin,cap_net_bind_service,cap_net_raw+eip "$(command -v node)"

if [ "$HOST_NAME" != c ] && [ "$DATABASE" != jsonl ]; then
    # as a service of the host, which is restarted if it ends
    install -d -o node /opt/iobroker/redis
    # The default before Redis 7. The slave gets the data sooner then, also the one it must not have
    [ "$DATABASE" = redis ] && diskless=no || diskless=yes
    while true; do
        as_user redis-server --dir /opt/iobroker/redis --save 5 1 --requirepass secret --bind 0.0.0.0 \
            --loglevel warning --repl-diskless-sync $diskless
        sleep 1
    done &
fi
iob() { as_user node $CONTROLLER/iobroker.js "$@"; }

# the direct line: a network of its own, or a serial line. That one is replaced by packets in the same network, which get
# lost if the cable is pulled
direct() { echo "--direct 172.31.0.$1 --direct-partner 172.31.0.$2"; }
if [ "$LINE" = serial ] && [ "$HOST_NAME" != c ]; then
    direct() { echo "--serial /dev/ttyPair"; }
    [ "$HOST_NAME" = a ] && own=11 other=12 || own=12 other=11
    while true; do
        socat PTY,link=/dev/ttyPair,raw,echo=0,user=node UDP-DATAGRAM:172.31.0.$other:7000,bind=172.31.0.$own:7000
        sleep 0.5
    done 2>/dev/null &
fi

if [ ! -f /opt/iobroker/prepared ]; then
    iob setup first
    as_user node /pair/configure.mjs
    # creates the objects in Redis
    [ "$DATABASE" = jsonl ] || [ "$HOST_NAME" = c ] || iob setup first
    [ "$HOST_NAME" = c ] || iob multihost enable --secure=false --persist
    options="--shared 172.30.0.10 --router 172.30.0.254 --hostname pair --key $PAIR_KEY"
    if [ "$HOST_NAME" = b ]; then
        # it gets everything from the other host
        iob redundancy setup --join $options --partner 172.30.0.11 $(direct 12 11)
    elif [ "$HOST_NAME" = c ]; then
        until iob multihost connect 1 none && iob multihost status | grep -q 'States: .* on 172.30.0.10'; do
            sleep 2
        done
        # the instance 3
        iob add pairtest --enabled
    else
        # 0 is an adapter that knows nothing about the pair, 1 is prepared for it, and 2 only works on one host
        for _ in 0 1 2; do
            iob add pairtest --enabled
        done
        # they belong to the host with its former name until here
        iob redundancy setup $options --partner 172.30.0.12 $(direct 11 12)
        iob object extend system.adapter.pairtest.1 '{ "common": { "redundancy": { "mode": "hot", "hosts": { "172.30.0.11": { "place": "a" }, "172.30.0.12": { "place": "b" } } } } }'
        iob object extend system.adapter.pairtest.2 '{ "common": { "redundancy": { "mode": "none", "host": "172.30.0.11" } } }'
    fi
    touch /opt/iobroker/prepared
fi

if [ "$HOST_NAME" != c ]; then
    service=$(iob redundancy service)
    setting() { sed -n "s/^$1=//p" <<< "$service"; }
    [ "$(setting User)" = node ] || echo "The service has the wrong user: $(setting User)"
    rights=$(setting AmbientCapabilities | sed 's/CAP_/+/g; s/ /,/g')
    install -d -o node -g node "/run/$(setting RuntimeDirectory)"
    while true; do
        eval "setpriv $USER_OPTIONS --inh-caps=-all,$rights --ambient-caps=-all,$rights $(setting ExecStart)" 2>&1 |
            sed -u 's/^/[agent] /'
        sleep 1
    done &
fi

while true; do
    as_user node $CONTROLLER/controller.js
    sleep 1
done
