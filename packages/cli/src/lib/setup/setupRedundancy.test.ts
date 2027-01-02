import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {
    createPairSettings,
    endPair,
    getAgentService,
    getJoinCommand,
    getLoader,
    isPartnerRunning,
    mergePairSettings,
    parseDefaultRoute,
    savePairSettings,
    type LocalNetwork,
} from './setupRedundancy.js';

describe('Setup of a redundant pair', () => {
    const network: LocalNetwork = {
        addresses: [
            { address: '172.17.0.1', prefixLength: 16 },
            { address: '192.168.1.11', prefixLength: 24 },
        ],
        router: '192.168.1.1',
    };
    const args = { shared: '192.168.1.10', partner: '192.168.1.12' };

    it('finds out most of the settings', () => {
        const { key, ...settings } = createPairSettings(args, network);
        assert.match(key, /^[0-9a-f]{64}$/);
        assert.deepEqual(settings, {
            enabled: true,
            sharedAddress: '192.168.1.10/24',
            router: '192.168.1.1',
            main: { address: '192.168.1.11', partner: '192.168.1.12' },
        });
    });

    it('creates a command for the other host that gives the matching settings', () => {
        const settings = createPairSettings({ ...args, direct: '10.0.0.1', directPartner: '10.0.0.2' }, network);
        const command = getJoinCommand(settings, 'raspi');
        const options = Object.fromEntries(
            [...command.matchAll(/--([a-z-]+) ([^-\s]\S*)/g)].map(([, name, value]) => [name, value]),
        );
        assert.equal(options.hostname, 'raspi');
        const other = createPairSettings(
            { ...options, directPartner: options['direct-partner'], join: command.includes('--join') },
            { addresses: [{ address: '192.168.1.12', prefixLength: 24 }], router: null },
        );
        assert.deepEqual(other, {
            ...settings,
            main: { address: '192.168.1.12', partner: '192.168.1.11' },
            direct: { address: '10.0.0.2', partner: '10.0.0.1' },
            copy: true,
        });
    });

    it('can use a serial line', () => {
        const settings = createPairSettings({ ...args, serial: '/dev/serial0' }, network);
        assert.deepEqual(settings.serial, { port: '/dev/serial0' });
        assert.equal(settings.direct, undefined);
        assert.match(getJoinCommand(settings, 'raspi'), / --serial \/dev\/serial0 /);
    });

    it('refuses what cannot work', () => {
        const create = (change: object, local = network): unknown => createPairSettings({ ...args, ...change }, local);
        assert.throws(() => create({ shared: undefined }), /shared address is missing/);
        assert.throws(() => create({ shared: '192.168.2.10' }), /no address in the network of 192\.168\.2\.10/);
        assert.throws(() => create({ address: '192.168.1.13' }), /does not have the address 192\.168\.1\.13/);
        assert.throws(() => create({ address: '172.17.0.1' }), /not in the network of 172\.17\.0\.1\/16/);
        assert.throws(() => create({ partner: undefined }), /--partner is missing/);
        assert.throws(() => create({ partner: '192.168.1.11' }), /have to be different/);
        assert.throws(() => create({ direct: '10.0.0.1' }), /--direct-partner is missing/);
        const inside = { direct: '192.168.1.21', directPartner: '192.168.1.22' };
        assert.throws(() => create(inside), /direct line needs a network of its own/);
        assert.throws(() => create({ serial: 'serial0' }), /not a serial port/);
        assert.throws(() => create({ serial: '/dev/x; reboot' }), /not a serial port/);
        const both = { serial: '/dev/serial0', direct: '10.0.0.1', directPartner: '10.0.0.2' };
        assert.throws(() => create(both), /only be one direct line/);
        assert.throws(() => create({}, { ...network, router: null }), /--router is missing/);
        assert.throws(() => create({ key: '123' }), /64 hexadecimal digits/);
        assert.throws(() => create({ join: true }), /--key is missing/);
    });

    it('finds the router', () => {
        const routes = [
            'Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT',
            'eth0\t0001A8C0\t00000000\t0001\t0\t0\t0\t00FFFFFF\t0\t0\t0',
            'eth0\t00000000\t0101A8C0\t0003\t0\t0\t100\t00000000\t0\t0\t0',
        ].join('\n');
        assert.equal(parseDefaultRoute(routes), '192.168.1.1');
        assert.equal(parseDefaultRoute(''), null);
    });

    it('stays the same after a backup was restored', () => {
        const create = (type: string, hostname?: string, redundancy?: object): ioBroker.IoBrokerJson =>
            ({ system: { hostname, memLimitWarn: 100 }, objects: { type }, states: { type }, redundancy }) as any;
        const pair = createPairSettings(args, network);
        const current = create('redis', 'raspi', pair);

        // without it both hosts would control the devices
        assert.deepEqual(mergePairSettings(create('jsonl'), current), current);
        // the address in the backup can be the one of the other host
        const other = { ...pair, main: { address: '192.168.1.12', partner: '192.168.1.11' } };
        assert.deepEqual(mergePairSettings(create('jsonl', 'raspi', other), current), current);
        // the agent may not be installed here, then ioBroker would never start
        const { redundancy } = mergePairSettings(create('jsonl', 'raspi', pair), create('jsonl'));
        assert.equal(redundancy?.enabled, false);
        const alone = create('jsonl');
        assert.equal(mergePairSettings(alone, create('jsonl')), alone);

        // after the end of a pair the host still has to keep the shared address, but only the one that went on
        const ended = { ...pair, enabled: false, ended: true };
        const former = create('jsonl', 'raspi', ended);
        assert.deepEqual(mergePairSettings(create('jsonl', 'raspi', pair), former).redundancy, ended);
        assert.deepEqual(mergePairSettings(create('jsonl'), former).redundancy, ended);
        const unknown = mergePairSettings(former, create('jsonl')).redundancy!;
        assert.deepEqual([unknown.enabled, 'ended' in unknown], [false, false]);
    });

    describe('that has ended', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iob-ended-'));
        const file = path.join(dir, 'iobroker.json');
        const read = (): ioBroker.IoBrokerJson => JSON.parse(fs.readFileSync(file, 'utf8'));
        const pair = createPairSettings(args, network);
        const { IOBROKER_DATA_DIR } = process.env;

        before(() => {
            process.env.IOBROKER_DATA_DIR = dir;
        });
        after(() => {
            if (IOBROKER_DATA_DIR === undefined) {
                delete process.env.IOBROKER_DATA_DIR;
            } else {
                process.env.IOBROKER_DATA_DIR = IOBROKER_DATA_DIR;
            }
            fs.rmSync(dir, { recursive: true });
        });
        beforeEach(() =>
            fs.writeFileSync(file, JSON.stringify({ system: { hostname: 'pair' }, redundancy: pair }), { mode: 0o600 }),
        );

        it('is remembered by the host that goes on', () => {
            const undo = endPair(true);
            assert.deepEqual(read(), {
                system: { hostname: 'pair' },
                redundancy: { ...pair, enabled: false, ended: true },
            });
            if (process.platform !== 'win32') {
                assert.equal(fs.statSync(file).mode & 0o777, 0o600);
            }
            undo();
            assert.deepEqual(read().redundancy, pair);
        });

        it('leaves a host that starts a new pair with its own data', () => {
            const state = path.join(dir, 'redundancy.json');
            fs.writeFileSync(state, JSON.stringify({ hasEnded: true, mayBeOutdated: true, hasCopy: true }));
            savePairSettings(pair, 'pair');
            assert.deepEqual(JSON.parse(fs.readFileSync(state, 'utf8')), {
                mayBeOutdated: false,
                hasCopy: true,
                isRestored: true,
            });
            endPair(true);
            savePairSettings(pair, 'pair');
            assert.deepEqual(read().redundancy, pair);
        });

        it('is forgotten at the second time', () => {
            endPair(true);
            endPair(false);
            assert.deepEqual(read().redundancy, { ...pair, enabled: false });
        });
    });

    it('knows whether the other host is running', async () => {
        const server = net.createServer(socket => socket.destroy()).listen(0, '127.0.0.1');
        await once(server, 'listening');
        const { port } = server.address() as net.AddressInfo;
        const path = { address: '127.0.0.2', partner: '127.0.0.1' };
        const unused = { address: '127.0.0.2', partner: '127.0.0.3' };
        assert.equal(await isPartnerRunning({ main: unused, direct: path, port }), true);
        server.close();
        await once(server, 'close');
        assert.equal(await isPartnerRunning({ main: unused, direct: path, port }), false);
    });

    it('starts the agent of this installation without root', function () {
        if (process.platform === 'win32') {
            // there is no such service, and the paths would be different
            this.skip();
        }
        const options = {
            controllerDir: '/opt/iobroker/node_modules/iobroker.js-controller',
            nodePath: '/usr/bin/node',
            loader: '/lib/ld-linux-aarch64.so.1',
            user: 'iobroker',
        };
        const agent = `"/usr/bin/node" "${options.controllerDir}/build/esm/lib/redundancy/agent/main.js"`;
        const lines = getAgentService(options).split('\n');
        assert.ok(lines.includes(`ExecStart="/lib/ld-linux-aarch64.so.1" ${agent}`));
        assert.ok(lines.includes('User=iobroker'));
        assert.ok(lines.includes('AmbientCapabilities=CAP_NET_ADMIN CAP_NET_RAW'));
        // it must not wait for the disk if the host has too little memory
        assert.ok(lines.includes('LimitMEMLOCK=infinity'));
        assert.ok(lines.includes('MemorySwapMax=0'));
        assert.ok(lines.some(line => line.startsWith('ExecStartPost=+-') && line.includes('--rr')));
        assert.ok(
            getAgentService({ ...options, loader: null })
                .split('\n')
                .includes(`ExecStart=${agent}`),
        );
    });

    it('finds the loader of a program', function () {
        const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'iob-loader-'));
        try {
            const file = path.join(temp, 'program');
            fs.writeFileSync(file, '#!/bin/sh\n');
            assert.equal(getLoader(file), null);

            // a 32-bit program, as on an old Raspberry Pi
            const loader = '/lib/ld-linux-armhf.so.3';
            const program = Buffer.alloc(200);
            program.write('\x7fELF\x01\x01', 'latin1');
            program.writeUInt32LE(52, 28);
            program.writeUInt16LE(32, 42);
            program.writeUInt16LE(2, 44);
            program.writeUInt32LE(1, 52);
            program.writeUInt32LE(3, 84);
            program.writeUInt32LE(120, 88);
            program.writeUInt32LE(loader.length + 1, 100);
            program.write(`${loader}\0`, 120);
            fs.writeFileSync(file, program);
            assert.equal(getLoader(file), loader);
        } finally {
            fs.rmSync(temp, { recursive: true });
        }
        if (process.platform !== 'linux') {
            this.skip();
        }
        const loader = getLoader(process.execPath)!;
        const answer = execFileSync(loader, [process.execPath, '-p', '6 * 7'], { encoding: 'utf8' });
        assert.equal(answer.trim(), '42');
    });
});
