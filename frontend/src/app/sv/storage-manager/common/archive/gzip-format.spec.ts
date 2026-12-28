import { gzipEntry, gzipModified, gzipSize, isGzip } from './gzip-format';
import { gzip, gzipNamed } from './testing/archive-fixtures';

const encoder = new TextEncoder();

describe('gzip-format', () => {

    // gunzip names what it writes after the archive, and so does the listing: one rule whether
    // the header stores a name or the browser already threw the header away.
    it('names the file after the archive, whatever name the header stores', async () => {
        const named = await gzipNamed(encoder.encode('hello'), 'batch-0001.log');
        const entry = gzipEntry(named, named.subarray(named.length - 4), 'dump.sql.gz');
        expect(entry).toEqual(expect.objectContaining({ path: 'dump.sql', isFolder: false, size: 5 }));
    });

    it('reads the size off the trailer', () => {
        expect(gzipSize(new Uint8Array([0x10, 0x27, 0, 0]))).toBe(10000);
        expect(gzipSize(new Uint8Array([0xff, 0xff, 0xff, 0xff]))).toBe(0xffffffff);
    });

    it('tells gzip from anything else by its magic', async () => {
        expect(isGzip(await gzip(encoder.encode('x')))).toBe(true);
        expect(isGzip(encoder.encode('{"ClientIP":'))).toBe(false);
        expect(() => gzipModified(encoder.encode('PK\x03\x04 not gzip'))).toThrowError(/not gzip/);
    });
});
