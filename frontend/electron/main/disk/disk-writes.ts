import { randomBytes } from 'crypto';
import { BigIntStats, createReadStream, createWriteStream, promises as fs } from 'fs';
import path from 'path';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import type { ReadableStream as WebReadableStream } from 'stream/web';
import { BinLimits, GONE, TrashCandidate, TrashVerdict, verdictOf } from './recycle-bin';
import type { RunProgram } from './disk-ops';
import { foldsCase } from './disk-paths';
import { countBytes } from '../ipc/downloads';

/** What the disk process fetches a link with: Electron's `net.fetch` there, Node's in the tests. */
export type SaveFetch = (url: string, init: { signal?: AbortSignal }) => Promise<{
    ok: boolean;
    status: number;
    body: ReadableStream<Uint8Array> | null;
}>;

/** Hears the running total of bytes written. */
export type OnBytes = (written: number) => void;

const ALLOWED_SCHEMES = new Set(['http:', 'https:']);

/** Windows' "downloaded from the internet" mark (spec § 1): what Explorer and SmartScreen read. */
const ZONE_MARK = '[ZoneTransfer]\r\nZoneId=3\r\n';

/** The longest name a folder holds: 255 UTF-16 units on NTFS, 255 bytes on most other disks. */
const NAME_MAX = 255;
/** A temporary file nothing has written to for this long was left by a write that never ended. */
const STALE_TEMP_MS = 60 * 60 * 1000;
/**
 * Why a folder's one rename failed with nothing changed, so the walk moves it file by file: another
 * drive, a name that appeared at the target, or Windows refusing it (a file held open inside).
 */
const WALK_INSTEAD = new Set(['EXDEV', 'EEXIST', 'ENOTEMPTY', 'EPERM', 'EACCES', 'EBUSY']);

/** What the journal holds a temporary file's path in: one file per write, named by its random tail. */
const JOURNAL_ENTRY = /^[0-9a-f]{8}\.txt$/;

/** What one `binCheck` has learnt of the folders above its items: each drive and folder looked at once. */
interface LinkWalk {
    drives: Map<string, Promise<number | undefined>>;
    folders: Map<string, Promise<boolean>>;
}

/** How long a chunk waits for its stream to start before it is refused. */
const UNCLAIMED_MS = 30_000;
/** How many ended streams are remembered. */
const OVER_KEPT = 256;

/**
 * Where one `writeStream`'s chunks meet it: each `push` waits until the stream drains it, so the
 * page sends the next only once this one is on disk. A failure on either side ends both.
 */
class ChunkSink {
    private readonly queue: { bytes: Uint8Array; end: boolean; written: () => void; failed: (error: unknown) => void }[] = [];
    private wake?: () => void;
    private failure?: unknown;
    private draining = false;
    private ended = false;
    private timer?: ReturnType<typeof setTimeout>;
    private onUnclaimed?: () => void;

    unclaimed(listener: () => void): void {
        this.onUnclaimed = listener;
        this.timer = setTimeout(() => this.fail(coded('ESTREAM', 'That write has ended.')), UNCLAIMED_MS);
        this.timer.unref?.();
    }

    push(bytes: Uint8Array, end: boolean): Promise<void> {
        if (this.failure !== undefined) return Promise.reject(this.failure);
        if (this.ended) return Promise.reject(coded('ESTREAM', 'That write has ended.'));
        if (end) this.ended = true;
        return new Promise<void>((written, failed) => {
            this.queue.push({ bytes, end, written, failed });
            this.wake?.();
        });
    }

