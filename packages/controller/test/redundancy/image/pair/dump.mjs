// Writes everything of the pair test in the databases of this host, to compare it with the other host
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire('/opt/iobroker/node_modules/iobroker.js-controller/package.json');
const { Redis } = require('ioredis');

async function read(port, prefix) {
    const client = new Redis({ port, host: '127.0.0.1', enableReadyCheck: false });
    const ids = (await client.keys(`${prefix}*`)).filter(id => !id.includes('system.host.')).sort();
    const values = [];
    for (let i = 0; i < ids.length; i += 500) {
        values.push(...(await client.mget(ids.slice(i, i + 500))));
    }
    client.disconnect();
    return Object.fromEntries(ids.map((id, i) => [id, values[i]]));
}

const root = '/opt/iobroker/iobroker-data/files';
const files = {};
for (const entry of fs.readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (entry.isFile() && entry.name !== '_data.json') {
        const file = path.join(entry.parentPath, entry.name);
        files[path.relative(root, file)] = createHash('sha1').update(fs.readFileSync(file)).digest('hex');
    }
}
const result = { objects: await read(9001, 'cfg.o.'), states: await read(9000, 'io.pairtest.'), files };
process.stdout.write(JSON.stringify(result), () => process.exit());
