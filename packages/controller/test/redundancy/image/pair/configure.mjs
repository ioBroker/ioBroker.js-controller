// Makes this host a part of the redundant pair
import fs from 'node:fs';

const file = '/opt/iobroker/iobroker-data/iobroker.json';
const config = JSON.parse(fs.readFileSync(file, 'utf8'));
const isA = process.env.HOST_NAME === 'a';
const path = prefix => ({ address: `${prefix}.${isA ? 11 : 12}`, partner: `${prefix}.${isA ? 12 : 11}` });

// both hosts are one host for the instances
config.system.hostname = 'pair';
config.redundancy = {
    enabled: true,
    key: '00112233445566778899aabbccddeeff'.repeat(2),
    sharedAddress: '172.30.0.10/24',
    router: '172.30.0.254',
    main: path('172.30.0'),
    direct: path('172.31.0'),
    priority: Number(process.env.PRIORITY),
    startWaitTime: 10,
};
config.plugins = { sentry: { enabled: false } };
// more is on the disk if a host is switched off
config.states.jsonlOptions = config.objects.jsonlOptions = {
    throttleFS: { intervalMs: 5_000, maxBufferedCommands: 2_000 },
};
fs.writeFileSync(file, JSON.stringify(config, null, 2));