    /** Writes each chunk as it comes, until the one marked `end`. */
    async drain(write: (bytes: Uint8Array) => Promise<void>, signal?: AbortSignal): Promise<void> {
        this.draining = true;
        clearTimeout(this.timer);
        const abort = () => this.fail(signal?.reason ?? coded('ECANCELED', 'Cancelled.'));
        signal?.addEventListener('abort', abort, { once: true });
        // A cancel during the steps before this one fired no listener: seen here, or never.
        if (signal?.aborted) abort();
        try {
            for (;;) {
                if (this.failure !== undefined) throw this.failure;
                const next = this.queue.shift();
                if (!next) {
                    await new Promise<void>(resolve => { this.wake = resolve; });
                    this.wake = undefined;
                    continue;
                }
                try {
                    await write(next.bytes);
                } catch (error) {
                    next.failed(error);
                    throw error;
                }
                next.written();
                if (next.end) return;
            }
        } finally {
            signal?.removeEventListener('abort', abort);
        }
    }

    fail(error: unknown): void {
        if (this.failure !== undefined) return;
        this.failure = error;
        clearTimeout(this.timer);
        for (const waiting of this.queue.splice(0)) waiting.failed(error);
        this.wake?.();
        if (!this.draining) this.onUnclaimed?.();
    }
}

function coded(code: string, message: string): Error {
    return Object.assign(new Error(message), { code });
}

/**
 * The write half of the disk process (spec § 5, § 6). Paths in are absolute and already checked by
 * main (`disk-paths.ts`, and `windows-names.ts` for every name a write creates).
 *
 * `saveUrl`, `copyFromPath` and `writeBytes` each write `<name>.svpart-<random>` beside the target
 * and rename it over the target when done. That rename is atomic and overwrites, which is what the
 * write preflight's Replace means; Skip and Keep both are settled before the call. A failed or
 * cancelled write deletes its temporary file.
 */
export class DiskWrites {

    /** The sweep of a crashed write's leftovers: once per disk process, before its first write. */
    private swept: Promise<void> | undefined;

    /**
     * `journal`: a folder of the app's own (in its user data) where each write notes its temporary
     * file until it ends. A crash leaves the note, and the next disk process removes what it names;
     * a file that only looks like a temporary one is never touched. Without one, nothing is swept.
     */
    constructor(
        private readonly platform: string,
        private readonly run: RunProgram,
        private readonly fetchImpl: SaveFetch,
        private readonly journal?: string,
    ) {
    }

    /** A folder and any missing above it; one already there is fine. */
    async mkdir(folder: string): Promise<void> {
        await fs.mkdir(folder, { recursive: true });
    }

    /**
     * Renames in place. A name another entry has is refused (`EEXIST`), but the same entry under
     * a change of case is not: NTFS folds case, so `report.txt` → `Report.txt` finds itself. Told
     * apart by the entry, not by the names: a folder that keeps case (WSL's, a case-sensitive
     * APFS volume) can hold both, and the other one must not be replaced.
     * Between the check and the rename another program could create the name; the rename then
     * replaces a file, a window stated rather than engineered away (spec § 6).
     */
    async rename(from: string, to: string): Promise<void> {
        const there = await fs.lstat(to, { bigint: true }).catch((): undefined => undefined);
        if (there && !(await this.sameEntry(from, to, there))) throw coded('EEXIST', 'That name is taken.');
        await fs.rename(from, to);
    }

    /**
     * A copy or move within This PC: `fs.copyFile` (which keeps Windows' alternate streams, the
     * downloaded-file mark among them) into a temporary name and renamed over the target; a move is
     * `fs.rename`, and across drives a copy and then the source removed.
     */
    async copy(from: string, to: string, move: boolean, signal?: AbortSignal): Promise<{ size: number }> {
        const own = await fs.stat(from, { bigint: true });
        const size = Number(own.size);
        // Two roots, or two drive letters on one share, can name one entry twice: a copy onto
        // itself would empty it, and a move would then delete it.
        const there = await fs.stat(to, { bigint: true }).catch((): undefined => undefined);
        if (there && there.dev === own.dev && there.ino === own.ino && own.ino !== 0n) {
            throw coded('ESAME', 'It is already there: the two places are one.');
        }
        if (own.isDirectory()) {
            // A folder's own entry in a walk: the folder is made, and a move removes the source
            // once it has emptied (releaseBatch on the page's side), never here.
            await this.mkdir(to);
            return { size: 0 };
        }
        await fs.mkdir(path.dirname(to), { recursive: true });
        if (move) {
            try {
                signal?.throwIfAborted();
                await fs.rename(from, to);
                return { size };
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error;
            }
        }
        await this.atomically(to, async temp => {
            signal?.throwIfAborted();
            await fs.copyFile(from, temp);
        }, signal);
        if (move) await fs.rm(from, { force: true });
        return { size };
    }

