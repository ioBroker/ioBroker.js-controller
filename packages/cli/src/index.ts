/// <reference types="@iobroker/types-dev" />
export { execute } from '@/lib/setup.js';
export { dbConnectAsync } from '@/lib/setup/dbConnection.js';
export { Vendor } from '@/lib/setup/setupVendor.js';
export { Upload } from '@/lib/setup/setupUpload.js';
export { Upgrade } from '@/lib/setup/setupUpgrade.js';
export { Install } from '@/lib/setup/setupInstall.js';
export { waitForInstancesToStop } from '@/lib/setup/instanceStop.js';
export { Repo, type CLIRepoOptions } from '@/lib/setup/setupRepo.js';
export { BackupRestore } from '@/lib/setup/setupBackup.js';
export { PacketManager, type UpgradePacket, type UpgradeResult } from '@/lib/setup/setupPacketManager.js';
export {
    checkAdapterCompatibility,
    type AdapterCompatibilityInput,
    type AdapterCompatibilityProblem,
} from '@/lib/setup/adapterCompatibility.js';
export {
    checkPairAddresses,
    endPair,
    getPairSetupInfo,
    setupPair,
    type PairArguments,
    type PairSetupInfo,
    type PairSetupResult,
} from '@/lib/setup/setupRedundancy.js';
export type * from '@/lib/_Types.js';
