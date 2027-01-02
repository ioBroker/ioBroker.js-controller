import { once } from 'node:events';
import type { Socket } from 'node:net';
import type { ChangePosition, ChangeRecord, EpochEnd } from '@iobroker/db-base';
import type { AddressConflict } from '@/lib/redundancy/agent/addressWatcher.js';
import type { PackageList } from '@/lib/redundancy/packages/packageList.js';
import type { Channel } from '@/lib/redundancy/position.js';
import type { HostDetails, PairAction, SlaveProgress } from '@/lib/redundancy/progress.js';
import type { BackupFile, BackupList } from './backupFiles.js';
import type { FolderFile, FolderList } from './folders.js';

/** Rises with every change of the protocol which an older host does not understand */
export const PROTOCOL_VERSION = 1;

/** Both sides send something at least this often, in ms */
export const PING_INTERVAL = 1_000;
/** A connection on which nothing arrives for this time is dead, e.g. as the cable was pulled, in ms */
export const SILENCE_TIMEOUT = 4_000;

/** The two databases of ioBroker */
export type DatabaseName = 'objects' | 'states';

/** What the master shows about the slave */
export interface SlaveInfo {
    /** Version of js-controller */
    version: string;
    /** What does not work there, with the reasons per instance */
    problems: Record<string, string>;
    /** Programs it needs to take over that are not installed there */
    missingPrograms?: string[];
    /** Other devices that use its address */
    addressConflicts?: AddressConflict[];
    /** Serial ports and sticks that are connected there */
    devices: string[];
    /** The host itself */
    host?: HostDetails;
}

/** An instance asks the same one on the other host something, which is the body. Both hosts can send it */
export interface InstanceRequest {
    /** Type of the message */
    type: 'instanceRequest';
    /** Number of the request, each host has its own ones */
    id: number;
    /** ID of the instance */
    instance: string;
}

/** The answer to it is the body, or there is an error */
export interface InstanceAnswer {
    /** Type of the message */
    type: 'instanceAnswer';
    /** Number of the request */
    id: number;
    /** Why there is no answer */
    error?: string;
}

/** Messages of the slave */
export type SlaveMessage =
    /** First message of a connection */
    | { type: 'hello'; version: number; channel: Channel; position: ChangePosition }
    /** First message of the connection for the directories of the instances */
    | { type: 'helloFolders'; version: number }
    /** First message of the connection of a Redis server. The position is the one of its data before the copy */
    | { type: 'helloRedis'; version: number; database: DatabaseName; position: ChangePosition }
    /** Data of the Redis server of the slave */
    | { type: 'data' }
    /** The slave needs the content of a file of an instance */
    | { type: 'getFolderFile'; file: FolderFile }
    /**
     * The slave has everything of a list, or as much as was possible. `hasMore`: it has stopped before the end, as it
     * took too long or another list has arrived, so it needs a new one
     */
    | { type: 'foldersCopied'; id: number; hasMore?: boolean }
    /** The slave needs a part of a backup. Sent on the connection for the directories of the instances */
    | { type: 'getBackup'; file: BackupFile; offset: number }
    /** The slave has everything up to this position */
    | { type: 'ack'; position: ChangePosition }
    /** The slave needs the content of a file for its whole copy */
    | { type: 'get'; id: string; name: string }
    /** Sent regularly on the connection for the directories of the instances */
    | { type: 'info'; info: SlaveInfo }
    /** The slave does what the master says with `restart`, or it cannot do it for this reason */
    | { type: 'restartAnswer'; error?: string }
    /** What the slave is doing right now. Sent on the same connection, more often and only if it has changed */
    | { type: 'progress'; progress: SlaveProgress }
    /** First message of the connection for the adapters */
    | { type: 'helloPackages'; version: number }
    /** The slave needs these packages of a list */
    | { type: 'getPackages'; id: string; paths: string[] }
    /** The slave has everything of a list, or it does not copy it for this reason */
    | { type: 'packagesReady'; id: string; error?: string }
    /** First message of the connection for the instances that run on both hosts */
    | { type: 'helloInstances'; version: number }
    | InstanceRequest
    | InstanceAnswer
    | { type: 'ping' };

/** Messages of the master */
export type MasterMessage =
    /** This host cannot be copied, as it is not the master */
    | { type: 'refused'; reason: string }
    | { type: 'records'; records: ChangeRecord[] }
    /** A change of a file with its content as body, `hasContent` distinguishes an empty file from a missing one */
    | { type: 'file'; record: ChangeRecord; hasContent: boolean }
    /**
     * A whole copy follows. It has at least all changes up to this position. `isConflict`: the slave has changes the
     * master does not know, so it has to keep them in a backup
     */
    | { type: 'snapshot'; position: ChangePosition; history: EpochEnd[]; isConflict: boolean }
    | { type: 'block'; items: unknown[] }
    /** Answer to `get`, the content is the body */
    | { type: 'content'; id: string; name: string; hasContent: boolean }
    /** The Redis server of the slave is connected with the one of the master. `isConflict`: see `snapshot` */
    | { type: 'redisReady'; isConflict: boolean }
    /** Data of the Redis server of the master */
    | { type: 'data' }
    /** What the instances have on the disk. The slave requests what is new and confirms the ID */
    | { type: 'folders'; id: number; list: FolderList }
    /** Answer to `getFolderFile`, the content is the body. It is missing if the file has changed meanwhile */
    | { type: 'folderFile'; hasContent: boolean }
    /**
     * The backups of the master, sent regularly on the same connection. The slave requests what it is missing. A slave
     * that does not know this message ignores it
     */
    | { type: 'backups'; list: BackupList }
    /** Answer to `getBackup`, the part is the body. It is missing if the backup has changed meanwhile */
    | { type: 'backupPart'; hasContent: boolean }
    /** The slave has to restart its system or to update js-controller. Sent on the same connection */
    | { type: 'restart'; action: PairAction }
    /** What npm has installed on the master, null if it is not known. The slave requests what is different */
    | { type: 'packages'; id: string; list: PackageList | null }
    /** All packages that were requested together have this size */
    | { type: 'packagesSize'; id: string; size: number }
    /** A part of a package, as body. The last one has the number of files, or none if the package has changed meanwhile */
    | { type: 'package'; id: string; path: string; end?: { files: number | null } }
    | InstanceRequest
    | InstanceAnswer
    /** Everything of the whole copy was sent, except the contents that are still requested */
    | { type: 'end' }
    | { type: 'ping' };

