import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tools } from '@iobroker/js-controller-common';
import { SYSTEM_HOST_PREFIX } from '@iobroker/js-controller-common-db/constants';
import { execFileAsync, getDefaultNodeArgs } from '@iobroker/js-controller-common-db/tools';
import type { NotificationHandler } from '@iobroker/js-controller-common';
import type { Client as StatesClient } from '@iobroker/db-states-redis';
import type { ControllerLogger } from '@/lib/controller/types.js';

/**
 * The client of iob-docker-agent (https://github.com/ioBroker/iob-docker-agent): an agent on the Docker host that
 * updates the image of this container. js-controller and the agent talk through files in a mailbox directory in
 * the data directory; the agent reads and writes them through the Docker API, so no port and no token are needed.
 * The types below are the mailbox protocol, version 1, as `src/protocol.ts` of the agent defines it.
 */

/** Version of the mailbox protocol */
export const DOCKER_AGENT_PROTOCOL = 1;

/** Name of the mailbox directory in the data directory */
export const DOCKER_AGENT_DIR = 'docker-agent';

/** `agent.json` is written at least every hour; older than this, the agent is gone */
export const DOCKER_AGENT_STALE_MS = 2 * 60 * 60_000 + 5 * 60_000;

/** How long the agent may take to pick a request up before it counts as not taken */
export const DOCKER_AGENT_PICKUP_MS = 2 * 60_000;

/** How often the mailbox is read */
const POLL_INTERVAL_MS = 10_000;

/** How long a backup before the update may take */
const BACKUP_TIMEOUT_MS = 30 * 60_000;

/** An image, as the agent reports it */
export interface DockerAgentImage {
    /** The reference the container was created with, e.g. `iobroker/iobroker:latest` */
    ref: string;
    /** The image ID */
    id: string;
    /** The digest in the registry */
    digest?: string;
    /** The version of the image */
    version?: string;
    /** When the image was built */
    created?: string;
}

/** `agent.json`: written by the agent */
export interface DockerAgentFile {
    /** Protocol version */
    protocol: number;
    /** Always `iob-docker-agent` */
    agent: string;
    /** Version of the agent */
    version: string;
    /** When the agent wrote the file, ms */
    seen: number;
    /** The commands the agent takes */
    commands: string[];
    /** This container */
    container: { id: string; name: string; image: DockerAgentImage };
    /** The last check for a newer image */
    update?: { checked: number; available: boolean; digest?: string; error?: string };
}

/**
 * The steps of an update: the ones of the agent, and before the agent has the request `backup` (js-controller makes
 * a backup) and `requested` (the request waits for the agent)
 */
export type DockerUpdateState =
    | 'backup'
    | 'requested'
    | 'pulling'
    | 'recreating'
    | 'starting'
    | 'done'
    | 'upToDate'
    | 'rolledBack'
    | 'failed'
    | 'checked';

/** The states after which nothing happens any more */
export const DOCKER_UPDATE_FINAL_STATES: readonly DockerUpdateState[] = [
    'done',
    'upToDate',
    'rolledBack',
    'failed',
    'checked',
];

/** `status.json` of the agent, and the value of the state `dockerUpdateStatus` */
export interface DockerUpdateStatus {
    /** Protocol version */
    protocol: number;
    /** ID of the request */
    requestId: string;
    /** `update` or `check` */
    command: string;
    /** The step */
    state: DockerUpdateState;
    /** The result, or what went wrong */
    message?: string;
    /** Start, ms */
    start: number;
    /** End, ms */
    end?: number;
    /** The image before */
    from?: DockerAgentImage;
    /** The image after */
    to?: DockerAgentImage;
    /** The last lines of what the agent did */
    log: string[];
}

