import { locateCentralDirectory, parseCentralDirectory, unreadableReason } from './zip-format';
import { makeZip } from './testing/archive-fixtures';
import { concatBytes } from './byte-reader';

describe('zip-format', () => {

    it('finds the central directory in a tail that is the whole archive', async () => {
        const zip = await makeZip([{ name: 'a.txt', content: 'abc' }]);
        const location = locateCentralDirectory(zip);
        expect(location.tailStart).toBe(0);
        expect(location.entries).toBe(1);
        const [entry] = parseCentralDirectory(zip.subarray(location.offset, location.offset + location.size));
        expect(entry.path).toBe('a.txt');
        expect(entry.size).toBe(3);
        expect(entry.zip!.localHeaderOffset).toBe(0);
    });

    it('recovers where a partial tail sits in the archive', async () => {
        const zip = await makeZip([{ name: 'a.txt', content: 'x'.repeat(1000) }]);
        const tail = zip.subarray(500);
        expect(locateCentralDirectory(tail).tailStart).toBe(500);
    });

    it('finds the end record behind a comment', async () => {
        const zip = await makeZip([{ name: 'a' }], { comment: 'PK\x05\x06 lookalike in a comment' });
        expect(locateCentralDirectory(zip).entries).toBe(1);
    });

    it('refuses what is not a zip', () => {
        expect(() => locateCentralDirectory(new Uint8Array(100))).toThrowError(/not a zip archive/);
    });

    it('refuses an archive with bytes in front rather than misreading it', async () => {
        // Prepended without adjusting the offsets, as a self-extractor stub is.
        const zip = concatBytes([new Uint8Array(64), await makeZip([{ name: 'a.txt', content: 'abc' }])]);
        const location = locateCentralDirectory(zip);
        expect(() => parseCentralDirectory(zip.subarray(location.offset, location.offset + location.size)))
            .toThrowError(/not a zip archive/);
    });

    it('decodes the DOS timestamp', async () => {
        const zip = await makeZip([{ name: 'a' }]);
        const location = locateCentralDirectory(zip);
        const [entry] = parseCentralDirectory(zip.subarray(location.offset, location.offset + location.size));
        expect(entry.lastModified).toBe(new Date(2024, 4, 17, 13, 30, 0).toISOString());
    });

    it('explains entries it cannot extract', () => {
        const zip = (method: number, flags = 0) => ({
            path: 'a', isFolder: false, size: 1,
            zip: { method, flags, compressedSize: 1, localHeaderOffset: 0 },
        });
        expect(unreadableReason(zip(8))).toBeUndefined();
        expect(unreadableReason(zip(0))).toBeUndefined();
        expect(unreadableReason(zip(8, 1))).toMatch(/password-protected/);
        expect(unreadableReason(zip(14))).toMatch(/method 14/);
    });
});
