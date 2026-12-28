import { StorageRef } from './connection-scope';
import { ExplorerItem } from './explorer-item';

/** One mutation, described by where it landed rather than by the shape of a key. */
export interface ExplorerChange {
    storage: StorageRef;
    parentId: string;
    /** Whether the entry that changed in that folder is itself a folder. */
    entryIsFolder: boolean;
    /**
     * How `parentId`'s listing changed, when the producer can say precisely. Absent
     * means only that something changed there, and a view must ask the server.
     * On `gone`, only `row.id` is read. A view applies it without a listing — the pane
     * upserts the row, the tree adds the folder — so a transfer's one change per object
     * costs nothing once the entry is on screen.
     */
    entry?: { row: ExplorerItem; gone?: true };
    /**
     * On screen only: a delete held back for its Undo, or that Undo taking it back. The server
     * has not changed, so a view applies the entry and lists nothing. Absent means it has.
     */
    staged?: true;
    /** Deleted on the server, rather than moved or renamed away: nothing to follow it to. */
    deleted?: true;
}

/**
 * The removals out of a storage have ended: every move out of it has settled, or a delete has
 * reached the server. `folderIds` are the folders things left. Each may have emptied away (an S3
 * folder exists only while something sits under it), and with it every folder above that held
 * nothing else, which only a listing can tell. Published only where
 * `capabilities().emptyFoldersVanish`, and never for a delete still waiting on its Undo.
 */
export interface FoldersLeft {
    storage: StorageRef;
    folderIds: readonly string[];
}