/** What the client needs */
export interface DockerAgentClientOptions {
    /** Reads and writes the states of this host */
    states: Pick<StatesClient, 'getState' | 'setState'>;
    /** Creates the notifications of this host */
    notificationHandler: Pick<NotificationHandler, 'addMessage'>;
    /** The logger of this controller */
    logger: ControllerLogger;
    /** Prefix of all log messages of this controller */
    hostLogPrefix: string;
    /** The id of the host object of this controller */
    hostObjectPrefix: ioBroker.ObjectIDs.Host;
    /** Name of this host */
    hostname: string;
    /** Absolute path of the mailbox, `<data dir>/docker-agent` */
    mailboxDir: string;
    /** Version of this js-controller */
    controllerVersion: string;
    /** Makes a backup with `iobroker backup`; replaceable for tests */
    runBackup: () => Promise<void>;
    /** The clock; replaceable for tests */
    now?: () => number;
}

/**
 * The mailbox of this host: `docker-agent` in the data directory
 *
 * @param controllerDir the directory of js-controller
 */
export function getDockerAgentMailboxDir(controllerDir: string): string {
    return path.join(path.resolve(controllerDir, tools.getDefaultDataDir()), DOCKER_AGENT_DIR);
}

/**
 * Makes a backup with `iobroker backup`, as before an update of js-controller
 *
 * @param controllerDir the directory of js-controller
 */
export async function runCliBackup(controllerDir: string): Promise<void> {
    const mainFile = path.join(controllerDir, `${tools.appName.toLowerCase()}.js`);
    await execFileAsync(process.execPath, [...getDefaultNodeArgs(mainFile), mainFile, 'backup'], {
        timeout: BACKUP_TIMEOUT_MS,
        maxBuffer: 10 * 1024 * 1024,
    });
}

function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null;
}

/** Talks to iob-docker-agent through the mailbox: reports it in states and notifications, and asks it to update */
export class DockerAgentClient {
    readonly #options: DockerAgentClientOptions;
    readonly #now: () => number;
    #timer: NodeJS.Timeout | null = null;
    #agentMtime = 0;
    #statusMtime = 0;
    #agent: DockerAgentFile | null = null;
    #status: DockerUpdateStatus | null = null;
    /** A backup or the writing of a request runs */
    #preparing = false;
    /** When the last request was written into the mailbox, ms */
    #requestedAt = 0;

    /**
     * @param options what the client needs
     */
    constructor(options: DockerAgentClientOptions) {
        this.#options = options;
        this.#now = options.now ?? Date.now;
    }

