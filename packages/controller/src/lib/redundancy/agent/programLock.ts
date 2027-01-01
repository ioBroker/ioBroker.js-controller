/**
 * If a host has too little memory, e.g. while an adapter is installed, Linux removes the code of running programs from
 * the memory and reads it again from the disk when it is needed. At this moment the disk has the most to do, so the agent
 * would hang for more than a second and js-controller for many of them, and this host would lose its role.
 *
 * So the agent locks Node.js and the programs it starts in the memory. All processes that use the same file have the
 * advantage of it, also js-controller and its instances.
 */
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/** Programs the agent starts, which must not wait for the disk either */
const USED_PROGRAMS = ['ip', 'ping', 'arping'];
/** About 130 MB are locked, a host with less memory than this needs them for other things, in bytes */
const MIN_MEMORY = 1.5 * 1024 ** 3;
/** Pause between two checks whether an update has replaced the files, in ms */
const CHECK_INTERVAL = 60_000;
/** Numbers of the system calls `mmap` and `mlockall` */
const SYSTEM_CALLS: Partial<Record<NodeJS.Architecture, [mmap: number, mlockall: number]>> = {
    x64: [9, 151],
    arm64: [222, 230],
    riscv64: [222, 230],
    // mmap2, which is the same for the start of a file
    arm: [192, 152],
};
/**
 * Node.js cannot do this itself, but Perl belongs to every Debian. Linux locks the files as long as this process runs,
 * and it ends together with the agent, as its input is closed then
 */
const HELPER = `
my ($mmap, $mlockall, @files) = @ARGV;
my @open;
for my $name (@files) {
    open(my $file, '<', $name) or die "$name: $!\\n";
    push @open, $file;
    # read only and shared with all other processes
    syscall($mmap + 0, 0, (-s $file) + 0, 1, 1, fileno($file) + 0, 0) != -1 or die "$name: $!\\n";
}
syscall($mlockall + 0, 1) == 0 or die "$!\\n";
$| = 1;
print "locked\\n";
<STDIN>;
`;

/** Options of a {@link ProgramLock} */
export interface ProgramLockOptions {
    /** Called with what the user should know */
    log: (message: string) => void;
    /** Gets the files to lock, only for tests */
    findFiles?: () => Promise<string[]>;
    /** Pause between two checks whether an update has replaced the files, in ms. Only for tests */
    checkInterval?: number;
}

/**
 * Get the files with the code a process has loaded, i.e. the program and its libraries
 *
 * @param maps content of `/proc/<pid>/maps`
 */
export function getLoadedFiles(maps: string): string[] {
    // `7f00c0000000-7f00c0100000 r-xp 00000000 08:01 1234    /usr/lib/x86_64-linux-gnu/libc.so.6`
    const files = [...maps.matchAll(/^\S+ ..x. \S+ \S+ [1-9]\d* +(\/.*)$/gm)].map(([, file]) => file);
    return [...new Set(files)].filter(file => !file.endsWith(' (deleted)'));
}

/**
 * Get the libraries a program needs
 *
 * @param output what the loader prints with `--list`
 */
export function getLibraries(output: string): string[] {
    // `libc.so.6 => /lib/x86_64-linux-gnu/libc.so.6 (0x00007f...)`
    return [...output.matchAll(/^\s*\S+ => (\/.*) \(0x\w+\)$/gm)].map(([, file]) => file);
}

/** Get Node.js and the programs of the agent, each with its libraries */
export async function findProgramFiles(): Promise<string[]> {
    const files = getLoadedFiles(await fs.promises.readFile('/proc/self/maps', 'utf8'));
    const loader = files.find(file => /^ld[-\d].*\.so(\.\d+)*$/.test(path.basename(file)));
    for (const name of USED_PROGRAMS) {
        const program = (process.env.PATH ?? '')
            .split(path.delimiter)
            .map(directory => path.join(directory, name))
            .find(file => fs.existsSync(file));
        if (program && loader) {
            const { stdout } = await execFileAsync(loader, ['--list', program], { timeout: 10_000 });
            files.push(program, ...getLibraries(stdout));
        }
    }
    const realFiles = await Promise.all(files.map(file => fs.promises.realpath(file)));
    return [...new Set(realFiles)];
}

/** Keeps the programs of this host in the memory */
export class ProgramLock {
    readonly #options: ProgramLockOptions;
    #helper: ChildProcess | null = null;
    #timer: NodeJS.Timeout | null = null;
    /** The locked files, with what changes if they are replaced */
    #files = '';
    /** The last reason why it does not work, the user has to know it only once */
    #problem = '';

    /**
     * @param options the options
     */
    constructor(options: ProgramLockOptions) {
        this.#options = options;
    }

    /** Lock the programs, and do it again if an update replaces them */
    async start(): Promise<void> {
        if (os.totalmem() < MIN_MEMORY) {
            this.#report('this host has less than 2 GB');
            return;
        }
        this.#timer ??= setInterval(() => void this.#update(), this.#options.checkInterval ?? CHECK_INTERVAL);
        await this.#update();
    }

    /** Linux can remove the programs from the memory again */
    stop(): void {
        this.#timer && clearInterval(this.#timer);
        this.#timer = null;
        this.#helper?.stdin?.destroy();
        this.#helper = null;
    }

    async #update(): Promise<void> {
        try {
            const files = await (this.#options.findFiles ?? findProgramFiles)();
            const stats = await Promise.all(files.map(file => fs.promises.stat(file)));
            const state = files.map((file, i) => `${file} ${stats[i].ino} ${stats[i].mtimeMs}`).join('\n');
            if ((this.#helper && state === this.#files) || !this.#timer) {
                return;
            }
            const former = this.#helper;
            this.#helper = await this.#lock(files);
            this.#files = state;
            // the same files stay locked meanwhile
            former?.stdin?.destroy();
            if (!this.#timer) {
                this.stop();
            }
            this.#problem = '';
        } catch (e) {
            this.#report(e.message);
        }
    }

    /**
     * Start the process that locks the files
     *
     * @param files the files
     * @returns the process, as soon as they are locked
     */
    #lock(files: string[]): Promise<ChildProcess> {
        const calls = SYSTEM_CALLS[process.arch];
        if (!calls) {
            throw new Error(`not possible with a processor of the type ${process.arch}`);
        }
        return new Promise((resolve, reject) => {
            const helper = spawn('perl', ['-e', HELPER, ...calls.map(String), ...files]);
            let problem = '';
            helper.stderr.on('data', (data: Buffer) => (problem += data.toString()));
            helper.stdout.once('data', () => resolve(helper));
            // it can end before it has read everything
            helper.stdin.on('error', () => {});
            helper.on('error', reject);
            helper.on('close', code => {
                reject(new Error(problem.trim() || `perl ended with code ${code}`));
                if (this.#helper === helper) {
                    this.#helper = null;
                }
            });
        });
    }

    #report(problem: string): void {
        if (problem !== this.#problem) {
            this.#problem = problem;
            this.#options.log(`If this host has no memory left, it can lose its role: ${problem}`);
        }
    }
}
