import { TreeNode } from 'primeng/api';
import { S3ObjectNode } from './s3-object-node';
import { ConnectionScope } from '../../common/connection-scope';
import { containingPrefix } from '../../common/explorer-item';
import { toExplorerItem } from './explorer-item-adapter';

const unscoped = { connectionId: 'c', rootId: 'b' } as ConnectionScope;
const scoped = { connectionId: 'c', rootId: 'b', rootPrefix: 'team/docs/' } as ConnectionScope;

/**
 * Shaped like the real tree: node ids are ABSOLUTE addresses grown from the seeded
 * root, while node names are scope-relative.
 */
function tree(root = ''): Record<string, TreeNode<S3ObjectNode>> {
    const rootNode: TreeNode<S3ObjectNode> = { data: { id: root, name: '' }, children: [] };
    const a: TreeNode<S3ObjectNode> = {
        parent: rootNode, data: { id: root + 'a/', name: 'a', folder: true, extension: 'Folder' }, children: [],
    };
    const b: TreeNode<S3ObjectNode> = {
        parent: a, data: { id: root + 'a/b/', name: 'b', folder: true, extension: 'Folder' }, children: [],
    };
    const nested: TreeNode<S3ObjectNode> = {
        parent: b,
        data: {
            id: root + 'a/b/notes.txt', name: 'notes.txt', folder: false, extension: 'txt',
            lastModified: '2026-01-01T00:00:00Z', size: 42,
        },
    };
    const topLevel: TreeNode<S3ObjectNode> = {
        parent: rootNode,
        data: { id: root + 'top.txt', name: 'top.txt', folder: false, extension: 'txt', size: 7 },
    };
    rootNode.children = [a, topLevel];
    a.children = [b];
    b.children = [nested];
    return { root: rootNode, a, b, nested, topLevel };
}

describe('toExplorerItem', () => {

    it('maps a nested folder to its path with a trailing slash', () => {
        expect(toExplorerItem(tree()['b'], unscoped)).toEqual(expect.objectContaining({
            displayPath: 'a/b/', name: 'b', isFolder: true, extension: '',
        }));
    });

    it('maps a nested file to its key', () => {
        expect(toExplorerItem(tree()['nested'], unscoped)).toEqual(expect.objectContaining({
            displayPath: 'a/b/notes.txt', name: 'notes.txt', isFolder: false, extension: 'txt', size: 42,
        }));
    });

    // Regression guard: createObjectKeyPrefix once returned '/' here.
    it('maps a top-level file without inventing a leading slash', () => {
        expect(toExplorerItem(tree()['topLevel'], unscoped).displayPath).toBe('top.txt');
    });

    it('leaves folder keys scope-relative for a scoped connection', () => {
        expect(toExplorerItem(tree('team/docs/')['b'], scoped).displayPath).toBe('a/b/');
    });

    // Every field here is optional, and this runs from template bindings on every
    // change-detection cycle, so a row that recorded none must not throw.
    it('reports a file node that recorded no size as size undefined', () => {
        const nodes = tree();
        delete nodes['nested'].data.size;
        const item = toExplorerItem(nodes['nested'], unscoped);
        expect(item.displayPath).toBe('a/b/notes.txt');
        expect(item.size).toBeUndefined();
    });

    // Node names are scope-relative while the id is absolute, so a scoped connection
    // is the only place a displayPath built from the wrong one would show.
    it('keeps a file display path scope-relative for a scoped connection', () => {
        expect(toExplorerItem(tree('team/docs/')['nested'], scoped).displayPath).toBe('a/b/notes.txt');
    });

    // The id is already absolute on the node: absolutising it again double-prefixes
    // every row on a scoped connection, and every other test here stays green.
    it('gives a folder the absolute id and parent the tree holds', () => {
        const item = toExplorerItem(tree('team/docs/')['b'], scoped);

        expect(item.id).toBe('team/docs/a/b/');
        expect(item.parentId).toBe('team/docs/a/');
        expect(item.displayPath).toBe('a/b/');
    });

    it('gives a file the absolute id and parent the tree holds', () => {
        const item = toExplorerItem(tree('team/docs/')['nested'], scoped);

        expect(item.id).toBe('team/docs/a/b/notes.txt');
        expect(item.parentId).toBe('team/docs/a/b/');
    });

    // A parent that is also a file holds a key, which ends in no slash. Reported verbatim it
    // becomes the upload target for the rows beneath it, and the executor joins a file name
    // straight onto it — 'notesphoto.png'.
    it('reports a parent that is also a file as the folder it stands for', () => {
        const notes = { data: { id: 'notes', name: 'notes', folder: false } } as any;
        const child = { parent: notes,
            data: { id: 'notes/sub.txt', name: 'sub.txt', folder: false } } as any;

        expect(containingPrefix(toExplorerItem(child, unscoped))).toBe('notes/');
    });

    it('falls back to the scope root when a parent carries no address', () => {
        const parent = { data: { name: '', folder: true } } as any;
        const node = { parent,
            data: { id: 'team/docs/a.txt', name: 'a.txt', folder: false } } as any;

        expect(containingPrefix(toExplorerItem(node, scoped))).toBe('team/docs/');
    });

    // Nothing detached reaches this in the view today, so the value matters only as intent:
    // '' would name the bucket root, which on a scoped connection is outside the connection.
    it('puts a row with no parent at the scope root, not at the bucket root', () => {
        const node = { data: { id: 'team/docs/invoices/', name: 'invoices', folder: true },
            parent: null } as any;

        expect(toExplorerItem(node, scoped).parentId).toBe('team/docs/');
    });

    describe('permission carry', () => {
        // A file's own level. Reported as absent it resolves to the connection maximum,
        // which widens every file row on a shared or scoped connection.
        it('reads a file permission off the node the listing stamped', () => {
            const node = { data: { id: 'a.txt', name: 'a.txt', folder: false,
                    size: 1, lastModified: 'x', permission: 'READ' } } as any;
            expect(toExplorerItem(node, unscoped).permission).toBe('READ');
        });

        it('reads a folder permission off the node too', () => {
            const node = { data: { id: 'invoices/', name: 'invoices', folder: true, permission: 'NONE' },
                parent: null } as any;
            expect(toExplorerItem(node, unscoped).permission).toBe('NONE');
        });

        it('leaves it absent when nothing stamped one', () => {
            const node = { data: { id: 'invoices/', name: 'invoices', folder: true }, parent: null } as any;
            expect(toExplorerItem(node, unscoped).permission).toBeUndefined();
        });
    });

    // What Upload, New folder, Paste and a drop on the row resolve through: the folder of a
    // file directly inside an archive is the archive's contents, which the connector refuses
    // to write, never a real prefix named after the archive.
    it('puts a file inside an archive under the id the archive lists', () => {
        const zip: TreeNode<S3ObjectNode> = { data: { id: 'dir/a.zip', name: 'a.zip', folder: false, contentsId: 'dir/a.zip!/' } };
        const entry: TreeNode<S3ObjectNode> = { parent: zip, data: { id: 'dir/a.zip!/top.txt', name: 'top.txt' } };

        expect(toExplorerItem(entry, { connectionId: 'c', rootId: 'b' } as any).parentId).toBe('dir/a.zip!/');
    });
});

