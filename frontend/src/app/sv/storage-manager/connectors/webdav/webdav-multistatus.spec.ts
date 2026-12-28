import { createClient, getPatcher } from 'webdav';
import { dropUnstattableRows, installWebDavFetchPolicy, refusedMembers } from './webdav-multistatus';

const BASE = 'https://dav.example.com/remote.php/dav/files/alice';

const propstat = (href: string, isFolder = false) => `
 <d:response>
  <d:href>${href}</d:href>
  <d:propstat>
   <d:prop>
    <d:getlastmodified>Mon, 15 Sep 2026 10:00:00 GMT</d:getlastmodified>
    ${isFolder ? '<d:resourcetype><d:collection/></d:resourcetype>'
    : '<d:getcontentlength>12</d:getcontentlength><d:resourcetype/>'}
   </d:prop>
   <d:status>HTTP/1.1 200 OK</d:status>
  </d:propstat>
 </d:response>`;

/** The (href, status) form: a member the principal may not stat. */
const statusOnly = (href: string, status = 'HTTP/1.1 403 Forbidden') => `
 <d:response>
  <d:href>${href}</d:href>
  <d:status>${status}</d:status>
 </d:response>`;

const multistatus = (...rows: string[]) => `<?xml version="1.0"?>\n<d:multistatus xmlns:d="DAV:">${rows.join('')}\n</d:multistatus>`;

describe('dropUnstattableRows', () => {

    it('removes a response that carries only a status', () => {
        const xml = multistatus(propstat(`${BASE}/`, true), propstat(`${BASE}/good.txt`), statusOnly(`${BASE}/secret/`));

        const repaired = dropUnstattableRows(xml);

        expect(repaired).toContain('good.txt');
        expect(repaired).not.toContain('secret');
    });

    /**
     * The trap this is written against: every ordinary row holds a <status> too — inside
     * its <propstat>. A check that looks anywhere in the subtree deletes the whole listing
     * and reports an empty folder, which is worse than the crash it set out to fix.
     */
    it('keeps every row whose status sits inside its propstat', () => {
        const xml = multistatus(propstat(`${BASE}/`, true), propstat(`${BASE}/a.txt`));

        expect(dropUnstattableRows(xml)).toContain('a.txt');
    });

    it('leaves a listing with nothing to repair byte-identical', () => {
        const xml = multistatus(propstat(`${BASE}/`, true), propstat(`${BASE}/a.txt`));

        expect(dropUnstattableRows(xml)).toBe(xml);
    });

    // The server picks the prefix; `D:` and a default namespace are both in the wild.
    it('reads the namespace rather than the prefix', () => {
        const xml = `<?xml version="1.0"?>
<multistatus xmlns="DAV:">
 <response><href>${BASE}/gone/</href><status>HTTP/1.1 404 Not Found</status></response>
 <response><href>${BASE}/a.txt</href><propstat><prop/><status>HTTP/1.1 200 OK</status></propstat></response>
</multistatus>`;

        const repaired = dropUnstattableRows(xml);

        expect(repaired).not.toContain('gone');
        expect(repaired).toContain('a.txt');
    });

    it('hands back a body it cannot parse, so the library raises its own error', () => {
        expect(dropUnstattableRows('<not xml')).toBe('<not xml');
    });

    /**
     * Stripping everything is not a repair. With no <response> left, normaliseResult
     * synthesises one undefined entry and getDirectoryFiles destructures it — raising the
     * exact TypeError this function exists to prevent, on a listing that would otherwise
     * look merely empty. A server that cannot stat its own collection is the library's
     * failure to report.
     */
    it('declines rather than emptying a listing that is unstattable all the way down', () => {
        const xml = multistatus(statusOnly(`${BASE}/`, 'HTTP/1.1 403 Forbidden'), statusOnly(`${BASE}/secret/`));

        expect(dropUnstattableRows(xml)).toBe(xml);
    });
});

/**
 * The reason the repair exists, driven through the real library rather than described.
 *
 * Without the patch `getDirectoryFiles` destructures `item.propstat.prop` on a row that has
 * no propstat and throws a TypeError carrying no status and no response — which the app
 * renders as "Could not load this folder." for the whole folder, readable rows included.
 */
