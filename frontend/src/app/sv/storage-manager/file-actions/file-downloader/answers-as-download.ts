/** Long enough for a slow server's first byte; past it the page reads the file itself. */
const ANSWER_MS = 15_000;

/**
 * Whether a click on `link` starts a download: the storage accepts it and calls the answer an
 * attachment. A click on any other link would save an error page under the file's name or, on a host
 * the extension has no grant for, replace the app with it. Some S3-compatible servers refuse signed links or ignore `response-content-disposition`. The same
 * request the click makes, dropped once its headers are in.
 */
export async function answersAsDownload(link: string): Promise<boolean> {
    const dropped = new AbortController();
    try {
        const response = await fetch(link, {
            cache: 'no-store', credentials: 'omit', signal: AbortSignal.any([dropped.signal, AbortSignal.timeout(ANSWER_MS)]),
        });
        return response.ok && /^\s*attachment\b/i.test(response.headers.get('Content-Disposition') ?? '');
    } catch {
        return false;
    } finally {
        dropped.abort();
    }
}
