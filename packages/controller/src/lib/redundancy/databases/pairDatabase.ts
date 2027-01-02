import type { ChangePosition } from '@iobroker/db-base';
import type { Channel } from '@/lib/redundancy/position.js';
import type { CopyProgress } from '@/lib/redundancy/progress.js';
import type { ReplicationChannel } from '@/lib/redundancy/replication/channels.js';

/** A database of a host that belongs to a redundant pair. Nobody can change it until this host is the master */
export interface PairDatabase {
    /** The server in this process, for the controller. Missing if the database is a program of its own */
    readonly server?: unknown;
    /** What this process copies from the master. A database that does it itself has none */
    readonly channels: Partial<Record<Channel, ReplicationChannel>>;
    /** Where the database stands */
    readonly position: Partial<Record<Channel, ChangePosition>>;

    /**
     * Refuse all changes of clients or allow them. They are refused at once, but it can take a moment until this is
     * confirmed
     *
     * @param isReadOnly whether clients can only read
     */
    setReadOnly: (isReadOnly: boolean) => Promise<void>;

    /**
     * This host is the master now
     *
     * @param epoch number of the new epoch
     * @param epochId ID of the new epoch
     */
    startEpoch: (epoch: number, epochId: string) => Promise<void>;

    /** This host is the slave now, follow the master */
    follow: () => Promise<void>;

    /** Do not follow the master anymore. Everything that has arrived is in the database afterwards */
    stopFollowing: () => Promise<void>;

    /** Store the position with the data, so a host that crashes knows approximately how old its data is */
    storePosition: () => void;

    /** Count the entries, for the user */
    count: () => Promise<Partial<Record<Channel, number>>>;

    /** How far the whole copy is that this database gets from the master by itself, null if there is none */
    readonly copyProgress?: CopyProgress | null;

    /** Called by the pair after every report of the agent, e.g. to use another path to the partner */
    checkAddresses: () => void;

    /** This host does not belong to the pair anymore, as js-controller ends */
    close: () => Promise<void>;
}

/** The database of the objects */
export interface PairObjects extends PairDatabase {
    /** Get all instances, of all hosts */
    getInstances: () => ioBroker.InstanceObject[];
    /**
     * Get an object
     *
     * @param id its ID
     */
    getObject: (id: string) => Promise<ioBroker.AnyObject | null>;
    /** Changes with every change of an instance */
    getRevision: () => unknown;
    /** Get a promise the writer of an object has to wait for, or null */
    waitForCopy: (() => Promise<void> | null) | null;
}

/** The database of the states */
export interface PairStates extends PairDatabase {
    /**
     * Delete states
     *
     * @param ids their IDs
     */
    deleteStates: (ids: string[]) => Promise<void>;
}
