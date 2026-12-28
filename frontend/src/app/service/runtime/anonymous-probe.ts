export interface ProbeAnswer {
    /** The HTTP status, or 0 when nothing came back — including a redirect the target could
     *  only see as opaque (see the extension concrete, below). */
    status: number;
    /** Response headers the verdict needs to corroborate a `200`/`206` (§1). Absent when
     *  `status` is 0. */
    etag?: string;
    contentRange?: string;
    contentType?: string;
    /** Set when, and only when, `status` is 0. */
    failure?: 'blocked' | 'timeout' | 'network';
}

/** No probe waits longer than this before its concrete reports `timeout`. */
export const PROBE_TIMEOUT_MS = 5000;

export abstract class AnonymousProbe {
    /**
     * GET `url` with no credentials, no cookies, no Authorization header and no redirect
     * following, and answer with the status and the three response headers the verdict needs.
     * The body is never read and never returned.
     *
     * Resolves for every outcome: a rejected promise is a bug in a concrete, because a caller
     * that has to catch would be one `catch` away from reading a failure as a private bucket.
     *
     * `signal`, when given and already aborted or later fired, stops the underlying request
     * promptly rather than leaving it to run to completion after its caller has stopped
     * listening — a subscriber that unsubscribed, a connection that was deleted mid-check. Still
     * resolves rather than rejects: an abort reads the same as any other `unknown` reading, never
     * as an error the caller would have to remember to catch.
     */
    abstract get(url: string, headers?: Record<string, string>, signal?: AbortSignal): Promise<ProbeAnswer>;

    /**
     * False when this target cannot ask anonymously at all. Callers test this first and report
     * `unsupported` rather than calling `get`, so a structurally impossible probe is never
     * mistaken for a bucket that refused.
     */
    abstract readonly available: boolean;
}
