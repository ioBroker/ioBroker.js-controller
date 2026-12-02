import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import {
    SYSTEM_CONFIG_ID,
    SYSTEM_REPOSITORIES_ID,
    SYSTEM_REPOSITORY_FILES_ID,
} from '@iobroker/js-controller-common-db/constants';
import {
    describeRepository,
    migrateRepositoryContents,
    readRepositoriesContent,
    readRepositoryContent,
    removeInactiveRepositoryContents,
    removeRepositoryContent,
    repositoryFileName,
    writeRepositoryContent,
} from '@iobroker/js-controller-common-db/repositories';
import { Repo, type CLIRepoOptions } from '@iobroker/js-controller-cli';
import { getSupportedFeatures } from '@iobroker/js-controller-common';
import { BlocklistManager } from '../src/lib/blocklistManager.js';
import { fakeObjectsDb, type FakeObjectsDb } from '../src/lib/controller/fakeObjectsDb.test-utils.js';

/**
 * The content of a file of the repositories
 *
 * @param db the database
 * @param name the name of the file
 */
function fileContent(db: FakeObjectsDb, name: string): unknown {
    const file = db.files.get(`${SYSTEM_REPOSITORY_FILES_ID}/${name}`);
    return file ? JSON.parse(zlib.gunzipSync(file).toString('utf8')) : undefined;
}

/**
 * `system.repositories` with the given entries
 *
 * @param repositories `native.repositories`
 */
function repositoriesObject(repositories: Record<string, unknown>): ioBroker.RepositoryObject {
    return {
        _id: SYSTEM_REPOSITORIES_ID,
        type: 'config',
        common: { name: 'System repositories' },
        native: { repositories },
    } as unknown as ioBroker.RepositoryObject;
}

/**
 * A small content of a repository
 *
 * @param version the version of admin it lists
 */
function smallContent(version = '7.0.0'): ioBroker.RepositoryJson {
    return { admin: { version } } as unknown as ioBroker.RepositoryJson;
}