    /**
     * A folder moved whole by one `fs.rename`, where one can do it. Never a merge: a folder (or
     * anything) already at `to` is left to the page's walk, which settles each file by the
     * preflight's answers. Across drives (`EXDEV`), or where Windows refuses the rename (a file held
     * open inside, a folder it may not rename), nothing was changed either, and the walk moves what
     * it can and names what it cannot.
     */
    async moveFolder(from: string, to: string): Promise<{ moved: boolean }> {
        const own = await fs.lstat(from);
        if (!own.isDirectory()) throw coded('ENOTDIR', 'This is not a folder.');
        // Into itself: the page refuses it first; a rename would fail, or nest the folder in itself.
        const inside = path.relative(from, to);
        if (inside === '' || (!inside.startsWith('..') && !path.isAbsolute(inside))) {
            throw coded('EINVAL', 'A folder cannot be moved into itself.');
        }
        if (await fs.lstat(to).then(() => true, () => false)) return { moved: false };
        await fs.mkdir(path.dirname(to), { recursive: true });
        try {
            await fs.rename(from, to);
            return { moved: true };
        } catch (error) {
            if (WALK_INSTEAD.has((error as NodeJS.ErrnoException).code ?? '')) return { moved: false };
            throw error;
        }
    }

    /** Fetches an http(s) link and streams it to `to`, marked as from the internet. No byte passes the page. */
    async saveUrl(url: string, to: string, onBytes?: OnBytes, signal?: AbortSignal): Promise<{ size: number }> {
        let scheme = '';
        try {
            scheme = new URL(url).protocol;
        } catch {
            // Refused below.
        }
        if (!ALLOWED_SCHEMES.has(scheme)) throw coded('EINVAL', 'Only an http or https link can be saved.');
        // The folder first: a refusal there must not leave a response body nobody reads.
        await fs.mkdir(path.dirname(to), { recursive: true });
        const response = await this.fetchImpl(url, { signal });
        if (!response.ok || !response.body) {
            void response.body?.cancel().catch((): undefined => undefined);
            throw coded('EFETCH', `The source answered HTTP ${response.status}.`);
        }
        let size = 0;
        await this.atomically(to, async temp => {
            size = await this.pour(Readable.fromWeb(response.body as WebReadableStream<Uint8Array>), temp, onBytes, signal);
            await this.mark(temp);
        }, signal);
        return { size };
    }

    /**
     * Copies a file the person picked or dropped, by its path (`webUtils.getPathForFile` in the
     * preload), so none of its bytes pass the page. Their own file: not marked, unless it was.
     */
    async copyFromPath(from: string, to: string, onBytes?: OnBytes, signal?: AbortSignal): Promise<{ size: number }> {
        const stats = await fs.stat(from);
        if (!stats.isFile()) throw coded('EISDIR', 'Only a file can be uploaded this way.');
        let size = 0;
        await fs.mkdir(path.dirname(to), { recursive: true });
        await this.atomically(to, async temp => {
            size = await this.pour(createReadStream(from), temp, onBytes, signal);
            await this.carryMark(from, temp);
        }, signal);
        return { size };
    }

