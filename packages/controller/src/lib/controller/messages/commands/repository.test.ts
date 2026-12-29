import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import zlib from 'node:zlib';
import sinon from 'sinon';
import {
    SYSTEM_CONFIG_ID,
    SYSTEM_REPOSITORIES_ID,
    SYSTEM_REPOSITORY_FILES_ID,
} from '@iobroker/js-controller-common-db/constants';
import { writeRepositoryContent } from '@iobroker/js-controller-common-db/repositories';
import {
    createRepositoryCommands,
    type RepositoryCommandsDeps,
} from '@/lib/controller/messages/commands/repository.js';
import { fakeObjectsDb, type FakeObjectsDb } from '@/lib/controller/fakeObjectsDb.test-utils.js';
import { silentLogger } from '@/lib/controller/testing.test-utils.js';

interface Setup {
    commands: ReturnType<typeof createRepositoryCommands>;
    db: FakeObjectsDb;
    sendTo: sinon.SinonStub;
    autoUpgradeAdapters: sinon.SinonStub;
}

/**
 * The repository commands with an objects database that holds the given repositories
 *
 * @param activeRepo `common.activeRepo` of `system.config`
 * @param repositories `native.repositories` of `system.repositories`, a `content` of an entry is written into its file
 */
async function setup(activeRepo: string | string[], repositories: Record<string, any>): Promise<Setup> {
    const sendTo = sinon.stub();
    const autoUpgradeAdapters = sinon.stub().resolves();

    const db = fakeObjectsDb({ [SYSTEM_CONFIG_ID]: { common: { activeRepo } } });
    const native: Record<string, any> = {};
    for (const [name, { content, ...entry }] of Object.entries(repositories)) {
        native[name] = entry;
        if (content) {
            const { hash, time } = entry;
            await writeRepositoryContent(db.client, name, entry, content);
            Object.assign(entry, { hash, time });
        }
    }
    db.objects.set(SYSTEM_REPOSITORIES_ID, { native: { repositories: native } });
    db.writes.clear();

    const deps = {
        objects: db.client,
        messages: { sendTo },
        diag: { tryStartDiagSend: () => false },
        systemChecks: {
            checkAvailableDockerUpdate: sinon.stub().resolves(),
            listUpdatableOsPackages: sinon.stub().resolves(),
            checkRebootRequired: sinon.stub().resolves(),
            disableBlocklistedInstances: sinon.stub().resolves(),
            autoUpgradeAdapters,
        },
        logger: silentLogger(),
        hostLogPrefix: 'host.testhost',
        requestedRepoUpdates: [],
    } as unknown as RepositoryCommandsDeps;

    return { commands: createRepositoryCommands(deps), db, sendTo, autoUpgradeAdapters };
}

/**
 * A downloaded repository that is not due for an update
 *
 * @param adapters the adapters it lists
 * @param link where it is downloaded from
 */
function cached(adapters: Record<string, unknown>, link = 'https://example.invalid/sources.json'): Record<string, any> {
    return { link, json: null, hash: 'abc', time: new Date().toISOString(), content: adapters };
}

/**
 * A received `getRepository` message
 *
 * @param message what the requester asks for
 */
function request(message?: unknown): ioBroker.SendableMessage {
    return {
        command: 'getRepository',
        message,
        from: 'system.adapter.admin.0',
        callback: { id: 1 },
    } as unknown as ioBroker.SendableMessage;
}

/**
 * `system.repositories` as it is in the database now
 *
 * @param db the database
 */
function storedRepositories(db: FakeObjectsDb): Record<string, ioBroker.RepositoryInformation> {
    return db.objects.get(SYSTEM_REPOSITORIES_ID).native.repositories;
}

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

