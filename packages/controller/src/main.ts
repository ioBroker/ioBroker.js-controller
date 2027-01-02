/// <reference types="@iobroker/types-dev" />
import os from 'node:os';
import * as url from 'node:url';
import { createRequire } from 'node:module';
import { tools } from '@iobroker/js-controller-common';
import { Controller } from '@/lib/controller/controller.js';
import { setupOnStart } from '@/lib/controller/setupOnStart.js';
import { restoreOnStart } from '@/lib/controller/restoreOnStart.js';
import { waitUntilMaster } from '@/lib/redundancy/standby.js';

// eslint-disable-next-line unicorn/prefer-module
const require = createRequire(import.meta.url || `file://${__filename}`);

/* Use require('loadavg-windows') to enjoy os.loadavg() on Windows OS.
   Currently, Node.js on a Windows platform does not implement os.loadavg() functionality - it returns [0,0,0]
   Expect first results after 1 min from application start (before 1 min runtime it will return [0,0,0])
   Requiring it on other operating systems has NO influence.*/
if (os.platform() === 'win32') {
    require('loadavg-windows');
}

tools.ensureDNSOrder();

// A controller started by a CLI the host ran for `cmdExec` (e.g. `iobroker restart`) inherits who sent that command.
// It must not pass it on: the setup on start and the CLI calls of this controller write as the CLI itself.
delete process.env[tools.CLI_FROM_ENV];
delete process.env[tools.CLI_USER_ENV];

/**
 * Initialize the controller
 *
 * @param compactGroupId the id of the compact group
 */
export async function init(compactGroupId?: number): Promise<void> {
    // On the first start after an installation or an upgrade. A compact group controller is started by the controller,
    // which did it already
    if (!compactGroupId) {
        // before `setup first`, which a restore makes run again
        try {
            await restoreOnStart({ hostLogPrefix: `host.${tools.getHostName()}` });
        } catch (err) {
            console.error(`Cannot check if a backup has to be restored: ${err.message}`);
        }

        try {
            await setupOnStart({ hostLogPrefix: `host.${tools.getHostName()}` });
        } catch (err) {
            console.error(`Cannot check if "${tools.appNameLowerCase} setup first" has to run: ${err.message}`);
        }
    }

    // The slave of a redundant pair waits here, it only keeps its databases up to date
    const redundancy = compactGroupId ? null : await waitUntilMaster();

    const controller = new Controller({ compactGroupId, redundancy });

    await controller.init();
}

// eslint-disable-next-line unicorn/prefer-module
const modulePath = url.fileURLToPath(import.meta.url || `file://${__filename}`);
if (process.argv[1] === modulePath) {
    init().catch(e => console.error(`Cannot start js-controller: ${e.message}`));
}
