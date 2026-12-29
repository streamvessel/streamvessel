import { PlacePermission } from './access-level';
import type { HistoryAccess } from './history-access';

/**
 * View-neutral reference to one item in a bucket.
 *
 * Both explorer views and every file action speak this type, so neither view's
 * internal row representation — the tree-table's `TreeNode<S3ObjectNode>`, the
 * two-pane Explorer's file-list row — leaks into the action layer.
 *
 * Contract:
 * - `id` is the item's absolute, connector-opaque handle: the full object key for
 *   S3, a fileId for Drive. Never split, never concatenated, never displayed.
 * - `parentId` is the id of the folder the item sits in.
 * - `displayPath` is scope-relative and for display only. Never an argument to a
 *   connector call.
 * - `extension` is '' for folders; `size` and `lastModified` are undefined.
 * - `permission` is what the caller may do here. Absent is "no answer", which resolves to the
 *   connection maximum — never treat absent as a denial.
 */
export interface ExplorerItem {
    id: string;
    parentId: string;
    name: string;
    displayPath: string;
    isFolder: boolean;
    extension: string;
    size?: number;
    lastModified?: string;
    /**
     * The level held AT this item — for a folder row, the level inside that folder. Absent is no
     * per-item answer, which resolves to the connection maximum.
     */
    permission?: PlacePermission;
    /** What the caller may do with this item's history on a connection shared with them. Absent is
     *  no per-item answer, which resolves to the connection's (`ConnectionScope.history`). */
    history?: HistoryAccess;
    /** The position the connector wants this row in. Read by the default order only. */
    rank?: number;
    /**
     * Deleted on a versioned bucket, shown by Show deleted: a file whose newest entry is a delete
     * marker, or a folder holding only such files. It offers Restore and Version history alone.
     */
    deleted?: true;
}

/** The folder a key SITS IN. Differs from containingPrefix, which returns a folder's own key. */
export function parentOf(key: string): string {
    const path = key.replace(/\/$/, '');
    return path.slice(0, path.lastIndexOf('/') + 1);
}

/** The row `id` names among `rows`, as `Connector.item` answers it: with its slash the folder
 *  alone, without it the object of that name first and then the folder. */
export function rowFor(rows: readonly ExplorerItem[], id: string): ExplorerItem | undefined {
    const bare = id.replace(/\/$/, '');
    const folder = () => rows.find(item => item.id === bare + '/');
    return id.endsWith('/') ? folder() : rows.find(item => item.id === bare) ?? folder();
}

/**
 * The folder an item lives in — what "create folder here" / "upload here" target.
 * The isFolder branch is load-bearing: a folder's parentId is its PARENT, so
 * returning parentId unconditionally would create a sibling instead of a child.
 */
export function containingPrefix(item: ExplorerItem): string {
    return item.isFolder ? item.id : item.parentId;
}

/** A folder id without its trailing slash. File ids are returned unchanged. */
export function folderPath(item: ExplorerItem): string {
    return item.id.replace(/\/$/, '');
}
