import { ArchiveReaderService } from './archive-reader.service';
import { readAll } from '../../common/archive/byte-reader';
import { ByteSpan } from '../../service/dto/byte-span';
import { bytesOf, decodedBytesOf, gzip, gzipNamed, makeTar, makeZip, zstdStored } from '../../common/archive/testing/archive-fixtures';

const decoder = new TextDecoder();

async function text(stream: ReadableStream<Uint8Array>): Promise<string> {
    return decoder.decode(await readAll(stream));
}

describe('ArchiveReaderService', () => {
    let reader: ArchiveReaderService;

    beforeEach(() => { reader = new ArchiveReaderService(); });

    describe('zip', () => {
        const big = 'deflated '.repeat(20000);

        async function archive() {
            return makeZip([
                { name: 'docs/' },
                { name: 'docs/readme.txt', content: 'stored text' },
                { name: 'docs/big.txt', content: big, deflate: true },
                { name: 'nested/deeper/x.bin', content: new Uint8Array([1, 2, 3]) },
                { name: 'empty.txt', content: '' },
            ]);
        }

        it('lists the archive from its tail without reading the entries', async () => {
            const reads: (ByteSpan | 'whole')[] = [];
            const index = await reader.index('k', 'zip', bytesOf(await archive(), reads));
            expect(reads).toEqual([{ suffix: expect.any(Number) as unknown as number }]);
            expect([...index.folders.get('')!.folders.keys()]).toEqual(['docs', 'nested']);
            expect(index.folders.get('docs/')!.files.map(f => f.path)).toEqual(['docs/readme.txt', 'docs/big.txt']);
            expect(index.folders.get('nested/deeper/')!.files[0].size).toBe(3);
        });

        it('reads the central directory separately when the tail does not hold it', async () => {
            const zip = await makeZip(Array.from({ length: 2000 }, (_, i) => ({ name: `f${i}`.padEnd(40, 'x') })));
            const reads: (ByteSpan | 'whole')[] = [];
            const index = await reader.index('k', 'zip', bytesOf(zip, reads));
            expect(reads.length).toBe(2);
            expect(index.files.size).toBe(2000);
        });

        it('extracts stored, deflated and empty entries', async () => {
            const bytes = bytesOf(await archive());
            const index = await reader.index('k', 'zip', bytes);
            expect(await text(await reader.open(index, index.files.get('docs/readme.txt')!, bytes))).toBe('stored text');
            expect(await text(await reader.open(index, index.files.get('docs/big.txt')!, bytes))).toBe(big);
            expect(await text(await reader.open(index, index.files.get('empty.txt')!, bytes))).toBe('');
        });

        it('fails a damaged entry instead of handing back short bytes', async () => {
            const zip = await archive();
            const index = await reader.index('k', 'zip', bytesOf(zip));
            const entry = { ...index.files.get('docs/readme.txt')!, size: 999 };
            await expect(text(await reader.open(index, entry, bytesOf(zip)))).rejects.toThrowError(/damaged/);
        });

        it('refuses an encrypted entry before reading it', async () => {
            const zip = await makeZip([{ name: 'secret.txt', content: 'x', flags: 1 }]);
            const reads: (ByteSpan | 'whole')[] = [];
            const index = await reader.index('k', 'zip', bytesOf(zip, reads));
            await expect(reader.open(index, index.files.get('secret.txt')!, bytesOf(zip, reads))).rejects.toThrowError(/password-protected/);
            expect(reads.length).toBe(1);
        });

        it('reuses an index, and forgets one whose read failed', async () => {
            const zip = await archive();
            const reads: (ByteSpan | 'whole')[] = [];
            await reader.index('k', 'zip', bytesOf(zip, reads));
            await reader.index('k', 'zip', bytesOf(zip, reads));
            expect(reads.length).toBe(1);

            const failing = vi.fn().mockReturnValue(Promise.reject(new Error('offline')));
            await expect(reader.index('f', 'zip', failing)).rejects.toThrowError('offline');
            await expect(reader.index('f', 'zip', bytesOf(zip))).resolves.not.toThrow();
        });
    });

    describe('tar', () => {
        const tar = makeTar([
            { name: 'a/', folder: true },
            { name: 'a/one.txt', content: 'one' },
            { name: 'two.txt', content: 'two'.repeat(300) },
            { name: 'zero.txt', content: '' },
        ]);

        it('extracts a plain tar entry with one ranged read', async () => {
            const bytes = bytesOf(tar);
            const index = await reader.index('t', 'tar', bytes);
            const reads: (ByteSpan | 'whole')[] = [];
            const stream = await reader.open(index, index.files.get('two.txt')!, bytesOf(tar, reads));
            expect(await text(stream)).toBe('two'.repeat(300));
            expect(reads).toEqual([{ start: 2048, end: 2048 + 900 }]);
            expect(await text(await reader.open(index, index.files.get('zero.txt')!, bytes))).toBe('');
        });

        it('fails a tar entry the server cut short instead of handing back a short file', async () => {
            const index = await reader.index('t2', 'tar', bytesOf(tar));
            const short = (span: ByteSpan | 'whole') => bytesOf(tar)(span === 'whole' ? span
                : 'suffix' in span ? span : { start: span.start, end: span.end - 10 });
            await expect(text(await reader.open(index, index.files.get('two.txt')!, short))).rejects.toThrowError(/damaged/);
        });

        it('lists and extracts a gzipped tar', async () => {
            const bytes = bytesOf(await gzip(tar));
            const index = await reader.index('g', 'tgz', bytes);
            expect([...index.folders.get('')!.folders.keys()]).toEqual(['a']);
            expect(await text(await reader.open(index, index.files.get('a/one.txt')!, bytes))).toBe('one');
            expect(await text(await reader.open(index, index.files.get('two.txt')!, bytes))).toBe('two'.repeat(300));
        });

        it('lists and extracts a zstd tar', async () => {
            const bytes = bytesOf(zstdStored(tar));
            const index = await reader.index('zt', 'tzst', bytes);
            expect([...index.folders.get('')!.folders.keys()]).toEqual(['a']);
            expect(await text(await reader.open(index, index.files.get('a/one.txt')!, bytes))).toBe('one');
            expect(await text(await reader.open(index, index.files.get('two.txt')!, bytes))).toBe('two'.repeat(300));
        });

        // Stored with `Content-Encoding: zstd`, the browser hands back the tar itself.
        it('reads a .tar.zst the browser already decompressed', async () => {
            const bytes = decodedBytesOf(tar);
            const index = await reader.index('dz', 'tzst', bytes);
            expect(await text(await reader.open(index, index.files.get('two.txt')!, bytes))).toBe('two'.repeat(300));
        });

        it('reads a .tar.gz the browser already decompressed, listing and opening alike', async () => {
            const bytes = decodedBytesOf(tar);
            const index = await reader.index('d', 'tgz', bytes);
            expect([...index.files.keys()]).toEqual(['a/one.txt', 'two.txt', 'zero.txt']);
            expect(await text(await reader.open(index, index.files.get('two.txt')!, bytes))).toBe('two'.repeat(300));
        });
    });

    describe('gz', () => {
        const body = 'line of a log\n'.repeat(5000);

        it('lists one file from the head and the trailer, without reading the data', async () => {
            const gz = await gzipNamed(new TextEncoder().encode(body), 'app.log');
            const reads: (ByteSpan | 'whole')[] = [];
            const index = await reader.index('z', 'gz', bytesOf(gz, reads), 'app.log.1.gz');
            expect(reads).toEqual(['whole', { suffix: 4 }]);
            const [entry] = index.folders.get('')!.files;
            // Named after the archive, as gunzip names what it writes, not after the header.
            expect(entry.path).toBe('app.log.1');
            expect(entry.size).toBe(body.length);
            expect(await text(await reader.open(index, entry, bytesOf(gz)))).toBe(body);
        });


        it('lists and opens a .gz the browser already decoded, without one ranged read', async () => {
            const reads: (ByteSpan | 'whole')[] = [];
            const bytes = decodedBytesOf(new TextEncoder().encode(body), reads);
            const index = await reader.index('e', 'gz', bytes, 'app.log.gz');
            const [entry] = index.folders.get('')!.files;
            expect(entry.path).toBe('app.log');
            expect(entry.size).toBeUndefined();
            expect(await text(await reader.open(index, entry, bytes))).toBe(body);
            expect(reads).toEqual(['whole', 'whole']);
        });
    });

    describe('zst', () => {
        const body = 'line of a log\n'.repeat(5000);

        // zstd keeps no time, and a frame's size is optional: listing reads nothing.
        it('lists one file named after the archive without a read, and opens it decoded', async () => {
            const reads: (ByteSpan | 'whole')[] = [];
            const bytes = bytesOf(zstdStored(new TextEncoder().encode(body)), reads);
            const index = await reader.index('s', 'zst', bytes, 'events.json.zst');
            const [entry] = index.folders.get('')!.files;
            expect(entry.path).toBe('events.json');
            expect(entry.size).toBeUndefined();
            expect(reads).toEqual([]);

            expect(await text(await reader.open(index, entry, bytes))).toBe(body);
            expect(await text(await reader.openLoneFile(bytes))).toBe(body);
            expect(reads).toEqual(['whole', 'whole']);
        });

        it('opens a .zst the browser already decoded as it is', async () => {
            const bytes = decodedBytesOf(new TextEncoder().encode(body));
            expect(await text(await reader.openLoneFile(bytes))).toBe(body);
        });
    });
});