describe('a listing holding a member the account cannot stat', () => {
    let body: string;

    const rawFetch = (xml: string) => Promise.resolve(new Response(xml, {
        status: 207, headers: { 'Content-Type': 'application/xml; charset=utf-8' },
    }));

    /**
     * `restore` does NOT unregister the key — it sets the method list back to whatever
     * first patched 'fetch' in this Karma run, and `isPatched('fetch')` stays true forever
     * after. The library only installs its own global-fetch default when the key is
     * unpatched, so a future spec that drives `createClient` without patching its own fetch
     * would resolve to a dead closure from a finished spec: green alone, red in the suite.
     * Every spec here patches its own, which is what keeps that theoretical.
     */
    afterEach(() => getPatcher().restore('fetch'));

    const listing = () => createClient(BASE, { username: 'alice', password: 'pw' })
        .getDirectoryContents('/');

    beforeEach(() => {
        body = multistatus(propstat(`${BASE}/`, true), propstat(`${BASE}/good.txt`), statusOnly(`${BASE}/secret/`));
    });

    it('takes the whole folder down without the repair', async () => {
        getPatcher().patch('fetch', () => rawFetch(body));

        const error: any = await listing().catch(e => e);

        expect(error instanceof TypeError).toBe(true);
    });

    it('lists the readable rows with it', async () => {
        // Order matters and is the point: the raw answer is patched in first, and the
        // repair then wraps it rather than replacing it.
        getPatcher().patch('fetch', () => rawFetch(body));
        installWebDavFetchPolicy();

        const rows = await listing();

        expect(rows.map(r => r.basename)).toEqual(['good.txt']);
    });

    /**
     * Installing twice is not guarded against — the patcher cannot support a guard, since
     * `get` hands back a fresh sequence closure rather than the patched function. So the
     * property under test is that double-wrapping is HARMLESS: each layer reads the body
     * once and returns a fresh Response, so the outer one reads the inner one's copy.
     */
    it('survives being installed twice', async () => {
        getPatcher().patch('fetch', () => rawFetch(body));
        installWebDavFetchPolicy();
        installWebDavFetchPolicy();

        expect((await listing()).map(r => r.basename)).toEqual(['good.txt']);
    });

    /**
     * TWO listings, and the second is the whole point.
     *
     * `HotPatcher.get` hands back a `sequence(...)` closure that drains its own array with
     * shift(), so keeping it makes the delegate single-use: call two returns the URL
     * string instead of a Response, and the library dies on `response.text is not a
     * function` for every request after the first. The one-request version of this test
     * passed throughout, which is what let the bug sit here.
     */
    it('keeps delegating on the requests after the first', async () => {
        getPatcher().patch('fetch', () => rawFetch(body));
        installWebDavFetchPolicy();

        await listing();

        expect((await listing()).map(r => r.basename)).toEqual(['good.txt']);
    });

    // The same for the app's shape — two layers over a stub, each still delegating.
    it('keeps delegating through two layers on the requests after the first', async () => {
        getPatcher().patch('fetch', () => rawFetch(body));
        installWebDavFetchPolicy();
        installWebDavFetchPolicy();

        await listing();

        expect((await listing()).map(r => r.basename)).toEqual(['good.txt']);
    });
});

/**
 * The verb gate: only a PROPFIND answer is repaired.
 *
 * The (href, status) shape the repair drops is also how RFC 4918 reports a per-member
 * failure for DELETE, MOVE and COPY on a collection. Our writes do not use this client, but
 * without the gate one that did would report a clean success over files that are still there.
 */
