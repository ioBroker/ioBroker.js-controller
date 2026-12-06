import assert from 'node:assert/strict';
import { getCodeOnlyInstallArgs, isRemoteInstallSource, isUrlInstallSource } from '@/lib/utils.js';

describe('isUrlInstallSource', () => {
    it('recognizes the locations only the url command installs from', () => {
        assert.equal(isUrlInstallSource('https://example.com/iobroker.test-1.0.0.tgz'), true);
        assert.equal(isUrlInstallSource('ioBroker/ioBroker.test#abc1234'), true);
        assert.equal(isUrlInstallSource('/tmp/iobroker.test-1.0.0.tgz'), true);
        assert.equal(isUrlInstallSource('iobroker.test@1.0.0'), false);
        assert.equal(isUrlInstallSource('test@1.0.0'), false);
    });
});

describe('isRemoteInstallSource', () => {
    it('accepts the locations another host can reach as well', () => {
        assert.equal(isRemoteInstallSource('https://example.com/iobroker.test-1.0.0.tgz'), true);
        assert.equal(isRemoteInstallSource('http://192.168.1.5/iobroker.test-1.0.0.tgz'), true);
        assert.equal(isRemoteInstallSource('git+https://github.com/ioBroker/ioBroker.test.git'), true);
        assert.equal(isRemoteInstallSource('ioBroker/ioBroker.test#abc1234'), true);
        assert.equal(isRemoteInstallSource('ioBroker/ioBroker.test'), true);
    });

    it('rejects the files of the host the adapter was installed on', () => {
        assert.equal(isRemoteInstallSource('/home/pi/iobroker.test-1.0.0.tgz'), false);
        assert.equal(isRemoteInstallSource('/home/pi/ioBroker.test'), false);
        assert.equal(isRemoteInstallSource('file:///home/pi/iobroker.test-1.0.0.tgz'), false);
        assert.equal(isRemoteInstallSource('FILE:///home/pi/iobroker.test-1.0.0.tgz'), false);
        assert.equal(isRemoteInstallSource('C:\\dev\\iobroker.test-1.0.0.tgz'), false);
        assert.equal(isRemoteInstallSource('C:/dev/ioBroker.test'), false);
        assert.equal(isRemoteInstallSource('\\\\nas\\share\\iobroker.test-1.0.0.tgz'), false);
        assert.equal(isRemoteInstallSource('./ioBroker.test'), false);
        assert.equal(isRemoteInstallSource('../dist/iobroker.test-1.0.0.tgz'), false);
        assert.equal(isRemoteInstallSource('dist/iobroker.test-1.0.0.tgz'), false);
        assert.equal(isRemoteInstallSource('iobroker.test-1.0.0.tgz'), false);
    });

    it('rejects packages of npm, the version leads to them', () => {
        assert.equal(isRemoteInstallSource('iobroker.test@1.0.0'), false);
        assert.equal(isRemoteInstallSource('@iobroker/test'), false);
    });
});

describe('getCodeOnlyInstallArgs', () => {
    it('installs a missing adapter in the version of the other host', () => {
        assert.deepEqual(
            getCodeOnlyInstallArgs({
                adapterName: 'frigate',
                version: '2.1.0',
                installedFrom: 'iobroker.frigate@2.1.0',
                isInstalled: false,
                useInstalledFrom: true,
            }),
            ['install', 'frigate@2.1.0'],
        );
    });

    it('upgrades an installed adapter, install refuses it', () => {
        assert.deepEqual(
            getCodeOnlyInstallArgs({
                adapterName: 'frigate',
                version: '2.1.0',
                isInstalled: true,
                useInstalledFrom: true,
            }),
            ['upgrade', 'frigate@2.1.0', '--yes'],
        );
    });

    it('fetches an adapter from a URL again, the version alone does not lead to it', () => {
        const options = {
            adapterName: 'frigate',
            version: '2.1.0',
            installedFrom: 'ioBroker/ioBroker.frigate#abc1234',
            isInstalled: true,
        };

        assert.deepEqual(getCodeOnlyInstallArgs({ ...options, useInstalledFrom: true }), [
            'url',
            'ioBroker/ioBroker.frigate#abc1234',
            'frigate',
        ]);
        // the later attempts fall back to the version
        assert.deepEqual(getCodeOnlyInstallArgs({ ...options, useInstalledFrom: false }), [
            'upgrade',
            'frigate@2.1.0',
            '--yes',
        ]);
    });

    it('installs the version right away if the other host installed from a file of its own', () => {
        for (const installedFrom of [
            '/home/pi/iobroker.frigate-2.1.0.tgz',
            'file:///home/pi/iobroker.frigate-2.1.0.tgz',
            'C:\\dev\\ioBroker.frigate',
        ]) {
            assert.deepEqual(
                getCodeOnlyInstallArgs({
                    adapterName: 'frigate',
                    version: '2.1.0',
                    installedFrom,
                    isInstalled: false,
                    useInstalledFrom: true,
                }),
                ['install', 'frigate@2.1.0'],
                installedFrom,
            );
        }
    });
});
