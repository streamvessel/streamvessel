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

/** A one-fetch token is spent by the response it serves; a viewer's lasts until the page reloads. */
export type TokenLifetime = 'fetch' | 'viewer';

/** A failed disk operation: Node's code (`ENOENT`, `EACCES`, `ERESTARTED`…) and what it said. */
export class DiskFailure extends Error {
    constructor(readonly code: string, message: string) {
        super(message);
        this.name = 'DiskFailure';
    }
}

export abstract class LocalDisk {
    /** Whether this target has a disk to reach at all. True on desktop even while main serves none: calls then fail. */
    abstract readonly available: boolean;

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
}