describe('repository content as files', () => {
    const content = {
        _repoInfo: { stable: true, name: { en: 'Stable' }, repoTime: '2026-12-01T00:00:00.000Z' },
        admin: { version: '7.0.0', blockedVersions: [] },
        alexa2: { version: '3.14.1', blockedVersions: ['3.14.0', '<3.0.0'] },
    } as unknown as ioBroker.RepositoryJson;

    it('names the file after the repository, also with characters that a file name cannot have', () => {
        assert.equal(repositoryFileName('beta'), 'beta.json.gz');
        assert.equal(repositoryFileName('my/repo'), 'my%2Frepo.json.gz');
    });

    it('keeps in the entry what is read often', () => {
        assert.deepEqual(describeRepository(content), {
            repoInfo: content._repoInfo,
            adapterCount: 2,
            blockedVersions: { alexa2: ['3.14.0', '<3.0.0'] },
        });
    });

    it('writes the content gzipped into a file of a meta object that the backup leaves out, and reads it back', async () => {
        const db = fakeObjectsDb();
        const entry: ioBroker.RepositoryInformation = { link: 'https://example.invalid/sources.json', json: null };

        await writeRepositoryContent(db.client, 'stable', entry, content);

        assert.deepEqual(fileContent(db, 'stable.json.gz'), content);
        assert.equal(entry.json, null);
        assert.equal(entry.file, 'stable.json.gz');
        assert.equal(entry.adapterCount, 2);
        const meta = db.objects.get(SYSTEM_REPOSITORY_FILES_ID);
        assert.equal(meta.type, 'meta');
        assert.equal(meta.common.type, 'meta.folder');
        assert.deepEqual(await readRepositoryContent(db.client, entry), content);
    });

    it('reads the content of an entry of js-controller 7 from the entry itself', async () => {
        const db = fakeObjectsDb();
        assert.deepEqual(await readRepositoryContent(db.client, { link: 'x', json: content }), content);
    });

    it('answers null for a repository that was not read yet, a missing file and a plain link', async () => {
        const db = fakeObjectsDb();
        assert.equal(await readRepositoryContent(db.client, { link: 'x', json: null }), null);
        assert.equal(await readRepositoryContent(db.client, { link: 'x', json: null, file: 'x.json.gz' }), null);
        assert.equal(await readRepositoryContent(db.client, 'x.json'), null);
        assert.equal(await readRepositoryContent(db.client, undefined), null);
    });

    it('merges the content of several repositories, a later one replacing an adapter of an earlier one', async () => {
        const db = fakeObjectsDb();
        const beta: ioBroker.RepositoryInformation = { link: 'beta', json: null };
        const stable: ioBroker.RepositoryInformation = { link: 'stable', json: null };
        await writeRepositoryContent(db.client, 'beta', beta, {
            admin: { version: '7.1.0' },
            mine: { version: '1.0.0' },
        } as unknown as ioBroker.RepositoryJson);
        await writeRepositoryContent(db.client, 'stable', stable, smallContent());

        const merged = await readRepositoriesContent(db.client, repositoriesObject({ beta, stable }), [
            'beta',
            'stable',
            'unknown',
        ]);

        assert.deepEqual(merged, { admin: { version: '7.0.0' }, mine: { version: '1.0.0' } });
    });

    it('deletes the file and everything the entry knows of the content', async () => {
        const db = fakeObjectsDb();
        const entry: ioBroker.RepositoryInformation = {
            link: 'https://example.invalid/sources.json',
            json: null,
            hash: 'h1',
            time: '2026-12-01T00:00:00.000Z',
        };
        await writeRepositoryContent(db.client, 'stable', entry, content);

        assert.equal(await removeRepositoryContent(db.client, entry), true);

        assert.deepEqual(entry, { link: 'https://example.invalid/sources.json', json: null, hash: '' });
        assert.equal(db.files.size, 0);
        assert.equal(await removeRepositoryContent(db.client, entry), false);
    });

    it('moves the content of js-controller 7 into files and drops the one of the old repositories', async () => {
        const db = fakeObjectsDb();
        const systemRepos = repositoriesObject({
            stable: { link: 'stable', json: content, hash: 'h1', time: '2026-12-01T00:00:00.000Z' },
            beta: { link: 'beta', json: null },
            legacy: 'legacy.json',
        });
        systemRepos.native.oldRepositories = { old: { link: 'old', json: content } };

        assert.equal(await migrateRepositoryContents(db.client, systemRepos), true);

        const { stable, beta } = systemRepos.native.repositories;
        assert.equal(stable.json, null);
        assert.equal(stable.file, 'stable.json.gz');
        assert.equal(stable.hash, 'h1');
        assert.equal(stable.time, '2026-12-01T00:00:00.000Z');
        assert.deepEqual(stable.blockedVersions, { alexa2: ['3.14.0', '<3.0.0'] });
        assert.deepEqual(beta, { link: 'beta', json: null });
        assert.equal(systemRepos.native.repositories.legacy, 'legacy.json');
        assert.equal(systemRepos.native.oldRepositories.old.json, null);
        assert.deepEqual(fileContent(db, 'stable.json.gz'), content);
        assert.equal(db.files.size, 1);

        assert.equal(await migrateRepositoryContents(db.client, systemRepos), false);
    });
});

