// Installs js-controller of this repository as from npm, for the image of the hosts
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const packages = path.join(here, '..', '..', '..');
const target = path.join(here, 'image', 'install');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'iob-pair-'));
const npm = (args, cwd) => execFileSync('npm', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });

for (const name of fs.readdirSync(packages)) {
    const source = path.join(packages, name);
    if (!fs.existsSync(path.join(source, 'package.json'))) {
        continue;
    }
    // pack what npm would publish, but let the packages refer to each other
    const [{ files }] = JSON.parse(npm(['pack', '--dry-run', '--json', '--ignore-scripts'], source));
    for (const { path: file } of files) {
        fs.cpSync(path.join(source, file), path.join(temp, name, file));
    }
    const packageFile = path.join(temp, name, 'package.json');
    const json = JSON.parse(fs.readFileSync(packageFile, 'utf8'));
    for (const dependencies of [json.dependencies, json.optionalDependencies]) {
        for (const [dependency, version] of Object.entries(dependencies ?? {})) {
            if (version.startsWith('file:../')) {
                dependencies[dependency] = `file:${path.join(temp, `${version.substring('file:../'.length)}.tgz`)}`;
            }
        }
    }
    fs.writeFileSync(packageFile, JSON.stringify(json));
    const packed = npm(
        ['pack', '--silent', '--ignore-scripts', '--pack-destination', temp],
        path.join(temp, name),
    ).trim();
    fs.renameSync(path.join(temp, packed), path.join(temp, `${name}.tgz`));
}

fs.rmSync(target, { recursive: true, force: true });
fs.mkdirSync(target, { recursive: true });
fs.writeFileSync(
    path.join(target, 'package.json'),
    JSON.stringify({ name: 'iobroker.inst', version: '1.0.0', private: true }),
);
npm(
    ['install', '--ignore-scripts', '--omit=dev', '--no-audit', '--no-fund', path.join(temp, 'controller.tgz')],
    target,
);
const adapter = path.join(here, 'image', 'adapter');
fs.cpSync(adapter, path.join(target, 'node_modules', 'iobroker.pairtest'), { recursive: true });

// later versions of the adapter for the test of an update, the device offers them
const updates = path.join(here, 'image', 'packages');
fs.rmSync(updates, { recursive: true, force: true });
fs.mkdirSync(updates);
for (const version of ['1.1.0', '1.2.0']) {
    const source = path.join(temp, 'adapter');
    fs.cpSync(adapter, source, { recursive: true });
    for (const name of ['package.json', 'io-package.json']) {
        const file = path.join(source, name);
        fs.writeFileSync(
            file,
            fs.readFileSync(file, 'utf8').replace(/"version": "1\.0\.0"/, `"version": "${version}"`),
        );
    }
    npm(['pack', '--silent', '--pack-destination', updates], source);
}
fs.rmSync(temp, { recursive: true, force: true });
