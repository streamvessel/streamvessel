import { TreeNode } from 'primeng/api';
import { compareEntries, SortableEntry } from '../../common/entry-sort';
import { S3ObjectNode } from './s3-object-node';
import { nodeToSortable } from './node-to-sortable';

describe('nodeToSortable', () => {
    it('projects a file node, reading the size the listing row recorded', () => {
        const node: TreeNode<S3ObjectNode> = {
            data: { name: 'clip.mp4', folder: false, extension: 'mp4', lastModified: 'D', size: 42 } as any,
        };
        expect(nodeToSortable(node)).toEqual({
            name: 'clip.mp4', isFolder: false, extension: 'mp4', size: 42, lastModified: 'D',
            rank: undefined,
        });
    });

    // The tree-table sorts this projection, so a rank missing from it is one the default
    // order cannot see.
    it('carries the rank the listing row gave the node', () => {
        const node: TreeNode<S3ObjectNode> = { data: { name: 'code', folder: true, rank: 0 } as any };
        expect(nodeToSortable(node).rank).toBe(0);
    });

    it('projects a folder node, which records no size, as size undefined', () => {
        const node: TreeNode<S3ObjectNode> = { data: { name: 'docs', folder: true, extension: 'Folder' } as any };
        const entry = nodeToSortable(node);
        expect(entry.isFolder).toBe(true);
        expect(entry.size).toBeUndefined();
    });

    // defaultComparator used String() on everything; a bare localeCompare throws
    // on a null name, so the projection has to supply the empty-string floor.
    it('defaults a missing name and extension to empty strings', () => {
        const node: TreeNode<S3ObjectNode> = { data: {} as any };
        expect(nodeToSortable(node)).toEqual({
            name: '', isFolder: false, extension: '', size: undefined, lastModified: undefined,
            rank: undefined,
        });
    });

    it('tolerates a node with no data at all', () => {
        expect(() => nodeToSortable({} as TreeNode<S3ObjectNode>)).not.toThrow();
    });
});

describe('both views agree', () => {
    // The point of the shared comparator: a tree node and the Explorer row for
    // the same object must produce the same ordering on every column.
    const rows: SortableEntry[] = [
        { name: 'notes.md', isFolder: false, extension: 'md', size: 10, lastModified: 'Mon Dec 01 2025 00:00:00 GMT+0000' },
        { name: 'assets', isFolder: true, extension: '', size: undefined, lastModified: undefined },
        { name: 'a.bin', isFolder: false, extension: 'bin', size: 900, lastModified: 'Sat Mar 01 2025 00:00:00 GMT+0000' },
    ];
    const nodes: TreeNode<S3ObjectNode>[] = [
        { data: { name: 'notes.md', folder: false, extension: 'md', lastModified: 'Mon Dec 01 2025 00:00:00 GMT+0000', size: 10 } as any },
        { data: { name: 'assets', folder: true, extension: 'Folder' } as any },
        { data: { name: 'a.bin', folder: false, extension: 'bin', lastModified: 'Sat Mar 01 2025 00:00:00 GMT+0000', size: 900 } as any },
    ];

    (['name', 'extension', 'size', 'lastModified'] as const).forEach(field => {
        [1, -1].forEach(order => {
            it(`produces the same order for ${field} at order ${order}`, () => {
                const fromRows = [...rows]
                    .sort((a, b) => compareEntries(field, a, b, order))
                    .map(r => r.name);
                const fromNodes = [...nodes]
                    .sort((a, b) => compareEntries(field, nodeToSortable(a), nodeToSortable(b), order))
                    .map(n => n.data!.name);
                expect(fromNodes).toEqual(fromRows);
            });
        });
    });
});
