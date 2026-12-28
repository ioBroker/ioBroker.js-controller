import assert from 'node:assert/strict';
import sinon from 'sinon';
import { ProcessCpuMeter } from '@/lib/common/processCpu.js';

describe('ProcessCpuMeter', () => {
    let cpuUsage: sinon.SinonStub;
    let uptime: sinon.SinonStub;

    /**
     * Let the process have the given values at the next measurement
     *
     * @param user user CPU time in seconds
     * @param system system CPU time in seconds
     * @param up uptime in seconds
     */
    function processHas(user: number, system: number, up: number): void {
        cpuUsage.returns({ user: user * 1_000_000, system: system * 1_000_000 });
        uptime.returns(up);
    }

    beforeEach(() => {
        cpuUsage = sinon.stub(process, 'cpuUsage');
        uptime = sinon.stub(process, 'uptime');
    });

    afterEach(() => sinon.restore());

    it('returns the average since the start of the process first', () => {
        processHas(1.5, 0.5, 10);

        assert.deepEqual(new ProcessCpuMeter().measure(), { cpu: 20, cpuTime: 2 });
    });

    it('returns the load since the previous measurement', () => {
        const meter = new ProcessCpuMeter();
        processHas(1.5, 0.5, 10);
        meter.measure();
        processHas(2.5, 1, 25);

        assert.deepEqual(meter.measure(), { cpu: 10, cpuTime: 3.5 });
    });

    it('returns more than 100 % if more than one core is used', () => {
        const meter = new ProcessCpuMeter();
        processHas(0, 0, 10);
        meter.measure();
        processHas(20, 0, 20);

        assert.equal(meter.measure().cpu, 200);
    });

    it('returns 0 % if no time has passed', () => {
        const meter = new ProcessCpuMeter();
        processHas(1, 1, 10);
        meter.measure();

        assert.deepEqual(meter.measure(), { cpu: 0, cpuTime: 2 });
    });

    it('measures the real process', () => {
        sinon.restore();
        const meter = new ProcessCpuMeter();
        const first = meter.measure();
        const end = Date.now() + 100;
        while (Date.now() < end) {
            // keep the CPU busy
        }
        const second = meter.measure();

        assert.ok(first.cpuTime > 0);
        assert.ok(second.cpuTime > first.cpuTime);
        assert.ok(second.cpu > 0);
    });
});