describe('getRepository and the content of inactive repositories', () => {
    it('deletes the content of an inactive repository, keeps its entry and does not start an auto upgrade', async () => {
        const { commands, db, sendTo, autoUpgradeAdapters } = await setup('stable', {
            stable: cached({ admin: { version: '7.0.0' } }),
            beta: cached({ admin: { version: '7.1.0' } }),
        });

        await commands.getRepository(request());

        assert.deepStrictEqual(sendTo.firstCall.args[2], { admin: { version: '7.0.0' } });
        assert.strictEqual(db.writes.get(SYSTEM_REPOSITORIES_ID), 1);
        assert.deepStrictEqual(storedRepositories(db).beta, {
            link: 'https://example.invalid/sources.json',
            json: null,
            hash: '',
        });
        assert.strictEqual(fileContent(db, 'beta.json.gz'), undefined);
        assert.deepStrictEqual(fileContent(db, 'stable.json.gz'), { admin: { version: '7.0.0' } });
        // the content of the active repository did not change, so there is nothing to upgrade to
        assert.strictEqual(autoUpgradeAdapters.callCount, 0);
    });

    it('keeps every repository of a multi repository setup and a repository requested explicitly', async () => {
        const { commands, db, sendTo } = await setup(['stable', 'custom'], {
            stable: cached({ admin: { version: '7.0.0' } }),
            custom: cached({ mine: { version: '1.0.0' } }),
            beta: cached({ admin: { version: '7.1.0' } }),
        });

        await commands.getRepository(request({ repo: ['beta'] }));

        assert.deepStrictEqual(sendTo.firstCall.args[2], { admin: { version: '7.1.0' } });
        // nothing was deleted and nothing was downloaded, so the object is not written
        assert.strictEqual(db.writes.get(SYSTEM_REPOSITORIES_ID), undefined);
    });

    it('does not write the object again once the inactive content is gone', async () => {
        const { commands, db } = await setup('stable', {
            stable: cached({ admin: { version: '7.0.0' } }),
            beta: { link: 'https://example.invalid/sources.json', json: null, hash: '' },
        });

        await commands.getRepository(request());

        assert.strictEqual(db.writes.get(SYSTEM_REPOSITORIES_ID), undefined);
    });
});

