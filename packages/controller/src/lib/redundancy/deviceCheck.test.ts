import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findMissingDevices, listDevices, listSerialPorts } from './deviceCheck.js';

describe('Devices of the instances on the slave', () => {
    const redundancy = {
        enabled: true,
        main: { address: '192.168.1.12', partner: '192.168.1.11' },
    } as NonNullable<ioBroker.IoBrokerJson['redundancy']>;
    const find = (common: object, native: object): Promise<Record<string, string>> =>
        findMissingDevices(
            [{ _id: 'system.adapter.zigbee.0', common: { enabled: true, ...common }, native } as any],
            redundancy,
            device => Promise.resolve(device === '/dev/serial/by-id/usb-b'),
        );
    const missing = { 'system.adapter.zigbee.0': 'the device /dev/serial/by-id/usb-a is not connected' };

    it('are missing if only the other host has them', async () => {
        assert.deepEqual(await find({}, { port: '/dev/serial/by-id/usb-a' }), missing);
        assert.deepEqual(await find({}, { port: '/dev/serial/by-id/usb-b' }), {});
        assert.deepEqual(await find({}, { port: 502, host: '192.168.1.50', path: '/devices', none: null }), {});
    });

    it('can be different on both hosts', async () => {
        const hosts = {
            '192.168.1.11': { port: '/dev/serial/by-id/usb-a' },
            '192.168.1.12': { port: '/dev/serial/by-id/usb-b' },
        };
        assert.deepEqual(await find({ redundancy: { hosts } }, { port: '/dev/ttyUSB0' }), {});
    });

    it('do not matter if the instance does not run on this host', async () => {
        const native = { port: '/dev/serial/by-id/usb-a' };
        assert.deepEqual(await find({ enabled: false }, native), {});
        assert.deepEqual(await find({ redundancy: { mode: 'none', host: '192.168.1.11' } }, native), {});
        assert.deepEqual(await find({ redundancy: { mode: 'none', host: '192.168.1.12' } }, native), missing);
    });

    it('can be chosen on the other host', async () => {
        const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'iob-devices-')));
        try {
            assert.deepEqual(await listDevices(root), []);
            ['ttyUSB0', 'ttyUSB1', 'ttyAMA0', 'tty1', 'null'].forEach(name =>
                fs.writeFileSync(path.join(root, name), ''),
            );
            fs.mkdirSync(path.join(root, 'serial', 'by-id'), { recursive: true });
            fs.symlinkSync('../../ttyUSB0', path.join(root, 'serial', 'by-id', 'usb-stick'));
            assert.deepEqual(
                await listDevices(root),
                ['serial/by-id/usb-stick', 'ttyAMA0', 'ttyUSB1'].map(name => path.join(root, name)),
            );

            // for a serial line between the hosts
            fs.symlinkSync('ttyS0', path.join(root, 'serial0'));
            fs.writeFileSync(path.join(root, 'ttyS0'), '');
            fs.writeFileSync(path.join(root, 'active'), 'tty0 ttyS0\n');
            assert.deepEqual(await listSerialPorts(root, path.join(root, 'active')), [
                { port: path.join(root, 'serial0'), device: 'ttyS0', isConsole: true },
                { port: path.join(root, 'serial/by-id/usb-stick'), device: 'ttyUSB0', isConsole: false },
                { port: path.join(root, 'ttyAMA0'), device: 'ttyAMA0', isConsole: false },
                { port: path.join(root, 'ttyUSB1'), device: 'ttyUSB1', isConsole: false },
            ]);
        } finally {
            fs.rmSync(root, { recursive: true });
        }
    });
});
