import { CutPaths } from './cut-paths';
import { ExplorerItem, parentOf } from './explorer-item';

const file = (key: string): ExplorerItem => ({ id: key, parentId: parentOf(key), displayPath: key, name: key.split('/').pop()!, isFolder: false, extension: 'txt' });
const folder = (key: string): ExplorerItem => ({ id: key, parentId: parentOf(key), displayPath: key, name: key.replace(/\/$/, '').split('/').pop()!, isFolder: true, extension: '' });

describe('CutPaths', () => {

    it('covers a file it holds', () => {
        const cut = new CutPaths([file('a/x.txt')]);

        expect(cut.covers('a/x.txt')).toBe(true);
        expect(cut.covers('a/y.txt')).toBe(false);
    });

    // Folder keys are slash-terminated; every other surface speaks slash-free.
    it('covers a folder it holds, by its slash-free path', () => {
        const cut = new CutPaths([folder('a/')]);

        expect(cut.covers('a')).toBe(true);
    });

    it('covers what a held folder contains, however deep', () => {
        const cut = new CutPaths([folder('a/')]);

        expect(cut.covers('a/x.txt')).toBe(true);
        expect(cut.covers('a/sub')).toBe(true);
        expect(cut.covers('a/sub/deep.txt')).toBe(true);
    });

    // 'ab' must not match a cut 'a' — the boundary is the separator, not the prefix.
    it('does not cover a sibling whose name starts the same', () => {
        const cut = new CutPaths([folder('a/')]);

        expect(cut.covers('ab')).toBe(false);
        expect(cut.covers('ab/x.txt')).toBe(false);
    });

    // A file is never an ancestor, even where S3 allows a key beneath one.
    it('does not cover a key that sits under a held file', () => {
        const cut = new CutPaths([file('a/x.txt')]);

        expect(cut.covers('a/x.txt/nested')).toBe(false);
    });

    it('covers nothing when empty', () => {
        expect(CutPaths.EMPTY.covers('a/x.txt')).toBe(false);
    });

    it('takes an item and normalises it', () => {
        const cut = new CutPaths([folder('a/')]);

        expect(cut.coversItem(file('a/x.txt'))).toBe(true);
        expect(cut.coversItem(folder('a/'))).toBe(true);
    });

    describe('from', () => {
        const here = { connectionId: 'c', rootId: 'b' };
        const held = (action: 'copy' | 'move', bucket = 'b') => ({ storageDescriptor: { connectionId: 'c', rootId: bucket }, items: [file('a/x.txt')], action });

        it('dims a cut held against the storage on screen', () => {
            expect(CutPaths.from(held('move'), here).covers('a/x.txt')).toBe(true);
        });

        it('dims nothing for a copy', () => {
            expect(CutPaths.from(held('copy'), here).covers('a/x.txt')).toBe(false);
        });

        // The same key may legitimately exist in another bucket; those rows are not this cut.
        it('dims nothing for a cut held against another bucket', () => {
            expect(CutPaths.from(held('move', 'other'), here).covers('a/x.txt')).toBe(false);
        });

        // Keys are scope-relative, so the same key names a different object once the
        // connection's bucket path is edited — same connection, same bucket, new scope.
        it('dims nothing when the scope changed under the same bucket', () => {
            const scoped = (rootPrefix: string) => ({ connectionId: 'c', rootId: 'b', rootPrefix });
            const cut = { storageDescriptor: scoped('team/'), items: [file('a/x.txt')], action: 'move' as const };

            expect(CutPaths.from(cut, scoped('other/')).covers('a/x.txt')).toBe(false);
        });

        // Importing a connections JSON stores bucketPath verbatim, so the two
        // spellings of one scope must compare equal.
        it('treats a scope written without its trailing slash as the same scope', () => {
            const cut = {
                storageDescriptor: { connectionId: 'c', rootId: 'b', rootPrefix: 'team' },
                items: [file('a/x.txt')], action: 'move' as const,
            };

            expect(CutPaths.from(cut, { connectionId: 'c', rootId: 'b', rootPrefix: 'team/' })
                .covers('a/x.txt')).toBe(true);
        });

        it('dims nothing when the clipboard is empty or no bucket is on screen', () => {
            expect(CutPaths.from(null, here)).toBe(CutPaths.EMPTY);
            expect(CutPaths.from(held('move'), null)).toBe(CutPaths.EMPTY);
        });
    });
});
