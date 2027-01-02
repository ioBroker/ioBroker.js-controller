import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getNetworkCards } from './pairNetwork.js';

describe('Network cards for a redundant pair', () => {
    // it reads what Linux shows about them, and the names of the files are not possible on Windows
    before(function () {
        process.platform === 'win32' && this.skip();
    });

    let root: string;

    beforeEach(() => (root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'iob-cards-')))));
    afterEach(() => fs.rmSync(root, { recursive: true }));

    /**
     * Create an interface like Linux shows it
     *
     * @param name its name
     * @param options what is different
     * @param options.device path of its device
     * @param options.driver name of its driver
     * @param options.carrier whether a cable is plugged in
     * @param options.isWifi whether it is a wireless one
     */
    function create(
        name: string,
        options: { device?: string; driver?: string; carrier?: string; isWifi?: boolean } = {},
    ): string {
        const { device, driver = 'driver', carrier, isWifi } = options;
        const dir = path.join(root, 'net', name);
        fs.mkdirSync(isWifi ? path.join(dir, 'phy80211') : dir, { recursive: true });
        if (device) {
            const target = path.join(root, 'devices', device);
            fs.mkdirSync(target, { recursive: true });
            fs.mkdirSync(path.join(root, 'drivers', driver), { recursive: true });
            fs.symlinkSync(path.join(root, 'drivers', driver), path.join(target, 'driver'));
            fs.symlinkSync(target, path.join(dir, 'device'));
        }
        if (carrier !== undefined) {
            fs.writeFileSync(path.join(dir, 'carrier'), `${carrier}\n`);
            fs.writeFileSync(path.join(dir, 'speed'), carrier === '1' ? '1000\n' : '-1\n');
        }
        return name;
    }

    const inet = (local: string, change = {}): object => ({
        family: 'inet',
        local,
        prefixlen: 24,
        scope: 'global',
        ...change,
    });

    it('are the ones a cable can be plugged into, or that have an address', async () => {
        const interfaces = [
            { ifname: 'lo', addr_info: [inet('127.0.0.1', { prefixlen: 8, scope: 'host' })] },
            {
                ifname: create('eth0', { device: 'pci0/0000:01/net', carrier: '1' }),
                addr_info: [inet('192.168.1.11', { dynamic: true }), { family: 'inet6', local: 'fe80::1' }],
            },
            // without an address, and switched off, so nobody knows whether there is a cable
            { ifname: create('eth1', { device: 'platform/usb1/1-1/1-1:1.0' }), addr_info: [] },
            { ifname: create('wlan0', { device: 'mmc1', carrier: '0', isWifi: true }), addr_info: [] },
            { ifname: create('vmbr0', { carrier: '1' }), addr_info: [inet('10.0.0.1', { prefixlen: 16 })] },
            { ifname: create('dummy'), addr_info: [] },
            { ifname: create('docker0'), addr_info: [inet('172.17.0.1')] },
            { ifname: create('br-0123456789ab'), addr_info: [inet('172.18.0.1')] },
            { ifname: create('wg0'), addr_info: [inet('10.8.0.1')] },
        ];
        const cards = await getNetworkCards({
            root: path.join(root, 'net'),
            addresses: JSON.stringify(interfaces),
            routes: 'Iface\tDestination\tGateway\neth0\t00000000\t0101A8C0\neth0\t0001A8C0\t00000000\n',
        });
        const none = { isConnected: null, speed: null, addresses: [], isDefault: false };
        assert.deepEqual(cards, [
            {
                name: 'eth0',
                kind: 'ethernet',
                isConnected: true,
                speed: 1_000,
                addresses: [{ address: '192.168.1.11', prefixLength: 24, isDynamic: true }],
                isDefault: true,
            },
            { ...none, name: 'eth1', kind: 'usb' },
            { ...none, name: 'wlan0', kind: 'wifi', isConnected: false },
            {
                ...none,
                name: 'vmbr0',
                kind: 'virtual',
                isConnected: true,
                speed: 1_000,
                addresses: [{ address: '10.0.0.1', prefixLength: 16, isDynamic: false }],
            },
        ]);
    });

    it('know that the LAN port of an old Raspberry Pi is not an adapter', async () => {
        const name = create('eth0', { device: 'platform/usb1/1-1/1-1.1/1-1.1:1.0', driver: 'smsc95xx' });
        const cards = await getNetworkCards({
            root: path.join(root, 'net'),
            addresses: JSON.stringify([{ ifname: name, addr_info: [] }]),
            routes: '',
        });
        assert.equal(cards[0].kind, 'ethernet');
    });
});
