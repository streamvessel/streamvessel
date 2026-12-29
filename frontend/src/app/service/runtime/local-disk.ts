/**
 * The disk of the computer the app runs on: This PC. Only the desktop app reaches one, and
 * only while its main process serves it (`electron/main/disk/disk-switch.ts`). Files are named by a
 * root (`home`, `documents`, `drive-c`) and a forward-slash id under it, never by a path.
 *
 * NOTE: the shapes below are kept in step with `electron/shared/disk.ts`, which this cannot import.
 */

/** One entry of a folder, or what `stat` found. */
export interface DiskEntry {
    name: string;
    kind: 'file' | 'folder';
    /** A symbolic link or a junction, which a walk never descends into. */
    link?: boolean;
    size?: number;
    /** Milliseconds since the epoch. */
    modified?: number;
}

/** One page of a folder, at most 1000 entries; `cursor` names the next, absent on the last. */
export interface DiskPage {
    entries: DiskEntry[];
    cursor?: string;
}

/** A folder pinned to This PC: its root id (`pin-…`) and its folder's name. Never its path. */
export interface DiskPin {
    id: string;
    name: string;
}

/** A one-fetch token is spent by the response it serves; a viewer's lasts until the page reloads. */
export type TokenLifetime = 'fetch' | 'viewer';

/** A failed disk operation: Node's code (`ENOENT`, `EACCES`, `ERESTARTED`…) and what it said. */
export class DiskFailure extends Error {
    constructor(readonly code: string, message: string) {
        super(message);
        this.name = 'DiskFailure';
    }
}

/** One item of a delete. */
export interface DiskItem {
    rootId: string;
    path: string;
}

/**
 * What became of each item of a delete, in order: in the Recycle Bin, deleted for good after the
 * native dialog's yes, or kept, with why.
 */
export type TrashOutcome =
    | { outcome: 'trashed' }
    | { outcome: 'deleted' }
    /** `declined`: offered for a permanent delete, and the person chose to keep it. */
    | { outcome: 'kept'; reason: string; declined?: boolean };

/** Hears the running total of bytes a write has written. */
export type OnDiskBytes = (written: number) => void;

export abstract class LocalDisk {
    /** Whether this target has a disk to reach at all. True on desktop even while main serves none: calls then fail. */
    abstract readonly available: boolean;

    /** Where Delete moves things on this computer ('the Recycle Bin', 'the Trash'); undefined where there is no disk. */
    abstract readonly trashName: string | undefined;

    /** The roots there are now: Home, the known folders that exist, every drive. */
    abstract roots(): Promise<string[]>;

    /** The first page of a folder (`path` '' for the root). `signal` stops the call. */
    abstract openPage(rootId: string, path: string, foldersOnly?: boolean, signal?: AbortSignal): Promise<DiskPage>;

    abstract nextPage(cursor: string, signal?: AbortSignal): Promise<DiskPage>;

    /** Lets go of a listing before its last page. */
    abstract closePage(cursor: string): Promise<void>;

    /** One entry, or null where nothing is there. */
    abstract stat(rootId: string, path: string): Promise<DiskEntry | null>;

    /** An `svfile://r/<token>` URL that reads one file; fails for a folder or nothing. */
    abstract token(rootId: string, path: string, lifetime: TokenLifetime): Promise<string>;

    /** A folder (`path` ending `/`) and any missing above it. */
    abstract mkdir(rootId: string, path: string): Promise<void>;

    /** Renames in place; `newName` is a name, never a path. A taken name fails `EEXIST`. */
    abstract rename(rootId: string, path: string, newName: string): Promise<void>;

    /** A copy or move within This PC; a folder's entry makes the folder. */
    abstract copy(rootId: string, path: string, toRootId: string, toPath: string, move: boolean,
                  onBytes?: OnDiskBytes, signal?: AbortSignal): Promise<{ size: number }>;

    /**
     * A folder (`path` and `toPath` ending `/`) moved whole within This PC by one rename: false where
     * it cannot be (another drive, a folder already at `toPath`), with nothing changed.
     */
    abstract moveFolder(rootId: string, path: string, toRootId: string, toPath: string): Promise<boolean>;

    /** Fetches an http(s) link in the disk process and writes it; no byte passes the page. */
    abstract saveUrl(url: string, rootId: string, path: string, onBytes?: OnDiskBytes, signal?: AbortSignal): Promise<{ size: number }>;

    /** Whether the bin would take each item, as a delete will check it; deletes nothing. */
    abstract trashable(items: DiskItem[]): Promise<boolean[]>;

    /** Whether a picked or dropped file is a file on this computer, which `copyFromFile` can copy. */
    abstract isOnDisk(file: File): boolean;

    /**
     * Copies a picked or dropped file by where it is on this computer, so none of its bytes pass
     * the page. The preload reads where from the `File` itself: the page never names a path.
     */
    abstract copyFromFile(file: File, rootId: string, path: string, onBytes?: OnDiskBytes, signal?: AbortSignal): Promise<{ size: number }>;

    /**
     * Writes a file the page holds, a chunk at a time, so it is never read whole: a relay from
     * another connector. `mark` notes it as downloaded.
     */
    abstract writeBlob(rootId: string, path: string, blob: Blob, mark: boolean, onBytes?: OnDiskBytes, signal?: AbortSignal): Promise<{ size: number }>;

    /** Writes bytes the page holds; `mark` notes them as downloaded (from another connector). */
    abstract writeBytes(rootId: string, path: string, bytes: Uint8Array, mark: boolean, signal?: AbortSignal): Promise<{ size: number }>;

    /** Folders a move emptied, removed deepest first; one that holds anything stays. */
    abstract removeEmptied(rootId: string, paths: string[]): Promise<number>;

    /** Whether the folder `path` under `rootId` is or holds `innerPath` under `innerRootId`: two roots can name one place. */
    abstract holds(rootId: string, path: string, innerRootId: string, innerPath: string): Promise<boolean>;

    /** To the Recycle Bin; what it will not take is deleted for good only on the native dialog's yes. */
    abstract trash(items: DiskItem[]): Promise<TrashOutcome[]>;

    /** Shows the item in the system's file manager. */
    abstract showInFolder(rootId: string, path: string): Promise<void>;

    /** Opens with the default program, asking first for anything that could run. False where the person said no. */
    abstract openWithDefault(rootId: string, path: string): Promise<boolean>;

    /** The pinned folders, roots listed after the drives. */
    abstract pins(): Promise<DiskPin[]>;

    /** Asks main to show its folder picker and pin what is picked; undefined when cancelled. Takes no path. */
    abstract pin(): Promise<DiskPin | undefined>;

    /** Unpins; the folder itself is left as it is. */
    abstract unpin(id: string): Promise<void>;

    /**
     * Watches one folder (`path` ending `/`, or `''` the root) for a change made outside the app,
     * calling `changed` once a burst of them is over. Resolves to the stop; for a folder main does not
     * watch (a network drive) the stop does nothing and `changed` is never called.
     */
    abstract watch(rootId: string, path: string, changed: () => void): Promise<() => void>;

    /**
     * Hands a row drag to the OS, by root and id: main finds the paths and starts the drag, which
     * Explorer, the desktop or another program can take. Called from the page's `dragstart`, which
     * the caller then cancels; false where there is no OS drag to start, and the page keeps its own.
     */
    abstract dragOut(items: DiskItem[]): boolean;
}
