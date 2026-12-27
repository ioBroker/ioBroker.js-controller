import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
    createPairSettings,
    getAgentService,
    getJoinCommand,
    getLoader,
    parseDefaultRoute,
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

    it('refuses what cannot work', () => {
        const create = (change: object, local = network): unknown => createPairSettings({ ...args, ...change }, local);
        assert.throws(() => create({ shared: undefined }), /shared address is missing/);
        assert.throws(() => create({ shared: '192.168.2.10' }), /no address in the network of 192\.168\.2\.10/);
        assert.throws(() => create({ address: '192.168.1.13' }), /does not have the address 192\.168\.1\.13/);
        assert.throws(() => create({ address: '172.17.0.1' }), /not in the network of 172\.17\.0\.1\/16/);
        assert.throws(() => create({ partner: undefined }), /--partner is missing/);
        assert.throws(() => create({ partner: '192.168.1.11' }), /have to be different/);
        assert.throws(() => create({ direct: '10.0.0.1' }), /--direct-partner is missing/);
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

    it('starts the agent of this installation without root', () => {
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
