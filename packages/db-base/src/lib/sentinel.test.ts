import assert from 'node:assert/strict';
import { sentinelLookupWarning, sentinelMasterAddress } from './sentinel.js';

describe('sentinelMasterAddress', () => {
    it('names the host and port of the socket', () => {
        assert.equal(sentinelMasterAddress({ remoteAddress: '10.0.0.2', remotePort: 6379 }), '10.0.0.2:6379');
    });

    it('does not fail without a socket or an address', () => {
        assert.equal(sentinelMasterAddress(undefined), 'an unknown address');
        assert.equal(sentinelMasterAddress(null), 'an unknown address');
        assert.equal(sentinelMasterAddress({}), 'an unknown address');
    });
});

describe('sentinelLookupWarning', () => {
    // the messages ioredis 6 emits, taken from a Sentinel with requirepass
    const noAuth =
        'All sentinels are unreachable. Retrying from scratch after 500ms. Last error: NOAUTH HELLO must be called with the client already authenticated';
    const wrongPass =
        'All sentinels are unreachable. Retrying from scratch after 500ms. Last error: WRONGPASS invalid username-password pair or user is disabled.';
    const refused =
        'All sentinels are unreachable. Retrying from scratch after 500ms. Last error: connect ECONNREFUSED 10.0.0.1:26379';

    it('points to sentinelPassword if a Sentinel refused the login', () => {
        for (const message of [noAuth, wrongPass]) {
            const warning = sentinelLookupWarning(message, 'Objects')!;
            assert.match(warning, /^Cannot get the master of the Objects DB from the Redis Sentinels: /);
            assert.match(
                warning,
                /set "sentinelPassword" \(and "sentinelUsername"\) in "objects.options" of iobroker.json$/,
            );
        }
        assert.match(sentinelLookupWarning(noAuth, 'States')!, /"states.options"/);
        assert.doesNotMatch(sentinelLookupWarning(wrongPass, 'Objects')!, /\.\./);
    });

    it('reports an unreachable Sentinel without the password hint', () => {
        const warning = sentinelLookupWarning(refused, 'States')!;
        assert.match(warning, /ECONNREFUSED 10.0.0.1:26379$/);
        assert.doesNotMatch(warning, /sentinelPassword/);
    });

    it('ignores other errors', () => {
        assert.equal(sentinelLookupWarning('connect ECONNREFUSED 127.0.0.1:6379', 'Objects'), null);
        assert.equal(sentinelLookupWarning('NOAUTH Authentication required.', 'Objects'), null);
    });
});
