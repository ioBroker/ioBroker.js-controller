// Packs js-controller of this repository with all its packages into one file, to try it on a real host:
// `npm install <file>` in the directory of ioBroker. Everything has to be built before
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const packages = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'iob-pack-'));
const npm = (args, cwd) => execFileSync('npm', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
const readPackage = dir => JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));

/** The packages of this repository js-controller needs */
const bundled = new Set();
/**
 * What these packages need from npm. All of it belongs to js-controller itself: npm thinks that everything a package needs
 * that is already included is included too, and leaves it out
 */
const external = { dependencies: {}, optionalDependencies: {} };

/**
 * Copy what npm would publish of a package, and all packages of this repository it needs
 *
 * @param name directory of the package
 * @param target where to
 */
function copy(name, target) {
    const source = path.join(packages, name);
    const [{ files }] = JSON.parse(npm(['pack', '--dry-run', '--json', '--ignore-scripts'], source));
    for (const { path: file } of files) {
        fs.cpSync(path.join(source, file), path.join(target, file));
    }
    const json = readPackage(target);
    delete json.scripts;
    delete json.devDependencies;
    for (const type of ['dependencies', 'optionalDependencies']) {
        const dependencies = json[type] ?? {};
        for (const [dependency, version] of Object.entries(dependencies)) {
            if (version.startsWith('file:../')) {
                const directory = version.substring('file:../'.length);
                dependencies[dependency] = readPackage(path.join(packages, directory)).version;
                if (!bundled.has(dependency)) {
                    bundled.add(dependency);
                    copy(directory, path.join(temp, 'node_modules', dependency));
                }
            } else {
                if ((external[type][dependency] ??= version) !== version) {
                    console.warn(`${dependency}: ${name} needs ${version}, but gets ${external[type][dependency]}`);
                }
                delete dependencies[dependency];
            }
        }
    }
    if (target === temp) {
        // `setup first` runs again if the version is another one
        const commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
            cwd: packages,
            encoding: 'utf8',
        }).trim();
        json.version += `-${commit}`;
        json.bundleDependencies = [...bundled].sort();
        json.dependencies = { ...external.dependencies, ...json.dependencies };
        json.optionalDependencies = external.optionalDependencies;
        for (const dependency of bundled) {
            json.dependencies[dependency] ??= readPackage(path.join(temp, 'node_modules', dependency)).version;
        }
    }
    fs.writeFileSync(path.join(target, 'package.json'), JSON.stringify(json, null, 4));
}

copy('controller', temp);
const file = npm(['pack', '--silent', '--ignore-scripts', '--pack-destination', process.cwd()], temp).trim();
fs.rmSync(temp, { recursive: true, force: true });
console.log(path.resolve(file));
