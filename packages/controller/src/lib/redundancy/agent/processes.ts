import fs from 'node:fs';

/** A process, its start time distinguishes it from a later one with the same ID */
interface ProcessInfo {
    pid: number;
    parent: number;
    startTime: string;
}

/**
 * Get all processes of this host
 *
 * @param root path of the file system with the processes
 */
function listProcesses(root: string): ProcessInfo[] {
    const processes: ProcessInfo[] = [];
    for (const entry of fs.readdirSync(root)) {
        const pid = Number(entry);
        if (!pid) {
            continue;
        }
        try {
            // `<pid> (<name>) <state> <parent> ... <start time>`, the name can contain spaces and parentheses
            const stat = fs.readFileSync(`${root}/${pid}/stat`, 'latin1');
            const fields = stat.substring(stat.lastIndexOf(')') + 2).split(' ');
            // it has ended, but its parent does not know it yet
            const isZombie = fields[0] === 'Z';
            if (!isZombie) {
                processes.push({ pid, parent: Number(fields[1]), startTime: fields[19] });
            }
        } catch {
            // has just ended
        }
    }
    return processes;
}

/**
 * Knows all processes that were started by the controller, also after it has ended. They belong to the instances, and
 * nothing may control the devices anymore if this host is not the master
 */
export class ProcessWatcher {
    readonly #controller: number;
    readonly #root: string;
    #descendants: ProcessInfo[] = [];

    /**
     * @param controller ID of the process of the controller
     * @param root path of the file system with the processes, only for tests
     */
    constructor(controller: number, root = '/proc') {
        this.#controller = controller;
        this.#root = root;
        this.update();
    }

    /** Look for new processes. Has to be called regularly, as they lose their connection to a controller that ended */
    update(): void {
        const processes = listProcesses(this.#root);
        const isKnown = ({ pid, startTime }: ProcessInfo): boolean =>
            this.#descendants.some(known => known.pid === pid && known.startTime === startTime);
        const found = processes.filter(isKnown);
        const parents = [this.#controller, ...found.map(({ pid }) => pid)];
        for (let parent = parents.shift(); parent !== undefined; parent = parents.shift()) {
            for (const child of processes) {
                if (child.parent === parent && !found.includes(child) && !this.#isRestart(child.pid)) {
                    found.push(child);
                    parents.push(child.pid);
                }
            }
        }
        this.#descendants = found;
    }

    /**
     * Whether a process only starts the controller again after it has ended
     *
     * @param pid ID of the process
     */
    #isRestart(pid: number): boolean {
        try {
            return fs.readFileSync(`${this.#root}/${pid}/cmdline`, 'utf8').split('\0').includes('_restart');
        } catch {
            // has just ended
            return false;
        }
    }

    /**
     * End all of them at once
     *
     * @returns how many were killed, and the IDs of the ones that are left, e.g. as an adapter has started them with
     *   `sudo`
     */
    kill(): { killed: number; left: number[] } {
        this.update();
        let killed = 0;
        const left: number[] = [];
        for (const { pid } of this.#descendants) {
            try {
                process.kill(pid, 'SIGKILL');
                killed++;
            } catch (e) {
                // otherwise it has just ended
                if (e.code === 'EPERM') {
                    left.push(pid);
                }
            }
        }
        return { killed, left };
    }
}
