import assert from 'node:assert/strict';
import {
    MAX_CHANGE_SIZE,
    SECRET_MARKER,
    SECRET_PLACEHOLDER,
    describeAdapterChange,
    describeControllerChange,
    describeInstanceChange,
    diffInstanceSettings,
    isAuditSnapshot,
    snapshotAdapter,
    snapshotInstance,
    type InstanceSnapshot,
    type SecretHasher,
} from '@/lib/auditLog.js';

/**
 * Marks a secret with its value, so a test sees which value went in - the real one keys an HMAC
 *
 * @param value the secret value
 * @param encrypted whether it is listed in `encryptedNative`
 */
const visibleHasher: SecretHasher = (value, encrypted) => `${encrypted ? 'enc' : 'prot'}:${JSON.stringify(value)}`;

/**
 * Build an instance object
 *
 * @param native The native settings
 * @param over The parts of common this test wants to control
 * @param secrets The secret attributes
 * @param secrets.encryptedNative attributes stored encrypted
 * @param secrets.protectedNative attributes hidden from other adapters
 */
function instance(
    native: Record<string, unknown>,
    over: Partial<ioBroker.InstanceCommon> = {},
    secrets: { encryptedNative?: string[]; protectedNative?: string[] } = {},
): ioBroker.InstanceObject {
    return {
        _id: 'system.adapter.mqtt.0',
        type: 'instance',
        common: { name: 'mqtt', host: 'testhost', enabled: true, mode: 'daemon', version: '1.0.0', ...over },
        native,
        ...secrets,
    } as unknown as ioBroker.InstanceObject;
}

/**
 * Snapshot an instance with its settings
 *
 * @param obj the instance object
 */
function snap(obj: ioBroker.InstanceObject): InstanceSnapshot {
    return snapshotInstance(obj, true, visibleHasher);
}

