import assert from 'node:assert/strict';
import { ClockWatcher, getClockProblems } from './clockWatcher.js';

/** Milliseconds between two heartbeats */
const INTERVAL = 200;

describe('Clock watcher', () => {
    /** The real time */
    let time: number;
    /** The other clock of this host, it stands still while the host is paused */
    let elapsed: number;
    /** How much the clocks are ahead of the real time */
    let own: number;
    let other: number;
    let messages: string[];
    let watcher: ClockWatcher;

    beforeEach(() => {
        time = Date.UTC(2026, 11, 30, 13);
        elapsed = 1_000;
        own = other = 0;
        messages = [];
        const log = (message: string): void => void messages.push(message);
        watcher = new ClockWatcher(
            { info: log, warn: log, error: log },
            { getTime: () => time + own, getElapsed: () => elapsed },
        );
    });

    /**
     * The heartbeats arrive for some time
     *
     * @param duration how long
     * @param getDelay how long each of them needs
     */
    function hear(duration: number, getDelay: () => number = () => 1): void {
        for (const end = time + duration; time < end; time += INTERVAL, elapsed += INTERVAL) {
            watcher.receive(time - getDelay() + other);
        }
    }

    it('says nothing if the clocks are synchronized, even if both hosts are busy', () => {
        other = 40;
        let i = 0;
        hear(60_000, () => (i++ % 20 ? 4_000 : 3));
        assert.equal(watcher.difference, null);
        assert.deepEqual(messages, []);
    });

    it('finds a clock that is wrong, and says it once', () => {
        hear(20_000);
        other = -26_000;
        hear(4_000);
        assert.equal(watcher.difference, null, 'it can be corrected right now');
        hear(12_000);
        assert.equal(watcher.difference, -26_001);
        hear(60_000);
        assert.equal(messages.length, 1);
        assert.match(messages[0], /^The clock of the other host is 26 s behind the one of this host/);

        other = 0;
        hear(12_000);
        assert.equal(watcher.difference, null);
        assert.equal(messages.length, 2);
        assert.match(messages[1], /same time again/);
    });

    it('finds it on the other host too', () => {
        own = -130_000;
        hear(20_000);
        assert.equal(watcher.difference, 129_999);
        assert.match(messages[0], /^The clock of the other host is 2 min ahead of the one of this host/);
    });

    it('does not change the number all the time while a clock is corrected slowly', () => {
        other = 30_000;
        const numbers = new Set<number | null>();
        while (other > 0) {
            hear(1_000);
            other -= 50;
            numbers.add(watcher.difference);
        }
        hear(12_000);
        assert.equal(watcher.difference, null);
        assert(numbers.size > 5 && numbers.size < 25, `${numbers.size} numbers`);
        assert.equal(messages.length, 2);
    });

    it('forgets it if the other host is off', () => {
        other = 5_000;
        hear(20_000);
        assert.equal(watcher.difference, 4_999);
        time += 10_000;
        elapsed += 10_000;
        assert.equal(watcher.difference, null);
        other = 0;
        hear(20_000);
        assert.equal(watcher.difference, null);
        assert.equal(messages.length, 1);
    });

    it('finds it after this host was paused with its clock', () => {
        hear(20_000);
        time += 90_000;
        own = -90_000;
        // these were waiting in the buffer
        for (let i = 0; i < 100; i++) {
            watcher.receive(time - 90_000 + i * INTERVAL);
        }
        hear(12_000);
        assert.equal(watcher.difference, 89_999);
    });

    it('ignores a host that does not say its time', () => {
        for (let i = 0; i < 100; i++, elapsed += INTERVAL) {
            watcher.receive(undefined);
        }
        assert.equal(watcher.difference, null);
    });

    it('describes it as a problem', () => {
        assert.deepEqual(getClockProblems(null), {});
        assert.deepEqual(getClockProblems(undefined), {});
        const describe = (difference: number): string => getClockProblems(difference).clock;
        assert.equal(describe(-26_400), 'the clock of the slave is 26 s behind the one of the master');
        assert.equal(describe(2_100), 'the clock of the slave is 2 s ahead of the one of the master');
        assert.equal(describe(3_600_000), 'the clock of the slave is 60 min ahead of the one of the master');
        assert.equal(describe(-86_400_000 * 20), 'the clock of the slave is 20 d behind the one of the master');
    });
});