describe('repository content retention', () => {
    let directory: string;
    let link: string;

    beforeEach(() => {
        directory = fs.mkdtempSync(path.join(os.tmpdir(), 'iobroker-repo-cache-'));
        link = path.join(directory, 'repository.json');
        fs.writeFileSync(link, JSON.stringify(smallContent()));
    });

    afterEach(() => {
        fs.rmSync(directory, { recursive: true, force: true });
    });

    for (const activeRepo of ['custom', ['custom', 'beta']]) {
        it(`deletes the content of inactive repositories when refreshing ${JSON.stringify(activeRepo)}`, async () => {
            const db = fakeObjectsDb({ [SYSTEM_CONFIG_ID]: { common: { activeRepo } } });
            const native: Record<string, ioBroker.RepositoryInformation> = {
                stable: { link, json: null },
                custom: { link, json: null },
                beta: { link, json: null },
            };
            for (const [name, entry] of Object.entries(native)) {
                await writeRepositoryContent(db.client, name, entry, smallContent('1.0.0'));
                Object.assign(entry, { hash: name, time: 'old' });
            }
            db.objects.set(SYSTEM_REPOSITORIES_ID, repositoriesObject(native));
            const repo = new Repo({ objects: db.client, states: {} } as unknown as CLIRepoOptions);

            await repo.showRepo('', {});

            const stored = db.objects.get(SYSTEM_REPOSITORIES_ID).native.repositories;
            assert.deepEqual(stored.stable, { link, json: null, hash: '' });
            assert.equal(fileContent(db, 'stable.json.gz'), undefined);
            // the local file of the active repository was read again
            assert.deepEqual(fileContent(db, 'custom.json.gz'), smallContent());
            assert.equal(stored.custom.json, null);
            assert.equal(stored.custom.adapterCount, 1);
            if (Array.isArray(activeRepo)) {
                assert.equal(stored.beta.file, 'beta.json.gz');
            } else {
                assert.deepEqual(stored.beta, { link, json: null, hash: '' });
                assert.equal(fileContent(db, 'beta.json.gz'), undefined);
            }
        });
    }

    it('keeps explicit requests, renamed repositories, and legacy definitions', async () => {
        const db = fakeObjectsDb();
        const native: Record<string, any> = {
            renamed: { link: 'custom.json', json: null },
            requested: { link: 'requested.json', json: null },
            legacy: 'legacy.json',
            inactive: { link: 'inactive.json', json: null },
        };
        for (const name of ['renamed', 'requested', 'inactive']) {
            await writeRepositoryContent(db.client, name, native[name], smallContent('1.0.0'));
            Object.assign(native[name], { hash: name, time: 'old' });
        }
        const repositories = repositoriesObject(native);
        const before = structuredClone(repositories);

        assert.equal(await removeInactiveRepositoryContents(db.client, repositories, 'renamed', ['requested']), true);
        for (const name of ['renamed', 'requested', 'legacy']) {
            assert.deepEqual(repositories.native.repositories[name], before.native.repositories[name]);
        }
        assert.deepEqual(repositories.native.repositories.inactive, { link: 'inactive.json', json: null, hash: '' });
        assert.deepEqual([...db.files.keys()].sort(), [
            `${SYSTEM_REPOSITORY_FILES_ID}/renamed.json.gz`,
            `${SYSTEM_REPOSITORY_FILES_ID}/requested.json.gz`,
        ]);
        assert.equal(await removeInactiveRepositoryContents(db.client, repositories, 'renamed', ['requested']), false);
    });

    it('does not delete anything when the active configuration is unavailable', async () => {
        const db = fakeObjectsDb();
        const repositories = repositoriesObject({
            stable: { link: 'stable.json', json: smallContent(), hash: 'cached' },
        });
        const before = structuredClone(repositories);

        assert.equal(await removeInactiveRepositoryContents(db.client, repositories, undefined), false);
        assert.deepEqual(repositories, before);
    });

    it('deletes all content for an explicitly empty active set, also the one of js-controller 7', async () => {
        const db = fakeObjectsDb();
        const repositories = repositoriesObject({
            stable: { link: 'stable.json', json: smallContent(), hash: 'cached', time: 'old' },
        });

        assert.equal(await removeInactiveRepositoryContents(db.client, repositories, []), true);
        assert.deepEqual(repositories.native.repositories.stable, { link: 'stable.json', json: null, hash: '' });
    });

    it('moves the file along when a repository is renamed', async () => {
        const db = fakeObjectsDb({ [SYSTEM_CONFIG_ID]: { common: { activeRepo: ['old'] } } });
        const entry: ioBroker.RepositoryInformation = { link, json: null };
        await writeRepositoryContent(db.client, 'old', entry, smallContent('6.0.0'));
        Object.assign(entry, { hash: 'h1', time: 'old' });
        db.objects.set(SYSTEM_REPOSITORIES_ID, repositoriesObject({ old: entry }));
        const repo = new Repo({ objects: db.client, states: {} } as unknown as CLIRepoOptions);

        await repo.rename('old', 'new', link);

        const stored = db.objects.get(SYSTEM_REPOSITORIES_ID).native.repositories;
        assert.equal(stored.old, undefined);
        assert.equal(stored.new.file, 'new.json.gz');
        assert.equal(stored.new.hash, 'h1');
        assert.equal(stored.new.time, 'old');
        assert.deepEqual(fileContent(db, 'new.json.gz'), smallContent('6.0.0'));
        assert.equal(fileContent(db, 'old.json.gz'), undefined);
    });

    it('deletes the file of a deleted repository', async () => {
        const db = fakeObjectsDb({ [SYSTEM_CONFIG_ID]: { common: { activeRepo: ['stable'] } } });
        const entry: ioBroker.RepositoryInformation = { link: 'custom.json', json: null };
        await writeRepositoryContent(db.client, 'custom', entry, smallContent());
        db.objects.set(SYSTEM_REPOSITORIES_ID, repositoriesObject({ custom: entry }));
        const repo = new Repo({ objects: db.client, states: {} } as unknown as CLIRepoOptions);

        await repo.del('custom');

        assert.deepEqual(db.objects.get(SYSTEM_REPOSITORIES_ID).native.repositories, {});
        assert.equal(db.files.size, 0);
    });
});

