import { TreeNode } from "primeng/api";
import { defaultOrder } from "../../common/entry-sort";
import { nodeToSortable } from "./node-to-sortable";
import { moreLast } from "./s3-object-node";

export const sortTreeByDefaultOrder = (root: TreeNode) => {
    root.children.forEach((node) => {
        if (node.children) {
            sortTreeByDefaultOrder(node);
        }
    })
    root.children.sort((a, b) => moreLast(a, b) || defaultOrder(nodeToSortable(a), nodeToSortable(b)));
}

/**
 * Dates a folder with the newest date found below it. A folder with nothing dated below it (only
 * subfolders that were never opened) keeps no date, so the column stays blank rather than showing
 * the epoch.
 */
export function setFolderLastModified(treeNode: TreeNode): void {
    if (treeNode.data?.folder && treeNode.children && treeNode.children.length > 0) {
        const newest = treeNode.children
            .filter(child => !!child.data && !child.data.more)
            .reduce<string | undefined>((max, child) => {
                if (child.data.folder) {
                    setFolderLastModified(child);
                }
                const date = child.data.lastModified;
                return date && (!max || date > max) ? date : max;
            }, undefined);
        treeNode.data.lastModified = newest;
    }
}
