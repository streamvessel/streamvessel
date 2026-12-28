import { ArchiveError } from './archive-index';
import { concatBytes, readAll } from './byte-reader';
import { bytesOf, zstdStored } from './testing/archive-fixtures';
import { isZstd, unzstdStream } from './zstd-format';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Decodes `bytes` as they arrive over the network: `bytesOf` serves them seven at a time. */
async function decode(bytes: Uint8Array): Promise<Uint8Array> {
    return readAll((await bytesOf(bytes)('whole')).pipeThrough(unzstdStream()));
}

describe('zstd-format', () => {

    it('knows a zstd frame by its magic', () => {
        expect(isZstd(zstdStored(encoder.encode('x')))).toBe(true);
        expect(isZstd(new Uint8Array([0x1f, 0x8b, 0x08, 0x00]))).toBe(false);
        expect(isZstd(new Uint8Array([0x28, 0xb5, 0x2f]))).toBe(false);
    });

    // A block is at most 128 KiB, so 300 KiB spans three, read seven bytes at a time.
    it('decodes a stream read in small chunks, across blocks and frames', async () => {
        const big = encoder.encode('0123456789abcdef'.repeat(300 * 64));
        const bytes = concatBytes([zstdStored(big), zstdStored(encoder.encode('tail\n'))]);

        const decoded = await decode(bytes);

        expect(decoded.length).toBe(big.length + 5);
        expect(decoder.decode(decoded.subarray(big.length))).toBe('tail\n');
    });

    // A Blob's stream can hand over a whole file at once: decoded in one push, 64 MiB of log held the
    // page for 200 ms. Each push here takes a "second", so the page must get a turn between slices.
    it('gives the page turns while it decodes one large chunk', async () => {
        const big = encoder.encode('a line of a log\n'.repeat(40 * 1024));
        let clock = 0;
        vi.spyOn(performance, 'now').mockImplementation(() => clock += 1000);
        let turns = 0;
        const timer = () => { turns++; if (!done) { setTimeout(timer); } };
        let done = false;
        setTimeout(timer);

        const whole = zstdStored(big);
        const oneChunk = new ReadableStream<Uint8Array>({ start: c => { c.enqueue(whole); c.close(); } });
        const decoded = await readAll(oneChunk.pipeThrough(unzstdStream()));
        done = true;

        expect(decoded.length).toBe(big.length);
        // 640 KiB of input is ten slices; each push past the budget yields once.
        expect(turns).toBeGreaterThanOrEqual(5);
    });

    it('decodes an empty frame to nothing', async () => {
        expect((await decode(zstdStored(new Uint8Array(0)))).length).toBe(0);
    });

    it('refuses bytes that are not zstd, or end mid-frame, with a reason a person can read', async () => {
        const whole = zstdStored(encoder.encode('a line of a log\n'.repeat(100)));

        await expect(decode(encoder.encode('plain text, no frame here'))).rejects.toThrowError(ArchiveError);
        await expect(decode(whole.subarray(0, whole.length - 20))).rejects.toThrowError(/not zstd-compressed, or it is damaged/);
    });
});
