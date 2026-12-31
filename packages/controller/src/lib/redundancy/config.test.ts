import assert from 'node:assert/strict';
import { getDatabasesForOtherHosts, getEndedPairConfig, getRedundancyConfig } from './config.js';

describe('Settings of a redundant pair', () => {
    const redundancy = {
        enabled: true,
        key: '0123456789abcdef'.repeat(4),
        sharedAddress: '192.168.1.10/24',
        router: '192.168.1.1',
        main: { address: '192.168.1.11', partner: '192.168.1.12' },
        direct: { address: '10.10.10.1', partner: '10.10.10.2' },
    };
    const get = (change: object = {}, type = 'jsonl', host?: unknown): ReturnType<typeof getRedundancyConfig> =>
        getRedundancyConfig({
            redundancy: { ...redundancy, ...change },
            objects: { type, host },
            states: { type },
        } as any);

    it('are not needed', () => {
        assert.equal(getRedundancyConfig({ objects: { type: 'redis' }, states: { type: 'redis' } } as any), null);
        assert.equal(get({ enabled: false, key: '' }), null);
    });

    it('get defaults', () => {
        assert.deepEqual(get(), {
            key: Buffer.from(redundancy.key, 'hex'),
            sharedAddress: '192.168.1.10',
            prefixLength: 24,
            router: '192.168.1.1',
            main: redundancy.main,
            direct: redundancy.direct,
            serial: null,
            port: 9002,
            priority: 0,
            startWaitTime: 30_000,
            outdatedWaitTime: 600_000,
            isCopy: false,
            hasBackups: true,
        });
        assert.equal(get({ direct: undefined })?.direct, null);
        assert.equal(get({ startWaitTime: 5 })?.startWaitTime, 5_000);
        assert.equal(get({ outdatedWaitTime: 0 })?.outdatedWaitTime, Infinity);
    });

    it('can have a serial line instead of the direct one', () => {
        const getSerial = (serial: object, direct?: object): unknown => get({ serial, direct })?.serial;
        assert.deepEqual(getSerial({ port: '/dev/serial0' }), { port: '/dev/serial0', baudRate: 115_200 });
        assert.deepEqual(getSerial({ port: '/dev/ttyUSB0', baudRate: 921_600 }), {
            port: '/dev/ttyUSB0',
            baudRate: 921_600,
        });
        assert.throws(() => getSerial({ port: '/dev/serial0' }, redundancy.direct), /only be one direct line/);
        assert.throws(() => getSerial({ port: 'COM1' }), /not a serial port/);
        assert.throws(() => getSerial({}), /not a serial port/);
        assert.throws(() => getSerial({ port: '/dev/serial0', baudRate: 9_600 }), /baudRate has to be 57600 or more/);
    });

    it('are still needed after the end of the pair', () => {
        const ended = { ...redundancy, enabled: false, ended: true };
        assert.equal(getRedundancyConfig({ redundancy: ended } as any), null);
        assert.deepEqual(getEndedPairConfig({ redundancy: ended } as any), get());
        assert.equal(getEndedPairConfig({ redundancy: { ...ended, ended: false } } as any), null);
        assert.equal(getEndedPairConfig({ redundancy } as any), null);
        assert.equal(getEndedPairConfig({}), null);
    });

    it('tell other hosts to use the shared address', () => {
        const objects = { type: 'jsonl', host: '0.0.0.0', port: 9001, options: { db: 1 } };
        const states = { type: 'jsonl', host: '0.0.0.0', port: 9000 };
        const getDatabases = (change?: object): ReturnType<typeof getDatabasesForOtherHosts> =>
            getDatabasesForOtherHosts({ objects, states, redundancy: { ...redundancy, ...change } } as any);
        const shared = getDatabases();
        assert.equal(shared.objects.host, '192.168.1.10');
        assert.equal(shared.objects.port, 9001);
        assert.equal(shared.objects.options.db, 1);
        assert.equal(shared.states.host, '192.168.1.10');
        assert.equal(shared.states.options.retry_max_delay, 500);
        assert.deepEqual(getDatabases({ enabled: false }), { objects, states });
    });

    it('need databases on this host', () => {
        for (const host of ['127.0.0.1', 'localhost', '0.0.0.0', '::']) {
            assert.ok(get({}, 'jsonl', host));
        }
        // a former slave of a multihost system
        assert.throws(() => get({}, 'jsonl', '192.0.2.1'), /objects\.host is 192\.0\.2\.1.*its own databases/);
        assert.throws(() => get({}, 'file', ['192.0.2.1']), /its own databases/);
    });

    it('are refused if both hosts could not work with them', () => {
        assert.throws(() => get({ key: 'short' }), /64 hexadecimal digits/);
        assert.throws(() => get({ sharedAddress: '192.168.1.10' }), /no valid prefix/);
        assert.throws(() => get({ sharedAddress: 'iobroker/24' }), /sharedAddress is not an IPv4 address: iobroker/);
        assert.throws(() => get({ router: undefined }), /router is not an IPv4 address/);
        assert.throws(() => get({ main: undefined }), /main\.address is not.*main\.partner is not/);
        assert.throws(() => get({ direct: { address: '10.10.10.1', partner: '192.168.1.11' } }), /used twice/);
        const getRedis = (connection: object): unknown =>
            getRedundancyConfig({ redundancy, objects: { type: 'redis', ...connection }, states: {} } as any);
        assert.ok(getRedis({ host: '127.0.0.1', port: 6379 }));
        assert.ok(getRedis({ host: '/run/redis.sock', port: 0 }));
        assert.throws(() => getRedis({ host: ['a', 'b'], port: 26379 }), /objects uses Redis Sentinel/);
        assert.throws(() => getRedis({ host: '192.0.2.1', port: 6379 }), /needs its own Redis/);
        assert.throws(() => getRedis({ host: 'localhost', port: 6379, options: { tls: {} } }), /tls is not supported/);
    });
});
