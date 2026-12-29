import { mkdir, open, unlink } from 'fs/promises';
import path from 'path';
import { Readable, Transform } from 'stream';
import { pipeline } from 'stream/promises';
import type { ReadableStream as WebReadableStream } from 'stream/web';
import { Channels } from '../../shared/ipc-channels';
import type { IpcRegistrar } from './caller';

export type DownloadFetch = (url: string, init?: { signal?: AbortSignal }) => Promise<{
    ok: boolean;
    status: number;
    body: ReadableStream<Uint8Array> | null;
}>;

const ALLOWED_SCHEMES = new Set(['http:', 'https:']);

/** How many "name (n).ext" a save tries before it gives up on a crowded folder. */
const MAX_NUMBERED = 1000;

/**
 * One path segment as Windows will take it, the renderer's `localName` repeated here because this
 * channel must not trust the path it is handed: no separators or characters Windows refuses, no
 * trailing dots or spaces, and no device name (`CON`, `LPT1.txt`), which opens the device rather
 * than a file. `.`, `..` and an empty segment refuse rather than being renamed, since none of them
 * comes from a real listing.
 */
export function safeSegment(segment: string): string {
    if (segment === '' || segment === '.' || segment === '..') {
        throw new Error(`Refusing the path segment "${segment}".`);
    }
    const name = segment.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/[. ]+$/, '') || 'download';
    return /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name) ? `_${name}` : name;
}

/**
 * Where `relPath` lands under `root`: each segment made safe, and the result checked to still be
 * inside `root`, which is what keeps this channel from writing anywhere else on the disk.
 */
export function targetPath(root: string, relPath: string): string {
    // Security: every segment is made safe, and the result is checked to sit inside `root` below.
    const target = path.resolve(root, ...relPath.split('/').map(safeSegment)); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
    const inside = path.relative(root, target);
    if (inside === '' || inside.split(path.sep)[0] === '..' || path.isAbsolute(inside)) {
        throw new Error('Refusing a path outside the download folder.');
    }
    return target;
}

/** `photo.jpg`, then `photo (1).jpg`, `photo (2).jpg`…, as Chrome numbers a download. */
export function numberedName(file: string, n: number): string {
    if (n === 0) return file;
    const ext = path.extname(file);
    return `${file.slice(0, file.length - ext.length)} (${n})${ext}`;
}

/**
 * Saves a file into the user's Downloads folder by relative path, making its folders on the way:
 * the desktop `DownloadsFolder`. A file already there is kept and the new one numbered, which the
 * exclusive open (`wx`) decides on the disk itself, so two saves of one name at once cannot both
 * take it.
 *
 * `source` is a link the main process fetches (http/https only, so the channel cannot read local
 * files), or the bytes themselves for what the renderer holds only in memory: a `blob:` link of
 * the renderer's means nothing here. The fetch streams to disk; nothing of the body passes through
 * the renderer. A file half written when the transfer fails is removed, so a failure leaves nothing
 * behind that looks like a download.
 */
export function registerDownloadsHandlers(
    ipc: IpcRegistrar,
    downloadsDir: () => string,
    fetchImpl: DownloadFetch,
): void {
    ipc.handle(Channels.DownloadsSave, async (_event, source: string | Uint8Array, relPath: string): Promise<void> => {
        if (typeof relPath !== 'string') throw new Error('Refusing a download without a path.');
        const target = targetPath(downloadsDir(), relPath);
        await writeNew(source, target, fetchImpl);
    });
}

export interface WriteOptions {
    /** Stops the transfer; what was written is removed, as after any failure. */
    signal?: AbortSignal;
    /** Hears the running total of the bytes read, once per chunk. */
    onBytes?: (written: number) => void;
}

/** Writes `source` to `target`, or beside it numbered when that name is taken. Answers with the path written. */
export async function writeNew(source: string | Uint8Array, target: string, fetchImpl: DownloadFetch,
                               { signal, onBytes }: WriteOptions = {}): Promise<string> {
    const body = await sourceBody(source, fetchImpl, signal);
    let opened: Awaited<ReturnType<typeof openFree>>;
    try {
        await mkdir(path.dirname(target), { recursive: true });
        opened = await openFree(target);
    } catch (err) {
        if (!(body instanceof Uint8Array)) void body.cancel().catch((): undefined => undefined);
        throw err;
    }
    const { file, written } = opened;
    try {
        // Made a Node stream only here, as it is piped: one made earlier would raise a transfer
        // error while the folder is being made, with nothing yet listening for it.
        const readable = body instanceof Uint8Array
            ? Readable.from([body])
            : Readable.fromWeb(body as WebReadableStream<Uint8Array>);
        await pipeline(onBytes ? [readable, countBytes(onBytes), file.createWriteStream()]
            : [readable, file.createWriteStream()], { signal });
    } catch (err) {
        // Closed first: Windows will not delete a file that is still open.
        await file.close().catch((): undefined => undefined);
        await unlink(written).catch((): undefined => undefined);
        throw err;
    }
    return written;
}

export function countBytes(onBytes: (read: number) => void): Transform {
    let read = 0;
    return new Transform({
        transform(chunk: Uint8Array, _encoding, done) {
            read += chunk.byteLength;
            onBytes(read);
            done(null, chunk);
        },
    });
}

async function sourceBody(
    source: string | Uint8Array,
    fetchImpl: DownloadFetch,
    signal?: AbortSignal,
): Promise<Uint8Array | ReadableStream<Uint8Array>> {
    if (source instanceof Uint8Array) return source;
    let scheme: string;
    try {
        scheme = new URL(source).protocol;
    } catch {
        scheme = '';
    }
    if (!ALLOWED_SCHEMES.has(scheme)) throw new Error('Refusing a download that is not an http or https link.');
    const response = await fetchImpl(source, { signal });
    if (!response.ok || !response.body) {
        void response.body?.cancel().catch((): undefined => undefined);
        throw new Error(`The download failed (HTTP ${response.status}).`);
    }
    return response.body;
}

async function openFree(target: string) {
    const dir = path.dirname(target);
    const name = path.basename(target);
    for (let n = 0; n < MAX_NUMBERED; n++) {
        // Security: `written` sits beside the target, which `targetPath` confined to Downloads.
        const written = path.join(dir, numberedName(name, n)); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
        try {
            return { file: await open(written, 'wx'), written }; // nosec
        } catch (err) {
            if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
        }
    }
    throw new Error(`Too many files named ${name} already.`);
}
