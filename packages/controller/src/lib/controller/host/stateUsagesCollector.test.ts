import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
    StateUsagesCollector,
    checkCollectorResult,
    explainOutput,
    type CollectorObjects,
} from './stateUsagesCollector.js';
import { silentLogger } from '@/lib/controller/testing.test-utils.js';

/** The IPC side of a collector, as an adapter would write it without a helper library */
const PROTOCOL = `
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
const finish = result => process.send({ type: 'result', result });
`;

/** Collectors for the tests by name, each the body of an async function with `call` and `finish` */
const COLLECTORS: Record<string, string> = {
    // reads with every method and tells what it got
    reader: `
        const request = await call('getRequest');
        const obj = await call('getObject', 'vis.0.info');
        const view = await call('getObjectView', 'system', 'state', { startkey: 'vis.0.', endkey: 'vis.0.\\u9999' });
        const dir = await call('readDir', 'vis.0', '/');
        const { file, mimeType } = await call('readFile', 'vis.0', 'main/vis-views.json');
        const exists = await call('fileExists', 'vis.0', 'main/vis-views.json');
        const text = typeof file === 'string' ? file : Buffer.from(file).toString();
        const views = JSON.parse(text);
        finish({
            version: 1,
            usages: [{ id: views.view.oid, where: [request.instance, request.lang, obj.common.name, String(view.rows.length), dir[0].file, mimeType, String(exists)] }],
        });`,
    unknownMethod: `
        try {
            await call('setState', 'x', 1);
        } catch (e) {
            finish({ version: 1, usages: [], error: e.message });
        }`,
    crashes: `
        await call('getRequest');
        throw new Error('boom in the collector');`,
    hangs: `
        await new Promise(() => setInterval(() => {}, 1000));`,
    invalid: `
        finish({ version: 1, usages: 'none' });`,
    // marks when it runs, to see how many run at the same time
    slow: `
        const request = await call('getRequest');
        await call('getObject', 'enter');
        await new Promise(resolve => setTimeout(resolve, 150));
        await call('getObject', 'leave');
        finish({ version: 1, usages: [{ id: request.ids[0], where: [] }] });`,
};

/** A stand-in for the objects DB that counts how many collectors are between `enter` and `leave` */
function fakeObjects(): CollectorObjects & { inside: number; maxInside: number; requests: number } {
    const fake = {
        inside: 0,
        maxInside: 0,
        requests: 0,
        getObject: (id: string): Promise<unknown> => {
            if (id === 'enter') {
                fake.inside++;
                fake.maxInside = Math.max(fake.maxInside, fake.inside);
            } else if (id === 'leave') {
                fake.inside--;
            } else if (id === 'vis.0.info') {
                return Promise.resolve({ _id: id, type: 'channel', common: { name: 'Information' }, native: {} });
            }
            return Promise.resolve(null);
        },
        getObjectView: (): Promise<unknown> =>
            Promise.resolve({
                rows: [
                    { id: 'vis.0.a', value: {} },
                    { id: 'vis.0.b', value: {} },
                ],
            }),
        readDirAsync: (): Promise<unknown> => Promise.resolve([{ file: 'main', isDir: true }]),
        readFile: (): Promise<unknown> =>
            Promise.resolve({
                file: Buffer.from(JSON.stringify({ view: { oid: 'hm-rpc.0.lamp.STATE' } })),
                mimeType: 'application/json',
            }),
        fileExists: (): Promise<boolean> => Promise.resolve(true),
    };
    return fake as unknown as CollectorObjects & typeof fake;
}