    get #agentStateId(): string {
        return `${this.#options.hostObjectPrefix}.dockerAgent`;
    }

    get #statusStateId(): string {
        return `${this.#options.hostObjectPrefix}.dockerUpdateStatus`;
    }

    #file(name: string): string {
        return path.join(this.#options.mailboxDir, name);
    }

    /**
     * Creates the mailbox, so the agent serves this container, and tells the agent that js-controller has started:
     * after an update, that is how the agent knows the new container works. Then reads the mailbox every 10 seconds.
     */
    async start(): Promise<void> {
        await mkdir(this.#options.mailboxDir, { recursive: true });
        await this.#writeJson('controller.json', {
            protocol: DOCKER_AGENT_PROTOCOL,
            started: this.#now(),
            version: this.#options.controllerVersion,
        });
        await this.poll();
        this.#timer = setInterval(() => {
            this.poll().catch(e =>
                this.#options.logger.warn(`${this.#options.hostLogPrefix} Cannot read the Docker agent: ${e.message}`),
            );
        }, POLL_INTERVAL_MS);
        this.#timer.unref?.();
    }

    /** Stops reading the mailbox */
    stop(): void {
        if (this.#timer) {
            clearInterval(this.#timer);
            this.#timer = null;
        }
    }

    /** If an agent serves this container and takes updates */
    isAgentAvailable(): boolean {
        return (
            !!this.#agent &&
            this.#now() - this.#agent.seen < DOCKER_AGENT_STALE_MS &&
            this.#agent.commands.includes('update')
        );
    }

    /** What the agent wrote last, if it is there */
    get agent(): DockerAgentFile | null {
        return this.isAgentAvailable() ? this.#agent : null;
    }

    /** Reads the files of the agent if they changed, and reports them in states and notifications */
    async poll(): Promise<void> {
        const agentMtime = await this.#mtime('agent.json');
        if (agentMtime !== this.#agentMtime) {
            this.#agentMtime = agentMtime;
            const agent = agentMtime ? await this.#readJson('agent.json') : null;
            await this.#onAgent(this.#isAgentFile(agent) ? agent : null);
        }

        const statusMtime = await this.#mtime('status.json');
        if (statusMtime !== this.#statusMtime) {
            this.#statusMtime = statusMtime;
            const status = statusMtime ? await this.#readJson('status.json') : null;
            if (this.#isStatusFile(status)) {
                await this.#onStatus(status);
            }
        }

        // a request the agent did not take: it is not running, or it serves another container
        const status = this.#status;
        if (status?.state === 'requested' && this.#now() - this.#requestedAt > DOCKER_AGENT_PICKUP_MS) {
            await this.#setLocalStatus({
                ...status,
                state: 'failed',
                end: this.#now(),
                message: 'The Docker agent did not take the request: is iob-docker-agent running on the Docker host?',
            });
        }
    }

    /**
     * Asks the agent to update this container to the newest image of its tag. Answers with the ID of the request at
     * once; the backup, if asked for, and the update run on, `dockerUpdateStatus` shows how far they are
     *
     * @param options what to do
     * @param options.backup make a backup with `iobroker backup` first
     * @param options.requestedBy who asked, for the log
     */
    async requestUpdate(options: { backup: boolean; requestedBy?: string }): Promise<string> {
        if (!this.isAgentAvailable()) {
            throw new Error(
                'No iob-docker-agent serves this container. Install it on the Docker host: https://github.com/ioBroker/iob-docker-agent',
            );
        }
        if (this.#preparing || (this.#status && !DOCKER_UPDATE_FINAL_STATES.includes(this.#status.state))) {
            throw new Error('An update of the container runs already');
        }
        const requestId = randomUUID();
        const start = this.#now();
        this.#preparing = true;
        this.#options.logger.info(
            `${this.#options.hostLogPrefix} Update of the Docker container requested${options.requestedBy ? ` by ${options.requestedBy}` : ''}${options.backup ? ', with a backup first' : ''}`,
        );
        const base = { protocol: DOCKER_AGENT_PROTOCOL, requestId, command: 'update', start, log: [] };
        if (options.backup) {
            await this.#setLocalStatus({ ...base, state: 'backup' });
        }

        void (async () => {
            try {
                if (options.backup) {
                    await this.#options.runBackup();
                }
                this.#requestedAt = this.#now();
                await this.#writeJson('request.json', {
                    protocol: DOCKER_AGENT_PROTOCOL,
                    id: requestId,
                    command: 'update',
                    ts: this.#now(),
                    by: options.requestedBy,
                });
                if (this.#status?.requestId !== requestId || this.#status.state === 'backup') {
                    await this.#setLocalStatus({ ...base, state: 'requested' });
                }
            } catch (e) {
                this.#options.logger.error(
                    `${this.#options.hostLogPrefix} Cannot update the Docker container: ${e.message}`,
                );
                await this.#setLocalStatus({
                    ...base,
                    state: 'failed',
                    end: this.#now(),
                    message: options.backup ? `The backup failed: ${e.message}` : e.message,
                }).catch(() => {});
            } finally {
                this.#preparing = false;
            }
        })();
        return requestId;
    }

    /**
     * Asks the agent to look for a newer image now
     *
     * @param requestedBy who asked, for the log
     */
    async requestCheck(requestedBy?: string): Promise<string> {
        if (!this.isAgentAvailable()) {
            throw new Error('No iob-docker-agent serves this container');
        }
        const requestId = randomUUID();
        await this.#writeJson('request.json', {
            protocol: DOCKER_AGENT_PROTOCOL,
            id: requestId,
            command: 'check',
            ts: this.#now(),
            by: requestedBy,
        });
        return requestId;
    }

    async #onAgent(agent: DockerAgentFile | null): Promise<void> {
        const { states, logger, hostLogPrefix } = this.#options;
        const previous = await this.#readState<DockerAgentFile>(this.#agentStateId);
        if (agent && !this.#agent) {
            logger.info(
                `${hostLogPrefix} iob-docker-agent ${agent.version} serves this container (${agent.container.name})`,
            );
        }
        this.#agent = agent;
        await states.setState(this.#agentStateId, { val: agent ? JSON.stringify(agent) : '', ack: true });

        const update = agent?.update;
        if (agent && update?.available && update.digest && update.digest !== previous?.update?.digest) {
            await this.#notify('dockerUpdate', `${agent.container.image.ref}: ${update.digest.slice(0, 19)}`);
        }
    }

    async #onStatus(status: DockerUpdateStatus): Promise<void> {
        const previous = await this.#readState<DockerUpdateStatus>(this.#statusStateId);
        this.#status = status;
        await this.#options.states.setState(this.#statusStateId, { val: JSON.stringify(status), ack: true });

        const reported = previous?.requestId === status.requestId && previous.state === status.state;
        if (reported || status.command !== 'update') {
            return;
        }
        const target = status.to?.version ?? status.to?.digest?.slice(0, 19) ?? '';
        if (status.state === 'done') {
            this.#options.logger.info(
                `${this.#options.hostLogPrefix} The Docker container was updated: ${status.message ?? ''}`,
            );
            await this.#notify('dockerImageUpdated', `${status.from?.ref ?? ''} ${target}`.trim());
        } else if (status.state === 'rolledBack' || status.state === 'failed') {
            this.#options.logger.warn(
                `${this.#options.hostLogPrefix} The update of the Docker container failed: ${status.message ?? ''}`,
            );
            await this.#notify('dockerImageUpdateFailed', status.message ?? status.state);
        }
    }

    /**
     * Writes a status of js-controller itself (backup, requested) into the state, not into the mailbox
     *
     * @param status the status
     */
    async #setLocalStatus(status: DockerUpdateStatus): Promise<void> {
        this.#status = status;
        await this.#options.states.setState(this.#statusStateId, { val: JSON.stringify(status), ack: true });
        if (status.state === 'failed') {
            await this.#notify('dockerImageUpdateFailed', status.message ?? status.state);
        }
    }

    async #notify(category: string, message: string): Promise<void> {
        await this.#options.notificationHandler.addMessage({
            scope: 'system',
            category,
            message,
            instance: `${SYSTEM_HOST_PREFIX}${this.#options.hostname}`,
        });
    }

    #isAgentFile(data: unknown): data is DockerAgentFile {
        return (
            isObject(data) &&
            data.protocol === DOCKER_AGENT_PROTOCOL &&
            typeof data.seen === 'number' &&
            Array.isArray(data.commands) &&
            isObject(data.container) &&
            isObject(data.container.image)
        );
    }

    #isStatusFile(data: unknown): data is DockerUpdateStatus {
        return (
            isObject(data) &&
            data.protocol === DOCKER_AGENT_PROTOCOL &&
            typeof data.requestId === 'string' &&
            typeof data.state === 'string' &&
            typeof data.start === 'number' &&
            Array.isArray(data.log)
        );
    }

    async #readState<T>(id: string): Promise<T | null> {
        const state = await this.#options.states.getState(id);
        if (typeof state?.val !== 'string' || !state.val) {
            return null;
        }
        try {
            return JSON.parse(state.val) as T;
        } catch {
            return null;
        }
    }

    async #mtime(name: string): Promise<number> {
        try {
            return (await stat(this.#file(name))).mtimeMs;
        } catch {
            return 0;
        }
    }

    async #readJson(name: string): Promise<unknown> {
        try {
            return JSON.parse(await readFile(this.#file(name), 'utf8'));
        } catch {
            // being written by the agent: the next poll reads it again
            if (name === 'agent.json') {
                this.#agentMtime = 0;
            } else {
                this.#statusMtime = 0;
            }
            return null;
        }
    }

    /**
     * Writes a file of the mailbox at once: the agent never reads half of it
     *
     * @param name name of the file
     * @param data its content
     */
    async #writeJson(name: string, data: object): Promise<void> {
        const file = this.#file(name);
        const temp = `${file}.${process.pid}.tmp`;
        await writeFile(temp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
        await rename(temp, file);
    }
}
