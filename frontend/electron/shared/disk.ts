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
}

export type DiskOp = keyof DiskCalls;

export const DISK_OPS: readonly DiskOp[] = ['roots', 'page.open', 'page.next', 'page.close', 'stat'];

/** A one-fetch token is spent by the response it serves; a viewer's lasts until the page reloads. */
export type TokenLifetime = 'fetch' | 'viewer';

/** At most this many entries a page, as the connector port asks. */
export const DISK_PAGE_SIZE = 1000;
