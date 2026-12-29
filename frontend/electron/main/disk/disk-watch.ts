import { execFile } from 'child_process';
import fs from 'fs';
import { randomUUID } from 'crypto';
import type { RunProgram } from './disk-ops';
import { driveOf } from './recycle-bin';

/** How long a folder is quiet before the page is told it changed: one re-list per burst of changes. */
export const WATCH_QUIET_MS = 500;

/** Most folders one page watches at once: one per pane, with room to spare. Past it the oldest stops. */
export const MAX_WATCHES_PER_PAGE = 16;

export interface Closable {
    close(): void;
}

export interface WatchDeps {
    /**
     * A non-recursive watch of one folder: `changed` on any event in it, `failed` once it can watch
     * no more. `since`: when the page asked, so a change made before the watch was open is told too.
     */
    watch(folder: string, changed: () => void, failed: () => void, since: number): Closable;
    /** Whether `folder` is on a network drive, which is never watched. */
    isNetwork(folder: string): Promise<boolean>;
    setTimeout(run: () => void, ms: number): unknown;
    clearTimeout(handle: unknown): void;
}

interface Watch {
    page: number;
    closable: Closable;
    timer?: unknown;
}

/**
 * The folder each pane shows, watched (not recursively) for changes made outside the app. Network
 * drives are skipped: each watch costs the server a connection. A burst is told once, by watch id,
 * `WATCH_QUIET_MS` after its last change. A page's watches end with it.
 */
export class FolderWatches {
    private readonly watches = new Map<string, Watch>();

    constructor(private readonly deps: WatchDeps) {
    }

    /** The watch's id, or undefined for a folder that is not watched (a network drive, one gone). */
    async start(page: number, folder: string, told: (id: string) => void): Promise<string | undefined> {
        // The page has just listed it; a second of slack for the file system's clock.
        const since = Date.now() - 1000;
        if (await this.deps.isNetwork(folder)) return undefined;
        const id = randomUUID();
        const changed = () => {
            const watch = this.watches.get(id);
            if (!watch) return;
            if (watch.timer !== undefined) this.deps.clearTimeout(watch.timer);
            watch.timer = this.deps.setTimeout(() => {
                watch.timer = undefined;
                if (this.watches.has(id)) told(id);
            }, WATCH_QUIET_MS);
        };
        let closable: Closable;
        try {
            closable = this.deps.watch(folder, changed, () => this.stop(page, id), since);
        } catch {
            return undefined;
        }
        this.watches.set(id, { page, closable });
        const mine = [...this.watches].filter(([, watch]) => watch.page === page);
        if (mine.length > MAX_WATCHES_PER_PAGE) this.stop(page, mine[0][0]);
        return id;
    }

    /** Ends one of the page's own watches; another page's id is left alone. */
    stop(page: number, id: string): void {
        const watch = this.watches.get(id);
        if (!watch || watch.page !== page) return;
        this.watches.delete(id);
        if (watch.timer !== undefined) this.deps.clearTimeout(watch.timer);
        try {
            watch.closable.close();
        } catch {
            // Already closed by its own failure.
        }
    }

    pageGone(page: number): void {
        for (const [id, watch] of [...this.watches]) {
            if (watch.page === page) this.stop(page, id);
        }
    }

    /** How many watches are open: for the tests. */
    get size(): number {
        return this.watches.size;
    }
}

/**
 * A share always counts as network. On Windows a drive letter is asked once, as .NET's `DriveType`
 * enum name, where `fsutil` would answer in the system's language.
 */
export function networkCheck(platform: string, run: RunProgram): (folder: string) => Promise<boolean> {
    const letters = new Map<string, Promise<boolean>>();
    return async folder => {
        if (platform !== 'win32') return false;
        if (folder.startsWith('\\\\') || folder.startsWith('//')) return true;
        const letter = driveOf(folder)?.[0];
        if (!letter) return true;
        let remote = letters.get(letter);
        if (remote === undefined) {
            // A drive whose type cannot be read is left unwatched: failing closed costs a refresh.
            remote = run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `[System.IO.DriveInfo]::new('${letter}:').DriveType`])
                .then(out => out.trim() !== 'Fixed' && out.trim() !== 'Removable', () => true);
            letters.set(letter, remote);
        }
        return remote;
    };
}

/** How often Windows looks at a watched folder. */
export const POLL_MS = 2000;

/**
 * On Windows a watch holds the folder open, and Windows then refuses to rename or move any folder
 * above it, in the app or in Explorer. So there the folder's modified time is read every `POLL_MS`:
 * it changes when a file in it is added, removed or renamed (not when one is rewritten in place).
 */
export function pollingWatch(
    folder: string, changed: () => void, failed: () => void, since: number,
    deps: { mtime(folder: string): Promise<number>; setInterval(run: () => void, ms: number): unknown; clearInterval(handle: unknown): void },
): Closable {
    let last: number | undefined;
    let closed = false;
    const look = () => deps.mtime(folder).then(mtime => {
        if (closed) return;
        if (last === undefined ? mtime > since : mtime !== last) changed();
        last = mtime;
    }, () => {
        if (!closed) failed();
    });
    void look();
    const handle = deps.setInterval(() => void look(), POLL_MS);
    return { close: () => { closed = true; deps.clearInterval(handle); } };
}

export function realWatchDeps(platform: string): WatchDeps {
    const run: RunProgram = (command, args) => new Promise<string>((resolve, reject) =>
        execFile(command, args, { timeout: 5000, windowsHide: true }, (error, stdout) => error ? reject(error) : resolve(String(stdout))));
    return {
        watch: (folder, changed, failed, since) => {
            if (platform === 'win32') {
                return pollingWatch(folder, changed, failed, since, {
                    mtime: async at => (await fs.promises.stat(at)).mtimeMs,
                    setInterval: (look, ms) => setInterval(look, ms),
                    clearInterval: handle => clearInterval(handle as ReturnType<typeof setInterval>),
                });
            }
            const watcher = fs.watch(folder, { recursive: false, persistent: false }, () => changed());
            watcher.on('error', () => failed());
            return watcher;
        },
        isNetwork: networkCheck(platform, run),
        setTimeout: (run, ms) => setTimeout(run, ms),
        clearTimeout: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
    };
}
