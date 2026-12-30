/**
 * Enter the working directory of the own process again, by its path
 *
 * `npm install` replaces directories in `node_modules`, also those of packages it was not asked for. A process that runs
 * in one of them stays in the deleted directory, and every process it starts without an own `cwd` inherits that and
 * ends with `ENOENT: no such file or directory, uv_cwd`.
 *
 * Node.js caches `process.cwd()` until the next `process.chdir()`, so it still returns the path from before the
 * replacement. This also keeps the directory of an adapter that has changed it on its own.
 */
export function reenterWorkingDir(): void {
    try {
        process.chdir(process.cwd());
        // chdir has cleared the cache. Fill it now, later the directory could already be moved or deleted
        process.cwd();
    } catch {
        // npm is still replacing the directory, the next call enters it
    }
}