describe('the repair applies to listings only', () => {
    let seen: {
        url: any;
        options: any;
    }[];
    let body: string;

    afterEach(() => getPatcher().restore('fetch'));

    /** One member refused, in the response-level-status form a 207 uses for all of these. */
    const partialFailure = () => multistatus(propstat(`${BASE}/`, true), statusOnly(`${BASE}/locked.txt`, 'HTTP/1.1 423 Locked'));

    const throughRepair = async (method: string) => {
        getPatcher().patch('fetch', (url: any, options: any) => {
            seen.push({ url, options });
            return Promise.resolve(new Response(body, {
                status: 207, headers: { 'Content-Type': 'application/xml; charset=utf-8' },
            }));
        });
        installWebDavFetchPolicy();
        const fetchFn = getPatcher().get('fetch') as (u: any, o: any) => Promise<Response>;
        return (await fetchFn(BASE, { method })).text();
    };

    beforeEach(() => {
        seen = [];
        body = partialFailure();
    });

    /**
     * The other half of the policy, and it applies to EVERY verb rather than to listings.
     *
     * We attach Basic ourselves, so the browser must not treat a `WWW-Authenticate: Basic`
     * 401 as its own to answer — it either opens a sign-in box and never settles the fetch,
     * or silently retries with a credential cached for that realm, which reports a rejected
     * password as connected. Both need a real server to reproduce; this pins the option.
     */
    it('omits credentials on every verb, not just the listing', async () => {
        for (const method of ['PROPFIND', 'DELETE', 'MKCOL', 'COPY']) {
            await throughRepair(method);
        }

        expect(seen.map(s => s.options.credentials)).toEqual(['omit', 'omit', 'omit', 'omit']);
    });

    it('drops the unstattable row on a PROPFIND', async () => {
        expect(await throughRepair('PROPFIND')).not.toContain('locked.txt');
    });

    // The one that matters: a refusal the caller must see, not a row to hide.
    it('leaves a DELETE multistatus untouched, refusals and all', async () => {
        expect(await throughRepair('DELETE')).toContain('locked.txt');
    });

    it('leaves MOVE and COPY untouched for the same reason', async () => {
        expect(await throughRepair('MOVE')).toContain('locked.txt');
        expect(await throughRepair('COPY')).toContain('locked.txt');
    });
});

/**
 * The one guard between a partially-refused DELETE and a success toast, and until now it
 * had no test of its own — it was exercised only through two connector tests that both
 * fed it the same hand-written `d:`-prefixed body.
 *
 * The prefix is the server's choice and carries no meaning: `getElementsByTagNameNS`
 * matches on the namespace the prefix is BOUND to, so `d:`, `D:` and an unprefixed body
 * under `xmlns="DAV:"` are the same document. These pin that, because a reviewer reading
 * the code twice suspected the opposite.
 */
describe('refusedMembers', () => {

    const body = (open: string, close: string, rows: string) => `<?xml version="1.0"?><${open}>${rows}</${close}>`;

    const refusal = (p: string, href: string, status = 'HTTP/1.1 423 Locked') => `<${p}response><${p}href>${href}</${p}href>`
        + `<${p}status>${status}</${p}status></${p}response>`;

    it('reads a lowercase prefix', () => {
        expect(refusedMembers(body('d:multistatus xmlns:d="DAV:"', 'd:multistatus', refusal('d:', '/dav/a.txt')))).toEqual(['/dav/a.txt']);
    });

    it('reads an uppercase prefix, which is a different spelling of the same document', () => {
        expect(refusedMembers(body('D:multistatus xmlns:D="DAV:"', 'D:multistatus', refusal('D:', '/dav/a.txt')))).toEqual(['/dav/a.txt']);
    });

    it('reads a body with no prefix at all, under a default namespace', () => {
        expect(refusedMembers(body('multistatus xmlns="DAV:"', 'multistatus', refusal('', '/dav/a.txt')))).toEqual(['/dav/a.txt']);
    });

    /** § 9.6.1 lets a server list the members that SUCCEEDED as well, and reading those as
     *  failures would turn a mostly-good delete into an alarming one. */
    it('names only the members that failed, in a body that lists both', () => {
        const mixed = refusal('d:', '/dav/locked.txt')
            + refusal('d:', '/dav/gone.txt', 'HTTP/1.1 204 No Content')
            + refusal('d:', '/dav/dependent.txt', 'HTTP/1.1 424 Failed Dependency');

        expect(refusedMembers(body('d:multistatus xmlns:d="DAV:"', 'd:multistatus', mixed)))
            .toEqual(['/dav/locked.txt', '/dav/dependent.txt']);
    });

    /** A listing's rows carry propstat and no response-level status; that is a shape, not
     *  a failure, and reading it as one would fail every PROPFIND that reached here. */
    it('treats a propstat row as nothing to report', () => {
        const row = '<d:response><d:href>/dav/a.txt</d:href><d:propstat>'
            + '<d:prop/><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>';

        expect(refusedMembers(body('d:multistatus xmlns:d="DAV:"', 'd:multistatus', row)))
            .toEqual([]);
    });

    // Null, not []: see the note on the function. An empty list says "all good".
    it('says it could not read a body it could not parse', () => {
        expect(refusedMembers('<not xml')).toBeNull();
    });
});
