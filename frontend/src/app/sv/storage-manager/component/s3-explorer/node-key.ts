import { TreeNode, TreeTableNode } from "primeng/api";
import { S3ObjectNode } from "./s3-object-node";

/**
 * The row's labels joined upward — for display and for test ids only. A row is
 * reached through `data.id`, never through this.
 */
export function nodeDisplayPath(node: TreeTableNode<S3ObjectNode>) {
    if (!node) {
        return '';
    }
    let fullPath = node.data.name;
    while (node.parent && node.parent.data.name) {
        fullPath = node.parent.data.name + '/' + fullPath;
        node = node.parent
    }
    return fullPath;
}

export function createObjectKeyPrefix(node: TreeNode<S3ObjectNode>): string {
    if (!node || !node.data) {
        return '';
    }
    if (node.data.folder) {
        return nodeDisplayPath(node) + '/';
    }
    if (node.parent) {
        const parentPath = nodeDisplayPath(node.parent);
        return parentPath ? parentPath + '/' : '';
    }
    return '';
}

/**
 * A row's address read as the folder it stands for. They differ on one row: a node that is
 * both a file and a parent holds a key, and a key ends in no slash.
 */
export function asFolderPrefix(id: string): string {
    return !id || id.endsWith('/') ? id : id + '/';
}
