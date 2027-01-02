import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { FrameReader, HeartbeatSerial, encodeFrame } from './heartbeatSerial.js';

describe('Messages on a serial line', () => {
    /**
     * Read messages that arrive in parts of any length
     *
     * @param data everything that arrives
     * @param size length of the parts
     */
    function read(data: Buffer, size = 7): Buffer[] {
        const messages: Buffer[] = [];
        const reader = new FrameReader(message => void messages.push(message));
        for (let i = 0; i < data.length; i += size) {
            reader.push(data.subarray(i, i + size));
        }
        return messages;
    }

    it('can have every content', () => {
        const messages = [
            Buffer.from([0xc0, 0xdb, 0xdc, 0xdd, 0, 255]),
            ...Array.from({ length: 50 }, () => randomBytes(700)),
        ];
        for (const size of [1, 7, 4_096]) {
            assert.deepEqual(read(Buffer.concat(messages.map(encodeFrame)), size), messages);
        }
    });

    it('are found after noise', () => {
        const message = Buffer.from('heartbeat');
        const login = Buffer.from('\r\nraspberrypi login: \xdb', 'latin1');
        assert.deepEqual(read(Buffer.concat([login, encodeFrame(message)])).at(-1), message);
        // the end is missing, as the cable was pulled
        const half = encodeFrame(randomBytes(500)).subarray(0, 300);
        assert.deepEqual(read(Buffer.concat([half, encodeFrame(message)])).at(-1), message);
        const noise = Buffer.alloc(100_000, 1);
        assert.deepEqual(read(Buffer.concat([noise, encodeFrame(message)]), 1_000).at(-1), message);
    });
});

/** Two terminals that are connected with each other like two serial ports. A line on its input ends one of them */
const CABLE = `
import os, pty, select, sys
a, a2 = pty.openpty()
b, b2 = pty.openpty()
print(os.ttyname(a2) + ' ' + os.ttyname(b2), flush=True)
os.close(a2); os.close(b2)
# if a port is opened right between select and read, there is nothing to read anymore
os.set_blocking(a, False); os.set_blocking(b, False)
while True:
    for f in select.select([a, b, 0], [], [], 0.01)[0]:
        if f == 0:
            sys.exit()
        try:
            os.write(b if f == a else a, os.read(f, 4096))
        except OSError:
            pass
`;
const hasPrograms = [
    ['python3', '-c', 'import pty'],
    ['stty', '--version'],
].every(([program, ...args]) => spawnSync(program, args).status === 0);

(process.platform === 'linux' && hasPrograms ? describe : describe.skip)('Serial line', function () {
    this.timeout(20_000);

    let cable: ChildProcess;
    let dir: string;
    let links: HeartbeatSerial[];
    let received: string[][];
    let errors: (string | null)[];

    const getPort = (index: number): string => path.join(dir, `port${index}`);

    async function plugIn(): Promise<void> {
        cable = spawn('python3', ['-c', CABLE], { stdio: ['pipe', 'pipe', 'inherit'] });
        const [names] = (await once(cable.stdout!, 'data')) as [Buffer];
        // like the names of USB adapters, which stay the same if they are plugged in again
        for (const [index, name] of names.toString().trim().split(' ').entries()) {
            fs.rmSync(getPort(index), { force: true });
            fs.symlinkSync(name, getPort(index));
        }
    }

    const open = (index: number, port = getPort(index)): HeartbeatSerial => {
        const link = new HeartbeatSerial(
            { port, baudRate: 115_200 },
            message => void received[index].push(message.toString('latin1')),
            error => void errors.push(error),
        );
        links.push(link);
        return link;
    };

    beforeEach(async () => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iobroker-serial-'));
        links = [];
        received = [[], []];
        errors = [];
        await plugIn();
    });

    afterEach(() => {
        links.forEach(link => link.close());
        cable.kill();
        fs.rmSync(dir, { recursive: true, force: true });
    });

    async function waitFor(condition: () => boolean): Promise<void> {
        for (const end = performance.now() + 10_000; !condition(); await wait(10)) {
            assert(performance.now() < end, `Timeout: ${JSON.stringify({ errors, received })}`);
        }
    }

    it('transports heartbeats in both directions', async () => {
        const [a, b] = [open(0), open(1)];
        await waitFor(() => errors.length === 2);
        assert.deepEqual(errors, [null, null]);
        // every byte, also the ones a terminal changes or takes as a command
        const all = Buffer.from(Array.from({ length: 700 }, (_, i) => i % 256));
        for (let i = 1; i <= 10; i++) {
            a.send(all);
            b.send(Buffer.from(`${i}`));
            await waitFor(() => received[1].length === i && received[0].length === i);
        }
        assert.deepEqual(new Set(received[1]), new Set([all.toString('latin1')]));
        assert.equal(received[0].join(), '1,2,3,4,5,6,7,8,9,10');
    });

    it('neither blocks nor collects old messages if nobody reads them', async () => {
        const a = open(0);
        await waitFor(() => errors.length === 1);
        cable.kill('SIGSTOP');
        const start = performance.now();
        for (let i = 0; i < 200; i++) {
            a.send(Buffer.alloc(700, i));
            await wait(1);
        }
        assert(performance.now() - start < 2_000);
        cable.kill('SIGCONT');
    });

    it('is opened again when the adapter is plugged in again', async () => {
        open(0);
        open(1, '/dev/ttyDoesNotExist');
        await waitFor(() => errors.length >= 2);
        assert.match(
            errors.find(error => error !== null)!,
            /ENOENT/,
        );
        errors.length = 0;
        cable.stdin!.write('\n');
        await once(cable, 'exit');
        await waitFor(() => errors.some(error => error !== null && !error.includes('DoesNotExist')));
        await plugIn();
        errors.length = 0;
        await waitFor(() => errors.includes(null));
    });
});
