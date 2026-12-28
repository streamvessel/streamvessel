import { containingPrefix, ExplorerItem, folderPath, parentOf } from './explorer-item';

function file(key: string): ExplorerItem {
    return { id: key, parentId: parentOf(key), displayPath: key, name: key.split('/').pop()!, isFolder: false, extension: '' };
}

function folder(key: string): ExplorerItem {
    return { id: key, parentId: parentOf(key), displayPath: key, name: key.replace(/\/$/, '').split('/').pop()!, isFolder: true, extension: '' };
}

describe('containingPrefix', () => {

    it('returns the parent prefix of a nested file', () => {
        expect(containingPrefix(file('a/b/notes.txt'))).toBe('a/b/');
    });

    // Regression guard: a top-level file has no '/', so an implementation that
    // slices to lastIndexOf('/') without the +1 yields '/' and targets a phantom
    // folder. createObjectKeyPrefix had exactly this bug.
    it('returns the bucket root for a top-level file', () => {
        expect(containingPrefix(file('notes.txt'))).toBe('');
    });

    it('returns the folder itself for a folder', () => {
        expect(containingPrefix(folder('a/b/'))).toBe('a/b/');
    });

    it('returns the folder itself for a top-level folder', () => {
        expect(containingPrefix(folder('a/'))).toBe('a/');
    });
});

describe('folderPath', () => {

    it('strips the trailing slash from a folder key', () => {
        expect(folderPath(folder('a/b/'))).toBe('a/b');
    });

    it('leaves a file key unchanged', () => {
        expect(folderPath(file('a/b/notes.txt'))).toBe('a/b/notes.txt');
    });

    it('returns an empty string for the bucket root', () => {
        expect(folderPath({ id: '', parentId: parentOf(''), displayPath: '', name: '', isFolder: true, extension: '' })).toBe('');
    });
});

describe('parentOf', () => {

    it('returns the grandparent for a folder key, not the folder itself', () => {
        expect(parentOf('a/b/')).toBe('a/');
    });

    it('returns the bucket root for a top-level folder key', () => {
        expect(parentOf('a/')).toBe('');
    });

    it('returns the bucket root for the bucket root', () => {
        expect(parentOf('')).toBe('');
    });

    // The strip must take exactly one slash: 'a//' is a folder whose name is empty,
    // and it sits in 'a/'. A greedy /\/+$/ would answer ''.
    it('strips exactly one trailing slash', () => {
        expect(parentOf('a//')).toBe('a/');
    });
});

// A Drive parentId is a fileId that cannot be derived from the item's own id, so
// containingPrefix must READ the field, not recompute it. parentOf(id) would give
// the right answer for every S3 fixture, which is what makes this worth pinning.
describe('containingPrefix reads parentId rather than deriving it', () => {

    it('returns the stored parentId for a file, even when it is not derivable', () => {
        const item: ExplorerItem = {
            id: 'FILE_ID_9', parentId: 'FOLDER_ID_4', displayPath: 'reports/q1.txt',
            name: 'q1.txt', isFolder: false, extension: 'txt',
        };

        expect(containingPrefix(item)).toBe('FOLDER_ID_4');
    });

    it('returns a folder its own id, not its parent', () => {
        const item: ExplorerItem = {
            id: 'FOLDER_ID_4', parentId: 'FOLDER_ID_1', displayPath: 'reports/',
            name: 'reports', isFolder: true, extension: '',
        };

        expect(containingPrefix(item)).toBe('FOLDER_ID_4');
    });
});