    /**
     * Writes bytes the page already holds: a copy from WebDAV, GitHub or Drive (`mark`, from another
     * connector), or the editor's Save, which keeps whatever mark the file had.
     */
    async writeBytes(to: string, bytes: Uint8Array, mark: boolean, signal?: AbortSignal): Promise<{ size: number }> {
        await fs.mkdir(path.dirname(to), { recursive: true });
        await this.atomically(to, async temp => {
            await fs.writeFile(temp, bytes, { signal });
            if (mark) await this.mark(temp);
            else await this.carryMark(to, temp);
        }, signal);
        return { size: bytes.byteLength };
    }

    /**
     * A file written as its chunks come (`writeChunk`, under `id`), into a temporary name renamed
     * into place once the last is written. Neither the page nor this process holds it whole.
     */
    async writeStream(id: number, to: string, mark: boolean, onBytes?: OnBytes, signal?: AbortSignal): Promise<{ size: number }> {
        const sink = this.sinkFor(id);
        let size = 0;
        try {
            await fs.mkdir(path.dirname(to), { recursive: true });
            await this.atomically(to, async temp => {
                const file = await fs.open(temp, 'wx');
                try {
                    await sink.drain(async bytes => {
                        await file.write(bytes);
                        size += bytes.byteLength;
                        onBytes?.(size);
                    }, signal);
                } finally {
                    await file.close();
                }
                if (mark) await this.mark(temp);
                else await this.carryMark(to, temp);
            }, signal);
            return { size };
        } catch (error) {
            sink.fail(error);
            throw error;
        } finally {
            this.sinks.delete(id);
            this.over.add(id);
            if (this.over.size > OVER_KEPT) this.over.delete(this.over.values().next().value);
        }
    }

    /** One chunk of the `writeStream` under `stream`, answered once it is written. */
    async writeChunk(stream: number, bytes: Uint8Array, end: boolean): Promise<void> {
        if (this.over.has(stream)) throw coded('ESTREAM', 'That write has ended.');
        await this.sinkFor(stream).push(bytes, end);
    }

    private readonly sinks = new Map<number, ChunkSink>();
    /** Streams that ended lately, so a chunk sent after one is refused at once. */
    private readonly over = new Set<number>();

    /** Made by whichever comes first: the stream's call, or its first chunk. */
    private sinkFor(id: number): ChunkSink {
        let sink = this.sinks.get(id);
        if (!sink) {
            sink = new ChunkSink();
            this.sinks.set(id, sink);
            const made = sink;
            // A chunk for a stream that never starts (its call refused in main, or long over) is
            // let go of rather than held.
            made.unclaimed(() => { if (this.sinks.get(id) === made) this.sinks.delete(id); });
        }
        return sink;
    }

    /**
     * Deletes for good: what main runs only after its native dialog's yes. Each path is tried, and
     * answers on its own: undefined where it went, else why it stays.
     */
    async remove(paths: readonly string[]): Promise<(string | undefined)[]> {
        const answers: (string | undefined)[] = [];
        for (const target of paths) {
            try {
                await fs.rm(target, { recursive: true, force: true });
                answers.push(undefined);
            } catch (error) {
                const code = (error as NodeJS.ErrnoException).code;
                answers.push(code === 'EBUSY' || code === 'EPERM' || code === 'EACCES'
                    ? 'It is in use, or you may not delete it.'
                    : 'It could not be deleted.');
            }
        }
        return answers;
    }

    /**
     * The folders a move emptied, deepest first. `rmdir` refuses a folder that still holds
     * anything (a file skipped, one that failed, one written meanwhile), and that folder stays.
     */
    async removeEmptied(folders: readonly string[]): Promise<number> {
        const deepestFirst = [...folders].sort((a, b) => b.length - a.length);
        let removed = 0;
        for (const folder of deepestFirst) {
            try {
                await fs.rmdir(folder);
                removed++;
            } catch {
                // Not empty, or gone already.
            }
        }
        return removed;
    }

