import { Injectable } from '@angular/core';
import { AnonymousProbe, PROBE_TIMEOUT_MS, ProbeAnswer } from '../anonymous-probe';

/**
 * `fetch(url, { credentials: 'omit', cache: 'no-store', redirect: 'manual', headers,
 * signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) })`, reading `response.status` and, when it is
 * non-zero, `etag`/`content-range`/`content-type` off `response.headers` — never the body. An
 * extension page holding the host permission the connection already required is not subject to
 * CORS, which is what makes the answer honest.
 *
 * `redirect: 'manual'` on a browser `fetch` produces an **opaque-redirect** response for a
 * `3xx` — `status: 0`, no headers, indistinguishable from any other browser-refused answer —
 * so a redirected probe reads `unknown` / `blocked` here rather than `unknown` / `status`; it
 * is still never followed and never `private`.
 *
 * A rejection maps to `timeout` when the timeout signal is what fired; every other rejection —
 * a CORS block, DNS, TLS, a reset connection — is one indistinguishable `TypeError` through
 * `fetch`, so this concrete reports `blocked` for all of them and can never produce `network`.
 */
@Injectable()
export class ExtensionAnonymousProbe extends AnonymousProbe {
    readonly available = true;

    async get(url: string, headers?: Record<string, string>, signal?: AbortSignal): Promise<ProbeAnswer> {
        try {
            const response = await fetch(url, {
                credentials: 'omit',
                cache: 'no-store',
                redirect: 'manual',
                headers,
                // Whichever fires first: the caller's own signal (unsubscription, a deleted
                // connection) stops the request exactly as promptly as the timeout does.
                signal: AbortSignal.any([AbortSignal.timeout(PROBE_TIMEOUT_MS), ...(signal ? [signal] : [])]),
            });
            if (response.type === 'opaqueredirect' || response.status === 0) {
                return { status: 0, failure: 'blocked' };
            }
            const answer: ProbeAnswer = { status: response.status };
            const etag = response.headers.get('etag');
            const contentRange = response.headers.get('content-range');
            const contentType = response.headers.get('content-type');
            if (etag !== null) answer.etag = etag;
            if (contentRange !== null) answer.contentRange = contentRange;
            if (contentType !== null) answer.contentType = contentType;
            // The headers are everything this reads, so stop the body rather than leaving it to
            // garbage collection. `Range: bytes=0-0` is a request, not a guarantee: an
            // S3-compatible provider that ignores it answers 200 with the whole object, and a
            // save-time run over several public objects would otherwise hold those transfers
            // open for as long as it takes the collector to notice. Cancelling is best effort —
            // a body already errored or locked rejects, and that is not a probe outcome.
            void response.body?.cancel().catch(() => undefined);
            return answer;
        } catch (err) {
            // A fired AbortSignal.timeout() rejects with a DOMException named 'TimeoutError'
            // (verified against this runtime — not 'AbortError', which is what an
            // AbortController.abort() produces). Checked for both, since a future edit may
            // abort through a controller too, and either genuinely means "we gave up waiting".
            const name = err instanceof Error ? err.name : undefined;
            const failure = name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'blocked';
            return { status: 0, failure };
        }
    }
}
