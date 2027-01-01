import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { ProgramLock, findProgramFiles, getLibraries, getLoadedFiles } from './programLock.js';

/**
 * Get how much memory the processes have locked that lock the given file, in kB
 *
 * @param file the file
 */
function getLocked(file: string): number[] {
    return fs
        .readdirSync('/proc')
        .filter(name => /^\d+$/.test(name))
        .flatMap(pid => {
            try {
                const isHelper = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').includes(file);
                const status = fs.readFileSync(`/proc/${pid}/status`, 'utf8');
                return isHelper ? [parseInt(/^VmLck:\s+(\d+)/m.exec(status)![1])] : [];
            } catch {
                // it has ended
                return [];
            }
        });
}

describe('programs in the memory', function () {
    this.timeout(30_000);

    it('knows what a process has loaded', () => {
        const maps = [
            '00400000-00500000 r--p 00000000 08:01 11                         /usr/bin/node',
            '00500000-02f00000 r-xp 00100000 08:01 11                         /usr/bin/node',
            '7f0000000000-7f0000100000 r-xp 00000000 08:01 12                 /usr/lib/x86_64-linux-gnu/libc.so.6',
            '7f0000200000-7f0000300000 r-xp 00000000 08:01 13                 /usr/lib/old.so (deleted)',
            '7f0000400000-7f0000500000 rw-p 00000000 00:00 0                  [heap]',
            '7f0000600000-7f0000700000 r-xp 00000000 00:00 0                  [vdso]',
            '7f0000800000-7f0000900000 r--s 00000000 08:01 14                 /usr/share/locale.mo',
        ].join('\n');
        assert.deepEqual(getLoadedFiles(maps), ['/usr/bin/node', '/usr/lib/x86_64-linux-gnu/libc.so.6']);
    });

    it('knows the libraries of a program', () => {
        const output = [
            '\tlinux-vdso.so.1 (0x00007ffc)',
            '\tlibelf.so.1 => /lib/x86_64-linux-gnu/libelf.so.1 (0x00007f01)',
            '\tlibmissing.so.1 => not found',
            '\t/lib64/ld-linux-x86-64.so.2 (0x00007f02)',
        ].join('\n');
        assert.deepEqual(getLibraries(output), ['/lib/x86_64-linux-gnu/libelf.so.1']);
    });

    describe('with a real process', () => {
        let dir: string;
        let lock: ProgramLock | null = null;

        beforeEach(function () {
            // the default of many systems is 8 MB, and Perl itself needs the most of it
            const { stdout } = spawnSync('sh', ['-c', 'ulimit -l; command -v perl'], { encoding: 'utf8' });
            const [limit, perl] = stdout.trim().split('\n');
            if (process.platform !== 'linux' || !perl || (process.getuid!() !== 0 && limit !== 'unlimited')) {
                this.skip();
            }
            dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iob-lock-'));
        });

        afterEach(() => {
            lock?.stop();
            dir && fs.rmSync(dir, { recursive: true, force: true });
        });

        it('locks files, and does it again after an update', async () => {
            const file = path.join(dir, 'program');
            fs.writeFileSync(file, Buffer.alloc(20 * 1024 ** 2, 1));
            const problems: string[] = [];
            lock = new ProgramLock({
                log: message => problems.push(message),
                findFiles: () => Promise.resolve([file]),
                checkInterval: 50,
            });
            await lock.start();
            assert.deepEqual(problems, []);
            const [locked, ...others] = getLocked(file);
            assert.ok(locked >= 20 * 1024, `${locked} kB`);
            assert.equal(others.length, 0);

            // an update writes another file and gives it the name of the old one
            fs.writeFileSync(`${file}.new`, Buffer.alloc(40 * 1024 ** 2, 1));
            fs.renameSync(`${file}.new`, file);
            await wait(2_000);
            const [changed, ...former] = getLocked(file);
            assert.ok(changed >= 40 * 1024, `${changed} kB`);
            assert.equal(former.length, 0, 'the old file is not locked anymore');

            lock.stop();
            await wait(500);
            assert.deepEqual(getLocked(file), []);
        });

        it('says only once why it does not work', async () => {
            const problems: string[] = [];
            lock = new ProgramLock({
                log: message => problems.push(message),
                findFiles: () => Promise.resolve([dir]),
                checkInterval: 50,
            });
            await lock.start();
            await wait(500);
            assert.equal(problems.length, 1);
            assert.match(problems[0], /it can lose its role/);
        });

        it('finds Node.js', async () => {
            assert.ok((await findProgramFiles()).includes(fs.realpathSync(process.execPath)));
        });
    });
});
