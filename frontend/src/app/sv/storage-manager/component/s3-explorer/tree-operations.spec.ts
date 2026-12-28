import { TreeNode } from 'primeng/api';
import { setFolderLastModified } from './tree-operations';

describe('setFolderLastModified', () => {
    const folder = (children: TreeNode[]): TreeNode => ({ data: { folder: true }, children });
    const file = (lastModified?: string): TreeNode => ({ data: { folder: false, lastModified } });

    it('dates a folder with the newest date below it, at any depth', () => {
        const root = folder([
            file('2026-03-01T10:00:00.000Z'),
            folder([file('2026-05-01T10:00:00.000Z')]),
        ]);

        setFolderLastModified(root);

        expect(root.data.lastModified).toBe('2026-05-01T10:00:00.000Z');
        expect(root.children[1].data.lastModified).toBe('2026-05-01T10:00:00.000Z');
    });

    it('leaves a folder with only unopened subfolders undated, not at the epoch', () => {
        const root = folder([folder([]), folder([])]);

        setFolderLastModified(root);

        expect(root.data.lastModified).toBeUndefined();
    });

    it('skips an undated file and the Load more row', () => {
        const root = folder([file(undefined), { data: { more: true, lastModified: '2027-01-01T00:00:00.000Z' } }]);

        setFolderLastModified(root);

        expect(root.data.lastModified).toBeUndefined();
    });
});
