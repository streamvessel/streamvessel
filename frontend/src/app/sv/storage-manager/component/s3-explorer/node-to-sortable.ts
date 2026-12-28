import { TreeNode } from 'primeng/api';
import { SortableEntry } from '../../common/entry-sort';
import { S3ObjectNode } from './s3-object-node';

/**
 * Projects a tree node onto the shared sort shape. Lives here rather than in
 * `common/` so `entry-sort.ts` stays free of PrimeNG and S3ObjectNode imports.
 *
 * Folder nodes carry `extension: 'Folder'` and no size; the grouping rule in
 * compareEntries means neither value reaches a comparison.
 */
export function nodeToSortable(node: TreeNode<S3ObjectNode>): SortableEntry {
    const data = node?.data;
    return {
        name: data?.name ?? '',
        isFolder: !!data?.folder,
        extension: data?.extension ?? '',
        size: data?.size,
        lastModified: data?.lastModified,
        rank: data?.rank,
    };
}
