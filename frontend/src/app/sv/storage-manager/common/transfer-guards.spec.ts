import { refuseTransfer } from './transfer-guards';
import { ExplorerItem, parentOf } from './explorer-item';

function file(key: string): ExplorerItem {
    return { id: key, parentId: parentOf(key), displayPath: key, name: key.split('/').pop(), isFolder: false, extension: '' };
}

function folder(key: string): ExplorerItem {
    return { id: key, parentId: parentOf(key), displayPath: key, name: key.replace(/\/$/, '').split('/').pop(), isFolder: true, extension: '' };
}

describe('refuseTransfer', () => {

    describe('a folder into itself or below itself', () => {

        it('refuses a folder dropped on itself', () => {
            expect(refuseTransfer(folder('a/b/'), ['', 'a/', 'a/b/']))
                .toBe('a folder cannot be copied into itself');
        });

        it('refuses a folder dropped into its own descendant', () => {
            expect(refuseTransfer(folder('a/b/'), ['', 'a/', 'a/b/', 'a/b/c/']))
                .toBe('a folder cannot be copied into itself');
        });

        it('allows a folder into a sibling whose name merely starts the same', () => {
            expect(refuseTransfer(folder('a/b/'), ['', 'a/', 'a/bb/'])).toBeNull();
        });

        // A file sitting on the destination's ancestor line is a legitimate source:
        // only membership of the item's OWN id refuses.
        it('allows a file whose key prefixes the destination', () => {
            expect(refuseTransfer(file('a/b'), ['', 'a/', 'a/b/', 'a/b/c/'])).toBeNull();
        });
    });

    describe('an item already in the destination folder', () => {

        it('refuses a file whose parent folder IS the destination', () => {
            expect(refuseTransfer(file('a/file.txt'), ['', 'a/']))
                .toBe('already in this folder');
        });

        it('refuses a top-level file dropped at the bucket root', () => {
            expect(refuseTransfer(file('file.txt'), ['']))
                .toBe('already in this folder');
        });

        // Rule 2 must not be gated on !isFolder. A folder dropped into its own
        // parent copies every object in the subtree onto its own key and then
        // deletes it — worse than dropping one file onto itself.
        it('refuses a folder whose parent folder IS the destination', () => {
            expect(refuseTransfer(folder('a/b/'), ['', 'a/']))
                .toBe('already in this folder');
        });

        it('allows a file into a different folder', () => {
            expect(refuseTransfer(file('a/file.txt'), ['', 'target/'])).toBeNull();
        });

        // Only the DIRECT parent refuses — that is the LAST element of the chain,
        // not any member of it.
        it('allows an item into an ancestor two levels up', () => {
            expect(refuseTransfer(file('a/b/c/note.txt'), ['', 'a/'])).toBeNull();
        });

        it('allows a folder into an ancestor two levels up', () => {
            expect(refuseTransfer(folder('a/b/c/'), ['', 'a/'])).toBeNull();
        });
    });

    // The folder tree makes the bucket root a drag source with id ''. Every chain
    // starts at the scope root, so the root always refuses.
    describe('the bucket root as a drag source', () => {

        it('refuses the bucket root into any destination', () => {
            expect(refuseTransfer(folder(''), ['', 'anywhere/']))
                .toBe('a folder cannot be copied into itself');
        });
    });

    describe('a chain that never resolved', () => {

        it('refuses an empty chain rather than allowing it', () => {
            expect(refuseTransfer(file('a/f.txt'), [])).toBe('this is not a valid destination');
        });
    });

    describe('a rename, which keeps the item in its own folder', () => {

        it('lets a file through into the folder it already sits in', () => {
            expect(refuseTransfer(file('a/file.txt'), ['', 'a/'], true, 'other.txt')).toBeNull();
        });

        it('lets a folder through into the folder it already sits in', () => {
            expect(refuseTransfer(folder('a/b/'), ['', 'a/'], true, 'c')).toBeNull();
        });

        it('still refuses a folder into itself', () => {
            expect(refuseTransfer(folder('a/b/'), ['', 'a/', 'a/b/'], true, 'c'))
                .toBe('a folder cannot be copied into itself');
        });
    });
});
