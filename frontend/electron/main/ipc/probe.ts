import { Channels } from '../../shared/ipc-channels';
import type { IpcRegistrar } from './caller';

/** What the probe answers with. Duplicated in the sandboxed preload, which can import nothing. */
export interface ProbeAnswer {
    status: number;
    etag?: string;
    contentRange?: string;
    contentType?: string;
    failure?: 'blocked' | 'timeout' | 'network';
}

export type FetchLike = (url: string, init: Record<string, unknown>) => Promise<{
    status: number;
    headers: { get(name: string): string | null };
    // Declared so the handler can stop it; see the cancel call in `registerProbeHandlers`. Optional
    // because a test double has no body to offer and should not have to invent one.
    body?: { cancel(): Promise<void> } | null;
}>;

const PROBE_TIMEOUT_MS = 5000;

const ALLOWED_SCHEMES = new Set(['http:', 'https:']);

/**
 * True only for a URL this channel is willing to ask. The renderer is trusted, but this
 * channel is otherwise a general fetch primitive reachable from it, and refusing every scheme
 * but http/https is what keeps it from becoming a file reader. A malformed URL refuses too.
 */
function isProbeable(url: string): boolean {
    try {
        return ALLOWED_SCHEMES.has(new URL(url).protocol);
    } catch {
        return false;
    }
}

/** Only the three headers the verdict needs, and only when the response actually carried them. */
function readAnswer(response: { status: number; headers: { get(name: string): string | null } }): ProbeAnswer {
    const answer: ProbeAnswer = { status: response.status };
    const etag = response.headers.get('etag');
    const contentRange = response.headers.get('content-range');
    const contentType = response.headers.get('content-type');
    if (etag !== null) answer.etag = etag;
    if (contentRange !== null) answer.contentRange = contentRange;
    if (contentType !== null) answer.contentType = contentType;
    return answer;
}

/**
 * One unsigned request, and nothing else. It returns a status and three headers: no body, no
 * final URL, no other header. The renderer is trusted, but this channel is otherwise a general
 * fetch primitive reachable from it, so it refuses every scheme but http and https — and,
 * because it never follows a redirect, that guard covers the only request it ever makes.
 *
 * Resolves for every outcome, never rejects: a probe that does not complete must read `unknown`
 * downstream, never `private` (see `bucket-exposure.ts`'s `refusalOrStatus`), which is why every
 * failure lands in `{ status: 0, failure }` rather than an error the caller would have to
 * remember to catch.
 *
 * `id` is the renderer's own correlation id, not this process's: `ipcRenderer.invoke` carries no
 * cancellation of its own, so a caller that wants to stop waiting — a subscriber that
 * unsubscribed, a connection deleted mid-check — sends it separately over `Channels.ProbeCancel`
 * (see the desktop `AnonymousProbe` concrete), and `inFlight` is what turns that message into the
 * right request's `AbortController`.
 */
export function registerProbeHandlers(
    ipc: IpcRegistrar,
    fetchImpl: FetchLike,
    timeoutMs: number = PROBE_TIMEOUT_MS,
): void {
    const inFlight = new Map<string, AbortController>();

    ipc.on(Channels.ProbeCancel, (_event, id: string) => {
        inFlight.get(id)?.abort();
    });

    ipc.handle(Channels.ProbeGet, async (
        _event, id: string, url: string, headers?: Record<string, string>,
    ): Promise<ProbeAnswer> => {
        if (!isProbeable(url)) {
            return { status: 0, failure: 'blocked' };
        }
        const controller = new AbortController();
        inFlight.set(id, controller);
        try {
            const response = await fetchImpl(url, {
                credentials: 'omit',
                redirect: 'manual',
                cache: 'no-store',
                headers,
                // Whichever fires first: the timeout, or the renderer giving up on the answer.
                signal: AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs)]),
            });
            const answer = readAnswer(response);
            // The headers are everything this returns, so stop the body rather than leaving it to
            // garbage collection. `Range: bytes=0-0` is a request, not a guarantee: a provider
            // that ignores it answers 200 with the whole object, and a run over several public
            // objects would otherwise hold those transfers open. Best effort — a body already
            // errored or locked rejects, and that is not a probe outcome.
            void response.body?.cancel().catch((): undefined => undefined);
            return answer;
        } catch (err) {
            // AbortSignal.timeout() rejects with a `TimeoutError` DOMException, NOT `AbortError`
            // — verified against Node's native fetch (Node 22.22.2) and documented as the same
            // abort-reason behaviour for Electron's net.fetch. `AbortError` is what `controller`'s
            // own abort() produces, whether the timeout raced it there via AbortSignal.any or the
            // renderer's cancel message did — either one genuinely means "we stopped waiting".
            const failure = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')
                ? 'timeout'
                : 'network';
            return { status: 0, failure };
        } finally {
            inFlight.delete(id);
        }
    });
}
