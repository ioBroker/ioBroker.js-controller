export { StatesInMemoryJsonlDB } from './lib/states/statesInMemJsonlDB.js';
export { Client } from '@iobroker/db-states-redis';
export { StatesInMemoryServerClass as Server } from './lib/states/statesInMemServerClass.js';
export { StatesInMemoryServer as DbServer } from './lib/states/statesInMemServerRedis.js';

/**
 * Get the default port of the objects db
 */
export function getDefaultPort(): number {
    return 9000;
}
