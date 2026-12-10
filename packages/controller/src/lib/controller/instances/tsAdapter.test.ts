import assert from 'node:assert/strict';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { promisify } from 'node:util';
import fs from 'fs-extra';
import { getDefaultNodeArgs, TS_REQUIRE_HOOK } from '@iobroker/js-controller-common-db/tools';

const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);

/** Syntax that esbuild 0.11 of the former `@alcalzone/esbuild-register` could not transpile, and that is not erasable */
const HELPER_TS = `export enum Mode {
    On = 'on',
    Off = 'off',
}

export interface Options {
    mode: Mode;
}

export function format(options: Options): string {
    return \`mode \${options.mode}\`;
}
`;

const MAIN_TS = `import { format, Mode, type Options } from './lib/helper';

const options = { mode: Mode.On } satisfies Options;

class Adapter {
    constructor(private readonly name: string) {}

    start(): string {
        return \`\${this.name}: \${format(options)}\`;
    }
}

console.log(new Adapter('tstest').start());
`;

describe('TypeScript main file of an adapter', function () {
    this.timeout(30_000);

    let adapterDir: string;
    let mainFile: string;

    before(async () => {
        // Adapters are installed in `node_modules`, where Node.js refuses its own type stripping. So the test
        // adapter goes into the `node_modules` that holds the hook, as `/opt/iobroker/node_modules/iobroker.*`
        let nodeModules = path.dirname(require.resolve(TS_REQUIRE_HOOK));
        while (path.basename(nodeModules) !== 'node_modules') {
            nodeModules = path.dirname(nodeModules);
        }
        adapterDir = path.join(nodeModules, `iobroker.tstest-${process.pid}`);
        mainFile = path.join(adapterDir, 'src', 'main.ts');

        await fs.outputJson(path.join(adapterDir, 'package.json'), { name: 'iobroker.tstest', main: 'src/main.ts' });
        await fs.outputFile(path.join(adapterDir, 'src', 'lib', 'helper.ts'), HELPER_TS);
        await fs.outputFile(mainFile, MAIN_TS);
    });

    after(async () => {
        await fs.remove(adapterDir);
    });

    /** Without the hook that mocha loads, so that only the arguments of the test make TypeScript work */
    const env = { ...process.env, NODE_OPTIONS: '' };

    it('gets the require hook of tsx as node argument, a JavaScript file does not', () => {
        assert.deepEqual(getDefaultNodeArgs(mainFile).slice(0, 2), ['-r', TS_REQUIRE_HOOK]);
        assert.ok(!getDefaultNodeArgs(path.join(adapterDir, 'main.js')).includes('-r'));
    });

    it('runs in its own process with current TypeScript syntax', async () => {
        const { stdout, stderr } = await execFileAsync(process.execPath, [...getDefaultNodeArgs(mainFile), mainFile], {
            cwd: adapterDir,
            env,
        });
        assert.equal(stdout.trim(), 'tstest: mode on');
        // the host logs every line on stderr of an instance as an error, so the hook must not warn there
        assert.equal(stderr, '');
    });

    it('runs in compact mode, required after the hook', async () => {
        const script = `require(${JSON.stringify(TS_REQUIRE_HOOK)}); require(${JSON.stringify(mainFile)});`;
        const { stdout } = await execFileAsync(process.execPath, ['-e', script], { cwd: adapterDir, env });
        assert.equal(stdout.trim(), 'tstest: mode on');
    });
});
