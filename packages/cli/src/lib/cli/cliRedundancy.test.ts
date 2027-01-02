import assert from 'node:assert/strict';
import { isMasterCommand } from '@/lib/cli/cliRedundancy.js';

describe('Commands on the slave of a redundant pair', () => {
    it('must not change the adapters', () => {
        assert.ok(isMasterCommand('url', ['https://github.com/ioBroker/ioBroker.admin/tarball/master']));
        assert.ok(isMasterCommand('i', ['admin']));
        assert.ok(isMasterCommand('del', ['admin.0']));
        assert.ok(isMasterCommand('upgrade', []));
        assert.ok(isMasterCommand('upgrade', ['admin@8.5.2']));
    });

    it('can do everything else', () => {
        // js-controller is not copied from the master
        assert.ok(!isMasterCommand('upgrade', ['self']));
        assert.ok(!isMasterCommand('redundancy', ['status']));
        assert.ok(!isMasterCommand('restart', []));
        assert.ok(!isMasterCommand('rebuild', []));
    });
});