describe('blocked versions without reading the content of the repositories', () => {
    for (const [format, entry] of [
        [
            'js-controller 8',
            { link: 'stable.json', json: null, file: 'stable.json.gz', blockedVersions: { alexa2: ['~3.14.0'] } },
        ],
        [
            'js-controller 7',
            { link: 'stable.json', json: { alexa2: { version: '3.26.5', blockedVersions: ['~3.14.0'] } } },
        ],
    ] as const) {
        it(`finds a blocked version in an entry of ${format}`, async () => {
            const db = fakeObjectsDb({
                [SYSTEM_CONFIG_ID]: { common: { activeRepo: ['stable'] } },
                [SYSTEM_REPOSITORIES_ID]: repositoriesObject({ stable: entry }),
            });
            const readFile = db.client.readFile;
            db.client.readFile = () => Promise.reject(new Error('the content must not be read'));
            const blocklistManager = new BlocklistManager({ objects: db.client });

            assert.equal(
                await blocklistManager.isAdapterVersionBlocked({ adapterName: 'alexa2', version: '3.14.2' }),
                true,
            );
            assert.equal(
                await blocklistManager.isAdapterVersionBlocked({ adapterName: 'alexa2', version: '3.15.0' }),
                false,
            );
            assert.equal(
                await blocklistManager.isAdapterVersionBlocked({ adapterName: 'admin', version: '7.0.0' }),
                false,
            );
            db.client.readFile = readFile;
        });
    }
});

describe('files of the repositories that no entry names', () => {
    it('deletes the file of a repository that was deleted or renamed in admin', async () => {
        const db = fakeObjectsDb();
        const stable: ioBroker.RepositoryInformation = { link: 'stable.json', json: null };
        const deleted: ioBroker.RepositoryInformation = { link: 'deleted.json', json: null };
        await writeRepositoryContent(db.client, 'stable', stable, smallContent());
        await writeRepositoryContent(db.client, 'deleted', deleted, smallContent());
        // renamed in admin: the entry still names the file of its old name
        const renamed: ioBroker.RepositoryInformation = { link: 'renamed.json', json: null };
        await writeRepositoryContent(db.client, 'before', renamed, smallContent());
        const repositories = repositoriesObject({ stable, after: renamed });

        await removeInactiveRepositoryContents(db.client, repositories, ['stable', 'after']);
        assert.deepEqual([...db.files.keys()].sort(), [
            `${SYSTEM_REPOSITORY_FILES_ID}/before.json.gz`,
            `${SYSTEM_REPOSITORY_FILES_ID}/stable.json.gz`,
        ]);

        // the next download writes the file of the new name
        await writeRepositoryContent(db.client, 'after', renamed, smallContent('7.1.0'));
        assert.equal(renamed.file, 'after.json.gz');
        assert.deepEqual([...db.files.keys()].sort(), [
            `${SYSTEM_REPOSITORY_FILES_ID}/after.json.gz`,
            `${SYSTEM_REPOSITORY_FILES_ID}/stable.json.gz`,
        ]);
    });
});

describe('the CONTROLLER_REPOSITORY_FILES feature flag', () => {
    it('is announced, so an adapter can ask which format system.repositories has', () => {
        assert.ok(getSupportedFeatures().includes('CONTROLLER_REPOSITORY_FILES'));
    });
});
