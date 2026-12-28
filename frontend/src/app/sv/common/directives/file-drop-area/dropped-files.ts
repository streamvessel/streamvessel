import { ConnectionScope, StorageRef } from "../../../storage-manager/common/connection-scope";
import { ExplorerItem } from "../../../storage-manager/common/explorer-item";
import { WritePlan } from "../../../storage-manager/file-actions/write-preflight/write-plan";

/**
 * fileEntry is an instance of {@link FileSystemFileEntry} or {@link FileSystemDirectoryEntry}.
 * Which one is it can be checked using {@link FileSystemEntry.isFile} or {@link FileSystemEntry.isDirectory}
 * properties of the given {@link FileSystemEntry}.
 */

export class FileHandle {
    constructor(
        public relativePath: string,
        public file: File) {
    }
}

/**
 * The files of one OS drop, once read. A folder's entries are read asynchronously, and the row it
 * was dropped on may be destroyed by then (an empty folder's row is re-created as its listing
 * settles), so a drop is handed over at once, while its listener is still there, as a promise.
 */
export type DroppedFiles = Promise<FileHandle[]>;

export class FilesUploadDescriptor {

    batchId: string;

    constructor(public storageDescriptor: ConnectionScope,
                public keyPrefix: string,
                public fileHandles: FileHandle[]) {
        this.batchId = crypto.randomUUID();
    }
}

export interface CopyMoveNodeHandle {
    sourceItem: ExplorerItem;
    action: 'move' | 'copy';
}

/** An in-app drop: what was dragged, the gesture, and the storage it came from. */
export interface ExistingFileDrop {
    handle: CopyMoveNodeHandle;
    source: StorageRef;
}

export interface CopyMoveFileDescriptor {
    /** Wider than a drag can fill — a paste carries a whole scope, and
     *  ConnectorRegistry.for() reads `connector` off this. */
    sourceStorageDescriptor: ConnectionScope,
    copyMoveItemsHandle: CopyMoveNodeHandle,
    destinationStorageDescriptor: ConnectionScope,
    /** Absolute id of the destination FOLDER, trailing-slashed or ''. */
    destinationPrefix: string,
    /** One paste is one batch. A drag mints one per dropped item. */
    batchId: string;
    /** The name the item takes at the destination; absent keeps its own. */
    targetName?: string;
    /** A rename rather than a move: changes the wording and what analytics records. */
    rename?: boolean;
    /** What the user chose for names the destination already holds; absent writes everything. */
    plan?: WritePlan;
}
