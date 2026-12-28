import { getPatcher } from 'webdav';

/**
 * Repairs one shape of multistatus the `webdav` library cannot read.
 *
 * RFC 4918 § 14.24 lets a `<response>` carry EITHER a `<propstat>` or a response-level
 * `<status>`, and servers use the second form for a member the principal may not stat —
 * a Nextcloud folder holding one file the account cannot read, an Apache `mod_dav` share
 * with a 403 member. The library's `normaliseResponse` sets `propstat` only when `status`
 * is absent (tools/dav.js), and `getDirectoryFiles` then destructures
 * `item.propstat.prop` unconditionally (operations/directoryContents.js).
 *
 * The result is a `TypeError` with no `.status` and no `.response`, which nothing
 * downstream recognises: the folder, and every readable row in it, becomes permanently
 * "Could not load this folder.", and a bucket search over the connection aborts there and
 * loses the rest of the tree.
 *
 * Dropping the row is what the user wants and what the spec means — the member could not
 * be stat'd, so there is nothing to show for it — and it is strictly less lossy than
 * failing the listing.
 */

/**
 * Removes every `<response>` that carries a response-level `<status>` and no `<propstat>`.
 *
 * DOM, not a regex: namespace prefixes are the server's choice (`d:`, `D:`, none at all),
 * hrefs contain `<` as `&lt;`, and a regex over either has to be wrong somewhere.
 * Returns the input unchanged if it does not parse — the library's own error is then a
 * better one than anything this could raise.
 */
export function dropUnstattableRows(xml: string): string {
    let doc: Document;
    try {
        doc = new DOMParser().parseFromString(xml, 'application/xml');
    } catch {
        return xml;
    }
    if (doc.getElementsByTagName('parsererror').length) {
        return xml;
    }
    const responses = Array.from(doc.getElementsByTagNameNS('DAV:', 'response'));
    const unstattable = responses.filter(r =>
        childNamed(r, 'status') && !childNamed(r, 'propstat'));
    if (!unstattable.length) {
        return xml;
    }
    // Leaving nothing behind is not a repair: with no <response> at all the library's
    // normaliseResult synthesises one undefined entry and getDirectoryFiles destructures
    // it, raising the very TypeError this function exists to prevent — and with a worse
    // message, because the listing would then look empty rather than broken. A server that
    // cannot stat even the collection itself is a failure the library should report.
    if (unstattable.length === responses.length) {
        return xml;
    }
    unstattable.forEach(r => r.parentNode?.removeChild(r));
    return new XMLSerializer().serializeToString(doc);
}

/**
 * The members a 207 reports a non-2xx status for. Empty when everything succeeded, and
 * NULL when the body could not be read at all.
 *
 * The three outcomes are distinct on purpose. `dropUnstattableRows` can fall back to
 * "return the XML unchanged and let the library raise", which is safe; here the
 * equivalent fallback would be "declare the delete complete", which is the one thing a
 * 207 guarantees is not true — the whole meaning of that status is that the outcome was
 * not uniform. So an unreadable body is null and the caller fails on it.
 *
 * DELETE, MOVE and COPY on a collection answer 207 for a PARTIAL failure — some members
 * done, some refused — and the library treats that as success: `handleResponseCode` only
 * throws at status >= 400, and `deleteFile` discards the response entirely. So a delete the
 * server partly refused reports clean, over files still sitting there.
 *
 * The 2xx rows are the interesting omission. RFC 4918 § 9.6.1 says a member that succeeded
 * need not be listed at all, so a 207 naming only failures is the common shape — but a
 * server that lists everything must not be read as having failed at everything.
 */
export function refusedMembers(xml: string): string[] | null {
    let doc: Document;
    try {
        doc = new DOMParser().parseFromString(xml, 'application/xml');
    } catch {
        return null;
    }
    if (doc.getElementsByTagName('parsererror').length) {
        return null;
    }
    return Array.from(doc.getElementsByTagNameNS('DAV:', 'response'))
        .filter(r => !succeeded(statusOf(r)))
        .map(r => hrefOf(r))
        .filter(Boolean);
}

/** A response-level status, which is the form a partial failure takes. Absent means the
 *  row carries propstat instead — a listing shape, not a failure. */
function statusOf(response: Element): string | null {
    const status = Array.from(response.children).find(c => c.localName === 'status');
    return status ? status.textContent ?? '' : null;
}

function succeeded(status: string | null): boolean {
    if (status === null) {
        return true;
    }
    // "HTTP/1.1 424 Failed Dependency" — the code is the one token that is three digits.
    const code = /\b([1-5]\d\d)\b/.exec(status);
    return !!code && code[1].startsWith('2');
}

function hrefOf(response: Element): string {
    const href = Array.from(response.children).find(c => c.localName === 'href');
    return (href?.textContent ?? '').trim();
}

/** Direct children only: a `<propstat>` holds a `<status>` of its own, which is the normal
 *  form and must not make a row look unstattable. */
