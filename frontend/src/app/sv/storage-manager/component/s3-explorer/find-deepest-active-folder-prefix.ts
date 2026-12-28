import { TreeNode } from 'primeng/api';
import { S3ObjectNode } from './s3-object-node';
import { ConnectionScope, scopeRoot } from '../../common/connection-scope';
import { containingPrefix } from '../../common/explorer-item';
import { toExplorerItem } from './explorer-item-adapter';

/** Absolute, like every id: the scope root when nothing narrows it. */
export function findDeepestActiveFolderPrefix(
    treeRoot: TreeNode,
    selectedNodes: TreeNode<S3ObjectNode>[],
    sd: ConnectionScope,
): string {
    if (selectedNodes && selectedNodes.length === 1) {
        return containingPrefix(toExplorerItem(selectedNodes[0], sd));
    }

    // No / multiple selection: walk deepest single-child expanded chain
    let node: TreeNode = treeRoot;
    while (true) {
        const expandedFolders = (node.children ?? []).filter(c => c.data?.folder && c.expanded);
        if (expandedFolders.length !== 1) {
            break;
        }
        node = expandedFolders[0];
    }

    // '' rather than ?? : an unseeded root holds an empty address, and on an unscoped
    // connection the scope root is that same empty string.
    return node.data?.id || scopeRoot(sd);
}
