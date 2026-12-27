import assert from 'node:assert/strict';
import { EXIT_CODES } from '@iobroker/js-controller-common';
import { CLIObjects } from './cliObjects.js';

describe('iobroker object set / extend: JSON values with an equals sign (#3315)', () => {
    const ID = 'script.js.test';
    const SOURCE = 'const x = 1; if (x == 1) { log("a=b"); }';

    let store: Record<string, any>;

    beforeEach(() => {
        store = { [ID]: { _id: ID, type: 'script', common: { name: 'old', enabled: true }, native: {} } };
    });

    /**
     * Run `iobroker object ...` against the fake DB and return the exit code
     *
     * @param args the arguments after `iobroker object`
     */
    function run(...args: string[]): Promise<number | undefined> {
        const objects = {
            getObject: (id: string, cb: (err: Error | null, obj: any) => void): void =>
                cb(null, structuredClone(store[id])),
            setObject: (id: string, obj: any, cb: (err: Error | null) => void): void => {
                store[id] = obj;
                cb(null);
            },
            extendObject: (id: string, obj: any): Promise<void> => {
                store[id] = { ...store[id], ...obj, common: { ...store[id].common, ...obj.common } };
                return Promise.resolve();
            },
        };

        return new Promise(resolve => {
            new CLIObjects({
                callback: resolve,
                dbConnect: cb => cb({ objects } as any),
                showHelp: () => {},
            }).execute(args);
        });
    }

    it('extends an object', async () => {
        const code = await run('extend', ID, JSON.stringify({ common: { source: SOURCE } }));

        assert.equal(code, EXIT_CODES.NO_ERROR);
        assert.deepEqual(store[ID].common, { name: 'old', enabled: true, source: SOURCE });
    });

    it('sets a whole object', async () => {
        const obj = { type: 'script', common: { name: 'new', source: SOURCE }, native: {} };

        assert.equal(await run('set', ID, JSON.stringify(obj)), EXIT_CODES.NO_ERROR);
        assert.deepEqual(store[ID], obj);

        assert.equal(await run('set', ID, `\n${JSON.stringify(obj, null, 2)}`), EXIT_CODES.NO_ERROR);
        assert.deepEqual(store[ID], obj);
    });

    it('rejects broken JSON and arrays without a change of the object', async () => {
        const before = structuredClone(store[ID]);

        for (const value of ['{"native":"a=b"', '["a=b"]']) {
            assert.equal(await run('set', ID, value), 3, value);
            assert.equal(await run('extend', ID, value), 3, value);
            assert.deepEqual(store[ID], before);
        }
    });

    it('still splits a property path from its value at the first equals sign', async () => {
        assert.equal(await run('set', ID, `common.source=${SOURCE}`), EXIT_CODES.NO_ERROR);
        assert.equal(store[ID].common.source, SOURCE);

        assert.equal(await run('set', ID, 'native={"query":"a=b"}'), EXIT_CODES.NO_ERROR);
        assert.deepEqual(store[ID].native, { query: 'a=b' });

        assert.equal(await run('extend', ID, 'common.name=x'), 3);
        assert.equal(store[ID].common.name, 'old');
    });
});
