import { readAll } from './byte-reader';
import { decodeIfCompressed } from './compression';
import { bytesOf, gzip, zstdStored } from './testing/archive-fixtures';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

async function decoded(bytes: Uint8Array): Promise<string> {
    return decoder.decode(await readAll(await decodeIfCompressed(await bytesOf(bytes)('whole'))));
}

describe('decodeIfCompressed', () => {
    const body = '{"status":"info","message":"order placed"}\n'.repeat(40);

    it('decodes gzip and zstd by their magic, whatever the name said', async () => {
        expect(await decoded(await gzip(encoder.encode(body)))).toBe(body);
        expect(await decoded(zstdStored(encoder.encode(body)))).toBe(body);
    });

    // What the browser hands back for an object stored with Content-Encoding: gzip or zstd.
    it('passes bytes that are no longer compressed as they are, empty ones included', async () => {
        expect(await decoded(encoder.encode(body))).toBe(body);
        expect(await decoded(encoder.encode('{}'))).toBe('{}');
        expect(await decoded(new Uint8Array(0))).toBe('');
    });
});