describe('audit log', () => {
    describe('snapshotInstance', () => {
        it('replaces the secrets by a marker, also behind a path through an array', () => {
            const snapshot = snap(
                instance(
                    { user: 'me', pass: 'enc-1', devices: [{ token: 't1' }, { token: 't2' }], none: 'x' },
                    {},
                    { encryptedNative: ['pass', 'missing'], protectedNative: ['devices.token'] },
                ),
            );

            assert.deepEqual(snapshot.native, {
                user: 'me',
                pass: { [SECRET_MARKER]: 'enc:"enc-1"' },
                devices: [{ token: { [SECRET_MARKER]: 'prot:"t1"' } }, { token: { [SECRET_MARKER]: 'prot:"t2"' } }],
                none: 'x',
            });
        });

        it('keeps the settings of common a user changes, not what comes from io-package.json', () => {
            const snapshot = snap(instance({}, { loglevel: 'debug', schedule: '*/5 * * * *', version: '2.0.0' }));

            assert.deepEqual(snapshot.common, { loglevel: 'debug', schedule: '*/5 * * * *' });
        });

        it('keeps no settings if they are not logged', () => {
            const snapshot = snapshotInstance(instance({ port: 1883 }, { loglevel: 'debug' }), false, visibleHasher);

            assert.equal(snapshot.native, null);
            assert.deepEqual(snapshot.common, {});
            assert.equal(snapshot.enabled, true);
            assert.equal(snapshot.host, 'testhost');
        });

        it('does not change the object', () => {
            const obj = instance({ pass: 'secret' }, {}, { encryptedNative: ['pass'] });
            snap(obj);

            assert.equal(obj.native.pass, 'secret');
        });
    });

    describe('diffInstanceSettings', () => {
        it('lists every changed, added and removed setting by its path', () => {
            const changes = diffInstanceSettings(
                snap(instance({ port: 1883, bind: '0.0.0.0', old: true, tls: { cert: 'a' } })),
                snap(instance({ port: 1884, bind: '0.0.0.0', added: 'x', tls: { cert: 'b' } }, { loglevel: 'debug' })),
            );

            assert.deepEqual(changes, [
                { path: ['common', 'loglevel'], new: 'debug' },
                { path: ['native', 'added'], new: 'x' },
                { path: ['native', 'old'], old: true },
                { path: ['native', 'port'], old: 1883, new: 1884 },
                { path: ['native', 'tls', 'cert'], old: 'a', new: 'b' },
            ]);
        });

        it('compares an array as a whole, so that old can be set back at its path', () => {
            const changes = diffInstanceSettings(snap(instance({ list: [1, 2, 3] })), snap(instance({ list: [1, 3] })));

            assert.deepEqual(changes, [{ path: ['native', 'list'], old: [1, 2, 3], new: [1, 3] }]);
        });

        it('says that a secret changed, but not its value', () => {
            const secrets = { encryptedNative: ['pass'] };
            const changes = diffInstanceSettings(
                snap(instance({ pass: 'one' }, {}, secrets)),
                snap(instance({ pass: 'two' }, {}, secrets)),
            );

            assert.deepEqual(changes, [{ path: ['native', 'pass'], secret: true }]);
        });

        it('does not see a change of a secret whose marker stayed the same', () => {
            const secrets = { encryptedNative: ['pass'] };

            assert.deepEqual(
                diffInstanceSettings(
                    snap(instance({ pass: 'same' }, {}, secrets)),
                    snap(instance({ pass: 'same' }, {}, secrets)),
                ),
                [],
            );
        });

        it('hides a secret inside a value that was added as a whole', () => {
            const secrets = { protectedNative: ['devices.token'] };
            const changes = diffInstanceSettings(
                snap(instance({ devices: [] }, {}, secrets)),
                snap(instance({ devices: [{ name: 'lamp', token: 'abc' }] }, {}, secrets)),
            );

            assert.deepEqual(changes, [
                { path: ['native', 'devices'], old: [], new: [{ name: 'lamp', token: SECRET_PLACEHOLDER }] },
            ]);
        });

        it('says only that a setting changed if its values are too large', () => {
            const changes = diffInstanceSettings(
                snap(instance({ blob: 'a' })),
                snap(instance({ blob: 'b'.repeat(MAX_CHANGE_SIZE) })),
            );

            assert.deepEqual(changes, [{ path: ['native', 'blob'], tooLarge: true }]);
        });

        it('reports nothing if the settings were not logged before', () => {
            // otherwise switching the settings on would log every setting as added
            const before = snapshotInstance(instance({ port: 1883 }), false, visibleHasher);

            assert.deepEqual(diffInstanceSettings(before, snap(instance({ port: 1884 }))), []);
        });
    });

    describe('describeAdapterChange', () => {
        it('tells an installation, an upgrade, a downgrade and a deletion apart', () => {
            assert.deepEqual(describeAdapterChange('mqtt', undefined, { version: '1.0.0' }), {
                event: 'adapterInstalled',
                adapter: 'mqtt',
                version: '1.0.0',
            });
            assert.equal(
                describeAdapterChange('mqtt', { version: '1.0.0' }, { version: '1.1.0' })?.event,
                'adapterUpgraded',
            );
            assert.equal(
                describeAdapterChange('mqtt', { version: '1.1.0' }, { version: '1.0.0' })?.event,
                'adapterDowngraded',
            );
            assert.deepEqual(describeAdapterChange('mqtt', { version: '1.0.0' }, undefined), {
                event: 'adapterDeleted',
                adapter: 'mqtt',
                previousVersion: '1.0.0',
            });
        });

        it('names both versions and both sources of an upgrade', () => {
            assert.deepEqual(
                describeAdapterChange(
                    'mqtt',
                    { version: '1.0.0', installedFrom: 'iobroker.mqtt@1.0.0' },
                    { version: '1.1.0', installedFrom: 'iobroker.mqtt@1.1.0' },
                ),
                {
                    event: 'adapterUpgraded',
                    adapter: 'mqtt',
                    version: '1.1.0',
                    previousVersion: '1.0.0',
                    installedFrom: 'iobroker.mqtt@1.1.0',
                    previousInstalledFrom: 'iobroker.mqtt@1.0.0',
                },
            );
        });

        it('notices the same version installed from GitHub instead of npm', () => {
            assert.equal(
                describeAdapterChange(
                    'mqtt',
                    { version: '1.0.0', installedFrom: 'iobroker.mqtt@1.0.0' },
                    { version: '1.0.0', installedFrom: 'ioBroker/ioBroker.mqtt#main' },
                )?.event,
                'adapterSourceChanged',
            );
        });

        it('does not take two spellings of the same npm package for another source', () => {
            assert.equal(
                describeAdapterChange(
                    'mqtt',
                    { version: '1.0.0', installedFrom: 'iobroker.mqtt' },
                    { version: '1.0.0', installedFrom: 'iobroker.mqtt@1.0.0' },
                ),
                null,
            );
        });

        it('takes a change between versions semver cannot read for an upgrade', () => {
            assert.equal(
                describeAdapterChange('mqtt', { version: 'abc' }, { version: 'def' })?.event,
                'adapterUpgraded',
            );
        });
    });

    describe('describeControllerChange', () => {
        it('notices an upgrade and a downgrade, also between pre-releases', () => {
            assert.equal(
                describeControllerChange('8.0.0-beta.1-20261129-410230535', '8.0.0-beta.2-20261205-1234abcd')?.event,
                'controllerUpgraded',
            );
            assert.equal(describeControllerChange('8.0.0', '7.2.5')?.event, 'controllerDowngraded');
        });

        it('says nothing without a version to compare with', () => {
            assert.equal(describeControllerChange(undefined, '8.0.0'), null);
            assert.equal(describeControllerChange('8.0.0', '8.0.0'), null);
        });
    });

    describe('describeInstanceChange', () => {
        const live = { instance: 'mqtt.0', offline: false };

        it('logs a new instance as created, and one found on the start as added', () => {
            const after = snap(instance({}));

            assert.deepEqual(describeInstanceChange(live, undefined, after), [
                { event: 'instanceCreated', adapter: 'mqtt', instance: 'mqtt.0', version: '1.0.0' },
            ]);
            // it may as well have moved here
            assert.deepEqual(describeInstanceChange({ ...live, offline: true }, undefined, after), [
                { event: 'instanceAdded', adapter: 'mqtt', instance: 'mqtt.0', version: '1.0.0' },
            ]);
        });

        it('leaves an instance which moved here to the host it left', () => {
            assert.deepEqual(describeInstanceChange({ ...live, movedHere: true }, undefined, snap(instance({}))), []);
        });

        it('logs an instance which moved to another host', () => {
            assert.deepEqual(describeInstanceChange({ ...live, otherHost: 'pi' }, snap(instance({})), undefined), [
                { event: 'instanceMoved', adapter: 'mqtt', instance: 'mqtt.0', version: '1.0.0', toHost: 'pi' },
            ]);
        });

        it('keeps the settings of a deleted instance, without its secrets', () => {
            const before = snap(
                instance({ port: 1883, pass: 'x' }, { loglevel: 'warn' }, { encryptedNative: ['pass'] }),
            );

            assert.deepEqual(describeInstanceChange(live, before, undefined), [
                {
                    event: 'instanceDeleted',
                    adapter: 'mqtt',
                    instance: 'mqtt.0',
                    version: '1.0.0',
                    settings: { common: { loglevel: 'warn' }, native: { port: 1883, pass: SECRET_PLACEHOLDER } },
                },
            ]);
        });

        it('logs that an instance was disabled and what was changed with it', () => {
            const events = describeInstanceChange(
                live,
                snap(instance({ port: 1883 })),
                snap(instance({ port: 1884 }, { enabled: false })),
            );

            assert.deepEqual(events, [
                { event: 'instanceDisabled', adapter: 'mqtt', instance: 'mqtt.0', version: '1.0.0' },
                {
                    event: 'instanceChanged',
                    adapter: 'mqtt',
                    instance: 'mqtt.0',
                    version: '1.0.0',
                    changes: [{ path: ['native', 'port'], old: 1883, new: 1884 }],
                },
            ]);
        });

        it('logs nothing for a change of what comes from io-package.json', () => {
            assert.deepEqual(
                describeInstanceChange(
                    live,
                    snap(instance({}, { version: '1.0.0' })),
                    snap(instance({}, { version: '1.1.0' })),
                ),
                [],
            );
        });

        it('names the version the settings belong to: the last one of a deleted instance, the new one of a change', () => {
            const before = snap(instance({ port: 1883 }, { version: '1.0.0' }));
            const after = snap(instance({ port: 1884 }, { version: '2.0.0' }));

            assert.equal(describeInstanceChange(live, before, after)[0].version, '2.0.0');
            assert.equal(describeInstanceChange(live, before, undefined)[0].version, '1.0.0');
            // an instance object without a version leaves it out instead of writing null
            const [created] = describeInstanceChange(live, undefined, snap(instance({}, { version: undefined })));
            assert.equal('version' in created, false);
        });

        it('logs a restart: the object of an enabled instance written again without a change of its settings', () => {
            const restarted = [{ event: 'instanceRestarted', adapter: 'mqtt', instance: 'mqtt.0', version: '1.0.0' }];

            assert.deepEqual(
                describeInstanceChange(live, snap(instance({ port: 1883 })), snap(instance({ port: 1883 }))),
                restarted,
            );
            // what comes from io-package.json restarts it as well, as long as the version stays
            assert.deepEqual(
                describeInstanceChange(
                    live,
                    snap(instance({}, { icon: 'mqtt.png' })),
                    snap(instance({}, { icon: 'mqtt-broker.png' })),
                ),
                restarted,
            );
        });

        it('logs no restart of a disabled instance, offline, without the settings or with a new version', () => {
            const same = (over: Partial<ioBroker.InstanceCommon> = {}): [InstanceSnapshot, InstanceSnapshot] => [
                snap(instance({ port: 1883 }, over)),
                snap(instance({ port: 1883 }, over)),
            ];

            assert.deepEqual(describeInstanceChange(live, ...same({ enabled: false })), []);
            // a change found on the start is the net change, there was no restart to see
            assert.deepEqual(describeInstanceChange({ ...live, offline: true }, ...same()), []);
            // without the settings a changed setting would look like a restart
            const withoutSettings = snapshotInstance(instance({ port: 1883 }), false, visibleHasher);
            assert.deepEqual(describeInstanceChange(live, withoutSettings, withoutSettings), []);
            // an upgrade of the adapter, which is logged on its own
            assert.deepEqual(
                describeInstanceChange(
                    live,
                    snap(instance({}, { version: '1.0.0' })),
                    snap(instance({}, { version: '1.1.0' })),
                ),
                [],
            );
            // a change of the settings is the change, not a restart
            assert.deepEqual(
                describeInstanceChange(live, snap(instance({ port: 1883 })), snap(instance({ port: 1884 }))).map(
                    event => event.event,
                ),
                ['instanceChanged'],
            );
        });

        it('takes the adapter from the namespace, also for a name with a dash', () => {
            const [event] = describeInstanceChange(
                { instance: 'mqtt-client.12', offline: false },
                undefined,
                snap(instance({})),
            );

            assert.equal(event.adapter, 'mqtt-client');
        });
    });

    describe('snapshotAdapter and isAuditSnapshot', () => {
        it('takes the installed version and its source', () => {
            const obj = {
                common: { version: '1.1.0', installedVersion: '1.0.0', installedFrom: 'iobroker.mqtt@1.0.0' },
            } as unknown as ioBroker.AdapterObject;

            assert.deepEqual(snapshotAdapter(obj), { version: '1.0.0', installedFrom: 'iobroker.mqtt@1.0.0' });
        });

        it('refuses what is no snapshot of this format', () => {
            assert.equal(isAuditSnapshot({ format: 1, adapters: {}, instances: {} }), true);
            assert.equal(isAuditSnapshot({ format: 2, adapters: {}, instances: {} }), false);
            assert.equal(isAuditSnapshot({ format: 1, adapters: [] }), false);
            assert.equal(isAuditSnapshot(null), false);
        });
    });
});
