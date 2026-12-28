import { scanTar } from './tar-format';
import { ByteReader } from './byte-reader';
import { bytesOf, makeTar } from './testing/archive-fixtures';

async function scan(bytes: Uint8Array, limit = Infinity) {
    const reader = new ByteReader((await bytesOf(bytes)('whole')).getReader());
    return scanTar(reader, limit);
}

describe('scanTar', () => {

    it('lists files and folders with where each file\'s data starts', async () => {
        const entries = await scan(makeTar([
            { name: 'dir/', folder: true },
            { name: 'dir/a.txt', content: 'hello' },
            { name: 'b.txt', content: 'x'.repeat(600) },
        ]));
        expect(entries.map(e => [e.path, e.isFolder, e.size, e.tarOffset])).toEqual([
            ['dir/', true, 0, undefined],
            ['dir/a.txt', false, 5, 1024],
            ['b.txt', false, 600, 2048],
        ]);
        expect(entries[1].lastModified).toBe(new Date(1700000000 * 1000).toISOString());
    });

    it('reads a GNU long name', async () => {
        const name = 'deep/'.repeat(30) + 'file.txt';
        const [entry] = await scan(makeTar([{ name, content: 'x' }]));
        expect(entry.path).toBe(name);
    });

    it('refuses something that is not a tar', async () => {
        await expect(scan(new Uint8Array(1024).fill(7))).rejects.toThrowError(/not a tar archive/);
    });

    it('gives up past the limit it was given', async () => {
        await expect(scan(makeTar([{ name: 'a', content: 'x' }, { name: 'b', content: 'y' }]), 600)).rejects.toThrowError(/too large/);
    });

    it('reads a pax path with non-ASCII characters, and the records after it', async () => {
        const enc = new TextEncoder();
        const record = (key: string, value: string) => {
            const body = ` ${key}=${value}\n`;
            let length = enc.encode(body).length;
            length += String(length + String(length).length).length;
            return `${length}${body}`;
        };
        const pax = record('path', 'фото/снимок.jpg') + record('mtime', '1600000000');
        const tar = makeTar([{ name: 'PaxHeader', content: pax, pax: true }, { name: 'short', content: 'x' }]);
        const [entry] = await scan(tar);
        expect(entry.path).toBe('фото/снимок.jpg');
        expect(entry.lastModified).toBe(new Date(1600000000 * 1000).toISOString());
    });

    it('refuses a member that alone would run past the limit, before reading it', async () => {
        const tar = makeTar([{ name: 'big', content: 'x'.repeat(5000) }]);
        await expect(scan(tar, 2048)).rejects.toThrowError(/too large/);
    });

    it('says so when the archive ends partway through a file', async () => {
        const tar = makeTar([{ name: 'a', content: 'x'.repeat(2000) }]);
        await expect(scan(tar.subarray(0, 1024))).rejects.toThrowError(/cut short/);
    });
});
