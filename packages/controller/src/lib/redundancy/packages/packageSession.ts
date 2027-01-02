import type { Socket } from 'node:net';
import { PROTOCOL_VERSION, writeFrame, type MasterMessage } from '@/lib/redundancy/replication/frames.js';
import type { PackageReceiver } from './packageReceiver.js';

/** What happens on the slave during one connection for the adapters */
export class PackageSession {
    readonly #receiver: PackageReceiver;

    /**
     * @param socket the connection
     * @param receiver writes the packages
     */
    constructor(socket: Socket, receiver: PackageReceiver) {
        this.#receiver = receiver;
        writeFrame(socket, { type: 'helloPackages', version: PROTOCOL_VERSION });
        receiver.connect(
            (id, paths) => void writeFrame(socket, { type: 'getPackages', id, paths }),
            (id, error) => void writeFrame(socket, { type: 'packagesReady', id, ...(error && { error }) }),
        );
    }

    /**
     * Handle a message of the master
     *
     * @param message the message
     * @param body binary data that belongs to it
     */
    async handle(message: MasterMessage, body: Buffer): Promise<void> {
        switch (message.type) {
            case 'refused':
                throw new Error(message.reason);
            case 'packages':
                // the connection must stay alive meanwhile
                void this.#receiver.receiveList(message.id, message.list);
                return;
            case 'packagesSize':
                return this.#receiver.receiveSize(message.id, message.size);
            case 'package':
                // the master sends faster than a slow disk can write
                return this.#receiver.receivePart(message.id, message.path, body, message.end);
            default:
            // ping
        }
    }

    /** Wait until nothing is written anymore */
    close(): Promise<void> {
        return this.#receiver.disconnect();
    }
}
