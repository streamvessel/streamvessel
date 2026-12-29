import { CORS, ReadHead, ReadRequest } from './disk-reads';
import { ChunkPort, streamFromPort } from './read-stream';
import { ReadTokens, SVFILE_SCHEME, TokenFile } from './read-tokens';

/** Electron's privileges for `svfile:`, in the app's one `registerSchemesAsPrivileged` call (viewer-protocol.ts). */
export const SVFILE_PRIVILEGED = {
    scheme: SVFILE_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true },
};

export interface SvfileDeps {
    tokens: ReadTokens;
    /** Where a token's file is now, or undefined for a root there is none of. */
    locate(file: TokenFile): string | undefined;
    /**
     * Opens and reads the file in the disk process: its head, and the body as a stream from
     * there. A body calls `ended` once it is read to its end, fails or is cancelled.
     */
    read(request: ReadRequest, ended: () => void): Promise<{ head: ReadHead; body?: ReadableStream<Uint8Array> }>;
}

/**
 * Answers an `svfile:` request. Main checks the token and finds the file; the disk process opens
 * it and reads the span (`disk-reads.ts`), so no file of the user's is read in main.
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
    try {
        const file = deps.locate(use.file);
        if (file === undefined) return answer(404);
        const { head, body } = await deps.read(
            { path: file, range: request.headers.get('Range'), method: request.method },
            use.ended);
        handed = !!body;
        return new Response(body ?? null, { status: head.status, headers: head.headers });
    } catch {
        // The disk process restarted, or could not be reached: as a file that could not be read.
        return answer(500);
    } finally {
        if (!handed) use.ended();
    }
}

function answer(status: number, headers: Record<string, string> = { ...CORS }): Response {
    return new Response(null, { status, headers });
}

/**
 * `SvfileDeps.read` over one port per body: `channel` makes a pair, main keeping `mine` and
 * `open` handing `theirs` to the disk process with the request. A HEAD takes no port.
 */
export function readerOver<Theirs>(
    channel: () => { mine: ChunkPort; theirs: Theirs },
    open: (request: ReadRequest, theirs: Theirs | undefined) => Promise<ReadHead>,
): SvfileDeps['read'] {
    return async (request, ended) => {
        if (request.method === 'HEAD') return { head: await open(request, undefined) };
        const { mine, theirs } = channel();
        // Listening before the disk process can answer on it, so no chunk is missed.
        const body = streamFromPort(mine, ended);
        try {
            const head = await open(request, theirs);
            if (head.body) return { head, body };
            await body.cancel().catch((): undefined => undefined);
            return { head };
        } catch (error) {
            await body.cancel().catch((): undefined => undefined);
            throw error;
        }
    };
}
