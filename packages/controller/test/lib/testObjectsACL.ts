import type { TestContext } from '../_Types.js';
import assert from 'node:assert/strict';

/**
 * Register the object ACL (access control) tests on the given mocha test function
 *
 * @param it The mocha test function to register the tests on
 * @param context The shared test context (adapter, states and objects clients)
 */
export function register(it: Mocha.TestFunction, context: TestContext): void {
    const textName = `${context.name} objects: `;

    const secretId = 'system.adapter.userMayNotReadIt';

    it(`${textName}should create users and groups`, () => {
        const objects = context.objects;

        return objects
            .setObject('system.group.user', {
                _id: 'system.group.user',
                type: 'group',
                common: {
                    name: 'User',
                    members: ['system.user.user'],
                    dontDelete: true,
                    acl: {
                        object: {
                            list: true,
                            read: true,
                            write: false,
                            delete: false,
                            create: false,
                        },
                        state: {
                            list: true,
                            read: true,
                            write: true,
                            create: true,
                            delete: false,
                        },
                        users: {
                            list: true,
                            read: true,
                            write: false,
                            create: false,
                            delete: false,
                        },
                        other: {
                            execute: false,
                            http: true,
                            sendto: false,
                        },
                        file: {
                            list: true,
                            read: true,
                            write: false,
                            create: false,
                            delete: false,
                        },
                    },
                },
                native: {},
            })
            .then(() =>
                objects.setObject('system.user.user', {
                    _id: 'system.user.user',
                    common: {
                        name: 'User',
                        icon: '',
                        color: '#44d8f1',
                        enabled: true,
                        password:
                            'pbkdf2$10000$47785e10d8e468765c06b371f45981d625274dec3f8f6261b12d67320d07e7844e1e30df575f55ed3686804fbbae442ee9503c9c93fdcff4c46b8243200e1839b77fa18f769c9f71b13f12c4002e1cee03e6fa54878a2d6a9629589bd9169459989fc63abddce94690e5744e69658be43e1a9c7b38f1535eb9946a05394ee16f3724b75e0829ece04a05ef8848509d27b7944a9e064bba9341350d39d7a7e5bc4fe1980ae6da737c9e5e79e5a5a7e969825e94302c047a6054f3524b71c52acd33f2f83b1ed026c05af514da0a2e57c2267aeb10021f9503b5db02d8cc946421604f73548ceecc2a10b44be6a5b859e43e706cc86ee36b21984fc33abf9b2d66$0c4a5d538c84116846aac1c20fdc3fdd',
                    },
                    type: 'user',
                    native: {},
                    from: 'system.adapter.admin.0',
                    user: 'system.user.admin',
                    ts: 1534947164702,
                    acl: {
                        object: 1636, // 0664
                        owner: 'system.user.admin',
                        ownerGroup: 'system.group.administrator',
                    },
                }),
            )
            .then(() =>
                objects.setObject(secretId, {
                    _id: secretId,
                    common: {
                        name: 'userMayNotReadIt',
                        enabled: true,
                        installedVersion: '1.0.0',
                        version: '1.0.0',
                        mode: 'daemon',
                        platform: 'Javascript/Node.js',
                        materialize: false,
                        materializeTab: false,
                    },
                    type: 'adapter',
                    native: {},
                    acl: {
                        object: 1536, // 0600
                        owner: 'system.user.admin',
                        ownerGroup: 'system.group.administrator',
                    },
                    objects: [],
                    instanceObjects: [],
                }),
            );
    }).timeout(2_000);

    it(`${textName}invalid user name must be checked #1`, async () => {
        const objects = context.objects;
        try {
            // @ts-expect-error test
            await objects.getObjectsAsync(secretId, { user: 'admin' });
            assert.fail('Never happens');
        } catch (e) {
            console.error(e.message);
            assert.strictEqual(e.message, 'invalid user name: admin');
        }
    }).timeout(2_000);

    it(`${textName}invalid user name must be checked #2`, () => {
        const objects = context.objects;
        return objects
            .getObject(secretId, { user: 'system.user.admin1' })
            .then(_obj => {
                assert.fail('Never happens');
            })
            .catch(err => {
                console.error(err.message);
                assert.strictEqual(err.message, 'permissionError');
            });
    }).timeout(2_000);

    it(`${textName}admin may read secret object`, () => {
        const objects = context.objects;
        return objects
            .getObject(secretId, { user: 'system.user.admin' })
            .then(obj => {
                assert.ok(obj);
            })
            .catch(err => {
                console.error(err.message);
                assert.fail('Never happens');
            });
    }).timeout(2_000);

    it(`${textName}user may not read secret object`, () => {
        const objects = context.objects;
        return objects
            .getObject(secretId, { user: 'system.user.user' })
            .then(_obj => {
                assert.fail('Never happens');
            })
            .catch(err => {
                assert.strictEqual(err.message, 'permissionError');
            });
    }).timeout(2_000);

    it(`${textName}default acl from system.config should be used`, async () => {
        const objects = context.objects;

        await objects.setObjectAsync('test.defAcl', {
            type: 'state',
            common: {
                type: 'number',
                read: true,
                write: true,
                role: 'state',
                name: 'test ack',
            },
            native: {},
        });
        const obj = await objects.getObjectAsync('test.defAcl');

        assert.strictEqual(obj!.acl!.owner, 'system.user.governor');
        assert.strictEqual(obj!.acl!.ownerGroup, 'system.group.senatorGroup');
    }).timeout(2_000);

    it(`${textName}default acl from system.config can be overwritten via acl`, async () => {
        const objects = context.objects;
        await objects.setObjectAsync('test.overwriteAclDef', {
            type: 'state',
            common: {
                type: 'string',
                name: 'Test',
                role: 'state',
                read: true,
                write: true,
            },
            native: {},
            acl: {
                object: 1636,
                state: 1636,
                owner: 'system.user.user',
                ownerGroup: 'system.group.administrator',
            },
        });
        const obj = await objects.getObjectAsync('test.overwriteAclDef');
        assert.strictEqual(obj!.acl!.owner, 'system.user.user');
        assert.strictEqual(obj!.acl!.ownerGroup, 'system.group.administrator');
    }).timeout(2_000);

    it(`${textName}default acl from system.config is used when user is admin`, async () => {
        const objects = context.objects;
        await objects.setObjectAsync(
            'test.aclAdmin',
            {
                type: 'state',
                common: {
                    type: 'string',
                    role: 'state',
                    read: true,
                    write: true,
                    name: 'test',
                },
                native: {},
            },
            { user: 'system.user.admin' },
        );
        const obj = await objects.getObjectAsync('test.aclAdmin');
        assert.strictEqual(obj!.acl!.owner, 'system.user.governor');
        assert.strictEqual(obj!.acl!.ownerGroup, 'system.group.senatorGroup');
    }).timeout(2_000);

    it(`${textName}default acl from system.config is used when user is admin and can be modified on the fly`, async () => {
        const objects = context.objects;

        // get the system.config to save the acl
        const config = await objects.getObject('system.config');

        config!.common.defaultNewAcl = {
            object: 1636,
            state: 1636,
            file: 1636,
            owner: 'system.user.notGovernor',
            ownerGroup: 'system.group.notSenatorGroup',
        };

        // we change the acl during runtime - the client applies it as soon as it is notified about the change
        await objects.setObject('system.config', config!);

        // The notification comes over another connection than the answer to setObject, so it may arrive after it
        const id = 'test.aclAdminChange';
        const deadline = Date.now() + 1_500;
        let obj: ioBroker.Object | null | undefined;
        while (true) {
            await objects.setObject(
                id,
                {
                    type: 'state',
                    common: {
                        type: 'string',
                        role: 'state',
                        name: 'test',
                        read: true,
                        write: true,
                    },
                    native: {},
                },
                { user: 'system.user.admin' },
            );
            obj = await objects.getObjectAsync(id);
            if (obj!.acl!.owner === 'system.user.notGovernor' || Date.now() > deadline) {
                break;
            }
            // an existing object keeps its acl, so it has to be created anew
            await objects.delObjectAsync(id);
            await new Promise(resolve => setTimeout(resolve, 10));
        }
        assert.strictEqual(obj!.acl!.owner, 'system.user.notGovernor');
        assert.strictEqual(obj!.acl!.ownerGroup, 'system.group.notSenatorGroup');
    }).timeout(2_000);

    // Directories have no entry of their own: reading them is checked against `acl.file` of the meta object
    const openMetaId = 'aclDirTest.open';
    const closedMetaId = 'aclDirTest.closed';
    const user = 'system.user.user';

    it(`${textName}files: prepare meta objects and files`, async () => {
        const objects = context.objects;

        // new files and directories without own rights get "nothing for everybody"
        const defaultNewAcl = {
            object: 1632,
            state: 1632,
            file: 1632,
            owner: 'system.user.admin' as const,
            ownerGroup: 'system.group.administrator' as const,
        };
        const config = await objects.getObject('system.config');
        config!.common.defaultNewAcl = defaultNewAcl;
        await objects.setObject('system.config', config!);
        await objects.setDefaultAcl(defaultNewAcl);

        for (const [id, file] of [
            [openMetaId, 0x664],
            [closedMetaId, 0x660],
        ] as const) {
            await objects.setObject(id, {
                type: 'meta',
                common: { name: id, type: 'meta.user' },
                native: {},
                acl: {
                    object: 0x664,
                    file,
                    owner: 'system.user.admin',
                    ownerGroup: 'system.group.administrator',
                } as ioBroker.ObjectACL,
            });
            await objects.writeFileAsync(id, 'sub/public.txt', 'public');
            await objects.writeFileAsync(id, 'sub/secret.txt', 'secret');
            await objects.chmodFileAsync(id, 'sub/public.txt', { mode: 0x644 });
            await objects.chmodFileAsync(id, 'sub/secret.txt', { mode: 0x600 });
        }

        const meta = await objects.getObject(openMetaId);
        assert.strictEqual((meta!.acl as unknown as { file: number }).file, 0x664);
    }).timeout(5_000);

    it(`${textName}files: user may list a directory if acl.file of the meta object allows it`, async () => {
        const objects = context.objects;

        const root = await objects.readDirAsync(openMetaId, '', { user });
        assert.ok(root.find(entry => entry.file === 'sub' && entry.isDir));

        const sub = await objects.readDirAsync(openMetaId, 'sub', { user });
        const names = sub.map(entry => entry.file);
        assert.ok(names.includes('public.txt'));
        // a file that the user may not read is not listed
        assert.ok(!names.includes('secret.txt'));

        const publicFile = sub.find(entry => entry.file === 'public.txt')!;
        assert.strictEqual(publicFile.acl!.read, true);
        // the group of the user may not write files
        assert.strictEqual(publicFile.acl!.write, false);
    }).timeout(2_000);

    it(`${textName}files: admin lists every file`, async () => {
        const objects = context.objects;

        const sub = await objects.readDirAsync(openMetaId, 'sub', { user: 'system.user.admin' });
        const names = sub.map(entry => entry.file);
        assert.ok(names.includes('public.txt'));
        assert.ok(names.includes('secret.txt'));
    }).timeout(2_000);

    it(`${textName}files: user may not list a directory if acl.file of the meta object does not allow it`, async () => {
        const objects = context.objects;

        await assert.rejects(objects.readDirAsync(closedMetaId, '', { user }), { message: 'permissionError' });
        await assert.rejects(objects.readDirAsync(closedMetaId, 'sub', { user }), { message: 'permissionError' });
    }).timeout(2_000);

    it(`${textName}files: the rights of a file itself still apply`, async () => {
        const objects = context.objects;

        const { file } = await objects.readFile(openMetaId, 'sub/public.txt', { user });
        assert.strictEqual(file?.toString(), 'public');

        await assert.rejects(objects.readFile(openMetaId, 'sub/secret.txt', { user }), {
            message: 'permissionError',
        });
        // a file in the closed meta object, that everybody may read
        const closedPublic = await objects.readFile(closedMetaId, 'sub/public.txt', { user });
        assert.strictEqual(closedPublic.file?.toString(), 'public');
    }).timeout(2_000);

    it(`${textName}files: acl.file of the meta object does not allow to create files`, async () => {
        const objects = context.objects;

        await assert.rejects(objects.writeFileAsync(openMetaId, 'sub/new.txt', 'new', { user }), {
            message: 'permissionError',
        });
        assert.strictEqual(await objects.fileExists(openMetaId, 'sub/new.txt'), false);
    }).timeout(2_000);

    describe(`${textName}rights of a limited user`, () => {
        const limitedUser = 'system.user.limited';
        /** May write objects, but may neither read nor change users */
        const options = { user: limitedUser } as const;
        const admins = { owner: 'system.user.admin', ownerGroup: 'system.group.administrator' } as const;
        const secretState = 'limited.0.secret';
        const secretAlias = 'alias.0.limited.secret';
        const openState = 'limited.0.zopen';
        const openAlias = 'alias.0.limited.zopen';

        const denied = (promise: Promise<unknown>): Promise<void> => assert.rejects(promise, /permissionError/);

        it('prepares the user, the group and the objects', async () => {
            const { objects, states } = context;
            const none = { list: true, read: false, write: false, create: false, delete: false };
            await objects.setObject('system.group.limited', {
                type: 'group',
                common: {
                    name: 'Limited',
                    members: [limitedUser],
                    acl: {
                        object: { list: true, read: true, write: true, delete: true },
                        state: { list: true, read: true, write: true, create: true, delete: true },
                        users: none,
                        other: { execute: false, http: false, sendto: false },
                        file: none,
                    },
                },
                native: {},
                acl: { object: 0x644, ...admins },
            } as any);
            for (const id of [limitedUser, 'system.user.victim'] as const) {
                await objects.setObject(id, {
                    type: 'user',
                    common: { name: id, password: 'hash', enabled: true },
                    native: {},
                    // everybody may write it, as far as the rights of the object are concerned
                    acl: { object: 0x666, ...admins },
                } as any);
            }
            for (const [id, mode, alias] of [
                [secretState, 0x600, undefined],
                [openState, 0x666, undefined],
                [secretAlias, 0x600, secretState],
                [openAlias, 0x666, openState],
            ] as const) {
                await objects.setObject(id, {
                    type: 'state',
                    common: {
                        name: id,
                        type: 'string',
                        role: 'state',
                        read: true,
                        write: true,
                        custom: { 'history.0': { enabled: true } },
                        ...(alias ? { alias: { id: alias } } : undefined),
                    },
                    native: {},
                    acl: { object: mode, state: mode, ...admins },
                } as any);
            }
            await states.setState(secretState, { val: 'secret', ack: true });
            await states.setState(openState, { val: 'open', ack: true });
        });

        it('setObject keeps the rights of the stored object', async () => {
            const { objects } = context;
            const obj = (await objects.getObject(secretState))!;
            await denied(
                objects.setObject(secretState, { ...obj, common: { ...obj.common, name: 'x' } } as any, options),
            );
            assert.equal((await objects.getObject(secretState))!.common.name, secretState);

            const open = (await objects.getObject(openState))!;
            await objects.setObject(openState, open, options);
            await objects.setObject('limited.0.new', { type: 'channel', common: { name: 'n' }, native: {} }, options);
            assert.ok(await objects.getObject('limited.0.new'));
        });

        it('changes, creates and deletes no users and groups without the rights for them', async () => {
            const { objects } = context;
            const victim = (await objects.getObject('system.user.victim'))!;
            const user = { type: 'user', common: { name: 'n', password: '', enabled: true }, native: {} } as any;
            await denied(objects.setObject('system.user.victim', victim, options));
            await denied(objects.extendObject('system.user.victim', { common: { password: 'x' } }, options));
            await denied(objects.delObject('system.user.victim', options));
            await denied(objects.setObject('system.user.created', user, options));
            await denied(objects.extendObject('system.user.created', user, options));
            const group = { type: 'group', common: { name: 'n', members: [limitedUser] }, native: {} } as any;
            await denied(objects.setObject('system.group.administrator', group, options));
            assert.deepEqual(await objects.getObject('system.user.victim'), victim);
            assert.ok(!(await objects.getObject('system.user.created')));
        });

        it('reads no users without the right for them, but the own one', async () => {
            const { objects } = context;
            await denied(objects.getObject('system.user.victim', options));
            assert.ok(await objects.getObject(limitedUser, options));
            const { rows } = await objects.getObjectView('system', 'user', {}, options);
            assert.deepEqual(
                rows.map(row => row.id),
                [limitedUser],
            );
            assert.ok((await objects.getObjectView('system', 'user', {})).rows.length > 1);
        });

        it('object views leave out what the user may not read', async () => {
            const { objects } = context;
            const params = { startkey: 'limited.0.', endkey: 'limited.0.\u9999' };
            for (const search of ['state', 'custom'] as const) {
                const ids = async (opts?: typeof options): Promise<string[]> =>
                    (await objects.getObjectView('system', search, params, opts)).rows.map(row => row.id).sort();
                assert.deepEqual(await ids(), [secretState, openState], search);
                assert.deepEqual(await ids(options), [openState], search);
            }
        });

        it('gives the secret of the system to administrators only and keeps it on a write', async () => {
            const { adapter, objects } = context;
            const id = 'system.config';
            const before = await objects.getObject(id);
            const secret = 'secret-of-the-system';
            const admin = { user: 'system.user.admin' } as const;
            const read = async (): Promise<any> => objects.getObject(id);
            await objects.setObject(id, {
                type: 'config',
                common: { name: 'System configuration', language: 'en', custom: { 'x.0': {} } },
                native: { secret, vendor: { id: 'v' } },
                // everybody may read and write it, as far as the rights of the object are concerned
                acl: { object: 0x666, ...admins },
            } as any);
            await objects.setObject('_design/limited', {
                language: 'javascript',
                views: { config: { map: "function(doc) { if (doc.type === 'config') { emit(doc._id, doc) } }" } },
            } as any);
            try {
                // a new one for every call, as the views change it
                const range = (): ioBroker.GetObjectViewParams => ({ startkey: id, endkey: id });
                const fromView = async (design: string, opts?: any): Promise<any> =>
                    (await objects.getObjectView(design, 'config', range(), opts)).rows.find(
                        ({ value }: any) => value._id === id,
                    )!.value;
                const readers: Record<string, (opts?: any) => Promise<any>> = {
                    getObject: opts => objects.getObject(id, opts),
                    getObjects: async opts => (await objects.getObjects([id], opts))[0],
                    getObjectsByPattern: async opts => (await objects.getObjectsByPattern(id, opts))![0],
                    getObjectList: async opts => (await objects.getObjectList(range(), opts)).rows[0].value,
                    'getObjectList doc': async opts => (await objects.getObjectList(range(), opts)).rows[0].doc,
                    'view config': opts => fromView('system', opts),
                    'own view': opts => fromView('limited', opts),
                    getForeignObject: opts => adapter.getForeignObjectAsync(id, opts),
                    extendObject: async opts =>
                        (await objects.extendObject(id, { common: { language: 'de' } }, opts)).value,
                };
                for (const [name, reader] of Object.entries(readers)) {
                    const limited = await reader(options);
                    assert.equal(limited.native.secret, undefined, name);
                    assert.deepEqual(limited.native.vendor, { id: 'v' }, name);
                    assert.ok(limited.common.language, name);
                    assert.equal((await reader(admin)).native.secret, secret, name);
                    assert.equal((await reader()).native.secret, secret, name);
                }

                // what was read without the secret is written back
                const limited: any = await objects.getObject(id, options);
                limited.common.language = 'fr';
                await objects.setObject(id, limited, options);
                assert.equal((await read()).common.language, 'fr');
                assert.deepEqual((await read()).native, { vendor: { id: 'v' }, secret });
                await objects.setObject(id, { ...limited, native: undefined }, options);
                assert.equal((await read()).native.secret, secret);
                await objects.extendObject(id, { native: { secret: 'other' } }, options);
                assert.equal((await read()).native.secret, secret);

                await objects.extendObject(id, { native: { secret: 'other' } }, admin);
                assert.equal((await read()).native.secret, 'other');
            } finally {
                await objects.delObject('_design/limited');
                if (before) {
                    await objects.setObject(id, before);
                } else {
                    await objects.delObject(id);
                }
            }
        }).timeout(5_000);

        it('gives the password hash of users to administrators only and keeps it on a write', async () => {
            const { adapter, objects } = context;
            const id = 'system.user.colleague';
            const groupId = 'system.group.helpers';
            // a user that may see and edit users, but is no administrator
            const helper = 'system.user.helper';
            const opts = { user: helper } as const;
            const admin = { user: 'system.user.admin' } as const;
            const hash = async (): Promise<string | undefined> =>
                ((await objects.getObject(id)) as any).common.password;
            const rights = { list: true, read: true, write: true, create: true, delete: false };
            // the promise does not wait for the end, only the callback does
            const setPassword = (
                pw: string,
                options: { user?: ioBroker.ObjectIDs.User } | null = null,
            ): Promise<void> =>
                new Promise((resolve, reject) => {
                    void adapter.setPassword(id, pw, options, err => (err ? reject(err) : resolve()));
                });

            for (const user of [id, helper] as const) {
                await objects.setObject(user, {
                    type: 'user',
                    common: { name: user.split('.').pop()!, enabled: true, password: '' },
                    native: {},
                    acl: { object: 0x666, ...admins },
                } as any);
            }
            await objects.setObject(groupId, {
                type: 'group',
                common: {
                    name: 'helpers',
                    members: [helper],
                    acl: { object: rights, state: rights, users: rights, file: rights, other: {} },
                },
                native: {},
                acl: { object: 0x666, ...admins },
            } as any);
            await objects.setObject('_design/people', {
                language: 'javascript',
                views: { user: { map: "function(doc) { if (doc.type === 'user') { emit(doc._id, doc) } }" } },
            } as any);
            try {
                await setPassword('first');
                const first = await hash();
                assert.ok(first);

                // a new one for every call, as the views change it
                const range = (): ioBroker.GetObjectViewParams => ({ startkey: id, endkey: id });
                const fromView = async (design: string, options?: any): Promise<any> =>
                    (await objects.getObjectView(design, 'user', range(), options)).rows.find(
                        ({ value }: any) => value._id === id,
                    )!.value;
                const readers: Record<string, (options?: any) => Promise<any>> = {
                    getObject: options => objects.getObject(id, options),
                    getObjects: async options => (await objects.getObjects([id], options))[0],
                    getObjectsByPattern: async options => (await objects.getObjectsByPattern(id, options))![0],
                    getObjectList: async options => (await objects.getObjectList(range(), options)).rows[0].value,
                    'view user': options => fromView('system', options),
                    'own view': options => fromView('people', options),
                    getForeignObjects: async options =>
                        (await adapter.getForeignObjectsAsync('system.user.*', 'user', options))[id],
                    extendObject: async options =>
                        (await objects.extendObject(id, { common: { color: '#fff' } }, options)).value,
                };
                for (const [name, reader] of Object.entries(readers)) {
                    const limited = await reader(opts);
                    assert.equal(limited.common.name, 'colleague', name);
                    assert.ok(!('password' in limited.common), name);
                    assert.equal((await reader(admin)).common.password, first, name);
                    assert.equal((await reader()).common.password, first, name);
                }
                // not even the own one
                assert.ok(!('password' in ((await objects.getObject(helper, opts)) as any).common));

                // what was read without the hash is written back
                const limited: any = await objects.getObject(id, opts);
                limited.common.name = 'renamed';
                await objects.setObject(id, limited, opts);
                assert.equal(((await objects.getObject(id)) as any).common.name, 'renamed');
                assert.equal(await hash(), first);

                // the password can still be checked and changed
                const check = (pw: string): Promise<boolean> =>
                    new Promise(resolve => void adapter.checkPassword(id, pw, opts, res => resolve(res)));
                assert.equal(await check('first'), true);
                assert.equal(await check('wrong'), false);
                await setPassword('second', opts);
                assert.notEqual(await hash(), first);
                assert.equal(await check('second'), true);
                assert.equal(await check('first'), false);
            } finally {
                for (const _id of ['_design/people', groupId, helper, id]) {
                    await objects.delObject(_id);
                }
            }
        }).timeout(10_000);

        it('setPassword reports that the password could not be saved', async () => {
            const { adapter, objects } = context;
            const id = 'system.user.reader';
            const groupId = 'system.group.readers';
            const opts = { user: id } as const;
            const rights = { list: true, read: true, write: false, create: false, delete: false };
            const viaCallback = (user: string, pw: string, options?: typeof opts): Promise<Error | null | undefined> =>
                new Promise(resolve => void adapter.setPassword(user, pw, options, err => resolve(err)));
            const isValid = async (pw: string): Promise<boolean> => (await adapter.checkPasswordAsync(id, pw))[0];

            await objects.setObject(id, {
                type: 'user',
                common: { name: 'reader', enabled: true, password: '' },
                native: {},
                acl: { object: 0x666, ...admins },
            } as any);
            await objects.setObject(groupId, {
                type: 'group',
                common: {
                    name: 'readers',
                    members: [id],
                    acl: { object: rights, state: rights, users: rights, file: rights, other: {} },
                },
                native: {},
                acl: { object: 0x666, ...admins },
            } as any);
            try {
                // the promise waits until the password is saved
                await adapter.setPassword(id, 'first');
                assert.equal(await isValid('first'), true);

                // this user may read users, but not write them
                for (const pw of ['second', '']) {
                    assert.match((await viaCallback(id, pw, opts))!.message, /permissionError/);
                    await assert.rejects(adapter.setPassword(id, pw, opts), /permissionError/);
                    await assert.rejects(adapter.setPasswordAsync(id, pw, opts), /permissionError/);
                    assert.equal(await isValid('first'), true);
                }
                assert.equal(await isValid('second'), false);

                assert.match((await viaCallback('system.user.nobody', 'pw'))!.message, /User does not exist/);
                await assert.rejects(adapter.setPassword('system.user.nobody', 'pw'), /User does not exist/);

                assert.ok(!(await viaCallback(id, 'third')));
                assert.equal(await isValid('third'), true);
            } finally {
                await objects.delObject(groupId);
                await objects.delObject(id);
            }
        }).timeout(10_000);

        it('getForeignStates with a pattern leaves out what the user may not read', async () => {
            const { adapter } = context;
            const read = async (pattern: string, opts?: typeof options): Promise<Record<string, unknown>> => {
                const result = await adapter.getForeignStatesAsync(pattern, opts);
                return Object.fromEntries(Object.entries(result).map(([id, state]) => [id, state?.val]));
            };
            assert.deepEqual(await read('limited.0.*'), { [secretState]: 'secret', [openState]: 'open' });
            assert.deepEqual(await read('limited.0.*', options), { [openState]: 'open' });
            assert.deepEqual(await read('alias.0.limited.*', options), { [openAlias]: 'open' });
            assert.deepEqual(await read(secretState, options), {});
        });

        it('checks the states of given objects by their position', async () => {
            const { adapter, objects } = context;
            const ids = [secretAlias, openAlias];
            const _objects = [await objects.getObject(secretAlias), await objects.getObject(openAlias)];
            const result = await adapter.getForeignStatesAsync(ids, { ...options, _objects } as any);
            assert.deepEqual(Object.keys(result), [openAlias]);
            assert.equal(result[openAlias].val, 'open');
        });
    });
}
