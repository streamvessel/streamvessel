import { createObjectKeyPrefix, nodeDisplayPath } from './node-key';

describe('createObjectKeyPrefix', () => {
    // Model fixtures on the real tree shape produced by ExplorerService.addNewS3ObjectToTree:
    // the tree root is a synthetic sentinel node with an empty name, and every node's
    // `parent` points at its real ancestor, bottoming out at that sentinel.
    function root() {
        return { data: { name: '' }, children: [] } as any;
    }

    it('returns "" for a top-level file node (parent is the root sentinel)', () => {
        const treeRoot = root();
        const topLevelFile: any = { data: { folder: false, name: 'hello.txt' }, parent: treeRoot };

        expect(createObjectKeyPrefix(topLevelFile)).toBe('');
    });

    it('returns the parent folder prefix for a nested file node', () => {
        const treeRoot = root();
        const photos: any = { data: { folder: true, name: 'photos' }, parent: treeRoot };
        const catJpg: any = { data: { folder: false, name: 'cat.jpg' }, parent: photos };

        expect(createObjectKeyPrefix(catJpg)).toBe('photos/');
    });

    it('returns its own path for a top-level folder node', () => {
        const treeRoot = root();
        const photos: any = { data: { folder: true, name: 'photos' }, parent: treeRoot };

        expect(createObjectKeyPrefix(photos)).toBe('photos/');
    });

    it('returns its own nested path for a nested folder node', () => {
        const treeRoot = root();
        const photos: any = { data: { folder: true, name: 'photos' }, parent: treeRoot };
        const vacation: any = { data: { folder: true, name: 'vacation' }, parent: photos };

        expect(createObjectKeyPrefix(vacation)).toBe('photos/vacation/');
    });

    it('returns "" for a file node with no parent at all', () => {
        const orphanFile: any = { data: { folder: false, name: 'orphan.txt' } };

        expect(createObjectKeyPrefix(orphanFile)).toBe('');
    });

    it('returns "" for null/undefined or a node with no data', () => {
        expect(createObjectKeyPrefix(null as any)).toBe('');
        expect(createObjectKeyPrefix(undefined as any)).toBe('');
        expect(createObjectKeyPrefix({} as any)).toBe('');
    });
});

describe('nodeDisplayPath', () => {
    // This string IS the persisted expanded-folder key in S3StateService. A change
    // here silently resets every user's expanded folders, so it is pinned exactly.
    it('joins a node ancestry with slashes, nearest ancestor last', () => {
        const child: any = { data: { name: 'c' }, parent: { data: { name: 'b' }, parent: { data: { name: 'a' } } } };

        expect(nodeDisplayPath(child)).toBe('a/b/c');
    });

    it('returns an empty string for a nullish node', () => {
        expect(nodeDisplayPath(undefined as any)).toBe('');
    });
});