    /**
     * Whether each item may go to the Recycle Bin, with each volume's limit read once for the
     * whole batch (`recycle-bin.ts`). Anything that cannot be read is refused.
     */
    async binCheck(paths: readonly string[]): Promise<TrashVerdict[]> {
        const limits = new BinLimits(this.run, this.platform);
        // Items of one batch share their folders: each folder is looked at once.
        const walk: LinkWalk = { drives: new Map(), folders: new Map() };
        return Promise.all(paths.map(async (target): Promise<TrashVerdict> => {
            const candidate = await this.candidate(target, walk);
            if (!candidate) return { trash: false, reason: GONE };
            return verdictOf(candidate, await limits.limitFor(target), this.platform);
        }));
    }

    private async candidate(target: string, walk: LinkWalk): Promise<TrashCandidate | undefined> {
        try {
            // A link whose target is gone is still an entry to delete: lstat, then what it names.
            const own = await fs.lstat(target);
            const stats = own.isSymbolicLink() ? await fs.stat(target).catch(() => own) : own;
            return {
                path: target,
                kind: stats.isDirectory() ? 'folder' : 'file',
                // A dangling link goes to the bin as itself, at its own size.
                size: stats.isFile() || stats.isSymbolicLink() ? stats.size : undefined,
                // Only Windows reads a bin per volume; elsewhere the Trash takes it or refuses it.
                throughLink: this.platform === 'win32' ? await this.throughLink(target, walk) : undefined,
            };
        } catch {
            return undefined;
        }
    }

    /**
     * Whether any folder between the drive and `target`, or `target` itself, is a link or lies on
     * another volume than the drive's: its bin is then not the drive's. A volume mounted in a
     * folder (`\??\Volume{…}\`) is no link to `lstat`, so the volume itself is compared.
     */
    private async throughLink(target: string, walk: LinkWalk): Promise<boolean> {
        const { root } = path.parse(target);
        if (!walk.drives.has(root)) walk.drives.set(root, fs.stat(root).then(stats => stats.dev, (): undefined => undefined));
        const drive = await walk.drives.get(root);
        if (drive === undefined) return true;
        return !(await this.plainTo(target, root, drive, walk));
    }

    /** Whether `at` and every folder above it, up to `root`, is no link and on the drive's own volume. */
    private plainTo(at: string, root: string, drive: number, walk: LinkWalk): Promise<boolean> {
        if (at.length <= root.length) return Promise.resolve(true);
        if (!walk.folders.has(at)) {
            walk.folders.set(at, (async () => {
                const own = await fs.lstat(at).catch((): undefined => undefined);
                if (!own || own.isSymbolicLink()) return false;
                const reached = await fs.stat(at).catch((): undefined => undefined);
                if (!reached || reached.dev !== drive) return false;
                return this.plainTo(path.dirname(at), root, drive, walk);
            })());
        }
        return walk.folders.get(at);
    }

    /** Whether `b`, found at `there`, is the entry `a` names: by device and inode, by name where a disk has none. */
    private async sameEntry(a: string, b: string, there: BigIntStats): Promise<boolean> {
        const own = await fs.lstat(a, { bigint: true }).catch((): undefined => undefined);
        if (!own) return false;
        if (own.ino !== 0n && there.ino !== 0n) return own.dev === there.dev && own.ino === there.ino;
        return foldsCase(this.platform) ? a.toLowerCase() === b.toLowerCase() : a === b;
    }

    /** Runs `write` into a temporary name beside `target`, then renames it over the target; on any failure the temporary file goes. */
    private async atomically(target: string, write: (temp: string) => Promise<void>, signal?: AbortSignal): Promise<void> {
        const { temp, tail } = this.tempFor(target);
        this.swept ??= this.sweep();
        await this.swept;
        const note = await this.note(tail, temp);
        try {
            await write(temp);
            // A cancel that came while the bytes were written leaves the target as it was.
            signal?.throwIfAborted();
            await fs.rename(temp, target);
        } catch (error) {
            await fs.rm(temp, { force: true }).catch((): undefined => undefined);
            throw error;
        } finally {
            if (note) await fs.rm(note, { force: true }).catch((): undefined => undefined);
        }
    }

