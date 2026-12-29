import { promises as fs } from 'fs';
import type { FileHandle } from 'fs/promises';
import path from 'path';
import { ChunkPort, pumpTo, STALLED_BODY_MS } from './read-stream';

/**
 * Every response carries these. A token is a bearer capability, so any origin may read what it
 * serves: the page is file://, which makes every fetch here cross-origin. The AVI player and
 * `readHead` read the range headers, which are exposed.
 */
export const CORS = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Expose-Headers': 'Content-Range, Content-Length, Accept-Ranges',
} as const;

const TYPES: Readonly<Record<string, string>> = {
    '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.webm': 'video/webm', '.ogv': 'video/ogg', '.mov': 'video/quicktime',
    '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.wav': 'audio/wav', '.ogg': 'audio/ogg',
    '.oga': 'audio/ogg', '.opus': 'audio/ogg', '.flac': 'audio/flac', '.weba': 'audio/webm',
    '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
    '.avif': 'image/avif', '.bmp': 'image/bmp', '.ico': 'image/x-icon',
    '.pdf': 'application/pdf',
};

/** A byte span, both ends included. */
export interface Span {
    start: number;
    end: number;
}

/**
 * The span a `Range` header asks of a file of `size` bytes: one span (`bytes=a-b`, `a-`, `-n`),
 * `'whole'` for no header or one this does not serve (several spans, another unit), or
 * `'unsatisfiable'` for a span outside the file.
 */
export function rangeOf(header: string | null, size: number): Span | 'whole' | 'unsatisfiable' {
    const match = header ? /^bytes=(\d*)-(\d*)$/.exec(header.trim()) : null;
    if (!match || (match[1] === '' && match[2] === '')) return 'whole';
    if (match[1] === '') {
        const suffix = Number(match[2]);
        if (suffix === 0 || size === 0) return 'unsatisfiable';
        return { start: Math.max(0, size - suffix), end: size - 1 };
    }
    const start = Number(match[1]);
    const end = match[2] === '' ? size - 1 : Math.min(Number(match[2]), size - 1);
    if (start >= size || end < start) return 'unsatisfiable';
    return { start, end };
}

/**
 * The status for a file that could not be opened, so the page can tell gone from locked from
 * refused: a file another program holds (common on Windows) is 423, not a dropped connection.
 */
function statusOfOpen(code: unknown): number {
    switch (code) {
        case 'ENOENT': case 'ENOTDIR': case 'EISDIR': return 404;
        case 'EACCES': case 'EPERM': return 403;
        case 'EBUSY': return 423;
        default: return 500;
    }
}

/** What the disk process answers main for one `svfile:` request; the body follows on its port. */
export interface ReadHead {
    status: number;
    headers: Record<string, string>;
    /** Whether bytes follow on the port. Without them the port is closed. */
    body: boolean;
}

export interface ReadRequest {
    path: string;
    range: string | null;
    method: 'GET' | 'HEAD';
}

/**
 * One `svfile:` response, in the disk process (spec § 12.1): the file is opened and its span read
 * here, so a dead network drive holds one of this process's threads, never main's. Opened before
 * the head is answered, so a locked or refused file answers its own status rather than failing
 * as a network error on the first read of the body. Electron 45's `net.fetch` of a `file:` URL
 * applies a Range but answers 200 with no `Content-Range`, which a `<video>` cannot seek through,
 * so the span is read here and answered 206.
 *
 * A whole file is read to the size its Content-Length states, not to wherever its end has moved
 * since: a log another program appends to would otherwise overrun the length.
 */
export async function openRead(request: ReadRequest, port: ChunkPort | undefined,
                               stalledMs = STALLED_BODY_MS): Promise<ReadHead> {
    let handle: FileHandle | undefined;
    let handed = false;
    try {
        try {
            handle = await fs.open(request.path, 'r');
        } catch (error) {
            return { status: statusOfOpen((error as NodeJS.ErrnoException)?.code), headers: { ...CORS }, body: false };
        }
        const stats = await handle.stat();
        if (!stats.isFile()) return { status: 404, headers: { ...CORS }, body: false };
        const size = stats.size;
        const range = rangeOf(request.range, size);
        const type = TYPES[path.extname(request.path).toLowerCase()] ?? 'application/octet-stream';
        const common = { ...CORS, 'Accept-Ranges': 'bytes', 'Content-Type': type, 'Cache-Control': 'no-store' };
        if (range === 'unsatisfiable') {
            return { status: 416, headers: { ...common, 'Content-Range': `bytes */${size}` }, body: false };
        }
        const span = range === 'whole' ? undefined : range;
        const length = span ? span.end - span.start + 1 : size;
        const headers = {
            ...common,
            'Content-Length': String(length),
            ...(span ? { 'Content-Range': `bytes ${span.start}-${span.end}/${size}` } : {}),
        };
        const status = span ? 206 : 200;
        if (request.method === 'HEAD' || length === 0 || !port) return { status, headers, body: false };
        const from = span ?? { start: 0, end: size - 1 };
        const source = handle.createReadStream({ ...from, autoClose: true, highWaterMark: 256 * 1024 });
        handed = true;
        void pumpTo(port, source, stalledMs);
        return { status, headers, body: true };
    } finally {
        if (!handed) {
            port?.close();
            await handle?.close().catch((): undefined => undefined);
        }
    }
}
