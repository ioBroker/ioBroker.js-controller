import assert from 'node:assert/strict';
import { createRedundancyCommands, type RedundancyCommandsDeps } from './redundancy.js';

describe('host command redundancyRestart', () => {
    /**
     * Send the command
     *
     * @param message its content
     * @param pairStatus the pair
     */
    async function send(message: unknown, pairStatus?: unknown): Promise<unknown> {
        let answer: unknown;
        const commands = createRedundancyCommands({
            pairStatus,
            messages: { sendTo: (_from: string, _command: string, content: unknown) => void (answer = content) },
        } as unknown as RedundancyCommandsDeps);
        await commands.redundancyRestart({
            command: 'redundancyRestart',
            from: 'system.adapter.admin.0',
            message,
            callback: { id: 1 },
        } as any);
        return answer;
    }

    it('restarts both hosts or only one, and answers why it is not possible', async () => {
        const restarted: string[] = [];
        const pair = { restart: (hosts: string) => Promise.resolve(void restarted.push(hosts)) };
        assert.deepEqual(await send(null, pair), { result: 'ok' });
        assert.deepEqual(await send({ hosts: 'slave' }, pair), { result: 'ok' });
        assert.deepEqual(restarted, ['both', 'slave']);
        assert.match(((await send({ hosts: 'x' }, pair)) as { error: string }).error, /Unknown hosts "x"/);
        const broken = { restart: () => Promise.reject(new Error('not ready')) };
        assert.deepEqual(await send(null, broken), { error: 'not ready' });
        assert.match(((await send(null)) as { error: string }).error, /does not belong to a redundant pair/);
    });
});
