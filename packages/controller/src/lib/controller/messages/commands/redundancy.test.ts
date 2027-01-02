import assert from 'node:assert/strict';
import { createRedundancyCommands, type RedundancyCommandsDeps } from './redundancy.js';

describe('host commands redundancyRestart and redundancyUpgrade', () => {
    /**
     * Send the command
     *
     * @param message its content
     * @param pairStatus the pair
     * @param command name of the command
     */
    async function send(message: unknown, pairStatus?: unknown, command = 'redundancyRestart'): Promise<unknown> {
        let answer: unknown;
        const commands = createRedundancyCommands({
            pairStatus,
            messages: { sendTo: (_from: string, _command: string, content: unknown) => void (answer = content) },
        } as unknown as RedundancyCommandsDeps);
        await commands[command]({
            command,
            from: 'system.adapter.admin.0',
            message,
            callback: { id: 1 },
        } as any);
        return answer;
    }

    it('restarts both hosts or only one, and answers why it is not possible', async () => {
        const restarted: unknown[] = [];
        const pair = { restart: (...args: unknown[]) => Promise.resolve(void restarted.push(args)) };
        assert.deepEqual(await send(null, pair), { result: 'ok' });
        assert.deepEqual(await send({ hosts: 'slave' }, pair), { result: 'ok' });
        const message = { version: '8.2.0', adminInstance: 0 };
        assert.deepEqual(await send(message, pair, 'redundancyUpgrade'), { result: 'ok' });
        assert.deepEqual(restarted, [
            [{ type: 'system' }, 'both'],
            [{ type: 'system' }, 'slave'],
            [{ type: 'controller', ...message }],
        ]);
        assert.match(((await send({ hosts: 'x' }, pair)) as { error: string }).error, /Unknown hosts "x"/);
        const broken = { restart: () => Promise.reject(new Error('not ready')) };
        assert.deepEqual(await send(null, broken), { error: 'not ready' });
        assert.match(((await send(null)) as { error: string }).error, /does not belong to a redundant pair/);
    });
});
