// Writes everything of the pair test in the databases of this host, to compare it with the other host
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire('/opt/iobroker/node_modules/iobroker.js-controller/package.json');
const { Redis } = require('ioredis');

const config = JSON.parse(fs.readFileSync('/opt/iobroker/iobroker-data/iobroker.json', 'utf8'));
const hash = data => createHash('sha1').update(data).digest('hex');

async function read(database, prefix, isBinary) {
    const { port, options } = config[database];
    const { db = 0, auth_pass: password } = options ?? {};
    const client = new Redis({ port, host: '127.0.0.1', db, password, enableReadyCheck: false });
    const ids = (await client.keys(prefix)).filter(id => !id.includes('system.host.')).sort();
    const values = [];
    for (let i = 0; i < ids.length; i += 500) {
        const part = ids.slice(i, i + 500);
        values.push(...(isBinary ? (await client.mgetBuffer(part)).map(hash) : await client.mget(part)));
    }
    client.disconnect();
    return Object.fromEntries(ids.map((id, i) => [id, values[i]]));
}

let files = {};
if (config.objects.type === 'redis') {
    files = await read('objects', 'cfg.f.*$%$data', true);
} else {
    const root = '/opt/iobroker/iobroker-data/files';
    for (const entry of fs.readdirSync(root, { recursive: true, withFileTypes: true })) {
        if (entry.isFile() && entry.name !== '_data.json') {
            const file = path.join(entry.parentPath, entry.name);
            files[path.relative(root, file)] = hash(fs.readFileSync(file));
        }
    }
}
const result = { objects: await read('objects', 'cfg.o.*'), states: await read('states', 'io.pairtest.*'), files };
process.stdout.write(JSON.stringify(result), () => process.exit());
