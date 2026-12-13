import assert from 'node:assert/strict';
import sinon from 'sinon';
import {
    checkStateUsagesRequest,
    createStateUsagesCommands,
    type StateUsagesCommandsDeps,
} from '@/lib/controller/messages/commands/stateUsages.js';
import { silentLogger } from '@/lib/controller/testing.test-utils.js';

/**
 * A received host message
 *
 * @param message its payload
 */
function request(message: unknown): ioBroker.SendableMessage {
    return {
        command: 'getStateUsages',
        message,
        from: 'system.adapter.admin.0',
        callback: { id: 7 },
    } as ioBroker.SendableMessage;
}

/**
 * An instance object
 *
 * @param common the parts of `common` that matter here
 */
function instance(common: Record<string, unknown>): ioBroker.InstanceObject {
    return {
        _id: 'system.adapter.vis.0',
        type: 'instance',
        common: { name: 'vis', host: 'testhost', ...common },
        native: {},
    } as unknown as ioBroker.InstanceObject;
}

/**
 * The command on stand-ins
 *
 * @param obj the object of the instance
 */
function setup(obj: ioBroker.AnyObject | null): {
    getStateUsages: ReturnType<typeof createStateUsagesCommands>['getStateUsages'];
    sendTo: sinon.SinonStub;
    collect: sinon.SinonStub;
    resolveCollector: sinon.SinonStub;
} {
    const sendTo = sinon.stub().resolves();
    const collect = sinon.stub().resolves({ version: 1, usages: [{ id: 'a.0.b', where: ['View 1'] }] });
    const resolveCollector = sinon.stub().resolves({ file: '/opt/vis/lib/stateUsages.js', adapterDir: '/opt/vis' });
    const deps: StateUsagesCommandsDeps = {
        objects: { getObject: sinon.stub().resolves(obj) },
        messages: { sendTo },
        collector: { collect },
        resolveCollector,
        logger: silentLogger(),
        hostLogPrefix: 'host.testhost',
        hostname: 'testhost',
    };
    return { getStateUsages: createStateUsagesCommands(deps).getStateUsages, sendTo, collect, resolveCollector };
}

/**
 * What the command answered
 *
 * @param sendTo the stub the answer went to
 */
function answer(sendTo: sinon.SinonStub): unknown {
    assert.equal(sendTo.callCount, 1, 'exactly one answer');
    assert.equal(sendTo.firstCall.args[0], 'system.adapter.admin.0');
    assert.equal(sendTo.firstCall.args[1], 'getStateUsages');
    return sendTo.firstCall.args[2];
}

describe('host command getStateUsages', () => {
    it('runs the collector of the instance and answers with its result', async () => {
        const { getStateUsages, sendTo, collect, resolveCollector } = setup(
            instance({ stateUsagesCollector: 'lib/stateUsages.js' }),
        );

        await getStateUsages(request({ instance: 'vis.0', ids: ['a.0.b'], lang: 'de', other: 1 }));

        assert.deepEqual(resolveCollector.firstCall.args, ['vis', 'lib/stateUsages.js']);
        assert.deepEqual(collect.firstCall.args[0], {
            file: '/opt/vis/lib/stateUsages.js',
            adapterDir: '/opt/vis',
            request: { instance: 'vis.0', ids: ['a.0.b'], lang: 'de' },
        });
        assert.deepEqual(answer(sendTo), { version: 1, usages: [{ id: 'a.0.b', where: ['View 1'] }] });
    });

    it('answers with an error for an instance of another host', async () => {
        const { getStateUsages, sendTo, collect } = setup(
            instance({ stateUsagesCollector: 'lib/stateUsages.js', host: 'other' }),
        );

        await getStateUsages(request({ instance: 'vis.0' }));

        assert.equal(collect.callCount, 0);
        assert.deepEqual(answer(sendTo), {
            version: 1,
            usages: [],
            error: 'instance vis.0 is not on this host, but on "other"',
        });
    });

    it('answers with an error for an adapter without collector', async () => {
        const { getStateUsages, sendTo } = setup(instance({}));

        await getStateUsages(request({ instance: 'vis.0' }));

        assert.deepEqual(answer(sendTo), { version: 1, usages: [], error: 'adapter vis has no stateUsagesCollector' });
    });

    it('answers with an error for a missing instance', async () => {
        const { getStateUsages, sendTo } = setup(null);

        await getStateUsages(request({ instance: 'vis.0' }));

        assert.deepEqual(answer(sendTo), { version: 1, usages: [], error: 'instance vis.0 does not exist' });
    });

    it('answers with an error if the collector file is refused', async () => {
        const { getStateUsages, sendTo, resolveCollector } = setup(instance({ stateUsagesCollector: '../x.js' }));
        resolveCollector.rejects(new Error('invalid path "../x.js"'));

        await getStateUsages(request({ instance: 'vis.0' }));

        assert.deepEqual(answer(sendTo), { version: 1, usages: [], error: 'invalid path "../x.js"' });
    });

    it('does nothing without callback', async () => {
        const { getStateUsages, sendTo, collect } = setup(instance({ stateUsagesCollector: 'lib/stateUsages.js' }));

        await getStateUsages({ ...request({ instance: 'vis.0' }), callback: undefined });

        assert.equal(sendTo.callCount, 0);
        assert.equal(collect.callCount, 0);
    });

    describe('checkStateUsagesRequest', () => {
        it('keeps instance, ids and lang', () => {
            assert.deepEqual(checkStateUsagesRequest({ instance: 'vis-2.1', ids: ['a'], lang: 'en', x: 1 }), {
                instance: 'vis-2.1',
                ids: ['a'],
                lang: 'en',
            });
            assert.deepEqual(checkStateUsagesRequest({ instance: 'vis.0', ids: null }), { instance: 'vis.0' });
        });

        it('refuses invalid requests', () => {
            for (const message of [
                null,
                'vis.0',
                [],
                {},
                { instance: 'vis' },
                { instance: 'system.adapter.vis.0' },
                { instance: '../vis.0' },
                { instance: 'vis.0', ids: 'a' },
                { instance: 'vis.0', ids: [1] },
                { instance: 'vis.0', lang: 1 },
            ]) {
                assert.throws(() => checkStateUsagesRequest(message), Error, JSON.stringify(message));
            }
        });
    });
});