    /**
     * `<name>.svpart-<random>` beside `target`, its name cut where it would pass `NAME_MAX`: a name
     * that is long already must still have a temporary twin the disk accepts.
     */
    private tempFor(target: string): { temp: string; tail: string } {
        const hex = randomBytes(4).toString('hex');
        const tail = `.svpart-${hex}`;
        let name = path.basename(target);
        const fits = (candidate: string) => this.platform === 'win32'
            ? candidate.length <= NAME_MAX
            : Buffer.byteLength(candidate) <= NAME_MAX;
        // By code point, so a cut never splits a surrogate pair.
        const points = [...name];
        while (points.length && !fits(points.join('') + tail)) points.pop();
        name = points.join('');
        // Security: `name` is the target's own base name, cut shorter, and `target` is a path main checked.
        return { temp: path.join(path.dirname(target), name + tail), tail: hex }; // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
    }

    /** Notes `temp` in the journal until its write ends; undefined where there is none, or it cannot be written. */
    private async note(hex: string, temp: string): Promise<string | undefined> {
        if (!this.journal) return undefined;
        try {
            // Security: `hex` is eight hex digits made here.
            const note = path.join(this.journal, `${hex}.txt`); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
            await fs.writeFile(note, temp, { flag: 'wx' });
            return note;
        } catch {
            return undefined;
        }
    }

    /**
     * Removes what writes left when the app or the computer stopped mid-write: each temporary file
     * the journal still names, untouched for an hour (a write in progress, of another instance,
     * touches its file as it goes). Anything it cannot read or remove stays.
     */
    private async sweep(): Promise<void> {
        if (!this.journal) return;
        const journal = this.journal;
        // Made here, once, before the first note is written into it.
        await fs.mkdir(journal, { recursive: true }).catch((): undefined => undefined);
        const notes = await fs.readdir(journal).catch((): string[] => []);
        const now = Date.now();
        await Promise.all(notes.filter(name => JOURNAL_ENTRY.test(name)).map(async name => {
            // Security: `name` is an entry `readdir` listed in the app's own journal, matched above.
            const note = path.join(journal, name); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
            const temp = await fs.readFile(note, 'utf8').catch((): undefined => undefined);
            // The note's own name is the temporary file's tail: a note never names another file.
            if (temp && temp.endsWith(`.svpart-${name.slice(0, 8)}`) && path.isAbsolute(temp)) {
                const stats = await fs.lstat(temp).catch((): undefined => undefined);
                if (stats && !stats.isFile()) return;
                if (stats && now - stats.mtimeMs <= STALE_TEMP_MS) return;
                if (stats) await fs.rm(temp, { force: true }).catch((): undefined => undefined);
            }
            await fs.rm(note, { force: true }).catch((): undefined => undefined);
        }));
    }

    private async pour(source: Readable, temp: string, onBytes?: OnBytes, signal?: AbortSignal): Promise<number> {
        let written = 0;
        await pipeline(source, countBytes(read => { written = read; onBytes?.(read); }),
            createWriteStream(temp, { flags: 'wx' }), { signal });
        return written;
    }

    /** Best effort: the mark is an NTFS alternate stream, which other file systems do not have. */
    private async mark(file: string): Promise<void> {
        if (this.platform !== 'win32') return;
        await fs.writeFile(`${file}:Zone.Identifier`, ZONE_MARK).catch((): undefined => undefined);
    }

    /** Keeps a mark `from` carries on the file that replaces it, as a copy in Explorer would. */
    private async carryMark(from: string, to: string): Promise<void> {
        if (this.platform !== 'win32') return;
        const mark = await fs.readFile(`${from}:Zone.Identifier`).catch((): undefined => undefined);
        if (mark) await fs.writeFile(`${to}:Zone.Identifier`, mark).catch((): undefined => undefined);
    }
}
