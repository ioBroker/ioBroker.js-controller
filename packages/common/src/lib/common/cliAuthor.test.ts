import assert from 'node:assert/strict';
import { tools } from '@iobroker/js-controller-common-db';

describe('tools: who the CLI writes as', () => {
    const saved: Record<string, string | undefined> = {};

    beforeEach(() => {
        for (const name of [tools.CLI_FROM_ENV, tools.CLI_USER_ENV, 'IOB_HOSTNAME']) {
            saved[name] = process.env[name];
            delete process.env[name];
        }
        process.env.IOB_HOSTNAME = 'testhost';
    });

    afterEach(() => {
        for (const [name, value] of Object.entries(saved)) {
            if (value === undefined) {
                delete process.env[name];
            } else {
                process.env[name] = value;
            }
        }
    });

    describe('getCliAuthorEnv', () => {
        it('passes the sending instance, or the part of it it names, and the user', () => {
            assert.deepEqual(tools.getCliAuthorEnv('system.adapter.admin.0', { data: 'add mqtt' } as any), {
                [tools.CLI_FROM_ENV]: 'system.adapter.admin.0',
            });
            assert.deepEqual(
                tools.getCliAuthorEnv('system.adapter.web.0', {
                    from: 'system.adapter.web.0.mcp',
                    user: 'system.user.claude',
                }),
                { [tools.CLI_FROM_ENV]: 'system.adapter.web.0.mcp', [tools.CLI_USER_ENV]: 'system.user.claude' },
            );
        });

        it('does not let an instance write as another one', () => {
            for (const from of ['system.adapter.admin.0', 'system.adapter.web.00', 'system.host.testhost', 42]) {
                assert.equal(
                    tools.getCliAuthorEnv('system.adapter.web.0', { from })[tools.CLI_FROM_ENV],
                    'system.adapter.web.0',
                    `took ${String(from)}`,
                );
            }
        });

        it('ignores a user that is none and a sender that is no instance', () => {
            assert.deepEqual(tools.getCliAuthorEnv('system.adapter.web.0', { user: 'admin' }), {
                [tools.CLI_FROM_ENV]: 'system.adapter.web.0',
            });
            // the host itself or an unknown sender: the CLI writes as itself
            assert.deepEqual(tools.getCliAuthorEnv('system.host.testhost', { from: 'system.host.testhost.x' }), {});
            assert.deepEqual(tools.getCliAuthorEnv(undefined, { user: 'system.user.admin' }), {});
        });
    });

    describe('getCliObjectFrom and getCliObjectAuthor', () => {
        it('write as the CLI of the host without the environment', () => {
            assert.equal(tools.getCliObjectFrom(), 'system.host.testhost.cli');
            assert.deepEqual(tools.getCliObjectAuthor(), { from: 'system.host.testhost.cli' });
        });

        it('write as the sender of cmdExec given in the environment', () => {
            Object.assign(
                process.env,
                tools.getCliAuthorEnv('system.adapter.web.0', {
                    from: 'system.adapter.web.0.mcp',
                    user: 'system.user.claude',
                }),
            );
            assert.deepEqual(tools.getCliObjectAuthor(), {
                from: 'system.adapter.web.0.mcp',
                user: 'system.user.claude',
            });

            const obj: { from?: string; user?: string } = { from: 'system.adapter.admin.0', user: 'system.user.admin' };
            assert.equal(tools.setCliObjectAuthor(obj), obj);
            assert.deepEqual(obj, { from: 'system.adapter.web.0.mcp', user: 'system.user.claude' });
        });

        it('ignore what is no instance or user in the environment', () => {
            process.env[tools.CLI_FROM_ENV] = 'anything';
            process.env[tools.CLI_USER_ENV] = 'root';
            assert.deepEqual(tools.getCliObjectAuthor(), { from: 'system.host.testhost.cli' });
        });
    });
});
