import { randomUUID } from 'crypto';
import type { Dir, Dirent } from 'fs';
import { promises as fs } from 'fs';
import path from 'path';
import { DISK_PAGE_SIZE, DiskEntry, DiskPage } from '../../shared/disk';
import { driveRootId, Place } from './disk-paths';
import { dotName, HiddenNames } from './disk-hidden';

/** A cursor nobody asked for in this long is closed, so an abandoned listing does not hold its folder open. */
export const CURSOR_IDLE_MS = 60_000;

/** Runs a program and answers what it printed. */
export type RunProgram = (file: string, args: string[]) => Promise<string>;

const noNames: ReadonlySet<string> = new Set();
const noHiddenNames: HiddenNames = () => Promise.resolve(noNames);

/** What a failed operation answers the page: Node's code where it has one, and the message. */
export interface DiskFailure {
    code: string;
    message: string;
}

export function failureOf(error: unknown): DiskFailure {
    const err = error as NodeJS.ErrnoException;
    const code = typeof err?.code === 'string' ? err.code : 'EUNKNOWN';
    // Node's own message names the absolute path (`opendir 'C:\\Users\\…'`), which never reaches
    // the page: it names files by id. Only a message written here, with no syscall, goes back.
    const ours = typeof err?.syscall !== 'string' && typeof err?.message === 'string' && err.message;
    return { code, message: ours || `The disk could not do that (${code}).` };
}

interface Cursor {
    dir: Dir;
    folder: string;
    foldersOnly: boolean;
    /** What Windows marks hidden or system in the folder, asked once as it opens. */
    hidden: Promise<ReadonlySet<string>>;
    idle: ReturnType<typeof setTimeout>;
}

/**
 * The file work of the disk process (`disk-process.ts`), apart from its messaging so the tests
 * drive it on a real temporary folder. Paths in are absolute and already checked by main
 * (`disk-paths.ts`); nothing here decides what may be reached. It only reads: no write is served
 * yet.
 */
export class DiskOps {

    private readonly cursors = new Map<string, Cursor>();

    constructor(
        private readonly platform: string,
        private readonly run: RunProgram,
        private readonly idleMs = CURSOR_IDLE_MS,
        private readonly hiddenNames: HiddenNames = noHiddenNames,
    ) {
    }

    /**
     * The roots there are: each place that is a folder now, and on Windows every drive from one
     * `fsutil fsinfo drives`, which reads no drive (a `stat` per letter can hold a thread for
     * seconds on a dead one). Two places at one folder are listed once, the first named.
     */
    async roots(places: readonly Place[]): Promise<string[]> {
        const seen = new Set<string>();
        const ids: string[] = [];
        const present = await Promise.all(places.map(place =>
            fs.stat(place.path).then(stats => stats.isDirectory(), () => false)));
        places.forEach((place, i) => {
            const key = this.platform === 'win32' ? place.path.toLowerCase() : place.path;
            if (present[i] && !seen.has(key)) {
                seen.add(key);
                ids.push(place.id);
            }
        });
        return [...ids, ...(await this.drives())];
    }

    /** Every drive letter `fsutil` reports, as root ids; none where it fails or this is not Windows. */
    async drives(): Promise<string[]> {
        if (this.platform !== 'win32') return [];
        try {
            const out = await this.run('fsutil', ['fsinfo', 'drives']);
            const letters = [...out.matchAll(/\b([A-Za-z]):\\/g)].map(m => m[1].toLowerCase());
            return [...new Set(letters)].map(driveRootId);
        } catch {
            return [];
        }
    }

    /** The first page of `folder`, held open by a cursor for the next one. */
    async open(folder: string, foldersOnly = false): Promise<DiskPage> {
        // Beside the listing, not before it: the first page waits only for the longer of the two.
        const hidden = this.hiddenNames(folder).catch(() => noNames);
        const dir = await fs.opendir(folder, { bufferSize: 128 });
        const id = randomUUID();
        this.cursors.set(id, { dir, folder, foldersOnly, hidden, idle: this.idleTimer(id) });
        return this.read(id);
    }

    async next(cursor: string): Promise<DiskPage> {
        if (!this.cursors.has(cursor)) {
            throw Object.assign(new Error('This listing was closed. List the folder again.'), { code: 'ECURSOR' });
        }
        return this.read(cursor);
    }

