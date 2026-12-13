import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import url from 'node:url';
import type { Client as ObjectsInRedisClient } from '@iobroker/db-objects-redis';
import { StateUsagesCollector } from '../src/lib/controller/host/stateUsagesCollector.js';
import { createStateUsagesCommands } from '../src/lib/controller/messages/commands/stateUsages.js';
import type { ControllerLogger } from '../src/lib/controller/types.js';
import { startController, stopController } from './lib/setup4controller.js';

const thisDir = url.fileURLToPath(new URL('.', import.meta.url));

/**
 * A logger that drops everything. Not `silentLogger` from testing.test-utils: that file loads modules through the
 * alias `@/`, which mocha does not resolve here, because these tests run from the root of the repository
 */
function silentLogger(): ControllerLogger {
    const noop = (): void => {};
    return {
        silly: noop,
        debug: noop,
        info: noop,
        warn: noop,
        error: noop,
        transports: [],
    } as unknown as ControllerLogger;
}

/** A collector as vis could write it: the IDs of its views, read through the js-controller */
const COLLECTOR = `
let lastId = 0;
const waiting = new Map();
process.on('message', msg => {
    const call = waiting.get(msg.id);
    if (msg.type === 'reply' && call) {
        waiting.delete(msg.id);
        msg.error ? call.reject(new Error(msg.error)) : call.resolve(msg.result);
    }
});
const call = (method, ...args) =>
    new Promise((resolve, reject) => {
        const id = ++lastId;
        waiting.set(id, { resolve, reject });
        process.send({ type: 'call', id, method, args });
    });

(async () => {
    const { instance, ids } = await call('getRequest');
    const usages = [];
    for (const project of await call('readDir', instance, '/')) {
        const name = project.file + '/vis-views.json';
        if (!project.isDir || !(await call('fileExists', instance, name))) {
            continue;
        }
        const { file } = await call('readFile', instance, name);
        const views = JSON.parse(typeof file === 'string' ? file : Buffer.from(file).toString());
        for (const [view, { widgets }] of Object.entries(views)) {
            for (const [widget, { data }] of Object.entries(widgets)) {
                if (!ids || ids.includes(data.oid)) {
                    usages.push({ id: data.oid, access: ['read'], where: [project.file, view, widget] });
                }
            }
        }
    }
    const { rows } = await call('getObjectView', 'system', 'state', { startkey: instance + '.', endkey: instance + '.\\u9999' });
    const settings = await call('getObject', 'system.adapter.' + instance);
    process.send({ type: 'result', result: { version: 1, usages, error: rows.length + ' states, host ' + settings.common.host } });
})();
`;

let objects: ObjectsInRedisClient;
let collectorFile: string;

describe('collector of where an instance uses states, with the objects DB', function () {
    this.timeout(30_000);

    before('Start js-controller', async () => {
        const { objects: _objects } = await startController({
            objects: { dataDir: `${thisDir}/../tmp/data` },
            states: { dataDir: `${thisDir}/../tmp/data` },
        });
        if (!_objects) {
            throw new Error('Could not connect to objects database!');
        }
        objects = _objects;

        // the views come with the js-controller, a new database has them only after its setup
        const ioPackage = JSON.parse(await fs.readFile(path.join(thisDir, '..', 'io-package.json'), 'utf8'));
        const design = ioPackage.objects.find((obj: ioBroker.AnyObject) => obj._id === '_design/system');
        await objects.setObject('_design/system', design);

        await objects.setObject('system.adapter.vis.0', {
            _id: 'system.adapter.vis.0',
            type: 'instance',
            common: { name: 'vis', host: 'testhost', mode: 'once', stateUsagesCollector: 'lib/stateUsages.js' },
            native: {},
        } as unknown as ioBroker.InstanceObject);
        await objects.setObject('vis.0', {
            _id: 'vis.0',
            type: 'meta',
            common: { name: 'vis', type: 'meta.user' },
            native: {},
        });
        await objects.setObject('vis.0.control.command', {
            _id: 'vis.0.control.command',
            type: 'state',
            common: { name: 'command', type: 'string', role: 'state', read: true, write: true },
            native: {},
        });
        const views = {
            Kitchen: {
                widgets: {
                    w00001: { data: { oid: 'hm-rpc.0.lamp.STATE' } },
                    w00002: { data: { oid: 'hm-rpc.0.window.STATE' } },
                },
            },
        };
        // stored as Buffer, as the editor of vis does it
        await objects.writeFileAsync('vis.0', 'main/vis-views.json', Buffer.from(JSON.stringify(views)));
        await objects.writeFileAsync('vis.0', 'empty/readme.txt', 'no views here');

        collectorFile = path.join(thisDir, '..', 'tmp', 'stateUsagesCollector.cjs');
        await fs.writeFile(collectorFile, COLLECTOR);
    });

    after('Stop js-controller', async () => {
        await stopController();
    });

    it('reads objects and files of the objects DB for the collector', async () => {
        const runner = new StateUsagesCollector({ objects, logger: silentLogger(), hostLogPrefix: 'host.testhost' });

        const answer = await runner.collect({
            file: collectorFile,
            adapterDir: path.dirname(collectorFile),
            request: { instance: 'vis.0', lang: 'en' },
        });

        assert.deepEqual(answer, {
            version: 1,
            usages: [
                { id: 'hm-rpc.0.lamp.STATE', access: ['read'], where: ['main', 'Kitchen', 'w00001'] },
                { id: 'hm-rpc.0.window.STATE', access: ['read'], where: ['main', 'Kitchen', 'w00002'] },
            ],
            error: '1 states, host testhost',
        });
    });

    it('answers the host command with the result of the collector of the instance', async () => {
        const answers: unknown[] = [];
        const commands = createStateUsagesCommands({
            objects,
            messages: {
                sendTo: (_to, _command, message) => {
                    answers.push(message);
                    return Promise.resolve();
                },
            },
            collector: new StateUsagesCollector({ objects, logger: silentLogger(), hostLogPrefix: 'host.testhost' }),
            // vis is not installed here: the file of the test stands in for its package
            resolveCollector: (adapter, filePath) => {
                assert.deepEqual([adapter, filePath], ['vis', 'lib/stateUsages.js']);
                return Promise.resolve({ file: collectorFile, adapterDir: path.dirname(collectorFile) });
            },
            logger: silentLogger(),
            hostLogPrefix: 'host.testhost',
            hostname: 'testhost',
        });

        await commands.getStateUsages({
            command: 'getStateUsages',
            message: { instance: 'vis.0', ids: ['hm-rpc.0.window.STATE'] },
            from: 'system.adapter.admin.0',
            callback: { id: 1, message: '', ack: false, time: Date.now() },
        });

        assert.deepEqual(answers, [
            {
                version: 1,
                usages: [{ id: 'hm-rpc.0.window.STATE', access: ['read'], where: ['main', 'Kitchen', 'w00002'] }],
                error: '1 states, host testhost',
            },
        ]);
    });
});
