import type { HistoryAccess } from '../../common/history-access';
import { TreeNode } from "primeng/api";
import { PlacePermission } from "../../common/access-level";

export interface S3ObjectNode {
    id: string;
    name?: string;
    /** 'Folder' for a folder row, which is what the Type column shows. */
    extension?: string;
    size?: number;
    folder?: boolean;
    lastModified?: string;
    /** The level held AT this row — for a folder, the level inside it. Absent is no answer. */
    permission?: PlacePermission;
    /** What the caller may do with this file's history on a shared connection. Absent is no answer. */
    history?: HistoryAccess;
    /** The position the listing row asked for. Read by the default order only. */
    rank?: number;
    /**
     * For a file the connector browses as a folder (an archive): the folder id its contents
     * list under, from `Connector.openAsFolder`. The row stays a file, so every action on it
     * acts on the archive; this is only what it expands to.
     */
    contentsId?: string;
    /** For an archive row: the level inside it, from its contents' listing. `permission` stays the row's own. */
    contentsPermission?: PlacePermission;
    /**
     * The "Load more" row closing a folder whose listing has pages not shown yet. No
     * object: every action, sort and selection passes it by, and it stays its folder's last row.
     */
    more?: true;
    /** Deleted on a versioned bucket, shown by Show deleted (`ExplorerItem.deleted`). */
    deleted?: true;
}

/** Load more rows sort after everything else, whatever the column and direction. */
export function moreLast(a: TreeNode<S3ObjectNode>, b: TreeNode<S3ObjectNode>): number {
    return (a.data?.more ? 1 : 0) - (b.data?.more ? 1 : 0);
}

/** A row the tree can expand: a folder, or a file whose contents list as one. */
export function isBranch(data: S3ObjectNode): boolean {
    return !!data.folder || !!data.contentsId;
}

/** The folder id a branch lists and is remembered open under, and its children's ids extend. */
export function listingId(data: S3ObjectNode): string {
    return data.contentsId ?? data.id;
}

/** The level held inside a row: a folder's own, an archive's contents'. */
export function insidePermission(data: S3ObjectNode): PlacePermission | undefined {
    return data.contentsId ? data.contentsPermission : data.permission;
}

/**
 * The node a row hangs under, for code that needs the root itself (its pager, its children).
 * PrimeNG's TreeTable re-parents every row it draws (`serializeNodes(null, …)`), so a drawn
 * top-level row's parent is null, while a row added since the last draw still points at the root.
 * Comparing two drawn rows' `parent` needs no fallback: both are null at the root.
 */
export function parentNodeOf(treeRoot: TreeNode<S3ObjectNode>, node: TreeNode<S3ObjectNode>): TreeNode<S3ObjectNode> {
    return node.parent ?? treeRoot;
}
