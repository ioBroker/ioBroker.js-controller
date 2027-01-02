import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as tools from '@iobroker/js-controller-common-db/tools';

describe('Devices with an address', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iob-arping-'));
    const { PATH } = process.env;

    /**
     * Replace `arping`. It writes its arguments into a file
     *
     * @param code how it ends
     * @param stdout what it says
     */
    const fake = (code: number, stdout: string): void => {
        const script = `#!/bin/sh\necho "$@" > ${dir}/args\ncat <<'END'\n${stdout}\nEND\nexit ${code}\n`;
        fs.writeFileSync(path.join(dir, 'arping'), script, { mode: 0o755 });
    };
    const getArgs = (): string => fs.readFileSync(path.join(dir, 'args'), 'utf8').trim();
    const own = Object.values(os.networkInterfaces())[0]![0].mac.toUpperCase();
    const reply = (mac: string, address = '192.168.1.12'): string => `Unicast reply from ${address} [${mac}]  3.168ms`;

    before(function () {
        if (process.platform === 'win32') {
            // there is no `arping`, and no shell for the one of this test
            this.skip();
        }
        process.env.PATH = `${dir}:${PATH}`;
    });
    after(() => {
        process.env.PATH = PATH;
        fs.rmSync(dir, { recursive: true });
    });

    it('are found if this host has the address too', async () => {
        fake(1, `ARPING 192.168.1.12 from 0.0.0.0 eth0\n${reply('24:24:B7:00:00:01')}\nSent 1 probes (1 broadcast(s))`);
        assert.deepEqual(await tools.findAddressOwners('192.168.1.12', 'eth0'), ['24:24:b7:00:00:01']);
        assert.equal(getArgs(), '-D -c 3 -w 3 -I eth0 192.168.1.12');

        fake(0, 'ARPING 192.168.1.12 from 0.0.0.0 eth0\nSent 3 probes (3 broadcast(s))\nReceived 0 response(s)');
        assert.deepEqual(await tools.findAddressOwners('192.168.1.12', 'eth0'), []);
    });

    it('are found if it has not', async () => {
        const [a, b] = ['24:24:B7:00:00:01', '02:11:32:00:00:02'];
        fake(0, `${[a, b, a].map(mac => reply(mac)).join('\n')}\nSent 3 probes (1 broadcast(s))`);
        const owners = await tools.findAddressOwners('192.168.1.12', 'eth0', '192.168.1.11');
        assert.deepEqual(owners, [a.toLowerCase(), b.toLowerCase()]);
        assert.equal(getArgs(), '-b -s 192.168.1.11 -c 3 -w 3 -I eth0 192.168.1.12');

        fake(1, 'Sent 3 probes (3 broadcast(s))\nReceived 0 response(s)');
        assert.deepEqual(await tools.findAddressOwners('192.168.1.12', 'eth0', '192.168.1.11'), []);
    });

    it('are not the second card of this host', async () => {
        fake(1, `${reply(own)}\nSent 1 probes (1 broadcast(s))`);
        assert.deepEqual(await tools.findAddressOwners('192.168.1.12', 'eth0'), []);
    });

    it('are not known if this host cannot ask', async () => {
        fake(2, '');
        await assert.rejects(tools.findAddressOwners('192.168.1.12', 'eth0'));
        fake(1, 'another program with the same name');
        await assert.rejects(tools.findAddressOwners('192.168.1.12', 'eth0'));
    });
});
