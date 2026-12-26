// Changes the settings that are only needed for the tests. The pair itself is set up with the CLI
import fs from 'node:fs';

const file = '/opt/iobroker/iobroker-data/iobroker.json';
const config = JSON.parse(fs.readFileSync(file, 'utf8'));
config.plugins = { sentry: { enabled: false } };
// more is on the disk if a host is switched off
config.states.jsonlOptions = config.objects.jsonlOptions = {
    throttleFS: { intervalMs: 5_000, maxBufferedCommands: 2_000 },
};
fs.writeFileSync(file, JSON.stringify(config, null, 2));
