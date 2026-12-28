import { AuthType, createClient, getPatcher, type FileStat } from 'webdav';
import { multistatus, davResponse } from './webdav-testing';

/**
 * Drives the REAL library against a fake network.
 *
 * Every assertion here stands in for a defect that a spy-based spec passed straight over.
 * Three reviews found sixteen of them in an earlier plan, and not one would have failed a
 * test in it, because every connector spec stubbed WebDAVClient wholesale. Do not convert
 * this file to spies.
 */
describe('webdav library, driven for real', () => {
    const BASE = 'https://cloud.example.test/remote.php/dav/files/alice';
    let calls: {
        url: string;
        method: string;
        body: any;
        headers: Record<string, string>;
    }[];
    let reply: (url: string, opts: any) => Response;

    beforeEach(() => {
        calls = [];
        reply = () => new Response('', { status: 201 });
        getPatcher().patch('fetch', (url: string, opts: any) => {
            calls.push({ url, method: opts.method, body: opts.body,
                headers: { ...(opts.headers ?? {}) } });
            return Promise.resolve(reply(url, opts));
        });
    });

    // A module-level singleton that is never reset: without this the stub leaks into
    // every later spec in the run that builds a client.
    afterEach(() => getPatcher().restore('fetch'));

    const client = (base = BASE) => createClient(base, {
        authType: AuthType.Password, username: 'alice', password: 'app-password',
    });

    const header = (i: number, name: string) => Object.entries(calls[i].headers)
        .find(([k]) => k.toLowerCase() === name.toLowerCase())?.[1] as string | undefined;

    const selfAnd = (...entries: Parameters<typeof multistatus>[0]) => davResponse(multistatus([
        { href: '/remote.php/dav/files/alice/', isFolder: true }, ...entries,
    ]));

    it('sends PROPFIND with Depth 1 and a Basic header', async () => {
        reply = () => selfAnd();

        await client().getDirectoryContents('/');

        expect(calls[0].method).toBe('PROPFIND');
        expect(header(0, 'Depth')).toBe('1');
        expect(header(0, 'Authorization')).toBe('Basic ' + btoa('alice:app-password'));
    });

    // A File reaches requestDataToFetchBody's object branch, which is JSON.stringify.
    it('REFUSES a File as a request body, which is why uploads use raw fetch', async () => {
        const file = new File(['hello world'], 'a.txt', { type: 'text/plain' });

        await expect(client().putFileContents('/a.txt', file as any)).rejects.toThrowError(/Invalid type|data length/i);
        expect(calls.length, 'nothing should reach the network').toBe(0);
    });

    // Both "fixes" for that rejection destroy the file. The second additionally declares
    // a length contradicting its own body.
    it('PUTs two bytes of JSON when contentLength is disabled', async () => {
        const file = new File(['hello world'], 'a.txt', { type: 'text/plain' });

        await client().putFileContents('/a.txt', file as any, { contentLength: false } as any);

        expect(calls[0].body).toBe('{}');
        expect(header(0, 'Content-Type')).toBe('application/json');
    });

    it('PUTs two bytes with a Content-Length that contradicts them', async () => {
        const file = new File(['hello world'], 'a.txt', { type: 'text/plain' });

        await client().putFileContents('/a.txt', file as any, { contentLength: 11 } as any);

        expect(calls[0].body).toBe('{}');
        expect(header(0, 'Content-Length')).toBe('11');
    });

    it('streams the File when sent through a raw request with the library headers', async () => {
        const file = new File(['hello world'], 'a.txt', { type: 'text/plain' });

        const request = new Request('https://cloud.example.test/a.txt', {
            method: 'PUT', body: file, headers: client().getHeaders(),
        });

        expect(request.headers.get('Authorization')).toBe('Basic ' + btoa('alice:app-password'));
        // From the File: getHeaders() carries Authorization and nothing else.
        expect(request.headers.get('Content-Type')).toBe('text/plain');
        expect(await request.text()).toBe('hello world');
    });

    it('accepts a string body', async () => {
        await client().putFileContents('/a.txt', 'hello');

        expect(calls[0].method).toBe('PUT');
        expect(calls[0].body).toBe('hello');
    });

    // Root-absolute hrefs are what Nextcloud actually sends.
    it('resolves root-absolute hrefs against the base into base-relative filenames', async () => {
        reply = () => selfAnd({ href: '/remote.php/dav/files/alice/docs/', isFolder: true }, { href: '/remote.php/dav/files/alice/notes.txt', isFolder: false, size: 12 });

        const rows = await client().getDirectoryContents('/') as FileStat[];

        expect(rows.map(r => r.filename)).toEqual(['/docs', '/notes.txt']);
    });

    it('survives a subdirectory install, where the base carries a prefix', async () => {
        reply = () => davResponse(multistatus([
            { href: '/nextcloud/remote.php/dav/files/bob/', isFolder: true },
            { href: '/nextcloud/remote.php/dav/files/bob/docs/', isFolder: true },
        ]));

        const rows = await client('https://host.example.test/nextcloud/remote.php/dav/files/bob')
            .getDirectoryContents('/') as FileStat[];

        expect(rows.map(r => r.filename)).toEqual(['/docs']);
    });

    // The library's relative path has '..' rather than failing, and those segments survive
    // encoding — an authenticated request outside the connection's base.
    it('emits ".." segments when an href escapes the base, which the connector must reject', async () => {
        reply = () => selfAnd({ href: '/elsewhere/secret.txt', isFolder: false, size: 1 });

        const rows = await client().getDirectoryContents('/') as FileStat[];

        expect(rows.some(r => r.filename.includes('..')), 'the string the containment check must catch').toBe(true);
        // And it reads entirely innocently, so a row cannot simply be shown.
        expect(rows.some(r => r.basename === 'secret.txt')).toBe(true);
    });

    it('decodes percent-encoded names, including ampersands and non-ASCII', async () => {
        reply = () => selfAnd({ href: '/remote.php/dav/files/alice/Photos%20%26%20Video/', isFolder: true }, { href: '/remote.php/dav/files/alice/r%C3%A9sum%C3%A9%20v2.pdf', isFolder: false });

        const rows = await client().getDirectoryContents('/') as FileStat[];

        expect(rows.map(r => r.basename)).toEqual(['Photos & Video', 'résumé v2.pdf']);
    });

    it('re-encodes a name with a space and an ampersand on the way out', async () => {
        await client().createDirectory('/Photos & Video/New folder');

        expect(calls[0].url).toContain('/Photos%20%26%20Video/New%20folder');
    });

    // decodeURIComponent runs inside one .map() over every response, so ONE bad href
    // rejects the whole listing — and the error carries no status to classify on.
    it('rejects an entire listing over one un-encoded percent sign', async () => {
        reply = () => selfAnd({ href: '/remote.php/dav/files/alice/good.txt', isFolder: false }, { href: '/remote.php/dav/files/alice/50%.txt', isFolder: false });

        const error: any = await client().getDirectoryContents('/').catch(e => e);

        expect(error instanceof URIError).toBe(true);
        expect(error.status).toBeUndefined();
    });

    it('drops the listed collection itself from its own listing', async () => {
        reply = () => davResponse(multistatus([
            { href: '/remote.php/dav/files/alice/docs/', isFolder: true },
            { href: '/remote.php/dav/files/alice/docs/a.txt', isFolder: false },
        ]));

        const rows = await client().getDirectoryContents('/docs') as FileStat[];

        // Which is why the connector SYNTHESISES a marker row rather than keeping one.
        expect(rows.map(r => r.basename)).toEqual(['a.txt']);
    });

    it('reports an absent content-length as zero and an empty one as NaN', async () => {
        reply = () => davResponse(`<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:">
 <d:response><d:href>/remote.php/dav/files/alice/absent.txt</d:href>
  <d:propstat><d:prop><d:resourcetype/></d:prop>
  <d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>
 <d:response><d:href>/remote.php/dav/files/alice/empty.txt</d:href>
  <d:propstat><d:prop><d:getcontentlength></d:getcontentlength><d:resourcetype/></d:prop>
  <d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>
</d:multistatus>`);

        const rows = await client().getDirectoryContents('/') as FileStat[];

        // Number.isFinite, not `?? 0`, is what the row mapper needs.
        expect(rows.find(r => r.basename === 'absent.txt')!.size).toBe(0);
        expect(Number.isNaN(rows.find(r => r.basename === 'empty.txt')!.size)).toBe(true);
    });

    it('surfaces an HTTP status on the error, which is what error mapping reads', async () => {
        reply = () => new Response('nope', { status: 404 });

        await expect(client().stat('/missing.txt')).rejects.toThrowError(/Invalid response: 404/);
        // Captured, not asserted inside .catch — a catch that never runs asserts nothing.
        const error: any = await client().stat('/missing.txt').catch(e => e);
        expect(error.status).toBe(404);
    });
});
