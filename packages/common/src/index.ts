/// <reference types="@iobroker/types-dev" />
export {
    getStatesConstructor,
    statesDbHasServer,
    isLocalStatesDbServer,
    performStatesInterview,
} from '@/lib/common/states.js';
export {
    getObjectsConstructor,
    objectsDbHasServer,
    isLocalObjectsDbServer,
    performObjectsInterview,
} from '@/lib/common/objects.js';
export { NotificationHandler } from '@/lib/common/notificationHandler.js';
export { MHClient } from '@/lib/common/multihostClient.js';
export type { ReceivedMessage, BrowseResultEntry, MHConnectResult } from '@/lib/common/multihostClient.js';
export type { SupportedFeature } from '@/lib/common/constants.js';
export * as zipFiles from '@/lib/common/zipFiles.js';
export * from '@/lib/common/logEntries.js';
export * from '@/lib/common/portInUse.js';
export * from '@/lib/common/processCpu.js';
export * from '@/lib/common/workingDir.js';
export * as adapterFiles from '@/lib/common/adapterFiles.js';
export * as diskAccess from '@/lib/common/diskAccess.js';
export * as diskDir from '@/lib/common/diskDir.js';
export * as diskFiles from '@/lib/common/diskFiles.js';
export * as diskPaths from '@/lib/common/diskPaths.js';
export * as controllerSetup from '@/lib/common/controllerSetup.js';
export * from '@/lib/common/tools.js';
export * from '@iobroker/js-controller-common-db';

/** Shim until all adapters are using adapter-core 3.1.4 or higher */
export const letsencrypt = true;
