import { TreeNode } from 'primeng/api';
import { ExplorerItem } from '../../common/explorer-item';
import { listingId, S3ObjectNode } from './s3-object-node';
import { ConnectionScope, scopeRoot } from '../../common/connection-scope';
import { asFolderPrefix, createObjectKeyPrefix, nodeDisplayPath } from './node-key';

/**
 * Adapts the tree-table's row type to ExplorerItem. displayPath is the joined labels,
 * which are scope-relative, while data.id is absolute.
 */
export function toExplorerItem(node: TreeNode<S3ObjectNode>, sd: ConnectionScope): ExplorerItem {
    const data = node.data;
    // A detached row has no parent to read, and the scope root is where it sat — '' would
    // name the bucket root, outside a scoped connection entirely.
    // An archive's contents hang under the id it lists, not under the archive's own key.
    const parentData = node.parent?.data;
    const parentId = asFolderPrefix((parentData && listingId(parentData)) || scopeRoot(sd));
    if (data.folder) {
        return {
            id: data.id,
            parentId,
            displayPath: createObjectKeyPrefix(node),
            name: data.name ?? '',
            isFolder: true,
            extension: '',
            permission: data.permission,
            ...(data.deleted ? { deleted: true as const } : {}),
        };
    }
    return {
        id: data.id,
        parentId,
        displayPath: nodeDisplayPath(node),
        name: data.name ?? '',
        isFolder: false,
        extension: data.extension ?? '',
        size: data.size,
        lastModified: data.lastModified,
        permission: data.permission,
        ...(data.history ? { history: data.history } : {}),
        ...(data.deleted ? { deleted: true as const } : {}),
    };
}
