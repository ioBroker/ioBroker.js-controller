import assert from 'node:assert/strict';
import { Resp } from './resp.js';

const CRLF = '\r\n';

/**
 * The encoding of a bulk string as js-controller wrote it up to 8.0.0-beta.4
 *
 * @param value the value
 */
function encodeBulkAsBefore(value: unknown): Buffer {
    const str = String(value);
    return Buffer.from(`$${Buffer.byteLength(str, 'utf8')}${CRLF}${str}${CRLF}`);
}

describe('Resp.encodeBulk', () => {
    const values: [string, unknown][] = [
        ['an empty string', ''],
        ['ASCII', 'system.adapter.admin.0'],
        ['Latin-1', 'Grüße, Ærø'],
        ['Cyrillic and Chinese', 'Обновление 更新'],
        ['an emoji (surrogate pair)', '🏠 home'],
        ['a lone surrogate', 'a\ud800b'],
        ['CR and LF inside', 'line 1\r\nline 2\n'],
        ['a number', 42],
        ['null', null],
        ['undefined', undefined],
        ['an object', { toString: () => 'custom' }],
    ];

    for (const [name, value] of values) {
        it(`encodes ${name} byte for byte as before`, () => {
            assert.deepEqual(Resp.encodeBulk(value), encodeBulkAsBefore(value));
        });
    }

    it('encodes a large object with multi-byte characters as before, and decodes it again', () => {
        const obj = {
            _id: 'system.repositories',
            native: {
                repositories: Object.fromEntries(
                    Array.from({ length: 2_000 }, (_, i) => [
                        `adapter${i}`,
                        { version: `1.${i}.0`, news: { de: `Neu ${i}: Grüße`, ru: `Новое ${i}`, 'zh-cn': `新 ${i}` } },
                    ]),
                ),
            },
        };
        const json = JSON.stringify(obj);

        const encoded = Resp.encodeBulk(json);

        assert.deepEqual(encoded, encodeBulkAsBefore(json));
        assert.equal(Resp.decode(encoded), json);
    });

    it('throws without a value', () => {
        // @ts-expect-error the argument is missing on purpose
        assert.throws(() => Resp.encodeBulk(), /no value to encode/);
    });
});
