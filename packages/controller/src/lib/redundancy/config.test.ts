import assert from 'node:assert/strict';
import { getRedundancyConfig } from './config.js';

describe('Settings of a redundant pair', () => {
    const redundancy = {
        enabled: true,
        key: '0123456789abcdef'.repeat(4),
        sharedAddress: '192.168.1.10/24',
        router: '192.168.1.1',
        main: { address: '192.168.1.11', partner: '192.168.1.12' },
        direct: { address: '10.10.10.1', partner: '10.10.10.2' },
    };
    const get = (change: object = {}, type = 'jsonl'): ReturnType<typeof getRedundancyConfig> =>
        getRedundancyConfig({ redundancy: { ...redundancy, ...change }, objects: { type }, states: { type } } as any);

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
            port: 9002,
            priority: 0,
            startWaitTime: 30_000,
            isCopy: false,
        });
        assert.equal(get({ direct: undefined })?.direct, null);
        assert.equal(get({ startWaitTime: 5 })?.startWaitTime, 5_000);
    });

    it('are refused if both hosts could not work with them', () => {
        assert.throws(() => get({ key: 'short' }), /64 hexadecimal digits/);
        assert.throws(() => get({ sharedAddress: '192.168.1.10' }), /no valid prefix/);
        assert.throws(() => get({ sharedAddress: 'iobroker/24' }), /sharedAddress is not an IPv4 address: iobroker/);
        assert.throws(() => get({ router: undefined }), /router is not an IPv4 address/);
        assert.throws(() => get({ main: undefined }), /main\.address is not.*main\.partner is not/);
        assert.throws(() => get({ direct: { address: '10.10.10.1', partner: '192.168.1.11' } }), /used twice/);
        assert.throws(() => get({}, 'redis'), /objects\.type is redis.*states\.type is redis/);
    });
});
