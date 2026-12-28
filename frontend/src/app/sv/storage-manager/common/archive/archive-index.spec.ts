import { ArchiveEntry, buildArchiveIndex, normalizeEntryPath } from './archive-index';

function file(path: string, size = 1): ArchiveEntry {
    return { path, isFolder: false, size };
}

describe('archive-index', () => {

    it('normalizes entry names to slash-separated relative paths', () => {
        expect(normalizeEntryPath('/a//b/./c.txt')).toEqual({ path: 'a/b/c.txt', isFolder: false });
        expect(normalizeEntryPath('win\\dir\\')).toEqual({ path: 'win/dir/', isFolder: true });
        expect(normalizeEntryPath('./')).toEqual({ path: '', isFolder: true });
    });

    it('creates the folders a path passes through when the archive names none', () => {
        const index = buildArchiveIndex('zip', [file('a/b/c.txt'), file('top.txt')]);
        expect([...index.folders.get('')!.folders.keys()]).toEqual(['a']);
        expect(index.folders.get('')!.files.map(f => f.path)).toEqual(['top.txt']);
        expect([...index.folders.get('a/')!.folders.keys()]).toEqual(['b']);
        expect(index.folders.get('a/b/')!.files.map(f => f.path)).toEqual(['a/b/c.txt']);
    });

    it('keeps an explicit folder entry for its timestamp', () => {
        const folder: ArchiveEntry = { path: 'a/', isFolder: true, size: 0, lastModified: '2024-01-01T00:00:00.000Z' };
        const index = buildArchiveIndex('zip', [file('a/x'), folder]);
        expect(index.folders.get('')!.folders.get('a')).toBe(folder);
    });

    it('drops a file a folder of the same name shadows, from every view', () => {
        const index = buildArchiveIndex('zip', [file('a'), file('a/b.txt')]);
        expect(index.folders.get('')!.files).toEqual([]);
        expect([...index.files.keys()]).toEqual(['a/b.txt']);
    });

    it('lets a later entry for the same path replace an earlier one', () => {
        const index = buildArchiveIndex('tar', [file('x.txt', 1), file('x.txt', 2)]);
        expect(index.folders.get('')!.files.map(f => f.size)).toEqual([2]);
    });
});
