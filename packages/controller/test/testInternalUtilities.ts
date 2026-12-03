import { getCronExpression, getInstallArgsFromInstalledFrom } from '../src/lib/utils.js';
import assert from 'node:assert/strict';
import { BlocklistManager } from '../src/lib/blocklistManager.js';
import { startController, stopController } from './lib/setup4controller.js';
import url from 'node:url';
const thisDir = url.fileURLToPath(new URL('.', import.meta.url));
import type { Client as ObjectsInRedisClient } from '@iobroker/db-objects-redis';
import { isInstalledFromNpm } from '@iobroker/js-controller-common';
import {
    readRepositoryContent,
    removeInactiveRepositoryContents,
    removeRepositoryContent,
    writeRepositoryContent,
} from '@iobroker/js-controller-common-db/repositories';

let objects: ObjectsInRedisClient;

describe('test internal helpers', () => {
    before('Start js-controller', async function () {
        this.timeout(23_000);

        const { objects: _objects } = await startController({
            objects: {
                dataDir: `${thisDir}/../tmp/data`,
                onChange: function (id: string, _obj: ioBroker.AnyObject) {
                    console.log(`object changed. ${id}`);
                },
            },
            states: {
                dataDir: `${thisDir}/../tmp/data`,
                onChange: function (id: string, _state: ioBroker.State) {
                    console.log(`state changed. ${id}`);
                },
            },
        });

        if (!_objects) {
            throw new Error('Could not connect to objects database!');
        }

        objects = _objects;
    });

    it('getInstallArgsFromInstalledFrom', () => {
        // packages from the repository or npm are installed by name
        assert.deepStrictEqual(getInstallArgsFromInstalledFrom('admin@7.1.0', 'admin'), ['install', 'admin@7.1.0']);
        assert.deepStrictEqual(getInstallArgsFromInstalledFrom('ioBroker.admin@7.1.0', 'admin'), [
            'install',
            'admin@7.1.0',
        ]);

        // URLs and the short GitHub URL format use the url command
        assert.deepStrictEqual(getInstallArgsFromInstalledFrom('https://example.com/iobroker.test-1.0.0.tgz', 'test'), [
            'url',
            'https://example.com/iobroker.test-1.0.0.tgz',
            'test',
        ]);
        assert.deepStrictEqual(getInstallArgsFromInstalledFrom('ioBroker/ioBroker.test#abc1234', 'test'), [
            'url',
            'ioBroker/ioBroker.test#abc1234',
            'test',
        ]);

        // a local tarball installed via `iobroker url /path/to/adapter.tgz` uses the url command as well
        assert.deepStrictEqual(getInstallArgsFromInstalledFrom('/tmp/iobroker.test-1.0.0.tgz', 'test'), [
            'url',
            '/tmp/iobroker.test-1.0.0.tgz',
            'test',
        ]);
        assert.deepStrictEqual(getInstallArgsFromInstalledFrom('iobroker.test-1.0.0.tgz', 'test'), [
            'url',
            'iobroker.test-1.0.0.tgz',
            'test',
        ]);
    });

    it('getCronExpression', () => {
        const cronWithoutSeconds = '15 * * * *';
        const cronWithSeconds = '3 15 * * * *';

        const cronSecondsAdded = getCronExpression({ cronExpression: cronWithoutSeconds, connectionType: 'cloud' });
        assert.notStrictEqual(cronSecondsAdded, cronWithoutSeconds);
        assert.strictEqual(cronSecondsAdded.split(' ').length, 6);

        const cronNothingAdded = getCronExpression({ cronExpression: cronWithSeconds, connectionType: 'cloud' });
        assert.strictEqual(cronNothingAdded, cronWithSeconds);

        // no delay for connection types different from cloud
        const cronSecondsWrongConnectionType = getCronExpression({
            cronExpression: cronWithoutSeconds,
            connectionType: 'local',
        });
        assert.strictEqual(cronSecondsWrongConnectionType, cronWithoutSeconds);
    });

    it('BlocklistManager', async () => {
        const blocklistManager = new BlocklistManager({ objects });

        let isBlocked = await blocklistManager.isAdapterVersionBlocked({ version: '1.0.0', adapterName: 'test' });
        assert.strictEqual(isBlocked, false);

        isBlocked = await blocklistManager.isAdapterVersionBlocked({ version: '3.14.0', adapterName: 'alexa2' });
        assert.strictEqual(isBlocked, true);
    });

    it('keeps the content of a repository as a binary file in the objects database', async () => {
        // not Latin-1, so a file taken for text would not survive
        const content = {
            _repoInfo: { name: { en: 'Test' }, repoTime: '2026-12-02T00:00:00.000Z' },
            alexa2: { version: '3.26.5', desc: { ru: 'Управление Alexa', 'zh-cn': 'Alexa2（Amazon回声）' } },
        } as unknown as ioBroker.RepositoryJson;
        const entry: ioBroker.RepositoryInformation = { link: 'https://example.invalid/sources.json', json: null };

        await writeRepositoryContent(objects, 'test-ä', entry, content);

        assert.strictEqual(entry.file, 'test-%C3%A4.json.gz');
        const meta = await objects.getObject('system.repositories.files');
        assert.strictEqual(meta?.type, 'meta');
        assert.deepStrictEqual(await readRepositoryContent(objects, entry), content);
        // the second read is answered from the cache of the objects server
        assert.deepStrictEqual(await readRepositoryContent(objects, entry), content);

        // a file that no entry names any more is deleted
        const orphan: ioBroker.RepositoryInformation = { link: 'https://example.invalid/orphan.json', json: null };
        await writeRepositoryContent(objects, 'orphan', orphan, content);
        await removeInactiveRepositoryContents(
            objects,
            { native: { repositories: { 'test-ä': entry } } } as unknown as ioBroker.RepositoryObject,
            ['test-ä'],
        );
        assert.strictEqual(await readRepositoryContent(objects, orphan), null);

        const { file } = entry;
        await removeRepositoryContent(objects, entry);
        assert.strictEqual(await readRepositoryContent(objects, { link: entry.link, json: null, file }), null);
    });

    it('isInstalledFromNpm', () => {
        assert.strictEqual(
            isInstalledFromNpm({
                adapterName: 'admin',
                installedFrom: 'iobroker.admin@6.13.16' as ioBroker.InstalledFrom,
            }),
            true,
        );

        assert.strictEqual(
            isInstalledFromNpm({
                adapterName: 'benchmark',
                installedFrom: 'foxriver76/ioBroker.benchmark' as ioBroker.InstalledFrom,
            }),
            false,
        );
    });

    after('Stop js-controller', async function () {
        this.timeout(5_000);
        await stopController();
        await new Promise<void>(resolve => {
            setTimeout(() => resolve(), 2_000);
        });
    });
});
