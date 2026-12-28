import { promises as fs } from 'fs';
import type { FileHandle } from 'fs/promises';
import path from 'path';
import { Readable } from 'stream';
import { ReadTokens, SVFILE_SCHEME, TokenFile } from './read-tokens';

/** Electron's privileges for `svfile:`, in the app's one `registerSchemesAsPrivileged` call (viewer-protocol.ts). */
export const SVFILE_PRIVILEGED = {
    scheme: SVFILE_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true },
};

/**
 * Every response carries these. A token is a bearer capability, so any origin may read what it
 * serves: the page is file://, which makes every fetch here cross-origin. The AVI player and
 * `readHead` read the range headers, which are exposed.
 */
const CORS = {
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

/** Reads a span of an open file as a web stream, which closes the handle when it ends. */
function streamOf(handle: FileHandle, span?: Span): ReadableStream<Uint8Array> {
    return Readable.toWeb(handle.createReadStream({ ...(span ?? {}), autoClose: true })) as ReadableStream<Uint8Array>;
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

export interface SvfileDeps {
    tokens: ReadTokens;
    /** Where a token's file is now, or undefined for a root there is none of. */
    locate(file: TokenFile): string | undefined;
}

/**
 * Answers an `svfile:` request. Electron 45's `net.fetch` of a `file:` URL applies a Range but
 * answers 200 with no `Content-Range`, which a `<video>` cannot seek through, so the span is read
 * here and answered 206.
 */
export async function svfileResponse(request: Request, deps: SvfileDeps): Promise<Response> {
    if (request.method === 'OPTIONS') {
        return new Response(null, {
            status: 204,
            headers: { ...CORS, 'Access-Control-Allow-Methods': 'GET, HEAD', 'Access-Control-Allow-Headers': 'Range' },
        });
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') return answer(405);
    const use = deps.tokens.use(request.url);
    if (!use) return answer(404);
    let handed = false;
    let handle: FileHandle | undefined;
    try {
        const file = deps.locate(use.file);
        if (file === undefined) return answer(404);
        // Main opens and reads the bytes itself, as `net.fetch` would have: a dead network drive can
        // hold one of main's libuv threads here (spec § 12.1 keeps listing and stat out of main).
        // Opened before any header goes out, so a locked or refused file answers its own status
        // rather than failing as a network error on the first read of the body.
        try {
            handle = await fs.open(file, 'r');
        } catch (error) {
            return answer(statusOfOpen((error as NodeJS.ErrnoException)?.code));
        }
        const stats = await handle.stat();
        if (!stats.isFile()) return answer(404);
        const size = stats.size;
        const range = rangeOf(request.headers.get('Range'), size);
        const type = TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
        const common = { ...CORS, 'Accept-Ranges': 'bytes', 'Content-Type': type, 'Cache-Control': 'no-store' };
        if (range === 'unsatisfiable') {
            return answer(416, { ...common, 'Content-Range': `bytes */${size}` });
        }
        const span = range === 'whole' ? undefined : range;
        const length = span ? span.end - span.start + 1 : size;
        const headers = {
            ...common,
            'Content-Length': String(length),
            ...(span ? { 'Content-Range': `bytes ${span.start}-${span.end}/${size}` } : {}),
        };
        const status = span ? 206 : 200;
        if (request.method === 'HEAD' || length === 0) return new Response(null, { status, headers });
        // A whole file is read to the size its Content-Length states, not to wherever its end has
        // moved since: a log another program appends to would otherwise overrun the length.
        const body = endingWith(streamOf(handle, span ?? { start: 0, end: size - 1 }), use.ended);
        handed = true;
        return new Response(body, { status, headers });
    } finally {
        if (!handed) {
            await handle?.close().catch((): undefined => undefined);
            use.ended();
        }
    }
}

function answer(status: number, headers: Record<string, string> = { ...CORS }): Response {
    return new Response(null, { status, headers });
}

/** `body`, calling `ended` once it has been read to its end, failed or was cancelled. */
export function endingWith(body: ReadableStream<Uint8Array>, ended: () => void): ReadableStream<Uint8Array> {
    const reader = body.getReader();
    return new ReadableStream<Uint8Array>({
        async pull(controller) {
            try {
                const { done, value } = await reader.read();
                if (done) {
                    ended();
                    controller.close();
                } else {
                    controller.enqueue(value);
                }
            } catch (error) {
                ended();
                controller.error(error);
            }
        },
        async cancel(reason) {
            ended();
            await reader.cancel(reason).catch((): undefined => undefined);
        },
    });
}