const HEADER_LENGTH = 8;
/** More than any object or block of states, protects against a broken stream */
const MAX_LENGTH = 1024 * 1024 * 1024;
const NO_BODY = Buffer.alloc(0);

/**
 * Send a message
 *
 * @param stream the connection
 * @param message the message
 * @param body binary data that belongs to it
 * @returns false if the sender should wait for the event `drain`
 */
export function writeFrame(stream: Socket, message: SlaveMessage | MasterMessage, body: Buffer = NO_BODY): boolean {
    const json = Buffer.from(JSON.stringify(message));
    const start = Buffer.alloc(HEADER_LENGTH + json.length);
    start.writeUInt32BE(json.length, 0);
    start.writeUInt32BE(body.length, 4);
    json.copy(start, HEADER_LENGTH);
    const isReady = stream.write(start);
    return body.length ? stream.write(body) : isReady;
}

/**
 * Send a message and wait if the connection is not fast enough
 *
 * @param stream the connection
 * @param message the message
 * @param body binary data that belongs to it
 */
export async function writeAndWait(
    stream: Socket,
    message: SlaveMessage | MasterMessage,
    body?: Buffer | null,
): Promise<void> {
    if (!stream.destroyed && !writeFrame(stream, message, body ?? undefined)) {
        const abort = new AbortController();
        const { signal } = abort;
        await Promise.race([once(stream, 'drain', { signal }), once(stream, 'close', { signal })]).catch(() => {});
        abort.abort();
    }
}

/**
 * Get all messages of a connection, until it ends
 *
 * @param stream the connection
 * @yields {[message: any, body: Buffer]} the messages with their bodies
 */
export async function* readFrames<T extends SlaveMessage | MasterMessage>(
    stream: Socket,
): AsyncGenerator<[message: T, body: Buffer]> {
    let chunks: Buffer[] = [];
    let length = 0;
    /** Length of the next frame, as soon as its header is here */
    let needed = HEADER_LENGTH;

    for await (const chunk of stream as AsyncIterable<Buffer>) {
        chunks.push(chunk);
        length += chunk.length;
        while (length >= needed) {
            const data = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, length);
            chunks = [data];

            const jsonLength = data.readUInt32BE(0);
            const frameLength = HEADER_LENGTH + jsonLength + data.readUInt32BE(4);
            if (frameLength > MAX_LENGTH) {
                throw new Error(`Invalid message with ${frameLength} bytes`);
            }
            if (length < frameLength) {
                needed = frameLength;
                break;
            }

            const json = data.subarray(HEADER_LENGTH, HEADER_LENGTH + jsonLength);
            yield [JSON.parse(json.toString()), data.subarray(HEADER_LENGTH + jsonLength, frameLength)];
            chunks = [data.subarray(frameLength)];
            length -= frameLength;
            needed = HEADER_LENGTH;
        }
    }
}

/**
 * Send something regularly and end the connection if nothing arrives from the other side anymore. A pulled cable does
 * not end a connection by itself
 */
export class KeepAlive {
    readonly #socket: Socket;
    readonly #timer: NodeJS.Timeout;
    #bytesRead = 0;
    #aliveAt = performance.now();
    #isBusy = false;

    /**
     * @param socket the connection
     */
    constructor(socket: Socket) {
        this.#socket = socket;
        this.#timer = setInterval(() => this.#check(), PING_INTERVAL);
        socket.on('close', () => clearInterval(this.#timer));
    }

    /**
     * Handle a message. Nothing is read from the connection meanwhile, so the other side cannot prove that it is alive
     *
     * @param handle handles the message
     */
    async handle<T>(handle: () => Promise<T>): Promise<T> {
        this.#isBusy = true;
        try {
            return await handle();
        } finally {
            this.#isBusy = false;
            this.#aliveAt = performance.now();
        }
    }

    #check(): void {
        const { bytesRead } = this.#socket;
        if (this.#isBusy || bytesRead !== this.#bytesRead) {
            this.#bytesRead = bytesRead;
            this.#aliveAt = performance.now();
        } else if (performance.now() - this.#aliveAt >= SILENCE_TIMEOUT) {
            this.#socket.destroy(new Error('The other host does not answer'));
            return;
        }
        writeFrame(this.#socket, { type: 'ping' });
    }
}