describe('StateUsagesCollector', function () {
    // every test starts Node.js processes
    this.timeout(20_000);

    let tmp: string;
    let objects: ReturnType<typeof fakeObjects>;

    before(async () => {
        tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'stateUsagesCollector-'));
        for (const [name, body] of Object.entries(COLLECTORS)) {
            await fs.writeFile(path.join(tmp, `${name}.cjs`), `${PROTOCOL}\n(async () => {${body}\n})();\n`);
        }
    });

    after(async () => {
        await fs.rm(tmp, { recursive: true, force: true });
    });

    beforeEach(() => {
        objects = fakeObjects();
    });

    /**
     * A job for one of the test collectors
     *
     * @param name name of the collector in COLLECTORS
     * @param ids the wanted IDs
     */
    const job = (name: string, ids?: string[]): Parameters<StateUsagesCollector['collect']>[0] => ({
        file: path.join(tmp, `${name}.cjs`),
        adapterDir: tmp,
        request: { instance: 'vis.0', lang: 'de', ...(ids ? { ids } : {}) },
    });

    it('answers the calls of the collector and gives back its result', async () => {
        const runner = new StateUsagesCollector({ objects, logger: silentLogger(), hostLogPrefix: 'host.test' });

        const answer = await runner.collect(job('reader'));

        assert.deepEqual(answer, {
            version: 1,
            usages: [
                {
                    id: 'hm-rpc.0.lamp.STATE',
                    where: ['vis.0', 'de', 'Information', '2', 'main', 'application/json', 'true'],
                },
            ],
        });
    });

    it('answers an unknown method with an error', async () => {
        const runner = new StateUsagesCollector({ objects, logger: silentLogger(), hostLogPrefix: 'host.test' });

        const answer = await runner.collect(job('unknownMethod'));

        assert.deepEqual(answer, { version: 1, usages: [], error: 'unknown method "setState"' });
    });

    it('tells why a collector ended without result', async () => {
        const runner = new StateUsagesCollector({ objects, logger: silentLogger(), hostLogPrefix: 'host.test' });

        const answer = await runner.collect(job('crashes'));

        assert.deepEqual(answer.usages, []);
        assert.equal(answer.error, 'collector ended without result (code 1): Error: boom in the collector');
    });

    it('stops a collector that takes too long', async () => {
        const runner = new StateUsagesCollector({
            objects,
            logger: silentLogger(),
            hostLogPrefix: 'host.test',
            timeoutMs: 1_000,
        });

        const answer = await runner.collect(job('hangs'));

        assert.deepEqual(answer, { version: 1, usages: [], error: 'no result within 1 s' });
    });

    it('refuses a result without a list of usages', async () => {
        const runner = new StateUsagesCollector({ objects, logger: silentLogger(), hostLogPrefix: 'host.test' });

        const answer = await runner.collect(job('invalid'));

        assert.match(answer.error!, /invalid result/);
    });

    it('runs at most maxRunning collectors at the same time', async () => {
        const runner = new StateUsagesCollector({
            objects,
            logger: silentLogger(),
            hostLogPrefix: 'host.test',
            maxRunning: 1,
        });

        const answers = await Promise.all([
            runner.collect(job('slow', ['a.0.x'])),
            runner.collect(job('slow', ['a.0.y'])),
            runner.collect(job('slow', ['a.0.z'])),
        ]);

        assert.deepEqual(
            answers.map(answer => answer.usages[0].id),
            ['a.0.x', 'a.0.y', 'a.0.z'],
        );
        assert.equal(objects.maxInside, 1);
    });

    it('gives equal requests that come while one runs the same result, from one process', async () => {
        const runner = new StateUsagesCollector({ objects, logger: silentLogger(), hostLogPrefix: 'host.test' });
        let enters = 0;
        const getObject = objects.getObject;
        objects.getObject = (id: string) => {
            if (id === 'enter') {
                enters++;
            }
            return getObject(id);
        };

        const [first, second] = await Promise.all([
            runner.collect(job('slow', ['a.0.x'])),
            runner.collect(job('slow', ['a.0.x'])),
        ]);

        assert.equal(first, second);
        assert.equal(enters, 1);
    });

    it('stops the running collectors and starts no new ones on stopAll', async () => {
        const runner = new StateUsagesCollector({
            objects,
            logger: silentLogger(),
            hostLogPrefix: 'host.test',
            maxRunning: 1,
        });

        const running = runner.collect(job('hangs'));
        const waiting = runner.collect(job('slow', ['a.0.x']));
        // let the first process start
        await new Promise(resolve => setTimeout(resolve, 300));
        runner.stopAll();

        const [first, second] = await Promise.all([running, waiting]);
        assert.match(first.error!, /ended without result/);
        assert.deepEqual(second, { version: 1, usages: [], error: 'the js-controller is stopping' });
        assert.deepEqual(await runner.collect(job('reader')), {
            version: 1,
            usages: [],
            error: 'the js-controller is stopping',
        });
    });

    describe('explainOutput', () => {
        it('takes the last error line, not its stack or the version of Node.js', () => {
            const output = [
                '/opt/iobroker/node_modules/iobroker.vis/lib/stateUsages.js:3',
                "TypeError: Cannot read properties of undefined (reading 'views')",
                '    at Object.<anonymous> (/opt/iobroker/node_modules/iobroker.vis/lib/stateUsages.js:3:1)',
                '',
                'Node.js v22.23.2',
            ].join('\n');
            assert.equal(explainOutput(output), "TypeError: Cannot read properties of undefined (reading 'views')");
        });

        it('takes the last line without an error line, nothing without output', () => {
            assert.equal(explainOutput('reading projects\nout of memory\n'), 'out of memory');
            assert.equal(explainOutput(''), '');
        });
    });

    describe('checkCollectorResult', () => {
        it('keeps the usages and a text error', () => {
            const usages = [{ id: 'a.0.b', where: ['x'] }];
            assert.deepEqual(checkCollectorResult({ version: 1, usages, error: 'partly' }), {
                version: 1,
                usages,
                error: 'partly',
            });
            assert.deepEqual(checkCollectorResult({ usages: [], error: { code: 1 } }), {
                version: 1,
                usages: [],
                error: '{"code":1}',
            });
        });

        it('refuses everything without a list of usages', () => {
            for (const result of [null, 'x', {}, { usages: {} }]) {
                assert.match(checkCollectorResult(result).error!, /invalid result/, JSON.stringify(result));
            }
        });
    });
});
