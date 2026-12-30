import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'fs-extra';
import { switchOffMultihostDiscovery } from '@/lib/controller/host/multihostManager.js';

describe('lib/controller/host/multihostManager: switchOffMultihostDiscovery', () => {
    let dir: string;
    let configFile: string;

    beforeEach(async () => {
        dir = await fs.mkdtemp(path.join(os.tmpdir(), 'iob-multihost-'));
        configFile = path.join(dir, 'iobroker.json');
    });

    afterEach(() => fs.remove(dir));

    it('changes nothing in the file but the state of the discovery', async () => {
        const config = {
            system: { hostname: 'master' },
            multihostService: { enabled: true, secure: true, password: 'encrypted', persist: false, pairing: true },
            objects: { type: 'jsonl', host: '0.0.0.0', port: 9001, backup: { period: 120 } },
            states: { type: 'jsonl', host: '0.0.0.0', port: 9000, backup: { period: 120 } },
            log: { noStdout: false },
        };
        await fs.writeJson(configFile, config);

        await switchOffMultihostDiscovery(configFile);

        assert.deepStrictEqual(await fs.readJson(configFile), {
            ...config,
            multihostService: { ...config.multihostService, enabled: false },
        });
    });

    it('rejects and writes no file if there is none', async () => {
        await assert.rejects(switchOffMultihostDiscovery(configFile), { code: 'ENOENT' });
        assert.strictEqual(await fs.pathExists(configFile), false);
    });
});
