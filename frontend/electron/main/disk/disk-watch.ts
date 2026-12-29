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
    /** A non-recursive watch of one folder: `changed` on any event in it, `failed` once it can watch no more. */
    watch(folder: string, changed: () => void, failed: () => void): Closable;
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
            closable = this.deps.watch(folder, changed, () => this.stop(page, id));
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

/** A share always counts as network; on Windows a drive letter is asked of `fsutil` once. */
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
            remote = run('fsutil', ['fsinfo', 'drivetype', `${letter}:`]).then(out => /remote|network/i.test(out), () => true);
            letters.set(letter, remote);
        }
        return remote;
    };
}

export function realWatchDeps(platform: string): WatchDeps {
    const run: RunProgram = (command, args) => new Promise<string>((resolve, reject) =>
        execFile(command, args, { timeout: 5000, windowsHide: true }, (error, stdout) => error ? reject(error) : resolve(String(stdout))));
    return {
        watch: (folder, changed, failed) => {
            const watcher = fs.watch(folder, { recursive: false, persistent: false }, () => changed());
            watcher.on('error', () => failed());
            return watcher;
        },
        isNetwork: networkCheck(platform, run),
        setTimeout: (run, ms) => setTimeout(run, ms),
        clearTimeout: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
    };
}
