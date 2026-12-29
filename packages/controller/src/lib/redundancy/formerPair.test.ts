import assert from 'node:assert/strict';
import { cleanUpFormerPair, type FormerPairOptions } from './formerPair.js';

describe('A host after the end of its redundant pair', () => {
    it('keeps the settings its instances had there', async () => {
        const create = (name: string, host: string, redundancy?: object): any => ({
            _id: `system.adapter.${name}.0`,
            common: { host, redundancy },
            native: { port: '/dev/ttyUSB0', params: { comName: 'COM1', timeout: 5 } },
        });
        const [a, b] = ['192.168.1.11', '192.168.1.12'];
        const instances = [
            create('zigbee', 'pair', { mode: 'cold', hosts: { [a]: { port: '/dev/a' }, [b]: { port: '/dev/b' } } }),
            create('modbus', 'pair', { mode: 'warm', hosts: { [a]: { 'params.comName': 'COM3' } } }),
            create('mqtt', 'pair', { mode: 'warm', hosts: { [b]: { port: 1884 } } }),
            create('admin', 'pair'),
            create('shelly', 'other', { hosts: { [a]: { port: '/dev/a' } } }),
        ];
        const written: Record<string, any> = {};
        const cleared: unknown[] = [];
        const options = {
            settings: { main: { address: a, partner: b } },
            objects: {
                getObjectViewAsync: () => Promise.resolve({ rows: instances.map(value => ({ value })) }),
                setObject: (id: string, obj: any) => {
                    written[id] = obj;
                    instances[instances.findIndex(({ _id }) => _id === id)] = obj;
                },
            },
            notificationHandler: { clearNotifications: (...args: unknown[]) => void cleared.push(args) },
            hostname: 'pair',
            hostObjectPrefix: 'system.host.pair',
            logger: { info: () => {} },
            logPrefix: '',
        } as unknown as FormerPairOptions;

        await cleanUpFormerPair(options);
        assert.deepEqual(Object.keys(written), ['system.adapter.zigbee.0', 'system.adapter.modbus.0']);
        const { common, native } = written['system.adapter.zigbee.0'];
        assert.equal(native.port, '/dev/a');
        assert.deepEqual(common.redundancy, { mode: 'cold', hosts: { [b]: { port: '/dev/b' } } });
        const modbus = written['system.adapter.modbus.0'];
        assert.deepEqual(modbus.native.params, { comName: 'COM3', timeout: 5 });
        assert.deepEqual(modbus.common.redundancy, { mode: 'warm' });
        assert.deepEqual(cleared, [['system', 'redundancy', 'system.host.pair']]);

        delete written['system.adapter.zigbee.0'];
        delete written['system.adapter.modbus.0'];
        await cleanUpFormerPair(options);
        assert.deepEqual(written, {}, 'only once');
    });
});