function childNamed(response: Element, local: string): boolean {
    return Array.from(response.children).some(c => c.localName === local);
}

/**
 * Installs this app's policy for every request the `webdav` library makes: the multistatus
 * repair below, and `credentials: 'omit'`.
 *
 * It DELEGATES to whatever fetch the patcher already holds rather than calling the global
 * one, and that is not a detail: the patcher is a page-wide singleton, so a spec that
 * stubs fetch and then constructs the service would otherwise have its stub replaced and
 * reach the real network. Delegating makes the order stop mattering — a stub installed
 * first is wrapped and still answers, and one installed afterwards replaces the wrapper,
 * which is what a spec exercising the unrepaired library wants.
 *
 * There is deliberately NO idempotency guard, because the patcher cannot support one:
 * `HotPatcher.get` returns a fresh `sequence(...)` closure on every call rather than the
 * function that was patched, so a marker set on the wrapper is never readable back. An
 * earlier version carried exactly that guard and it was unreachable dead code asserting a
 * property it did not have.
 *
 * Wrapping twice is harmless instead of prevented: each layer reads the body once and
 * hands back a fresh Response, so the outer layer reads the inner layer's copy, and the
 * repair is idempotent on the bytes. Layers cannot accumulate in the app either — the only
 * caller is WebDavClientService's constructor, and that service is `providedIn: 'root'`.
 *
 * What it must NOT do is keep the closure `get` hands back. `sequence` drains its own
 * method array with `shift()` INSIDE the returned function, so that closure is good for
 * exactly one call: on the second it skips the loop and returns its first argument, the
 * URL string. Awaiting a string yields a string, `status` is undefined so the 207 gate
 * passes it straight through, and the library dies on `response.text is not a function` —
 * every request after the first, permanently. The functions themselves are what is kept
 * here instead, and they are re-folded per call.
 */
/**
 * The functions registered for a key, read off the registry rather than through `get`.
 *
 * `configuration` is hot-patcher's own documented accessor; the shape under it is one
 * entry per key holding a `methods` array, which `patch` replaces and `patch(…, {chain})`
 * appends to. Copied, because the array is the live one the patcher goes on mutating.
 */
function patchedMethods(patcher: ReturnType<typeof getPatcher>,
                        key: string): ((...args: any[]) => any)[] {
    const registry = (patcher as any)?.configuration?.registry ?? {};
    return [...(registry[key]?.methods ?? [])];
}

/** What `sequence` does, minus the shift(): the first takes both arguments, each one after
 *  it takes the previous result. */
function callInSequence(methods: ((...args: any[]) => any)[], url: any, options: any): any {
    return methods.slice(1).reduce((result, method) => method(result), methods[0](url, options));
}

export function installWebDavFetchPolicy(): void {
    const patcher = getPatcher();
    const previous = patchedMethods(patcher, 'fetch');
    const current = previous.length
        ? (url: any, options: any) => callInSequence(previous, url, options)
        : null;
    const repaired = async (url: any, options: any): Promise<Response> => {
        // `credentials: 'omit'` is load-bearing, and not about cookies.
        //
        // We attach Basic ourselves on every request, so the browser's own credential
        // machinery must stay out of it. Included, a 401 with a `WWW-Authenticate: Basic`
        // challenge — what every real server answers a wrong password with — is the
        // browser's cue to handle the challenge itself, and it does one of two things.
        // It opens its OWN sign-in box and holds the fetch open, which leaves the connect
        // dialog on `busy` with no message, forever. Or, when it has a credential cached
        // for that realm from an earlier success, it silently retries with THAT one — so a
        // password the server rejected reports as connected, under credentials the user
        // never typed. Which of the two happens depends on the auth cache, which is why
        // this failed intermittently rather than always.
        //
        // Omitted, a 401 is just a 401, and `handleResponseCode` throws it with a status
        // the dialog already words for the user.
        const response = await (current
            ? current(url, { ...options, credentials: 'omit' })
            : fetch(url, { ...options, credentials: 'omit' }));
        // PROPFIND and 207, not 207 alone, and the method is the load-bearing half.
        //
        // The (href, status) shape this drops is ALSO how RFC 4918 reports a per-member
        // failure for DELETE, MOVE and COPY on a collection. Our writes do not come through
        // here (`WebDavClientService.send`), but one that did would get an empty multistatus
        // and report a clean success over files the server refused to touch.
        // A listing is the only place the shape means "nothing to show for this member".
        //
        // The library builds these options itself (request.js hands getFetchOptions' result
        // to patchInline), so `method` is always present on a request it made.
        if (response.status !== 207 || options?.method !== 'PROPFIND') {
            return response;
        }
        const body = await response.text();
        return new Response(dropUnstattableRows(body), {
            status: response.status,
            statusText: response.statusText,
            headers: response.headers,
        });
    };
    patcher.patch('fetch', repaired);
}
