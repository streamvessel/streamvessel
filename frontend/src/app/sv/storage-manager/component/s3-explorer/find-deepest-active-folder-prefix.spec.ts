import { TreeNode } from 'primeng/api';
import { S3ObjectNode } from './s3-object-node';
import { ConnectionScope } from '../../common/connection-scope';
import { findDeepestActiveFolderPrefix } from './find-deepest-active-folder-prefix';

const sd = { connectionId: 'c', rootId: 'b' } as ConnectionScope;
const scoped = { connectionId: 'c', rootId: 'b', rootPrefix: 'team/docs/' } as ConnectionScope;

function root(rootId = '', children: TreeNode<S3ObjectNode>[] = []): TreeNode<S3ObjectNode> {
    const node: TreeNode<S3ObjectNode> = { data: { id: rootId, name: '' } as any, children };
    attach(node);
    return node;
}

function folder(name: string, children: TreeNode<S3ObjectNode>[] = [], expanded = false): TreeNode<S3ObjectNode> {
    return { data: { id: name, name, folder: true } as any, children, expanded, leaf: false };
}

function file(key: string, name = key.split('/').pop()!): TreeNode<S3ObjectNode> {
    return { data: { id: key, name, folder: false } as any, leaf: true };
}

// Ids are absolute addresses, so a child's carries its parent's verbatim.
function attach(node: TreeNode<S3ObjectNode>): TreeNode<S3ObjectNode> {
    (node.children ?? []).forEach(child => {
        child.parent = node;
        child.data.id = node.data.id + child.data.id;
        attach(child);
    });
    return node;
}

describe('findDeepestActiveFolderPrefix', () => {
    it('returns the scope root for an empty tree with no selection', () => {
        expect(findDeepestActiveFolderPrefix(root(), [], sd)).toBe('');
        expect(findDeepestActiveFolderPrefix(root('team/docs/'), [], scoped)).toBe('team/docs/');
        // The search dialog commits deletions, so an unseeded root must not widen it to the
        // whole bucket — the scope is where this connection starts, not where the bucket does.
        expect(findDeepestActiveFolderPrefix(root(undefined), [], scoped)).toBe('team/docs/');
    });

    it('returns selected folder prefix when exactly one folder is selected', () => {
        const tree = root('', [folder('a/', [folder('b/')])]);
        const selected = tree.children[0].children[0];

        expect(findDeepestActiveFolderPrefix(tree, [selected], sd)).toBe('a/b/');
    });

    it('returns selected file parent prefix when exactly one file is selected', () => {
        const tree = root('', [folder('a/', [file('note.txt')])]);
        const selected = tree.children[0].children[0];

        expect(findDeepestActiveFolderPrefix(tree, [selected], sd)).toBe('a/');
    });

    // A file's own key would scope the search to the file itself, finding nothing.
    it('returns the absolute containing folder of a file on a scoped connection', () => {
        const tree = root('team/docs/', [folder('a/', [file('note.txt')])]);
        const selected = tree.children[0].children[0];

        expect(findDeepestActiveFolderPrefix(tree, [selected], scoped)).toBe('team/docs/a/');
    });

    it('returns "" (not "/") when the selected file is at the bucket root', () => {
        const tree = root('', [file('root.txt')]);

        expect(findDeepestActiveFolderPrefix(tree, [tree.children[0]], sd)).toBe('');
    });

    it('walks deepest expanded single-child chain when nothing is selected', () => {
        const tree = root('', [folder('invoices/', [folder('2026/', [folder('Q1/', [], true)], true)], true)]);

        expect(findDeepestActiveFolderPrefix(tree, [], sd)).toBe('invoices/2026/Q1/');
    });

    it('returns "" when nothing is selected and multiple top-level folders are expanded', () => {
        const tree = root('', [folder('a/', [], true), folder('b/', [], true)]);

        expect(findDeepestActiveFolderPrefix(tree, [], sd)).toBe('');
    });

    it('returns "" when multiple nodes are selected (ambiguous)', () => {
        const tree = root('', [folder('a/'), folder('b/')]);

        expect(findDeepestActiveFolderPrefix(tree, tree.children, sd)).toBe('');
    });
});
