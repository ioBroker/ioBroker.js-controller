import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { setTimeout as wait } from 'node:timers/promises';
import { tools } from '@iobroker/js-controller-common';
import { createPage, describeState, type PageState } from './pageHtml.js';
import { PAGE_TEXTS } from './pageTexts.js';
import { SlavePage, findCertificate, getPageAddresses } from './slavePage.js';

const [own, shared, partner] = ['127.0.0.11', '127.0.0.10', '127.0.0.12'];
const slave: PageState = { type: 'slave', partner, isRunningThere: true, isSynchronized: true, details: null };

describe('Page of the slave', () => {
    const create = (native: object, common: object = {}): any => ({
        _id: 'system.adapter.admin.0',
        common: { name: 'admin', enabled: true, host: 'pair', ...common },
        native,
    });

    describe('Addresses', () => {
        const get = (native: object, common?: object): unknown =>
            getPageAddresses([create(native, common)], { own, shared }, ['127.0.0.1', own]);
        const plain = { secure: false, certificates: {} };

        it('are the ones of admin', () => {
            assert.deepEqual(get({ port: 8081, bind: '0.0.0.0' }), [{ port: 8081, ...plain }]);
            assert.deepEqual(get({ port: '8081', bind: '' }), [{ port: 8081, ...plain }]);
            assert.deepEqual(get({ port: 8081, bind: own }), [{ port: 8081, host: own, ...plain }]);
            assert.deepEqual(get({ port: 443, bind: '::', secure: true, certPublic: 'a', certPrivate: 'b' }), [
                { port: 443, secure: true, certificates: { cert: 'a', key: 'b' } },
            ]);
        });

        it('can be different on this host', () => {
            const hosts = { [own]: { port: 8088 }, [partner]: { port: 8089 } };
            assert.deepEqual(get({ port: 8081 }, { redundancy: { hosts } }), [{ port: 8088, ...plain }]);
            // the slave does not have the shared address
            assert.deepEqual(get({ port: 8081, bind: shared }), [{ port: 8081, host: own, ...plain }]);
        });

        it('are missing if admin would not answer either', () => {
            assert.deepEqual(get({ port: 8081 }, { enabled: false }), []);
            assert.deepEqual(get({ port: 8081 }, { name: 'web' }), []);
            assert.deepEqual(get({ port: 8081, bind: partner }), []);
            assert.deepEqual(get({}), []);
        });
    });

    describe('HTML', () => {
        const options = { host: own, adminUrl: `http://${shared}:8081/`, nonce: 'abc' };

        it('says where admin is in the language of the user', () => {
            const html = createPage({ ...options, state: slave, language: 'de' });
            assert.match(html, /<html lang="de">/);
            assert.match(html, /ioBroker läuft auf dem anderen Host 127\.0\.0\.12\./);
            assert.match(html, /<a href="http:\/\/127\.0\.0\.10:8081\/">Admin öffnen<\/a>/);
        });

        it('has all texts in all languages', () => {
            const types = ['slave', 'waiting', 'ended', 'noService'] as const;
            for (const [language, texts] of Object.entries(PAGE_TEXTS)) {
                assert.deepEqual(Object.keys(texts), Object.keys(PAGE_TEXTS.en), language);
                for (const type of types) {
                    const { title, texts: lines } = describeState({ ...slave, type }, language as ioBroker.Languages);
                    assert.doesNotMatch([title, ...lines].join(' '), /%s/, language);
                    const needsAddress = type !== 'noService';
                    assert.equal(lines.join(' ').includes(partner), needsAddress, `${language} ${type}`);
                }
            }
            assert.equal(describeState(slave, 'xx' as ioBroker.Languages).title, PAGE_TEXTS.en.isSlave);
        });

        it('cannot be changed by what the agent says', () => {
            const details = 'Use `iobroker <b>` & "wait"';
            const state: PageState = { ...slave, type: 'waiting', isRunningThere: false, details };
            const html = createPage({ ...options, adminUrl: null, state, language: 'en' });
            assert.match(html, /Use <code>iobroker &#60;b&#62;<\/code> &#38; &#34;wait&#34;/);
            assert.doesNotMatch(html, /<a /);
        });
    });

    it('finds the certificates', () => {
        const [cert, key] = ['-----BEGIN CERTIFICATE-----', '-----BEGIN PRIVATE KEY-----'];
        const find = (native: object, names = {}): unknown => findCertificate({ native } as any, names);
        const certificates = { a: cert, b: key, defaultPublic: `${cert}d`, defaultPrivate: `${key}d` };
        assert.deepEqual(find({ certificates }, { cert: 'a', key: 'b' }), { cert, key });
        assert.deepEqual(find({ certificates }, { cert: 'x', key: 'b' }), { cert: `${cert}d`, key: `${key}d` });
        assert.deepEqual(find({ collections: { le: { cert, key } } }), { cert, key });
        assert.equal(find({ certificates: { a: '/not/there', b: key } }, { cert: 'a', key: 'b' }), null);
        assert.equal(findCertificate(null, {}), null);
    });

    describe('Server', () => {
        let port: number;
        let instances: ioBroker.InstanceObject[];
        let state: PageState;
        let page: SlavePage;
        const objects: Record<string, object> = {};

        const getPort = async (): Promise<number> => {
            const server = net.createServer().listen(0);
            await once(server, 'listening');
            const result = (server.address() as net.AddressInfo).port;
            server.close();
            return result;
        };
        /** The certificate of the page, which nobody has signed */
        let ca: string | undefined;
        const request = async (url: string, headers = {}): Promise<{ status?: number; headers: any; body: string }> => {
            // it is made for the name of a host, and not for this address
            const options: https.RequestOptions = { headers, ca, checkServerIdentity: () => undefined, agent: false };
            const client = url.startsWith('https') ? https : http;
            const [response] = (await once(client.get(url, options), 'response')) as [http.IncomingMessage];
            let body = '';
            for await (const data of response) {
                body += data;
            }
            return { status: response.statusCode, headers: response.headers, body };
        };
        const until = async (condition: () => Promise<unknown>): Promise<void> => {
            for (const end = Date.now() + 5_000; ; await wait(20)) {
                try {
                    await condition();
                    return;
                } catch (e) {
                    if (Date.now() > end) {
                        throw e;
                    }
                }
            }
        };

        beforeEach(async () => {
            port = await getPort();
            state = slave;
            instances = [create({ port })];
            let revision = 0;
            page = new SlavePage({
                addresses: { own, shared },
                source: {
                    getInstances: () => instances,
                    getRevision: () => ++revision,
                    getObject: id => Promise.resolve((objects[id] as ioBroker.AnyObject) ?? null),
                },
                hostname: 'pair',
                getState: () => Promise.resolve(state),
                logger: { silly: () => {}, debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
                logPrefix: '',
            });
        });
        afterEach(() => page.stop());

        it('says to browsers and programs that admin is on the other host', async () => {
            objects['system.config'] = { common: { language: 'de' } };
            page.start();
            const url = `http://127.0.0.1:${port}/`;
            await until(() => request(url));
            const html = await request(`${url}?a=<script>`, { accept: 'text/html,*/*' });
            assert.equal(html.status, 503);
            assert.equal(html.headers['x-iobroker-redundancy'], 'slave');
            assert.equal(html.headers['x-iobroker-redundancy-url'], `http://${shared}:${port}/`);
            assert.match(html.body, /Admin öffnen/);
            assert.doesNotMatch(html.body, /a=</);
            const nonce = /script-src 'nonce-([^']+)'/.exec(html.headers['content-security-policy'])![1];
            assert.ok(html.body.includes(`<script nonce="${nonce}">`));
            const text = await request(`${url}socket.io/?EIO=3`);
            assert.match(text.body, /^This is the slave of a redundant pair\nioBroker runs on the other host 127/);
            assert.ok(text.body.endsWith(`\nhttp://${shared}:${port}/\n`));

            state = { ...slave, type: 'waiting', isRunningThere: false, details: 'Waiting for the router' };
            const waiting = await request(url);
            assert.equal(waiting.body, 'ioBroker does not run here yet\nWaiting for the router\n');
            assert.equal(waiting.headers['x-iobroker-redundancy-url'], undefined);
        });

        it('frees the port at once, whatever is connected', async () => {
            page.start();
            await until(() => request(`http://127.0.0.1:${port}/`));
            const idle = net.connect(port, '127.0.0.1').resume();
            await once(idle, 'connect');
            await wait(50);
            const start = performance.now();
            await page.stop();
            const admin = net.createServer().listen(port);
            await once(admin, 'listening');
            assert.ok(performance.now() - start < 100);
            if (!idle.destroyed) {
                await once(idle, 'close');
            }
            admin.close();
            await wait(2_500);
            await assert.rejects(request(`http://127.0.0.1:${port}/`), /ECONNREFUSED/);
        }).timeout(10_000);

        it('does not open a port anymore if it is stopped at the start', async () => {
            page.start();
            await page.stop();
            await wait(100);
            await assert.rejects(request(`http://127.0.0.1:${port}/`), /ECONNREFUSED/);
        });

        it('waits until the port is free, and follows the settings of admin', async () => {
            const former = net.createServer(socket => socket.destroy()).listen(port);
            await once(former, 'listening');
            page.start();
            await wait(100);
            former.close();
            await until(() => request(`http://127.0.0.1:${port}/`));

            const next = await getPort();
            instances = [create({ port: next })];
            await until(() => request(`http://127.0.0.1:${next}/`));
            await assert.rejects(request(`http://127.0.0.1:${port}/`), /ECONNREFUSED/);
        }).timeout(10_000);

        it('can use HTTPS, and does not wait for a handshake at the end', async () => {
            const { defaultPrivate, defaultPublic } = tools.generateDefaultCertificates();
            ca = defaultPublic;
            objects['system.certificates'] = { native: { certificates: { defaultPrivate, defaultPublic } } };
            instances = [create({ port, secure: true, certPublic: 'defaultPublic', certPrivate: 'defaultPrivate' })];
            page.start();
            await until(() => request(`https://127.0.0.1:${port}/`));
            const { body } = await request(`https://127.0.0.1:${port}/`);
            assert.ok(body.endsWith(`\nhttps://${shared}:${port}/\n`));
            const idle = net.connect(port, '127.0.0.1');
            await once(idle, 'connect');
            await wait(50);
            const start = performance.now();
            await page.stop();
            const admin = net.createServer().listen(port);
            await once(admin, 'listening');
            assert.ok(performance.now() - start < 100);
            admin.close();
            idle.destroy();
        }).timeout(10_000);
    });
});
