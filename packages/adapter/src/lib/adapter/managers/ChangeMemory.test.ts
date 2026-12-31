import assert from 'node:assert/strict';
import sinon from 'sinon';
import { ChangeMemory, MAX_AGE, MAX_COUNT } from './ChangeMemory.js';

const MINUTE = 60_000;

describe('ChangeMemory', () => {
    let clock: sinon.SinonFakeTimers;
    let memory: ChangeMemory;
    let start: number;

    beforeEach(() => {
        clock = sinon.useFakeTimers({ now: 1_800_000_000_000 });
        start = Date.now();
        memory = new ChangeMemory('history.0');
    });

    afterEach(() => clock.restore());

    const enable = (id: string): boolean => memory.update(id, { 'history.0': { enabled: true } });
    const add = (id: string, val: number): boolean =>
        memory.add(id, { val, ack: true, ts: Date.now(), lc: Date.now(), from: '' });
    const getValues = (changes: ReturnType<ChangeMemory['take']>): Record<string, unknown[]> =>
        Object.fromEntries(Object.entries(changes).map(([id, { states }]) => [id, states.map(({ val }) => val)]));

    it('only remembers the states of its instance', () => {
        assert.equal(enable('a'), true);
        assert.equal(enable('a'), false, 'it is not a new one');
        assert.equal(memory.update('b', { 'history.1': { enabled: true }, 'history.0': { enabled: false } }), false);
        assert.equal(memory.update('c', undefined), false);
        assert.deepEqual([add('a', 1), add('b', 1), add('c', 1)], [true, false, false]);
        assert.equal(memory.add('a', null), true, 'a deleted state has no value');
        clock.tick(MINUTE);
        enable('d');
        add('d', 2);
        add('a', 3);
        const changes = memory.take();
        assert.deepEqual(getValues(changes), { a: [1, 3], d: [2] });
        assert.deepEqual([changes.a.since, changes.d.since], [start, start + MINUTE]);
        assert.deepEqual(memory.take(), {});
        assert.equal(add('a', 4), false);
    });

    it('forgets a state that is not recorded anymore', () => {
        enable('a');
        add('a', 1);
        memory.update('a', { 'history.0': { enabled: false } });
        assert.equal(add('a', 2), false);
        clock.tick(MINUTE);
        enable('a');
        const { a } = memory.take();
        assert.deepEqual(a, { since: start + MINUTE, states: [] });
    });

    it('forgets what is too old', () => {
        enable('a');
        enable('b');
        add('b', 0);
        for (let i = 0; i < 30; i++) {
            add('a', i);
            clock.tick(MINUTE);
        }
        const { a, b } = memory.take();
        assert.deepEqual([a.states[0].val, a.states.at(-1)!.val], [10, 29]);
        assert.equal(a.since, Date.now() - MAX_AGE);
        assert.equal(a.before?.val, 9);
        assert.deepEqual([b.since, b.states, b.before?.val], [a.since, [], 0]);
    });

    it('does not need more and more memory if there are too many changes', () => {
        enable('a');
        enable('b');
        for (let i = 0; i <= MAX_COUNT; i++) {
            add(i % 10 ? 'a' : 'b', i);
            if (!(i % 1_000)) {
                clock.tick(1_000);
            }
        }
        const { a, b } = memory.take();
        assert.ok(a.states.length + b.states.length < MAX_COUNT * 0.6);
        assert.ok(a.states.length + b.states.length > MAX_COUNT * 0.4);
        assert.equal(a.states.at(-1)!.val, MAX_COUNT - 1);
        for (const { since, states, before } of [a, b]) {
            assert.ok(since > start && since <= states[0].ts);
            assert.ok(before!.ts < since);
        }

        memory = new ChangeMemory('history.0');
        enable('a');
        for (let i = 0; i <= MAX_COUNT; i++) {
            add('a', i);
        }
        const { since, states, before } = memory.take().a;
        assert.deepEqual([since, states, before?.val], [Date.now(), [], MAX_COUNT]);
    });
});
