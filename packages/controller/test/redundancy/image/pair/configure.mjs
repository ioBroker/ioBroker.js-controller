// Changes the settings that are only needed for the tests. The pair itself is set up with the CLI
import fs from 'node:fs';

const file = '/opt/iobroker/iobroker-data/iobroker.json';
const config = JSON.parse(fs.readFileSync(file, 'utf8'));
config.plugins = { sentry: { enabled: false } };
// more is on the disk if a host is switched off
config.states.jsonlOptions = config.objects.jsonlOptions = {
    throttleFS: { intervalMs: 5_000, maxBufferedCommands: 2_000 },
};
// `redis`, `jsonl` or `mixed`: many systems only have the states in Redis
const database = process.env.DATABASE;
if (process.env.HOST_NAME !== 'c' && database !== 'jsonl') {
    const redis = { type: 'redis', host: '127.0.0.1', port: 6379 };
    config.states = { ...config.states, ...redis, options: { auth_pass: 'secret', db: 1 } };
    if (database === 'redis') {
        config.objects = { ...config.objects, ...redis, options: { auth_pass: 'secret', db: 0 } };
    }
}
fs.writeFileSync(file, JSON.stringify(config, null, 2));
