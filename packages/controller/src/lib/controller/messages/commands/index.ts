import { createDiskCommands, type DiskCommandsDeps } from '@/lib/controller/messages/commands/disk.js';
import { createFileCommands, type FileCommandsDeps } from '@/lib/controller/messages/commands/files.js';
import { createInfoCommands, type InfoCommandsDeps } from '@/lib/controller/messages/commands/info.js';
import { createLogCommands, type LogCommandsDeps } from '@/lib/controller/messages/commands/logs.js';
import { createMoveCommands, type MoveCommandsDeps } from '@/lib/controller/messages/commands/move.js';
import { createMultihostCommands, type MultihostCommandsDeps } from '@/lib/controller/messages/commands/multihost.js';
import {
    createNotificationCommands,
    type NotificationCommandsDeps,
} from '@/lib/controller/messages/commands/notifications.js';
import {
    createRedundancyCommands,
    type RedundancyCommandsDeps,
} from '@/lib/controller/messages/commands/redundancy.js';
import {
    createRepositoryCommands,
    type RepositoryCommandsDeps,
} from '@/lib/controller/messages/commands/repository.js';
import { createResourceCommands, type ResourceCommandsDeps } from '@/lib/controller/messages/commands/resources.js';
import { createSettingsCommands, type SettingsCommandsDeps } from '@/lib/controller/messages/commands/settings.js';
import { createShellCommands, type ShellCommandsDeps } from '@/lib/controller/messages/commands/shell.js';
import {
    createStateUsagesCommands,
    type StateUsagesCommandsDeps,
} from '@/lib/controller/messages/commands/stateUsages.js';
import { createUpgradeCommands, type UpgradeCommandsDeps } from '@/lib/controller/messages/commands/upgrade.js';
import type { HostCommandHandler } from '@/lib/controller/messages/hostMessageHandler.js';

/**
 * The dependencies of every group of host commands
 *
 * Each group declares its own, so a handler can only reach what its group asked for. They are kept
 * apart here instead of being merged, which makes it visible per group what it is allowed to touch.
 */
export interface HostCommandGroupDeps {
    /** What the commands that read the disk of this host need: a directory, or the package of an adapter */
    disk: DiskCommandsDeps;
    /** What the commands for zip based file and object transfers need */
    files: FileCommandsDeps;
    /** What the commands for information about this host need */
    info: InfoCommandsDeps;
    /** What the commands for the log files need */
    logs: LogCommandsDeps;
    /** What the command that moves an instance to this host needs */
    move: MoveCommandsDeps;
    /** What the commands for finding and attaching other hosts need */
    multihost: MultihostCommandsDeps;
    /** What the commands for the notifications need */
    notifications: NotificationCommandsDeps;
    /** What the commands for a redundant pair need */
    redundancy: RedundancyCommandsDeps;
    /** What the commands for the adapter repositories need */
    repository: RepositoryCommandsDeps;
    /** What the commands for the used resources of this host need */
    resources: ResourceCommandsDeps;
    /** What the commands for the iobroker.json need */
    settings: SettingsCommandsDeps;
    /** What the commands for executing shell and CLI commands need */
    shell: ShellCommandsDeps;
    /** What the command that runs the collector of where an instance uses states and objects needs */
    stateUsages: StateUsagesCommandsDeps;
    /** What the commands for upgrades, rebuilds and restarts need */
    upgrade: UpgradeCommandsDeps;
}

/**
 * Create all commands which can be sent to `system.host.<hostname>`
 *
 * Important: Do not forget to update the list of protected commands in iobroker.admin/lib/socket.js for
 * "socket.on('sendToHost'" and iobroker.socketio/lib/socket.js
 *
 * @param deps The dependencies of every group of host commands
 */
export function createHostCommands(deps: HostCommandGroupDeps): Record<string, HostCommandHandler> {
    return {
        ...createShellCommands(deps.shell),
        ...createLogCommands(deps.logs),
        ...createInfoCommands(deps.info),
        ...createFileCommands(deps.files),
        ...createDiskCommands(deps.disk),
        ...createSettingsCommands(deps.settings),
        ...createMultihostCommands(deps.multihost),
        ...createNotificationCommands(deps.notifications),
        ...createRedundancyCommands(deps.redundancy),
        ...createRepositoryCommands(deps.repository),
        ...createResourceCommands(deps.resources),
        ...createMoveCommands(deps.move),
        ...createUpgradeCommands(deps.upgrade),
        ...createStateUsagesCommands(deps.stateUsages),
    };
}
