import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { copyPrograms, getProgramCall, isLoader, removeOldCopies } from './memoryPrograms.js';

/** The loader of the programs of this computer */
function findLoader(): string | null {
    const file = ['/lib64', '/lib']
        .flatMap(directory => (fs.existsSync(directory) ? fs.readdirSync(directory).map(f => `${directory}/${f}`) : []))
        .find(f => isLoader(f));
    return file ? fs.realpathSync(file) : null;
}

describe('programs in the memory', function () {
    this.timeout(30_000);
    let location: string;

    beforeEach(function () {
        if (process.platform !== 'linux' || !fs.existsSync('/dev/shm')) {
            this.skip();
        }
        location = fs.mkdtempSync('/dev/shm/iob-test-');
    });

    afterEach(() => location && fs.rmSync(location, { recursive: true, force: true }));

    it('knows the loaders of all systems', () => {
        for (const name of [
            'ld-linux-x86-64.so.2',
            'ld-linux-aarch64.so.1',
            'ld-linux-armhf.so.3',
            'ld-2.31.so',
            'ld-musl-aarch64.so.1',
        ]) {
            assert.ok(isLoader(`/lib/${name}`), name);
        }
        for (const name of ['libdl.so.2', 'node', 'libc.so.6', 'ld']) {
            assert.ok(!isLoader(name), name);
        }
    });

    it('starts programs from the disk if there is no copy', () => {
        assert.deepEqual(getProgramCall('ip', undefined), ['ip']);
        assert.deepEqual(getProgramCall('ip', path.join(location, 'removed')), ['ip']);
        assert.deepEqual(getProgramCall('ip', location), ['ip']);
    });

    it('copies programs with their libraries, and they work', function () {
        const loader = findLoader();
        const node = fs.realpathSync(process.execPath);
        if (!loader || fs.statfsSync('/dev/shm').bavail * fs.statfsSync('/dev/shm').bsize < 300 * 1024 ** 2) {
            return this.skip();
        }
        const directory = copyPrograms({ loader, programs: [node], locations: ['/does/not/exist', location] });
        assert.equal(path.dirname(directory), location);
        assert.equal(fs.statSync(directory).mode & 0o777, 0o700);

        const [program, ...args] = getProgramCall(path.basename(node), directory);
        assert.equal(path.dirname(program), directory);
        const script = `console.log(fs.readFileSync('/proc/self/maps', 'utf8'))`;
        const maps = execFileSync(program, [...args, '-e', script], { encoding: 'utf8' });
        // no code from the disk, except what this environment loads into every program
        const preload = process.env.LD_PRELOAD ?? (fs.existsSync('/etc/ld.so.preload') ? '/etc/ld.so.preload' : '');
        const fromDisk = maps
            .split('\n')
            .filter(line => / r-xp .*\s\//.test(line) && !line.includes(directory))
            .map(line => line.replace(/^.*\s(?=\/)/, ''));
        assert.deepEqual(preload ? [] : fromDisk, []);

        removeOldCopies([location, '/does/not/exist']);
        assert.deepEqual(fs.readdirSync(location), []);
    });

    it('says why it is not possible, and leaves nothing behind', function () {
        const loader = findLoader();
        if (!loader || !fs.existsSync('/bin/false')) {
            return this.skip();
        }
        const disk = fs.mkdtempSync(path.join(os.homedir(), '.iob-test-'));
        try {
            assert.throws(
                () => copyPrograms({ loader, programs: [fs.realpathSync('/bin/false')], locations: [disk, location] }),
                /it is not in the memory, .*programs cannot be started there, code 1/,
            );
            assert.deepEqual([...fs.readdirSync(disk), ...fs.readdirSync(location)], []);
        } finally {
            fs.rmSync(disk, { recursive: true });
        }
    });
});
