/* eslint-disable unicorn/prefer-module */
// Sends a command to the device all the time, and writes states, objects and files
const fs = require('node:fs');
const http = require('node:http');
const { createRequire } = require('node:module');
const { Adapter } = createRequire('/opt/iobroker/node_modules/iobroker.js-controller/package.json')(
    '@iobroker/js-controller-adapter',
);

const host = process.env.HOST_NAME;
const adapter = new Adapter({
    name: 'pairtest',
    ready,
    message: ({ message }) => fs.appendFileSync('/tmp/messages.txt', `${message}\n`),
    unload: callback => (server.close(), callback()),
});
let counter = 0;

const server = http.createServer((_req, res) => res.end(JSON.stringify({ host, counter })));

function post(url, data) {
    const request = http.request({ host: '172.30.0.20', port: 8080, path: url, method: 'POST', timeout: 500 });
    request.on('error', () => {});
    request.on('timeout', () => request.destroy());
    request.end(JSON.stringify(data));
}

async function ready() {
    const { instance, config } = adapter;
    counter = (await adapter.getStateAsync('counter'))?.val ?? 0;
    // the first instance does not know the redundancy, as most adapters
    const send = () => {
        const checkedAt = Date.now();
        if (instance === 0 || adapter.redundancy.active) {
            counter++;
            post('/command', { host, counter, instance, place: config.place, checkedAt });
        }
    };
    if (instance === 3) {
        // It runs on a host of its own and only uses the databases of the pair, so it counts what they have confirmed
        adapter.setInterval(async () => {
            if (await adapter.setState('counter', ++counter, true).catch(() => false)) {
                post('/command', { host, counter, instance, pid: process.pid });
            }
        }, 100);
        return;
    }
    adapter.on('redundancyChange', send);
    adapter.setInterval(async () => {
        send();
        await adapter.setState('counter', counter, true).catch(() => {});
        await adapter.setState('expires', { val: counter, ack: true, expire: 5 }).catch(() => {});
    }, 100);
    if (instance !== 0) {
        return;
    }

    server.listen(8123);
    adapter.setInterval(async () => {
        const id = `objects.${host}-${Date.now()}`;
        try {
            await adapter.setObjectAsync(id, {
                type: 'state',
                common: { name: id, type: 'number', role: 'value', read: true, write: false },
                native: {},
            });
            // only what the database has confirmed must not get lost
            post('/object', { id: `pairtest.0.${id}` });
        } catch {
            // the host is not the master anymore
        }
    }, 250);
    adapter.setInterval(
        () => adapter.writeFileAsync('pairtest.0', 'last.json', JSON.stringify({ counter })).catch(() => {}),
        1_000,
    );
}