    async close(cursor: string): Promise<void> {
        const held = this.cursors.get(cursor);
        if (!held) return;
        this.cursors.delete(cursor);
        clearTimeout(held.idle);
        await held.dir.close().catch((): undefined => undefined);
    }

    /** How many cursors are open, for the tests. */
    get openCursors(): number {
        return this.cursors.size;
    }

    /** One entry, or null where nothing is there. A link is described by what it points at. */
    async stat(target: string): Promise<DiskEntry | null> {
        try {
            const own = await fs.lstat(target);
            const link = own.isSymbolicLink();
            const stats = link ? await fs.stat(target) : own;
            // A dot-name only: one item is not worth a call to `cmd` for its attributes.
            const entry = entryOf(path.basename(target), stats, link);
            return entry && dotName(entry.name) ? { ...entry, hidden: true } : entry;
        } catch (error) {
            if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code)) return null;
            throw error;
        }
    }

    private async read(id: string): Promise<DiskPage> {
        const held = this.cursors.get(id);
        clearTimeout(held.idle);
        const dirents: Dirent[] = [];
        let done = false;
        try {
            while (dirents.length < DISK_PAGE_SIZE) {
                const dirent = await held.dir.read();
                if (!dirent) {
                    done = true;
                    break;
                }
                dirents.push(dirent);
            }
        } catch (error) {
            await this.close(id);
            throw error;
        }
        const marked = await held.hidden;
        const entries = (await Promise.all(dirents.map(dirent => this.describe(held, dirent)))).filter(Boolean)
            .map(entry => dotName(entry.name) || marked.has(entry.name.toLowerCase()) ? { ...entry, hidden: true } : entry);
        if (done) {
            await this.close(id);
            return { entries };
        }
        held.idle = this.idleTimer(id);
        return { entries, cursor: id };
    }

    /**
     * A page's entry, `stat`ed. A file whose details cannot be read (locked, no access) is still
     * listed, without them: one file never fails the listing. A link that points nowhere, and
     * anything neither a file nor a folder (a socket, a device), is left out.
     */
    private async describe(held: Cursor, dirent: Dirent): Promise<DiskEntry | undefined> {
        // Security: a dirent's name is one entry of the folder opendir read, never a path with a separator.
        // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
        const full = path.join(held.folder, dirent.name);
        // What the listing calls a link, which on Windows is any reparse point: `stat`ed for its kind.
        const listedLink = dirent.isSymbolicLink();
        const link = listedLink && await isLink(full);
        if (held.foldersOnly && !listedLink) {
            return dirent.isDirectory() ? { name: dirent.name, kind: 'folder' } : undefined;
        }
        if (!listedLink && !dirent.isFile() && !dirent.isDirectory()) return undefined;
        try {
            const entry = entryOf(dirent.name, await fs.stat(full), link);
            return held.foldersOnly && entry?.kind !== 'folder' ? undefined : entry;
        } catch {
            if (listedLink) return undefined;
            // Not a link, and not folders alone (both returned above): its kind is the dirent's.
            return { name: dirent.name, kind: dirent.isDirectory() ? 'folder' : 'file' };
        }
    }

    private idleTimer(id: string): ReturnType<typeof setTimeout> {
        const timer = setTimeout(() => void this.close(id), this.idleMs);
        timer.unref?.();
        return timer;
    }
}

/**
 * Whether an entry the listing reported as a link is one. On Windows libuv reports every reparse
 * point as a link from the listing alone, a OneDrive placeholder (Files On-Demand) among them, which
 * the walk would then never enter. `lstat` reads the reparse point itself and calls only a
 * symbolic link, a junction or a mount point a link; it reads none of the file's bytes, so it
 * downloads nothing. An entry that cannot be read is kept as a link, which the walk passes by.
 */
async function isLink(full: string): Promise<boolean> {
    try {
        return (await fs.lstat(full)).isSymbolicLink();
    } catch {
        return true;
    }
}

function entryOf(name: string, stats: import('fs').Stats, link: boolean): DiskEntry | undefined {
    const kind = stats.isDirectory() ? 'folder' : stats.isFile() ? 'file' : undefined;
    if (!kind) return undefined;
    return {
        name,
        kind,
        ...(link ? { link: true } : {}),
        ...(kind === 'file' ? { size: stats.size } : {}),
        modified: stats.mtimeMs,
    };
}
