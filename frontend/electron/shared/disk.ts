/**
 * What crosses between the page, main and the disk process for This PC. NOTE: keep in sync
 * with `src/app/service/runtime/desktop/electron-api.d.ts`, which cannot import this.
 */

/** One entry of a folder, or what `stat` found. Never a path: the page names files by id. */
export interface DiskEntry {
    name: string;
    kind: 'file' | 'folder';
    /** A symbolic link or a junction, which a walk never descends into. */
    link?: boolean;
    /** Bytes; absent for a folder, or a file whose details could not be read (locked). */
    size?: number;
    /** Last modified, in milliseconds since the epoch. */
    modified?: number;
    /**
     * A dot-name, or one Windows marks hidden or system (read once per folder listed,
     * `windowsHiddenNames`). The page leaves it out of its views unless asked; a walk keeps it.
     */
    hidden?: boolean;
}

/** One page of a folder. `cursor` names the next page; absent on the last. */
export interface DiskPage {
    entries: DiskEntry[];
    cursor?: string;
}

/** What the page may ask through `disk:call`, and the arguments each takes. */
export interface DiskCalls {
    roots: { args: Record<string, never>; result: string[] };
    'page.open': { args: { rootId: string; path: string; foldersOnly?: boolean }; result: DiskPage };
    'page.next': { args: { cursor: string }; result: DiskPage };
    'page.close': { args: { cursor: string }; result: void };
    stat: { args: { rootId: string; path: string }; result: DiskEntry | null };
    mkdir: { args: { rootId: string; path: string }; result: void };
    /** `newName` is a name, never a path. Refuses a taken name (`EEXIST`), allows a change of case. */
    rename: { args: { rootId: string; path: string; newName: string }; result: void };
    /** Within This PC. A folder's entry (`path` ending `/`) makes the folder. */
    copy: { args: { rootId: string; path: string; toRootId: string; toPath: string; move: boolean }; result: { size: number } };
    /** One rename; `moved: false`, with nothing changed, where it cannot be (see `Connector.moveFolder`). */
    moveFolder: { args: { rootId: string; path: string; toRootId: string; toPath: string }; result: { moved: boolean } };
    /** Fetches an http(s) link in the disk process and writes it, marked as downloaded. */
    saveUrl: { args: { url: string; rootId: string; path: string }; result: { size: number } };
    /** Copies a file the person picked or dropped, by the path the preload read from it. */
    copyFromPath: { args: { from: string; rootId: string; path: string }; result: { size: number } };
    /** `mark`: from another connector, so marked as downloaded. */
    writeBytes: { args: { rootId: string; path: string; bytes: Uint8Array; mark: boolean }; result: { size: number } };
    /**
     * A file the page holds, written chunk by chunk (`writeChunk`) so neither end holds it whole:
     * it ends when the chunk marked `end` is written, and is renamed into place then.
     */
    writeStream: { args: { rootId: string; path: string; mark: boolean }; result: { size: number } };
    /** One chunk of the running `writeStream` whose call id is `stream`; answered once written. */
    writeChunk: { args: { stream: string; bytes: Uint8Array; end: boolean }; result: void };
    /** Folders a move emptied, removed deepest first; one that holds anything stays. */
    removeEmptied: { args: { rootId: string; paths: string[] }; result: number };
    /**
     * Whether the folder `path` under `rootId` is, or holds, `innerPath` under `innerRootId`. Two
     * roots can name one place (Documents lies under Home, Home under drive C), so a copy between
     * them can land inside itself. Answered in main: it reads no disk.
     */
    holds: { args: { rootId: string; path: string; innerRootId: string; innerPath: string }; result: boolean };
    /**
     * Whether the bin would take each item, as `disk:trash` will check it: asked before a delete is
     * offered with Undo, so what it will not take is never shown as gone. Deletes nothing.
     */
    trashable: { args: { items: DiskItem[] }; result: boolean[] };
    /**
     * The size and free bytes of each drive named (`drive-c`), in order, for This PC's starting
     * view; null for a root that is no drive, or a drive that did not answer in time.
     */
    space: { args: { rootIds: string[] }; result: (DiskSpace | null)[] };
}

/** A drive's size and free bytes. */
export interface DiskSpace {
    free: number;
    total: number;
}

export type DiskOp = keyof DiskCalls;

export const DISK_OPS: readonly DiskOp[] = ['roots', 'page.open', 'page.next', 'page.close', 'stat',
    'mkdir', 'rename', 'copy', 'moveFolder', 'saveUrl', 'copyFromPath', 'writeBytes', 'writeStream', 'writeChunk', 'removeEmptied', 'holds', 'trashable', 'space'];

/** A pin as the page sees it: root id and folder name, never its path. */
export interface DiskPin {
    id: string;
    name: string;
}

/** One item of a delete, by root and id. */
export interface DiskItem {
    rootId: string;
    path: string;
}

/**
 * What became of each item of `disk:trash`, in order: in the Recycle Bin, deleted for good after
 * the native dialog's yes, or kept, with why.
 */
export type TrashOutcome =
    | { outcome: 'trashed' }
    | { outcome: 'deleted' }
    /** `declined`: offered for a permanent delete, and the person chose to keep it. */
    | { outcome: 'kept'; reason: string; declined?: boolean };

/** A one-fetch token is spent by the response it serves; a viewer's lasts until the page reloads. */
export type TokenLifetime = 'fetch' | 'viewer';

/** At most this many entries a page, as the connector port asks. */
export const DISK_PAGE_SIZE = 1000;

/** The disk process's own command line: where its writes keep the journal of their temporary files. */
export const DISK_JOURNAL_ARG = '--sv-journal=';

/** The most bytes one `writeChunk` carries: the page reads its file this much at a time. */
export const WRITE_CHUNK_BYTES = 8 * 1024 * 1024;
