import path from 'node:path';
import fs from 'fs-extra';
import { PAIR_STATE_FILE, type PairState } from '@iobroker/js-controller-common-db/constants';

/** An answer that is not `true` anymore is stored after this time, as it often changes back, in ms */
const RELAX_TIME = 10_000;

/** Stores what a host has to know about its data after a restart */
export class PairStateFile {
    readonly #file: string;
    readonly #owner: { uid: number; gid: number } | undefined;
    readonly #onError: (message: string) => void;
    #state: PairState;
    #writing: Promise<void> = Promise.resolve();
    /** Number of changes that are not stored yet */
    #waiting = 0;
    /** Since when the data is up to date again */
    #currentSince: number | null = null;

    /**
     * @param dataDir the data directory
     * @param onError called if the state cannot be stored
     * @param owner owner of the file, only root can set it
     * @param owner.uid
     * @param owner.gid
     */
    constructor(dataDir: string, onError: (message: string) => void, owner?: { uid: number; gid: number }) {
        this.#file = path.join(dataDir, PAIR_STATE_FILE);
        this.#owner = owner;
        this.#onError = onError;
        this.#state = this.#read();
    }

    /** The current state */
    get state(): PairState {
        return this.#state;
    }

    /** Read the file again, the CLI can have changed it while the controller did not run */
    reload(): void {
        if (!this.#waiting) {
            this.#state = this.#read();
            this.#currentSince = null;
        }
    }

    /**
     * Remember whether the other host can have newer data
     *
     * @param mayBeOutdated whether it can
     */
    setOutdated(mayBeOutdated: boolean): void {
        if (mayBeOutdated) {
            this.#currentSince = null;
        } else {
            this.#currentSince ??= performance.now();
        }
        const isStable = this.#currentSince === null || performance.now() - this.#currentSince >= RELAX_TIME;
        if (isStable && mayBeOutdated !== this.#state.mayBeOutdated) {
            this.#write({ ...this.#state, mayBeOutdated });
        }
    }

    /** This host has the data of the pair now */
    setCopied(): void {
        const { hasCopy, isRestored, mayBeOutdated } = this.#state;
        if (!hasCopy || isRestored) {
            this.#write({ mayBeOutdated, hasCopy: true });
        }
    }

    /** The user has ended the pair, and the other host goes on alone */
    setEnded(): void {
        this.#write({ ...this.#state, hasEnded: true });
    }

    /** Wait until everything is stored */
    async close(): Promise<void> {
        await this.#writing;
    }

    #read(): PairState {
        try {
            return fs.readJSONSync(this.#file) as PairState;
        } catch (e) {
            if (e.code !== 'ENOENT') {
                this.#onError(`Cannot read ${this.#file}, the other host can have newer data: ${e.message}`);
            }
            return { mayBeOutdated: e.code !== 'ENOENT' };
        }
    }

    #write(state: PairState): void {
        this.#state = state;
        this.#waiting++;
        this.#writing = this.#writing
            .then(async () => {
                const temporary = `${this.#file}.tmp`;
                // a power failure must neither leave a part of it nor the former content
                const file = await fs.promises.open(temporary, 'w', 0o644);
                try {
                    await file.writeFile(JSON.stringify(state));
                    await file.sync();
                } finally {
                    await file.close();
                }
                if (this.#owner) {
                    await fs.chown(temporary, this.#owner.uid, this.#owner.gid);
                }
                await fs.rename(temporary, this.#file);
            })
            .catch(e => this.#onError(`Cannot write ${this.#file}: ${e.message}`))
            .finally(() => this.#waiting--);
    }
}