describe('getRepository and the files of the repositories', () => {
    let server: http.Server;
    let baseUrl: string;
    let served: { content: unknown; hash: string; /** Send only so many characters */ length?: number };
    let requests: string[];
    /** How many of the next requests of the hash fail, and how */
    let hashFailures: { count: number; status?: number };

    beforeEach(async () => {
        requests = [];
        hashFailures = { count: 0 };
        server = http.createServer((req, res) => {
            requests.push(req.url!);
            res.setHeader('Content-Type', 'application/json');
            if (req.url === '/sources-hash.json' && hashFailures.count > 0) {
                hashFailures.count--;
                if (hashFailures.status) {
                    res.statusCode = hashFailures.status;
                    res.end();
                } else {
                    req.socket.destroy();
                }
            } else if (req.url === '/sources-hash.json') {
                res.end(JSON.stringify({ hash: served.hash }));
            } else if (req.url === '/sources.json') {
                res.end(JSON.stringify(served.content).slice(0, served.length));
            } else {
                res.statusCode = 404;
                res.end();
            }
        });
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });

    afterEach(async () => {
        await new Promise(resolve => server.close(resolve));
    });

    it('downloads a repository that was not read yet into a gzipped file and describes it in its entry', async () => {
        served = {
            hash: 'h1',
            content: {
                _repoInfo: { stable: true, name: { en: 'Stable' }, repoTime: '2026-12-01T00:00:00.000Z' },
                admin: { version: '7.0.0', blockedVersions: [] },
                alexa2: { version: '3.14.1', blockedVersions: ['3.14.0'] },
            },
        };
        const { commands, db, sendTo, autoUpgradeAdapters } = await setup('stable', {
            stable: { link: `${baseUrl}/sources.json`, json: null },
        });

        await commands.getRepository(request());

        assert.deepStrictEqual(sendTo.firstCall.args[2], served.content);
        assert.deepStrictEqual(fileContent(db, 'stable.json.gz'), served.content);
        const entry = storedRepositories(db).stable;
        assert.strictEqual(entry.json, null);
        assert.strictEqual(entry.file, 'stable.json.gz');
        assert.strictEqual(entry.hash, 'h1');
        assert.strictEqual(entry.adapterCount, 2);
        assert.deepStrictEqual(entry.blockedVersions, { alexa2: ['3.14.0'] });
        assert.strictEqual(entry.repoInfo?.repoTime, '2026-12-01T00:00:00.000Z');
        assert.ok(entry.repoInfo?.repoReadTime, 'the time of the check is kept');
        assert.ok(entry.time);
        assert.ok(db.objects.has(SYSTEM_REPOSITORY_FILES_ID), 'the meta object of the files is created');
        assert.strictEqual(autoUpgradeAdapters.callCount, 1);
    });

    it('does not download an unchanged repository again when the update is forced, but writes the object', async () => {
        served = { hash: 'h1', content: { admin: { version: '7.1.0' } } };
        const { commands, db, sendTo, autoUpgradeAdapters } = await setup('stable', {
            stable: {
                ...cached({ admin: { version: '7.0.0' } }, `${baseUrl}/sources.json`),
                hash: 'h1',
                // older than the 30 seconds in which the server is not asked again
                time: new Date(Date.now() - 60_000).toISOString(),
            },
        });

        await commands.getRepository(request({ update: true }));

        assert.deepStrictEqual(requests, ['/sources-hash.json']);
        assert.deepStrictEqual(sendTo.firstCall.args[2], { admin: { version: '7.0.0' } });
        // written for the signal of the forced update, with the time of the check
        assert.strictEqual(db.writes.get(SYSTEM_REPOSITORIES_ID), 1);
        assert.strictEqual(autoUpgradeAdapters.callCount, 0);
    });

    for (const [failure, status] of [
        ['the connection is reset', undefined],
        ['the server answers with 503', 503],
    ] as const) {
        it(`keeps the content and its hash when the hash cannot be read, because ${failure}`, async () => {
            const old = { admin: { version: '7.0.0' } };
            served = { hash: 'h2', content: { admin: { version: '7.1.0' } } };
            hashFailures = { count: 3, status };
            const { commands, db, sendTo, autoUpgradeAdapters } = await setup('stable', {
                stable: {
                    ...cached(old, `${baseUrl}/sources.json`),
                    hash: 'h1',
                    time: new Date(Date.now() - 60_000).toISOString(),
                },
            });

            await commands.getRepository(request({ update: true }));

            assert.deepStrictEqual(requests, Array(3).fill('/sources-hash.json'), 'the content is not downloaded');
            assert.deepStrictEqual(sendTo.firstCall.args[2], old);
            assert.strictEqual(storedRepositories(db).stable.hash, 'h1');
            assert.strictEqual(autoUpgradeAdapters.callCount, 0);

            // the server works again
            await commands.getRepository(request({ update: true }));

            assert.deepStrictEqual(sendTo.secondCall.args[2], served.content);
            assert.strictEqual(storedRepositories(db).stable.hash, 'h2');
        });
    }

    it('asks again for the hash after a failed request', async () => {
        served = { hash: 'h1', content: { admin: { version: '7.1.0' } } };
        hashFailures = { count: 1 };
        const { commands, sendTo } = await setup('stable', {
            stable: {
                ...cached({ admin: { version: '7.0.0' } }, `${baseUrl}/sources.json`),
                hash: 'h1',
                time: new Date(Date.now() - 60_000).toISOString(),
            },
        });

        await commands.getRepository(request({ update: true }));

        assert.deepStrictEqual(requests, ['/sources-hash.json', '/sources-hash.json']);
        assert.deepStrictEqual(sendTo.firstCall.args[2], { admin: { version: '7.0.0' } });
    });

    it('downloads a repository that has no hash file', async () => {
        served = { hash: '', content: { mine: { version: '1.1.0' } } };
        hashFailures = { count: 1, status: 404 };
        const { commands, sendTo } = await setup('custom', {
            custom: {
                ...cached({ mine: { version: '1.0.0' } }, `${baseUrl}/sources.json`),
                time: new Date(Date.now() - 60_000).toISOString(),
            },
        });

        await commands.getRepository(request({ update: true }));

        assert.deepStrictEqual(requests, ['/sources-hash.json', '/sources.json']);
        assert.deepStrictEqual(sendTo.firstCall.args[2], served.content);
    });

    it('downloads a repository without stored content even if its hash cannot be read', async () => {
        served = { hash: 'h1', content: { admin: { version: '7.1.0' } } };
        hashFailures = { count: 3 };
        const { commands, db, sendTo } = await setup('stable', {
            stable: { link: `${baseUrl}/sources.json`, json: null },
        });

        await commands.getRepository(request());

        assert.deepStrictEqual(sendTo.firstCall.args[2], served.content);
        assert.deepStrictEqual(fileContent(db, 'stable.json.gz'), served.content);
    });

    it('downloads the repository again when its file is missing', async () => {
        served = { hash: 'h1', content: { admin: { version: '7.1.0' } } };
        const { commands, db, sendTo } = await setup('stable', {
            stable: {
                link: `${baseUrl}/sources.json`,
                json: null,
                hash: 'h1',
                time: new Date().toISOString(),
                file: 'stable.json.gz',
            },
        });

        await commands.getRepository(request());

        assert.deepStrictEqual(requests, ['/sources-hash.json', '/sources.json']);
        assert.deepStrictEqual(sendTo.firstCall.args[2], { admin: { version: '7.1.0' } });
        assert.deepStrictEqual(fileContent(db, 'stable.json.gz'), { admin: { version: '7.1.0' } });
    });

    it('moves the content of a js-controller 7 object into the files without downloading it', async () => {
        const legacy = {
            _repoInfo: { name: { en: 'Stable' }, repoTime: '2026-11-01T00:00:00.000Z' },
            admin: { version: '7.0.0' },
        };
        const { commands, db, sendTo, autoUpgradeAdapters } = await setup('stable', {
            stable: { link: `${baseUrl}/sources.json`, json: legacy, hash: 'h1', time: new Date().toISOString() },
        });

        await commands.getRepository(request());

        assert.deepStrictEqual(requests, []);
        assert.deepStrictEqual(sendTo.firstCall.args[2], legacy);
        assert.deepStrictEqual(fileContent(db, 'stable.json.gz'), legacy);
        const entry = storedRepositories(db).stable;
        assert.strictEqual(entry.json, null);
        assert.strictEqual(entry.hash, 'h1', 'the hash still describes the content');
        assert.strictEqual(entry.adapterCount, 1);
        assert.strictEqual(db.writes.get(SYSTEM_REPOSITORIES_ID), 1);
        assert.strictEqual(autoUpgradeAdapters.callCount, 0);
    });

    it('keeps the stored content when only a part of the repository was on the server, and takes the whole one later', async () => {
        const old = { admin: { version: '7.0.0' } };
        served = { hash: 'h2', content: { admin: { version: '7.1.0' } }, length: 20 };
        const { commands, db, sendTo, autoUpgradeAdapters } = await setup('stable', {
            stable: {
                ...cached(old, `${baseUrl}/sources.json`),
                hash: 'h1',
                time: new Date(Date.now() - 60_000).toISOString(),
            },
        });

        await commands.getRepository(request({ update: true }));

        assert.deepStrictEqual(sendTo.firstCall.args[2], old);
        assert.deepStrictEqual(fileContent(db, 'stable.json.gz'), old);
        assert.strictEqual(storedRepositories(db).stable.hash, 'h1');
        assert.strictEqual(autoUpgradeAdapters.callCount, 0);

        served.length = undefined;
        await commands.getRepository(request({ update: true }));

        assert.deepStrictEqual(sendTo.secondCall.args[2], served.content);
        assert.deepStrictEqual(fileContent(db, 'stable.json.gz'), served.content);
        assert.strictEqual(storedRepositories(db).stable.hash, 'h2');
    });

    it('stores nothing when the first download is not a repository', async () => {
        served = { hash: 'h1', content: ['no', 'repository'] };
        const { commands, db, sendTo } = await setup('stable', {
            stable: { link: `${baseUrl}/sources.json`, json: null },
        });

        await commands.getRepository(request());

        assert.deepStrictEqual(sendTo.firstCall.args[2], {});
        assert.strictEqual(db.files.size, 0);
        assert.strictEqual(storedRepositories(db).stable.hash, undefined);
    });

    it('downloads the repository again when its stored content is damaged, also with an unchanged hash', async () => {
        served = { hash: 'h1', content: { admin: { version: '7.1.0' } } };
        const { commands, db, sendTo } = await setup('stable', {
            // invalid JSON, which earlier versions stored as text
            stable: { ...cached('{"admin":{"vers' as any, `${baseUrl}/sources.json`), hash: 'h1' },
        });

        await commands.getRepository(request());

        assert.deepStrictEqual(sendTo.firstCall.args[2], served.content);
        assert.deepStrictEqual(fileContent(db, 'stable.json.gz'), served.content);
    });

    it('downloads the repository again when the content of a js-controller 7 object is damaged', async () => {
        served = { hash: 'h1', content: { admin: { version: '7.1.0' } } };
        const { commands, db, sendTo } = await setup('stable', {
            stable: {
                link: `${baseUrl}/sources.json`,
                json: '{"admin":{"vers',
                hash: 'h1',
                time: new Date().toISOString(),
            },
        });

        await commands.getRepository(request());

        assert.deepStrictEqual(sendTo.firstCall.args[2], served.content);
        assert.deepStrictEqual(fileContent(db, 'stable.json.gz'), served.content);
        assert.strictEqual(storedRepositories(db).stable.json, null);
    });
});
