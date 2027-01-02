export { ObjectsInMemoryFileDB, type FileInfo } from './lib/objects/objectsInMemFileDB.js';
export { Client } from '@iobroker/db-objects-redis';
export { ObjectsInMemoryServerClass as Server } from './lib/objects/objectsInMemServerClass.js';
export { ObjectsInMemoryServer as DbServer } from './lib/objects/objectsInMemServerRedis.js';

/**
 * Get the default port of the objects db
 */
export function getDefaultPort(): number {
    return 9001;
}
