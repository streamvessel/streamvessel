import type { Mock, MockedObject } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom } from 'rxjs';
import { getPatcher } from 'webdav';
import { WebDavConnector } from './webdav.connector';
import { WebDavClientService, InsecureWebDavUrl, assertSecureUrl } from './webdav-client.service';
import { WebDavSecretStore } from './webdav-secret.store';
import { CredentialsStorageService } from '../../service/credentials-storage.service';
import { HostAccessService } from '../../service/host-access.service';
import { HostGrantDeniedError } from '../../../../service/client-token';
import { spyObj } from '../../../../../testing/spy-obj';

describe('assertSecureUrl', () => {

    it('accepts https anywhere', () => {
        expect(() => assertSecureUrl('https://dav.example.com/')).not.toThrow();
    });

    it('accepts http to a loopback or private LITERAL, where there is no network between', () => {
        for (const url of ['http://localhost:8080/', 'http://127.0.0.1:8080/',
            'http://192.168.1.10:5005/', 'http://10.0.0.5/',
            'http://172.16.4.1/', 'http://[::1]:8080/']) {
            expect(() => assertSecureUrl(url), url).not.toThrow();
        }
    });

    // The bug this test exists for: a prefix match on hostname accepts all of these,
    // which are PUBLIC names resolving wherever their owner likes.
    it('refuses a public hostname that merely looks private', () => {
        for (const url of ['http://10.0.0.5.nip.io/', 'http://127.0.0.1.evil.com/',
            'http://192.168.1.1.attacker.net/', 'http://172.16.0.1.evil.io/',
            'http://10.evil.com/', 'http://nas.local/']) {
            expect(() => assertSecureUrl(url), url).toThrow(InsecureWebDavUrl);
        }
    });

    it('refuses http to an ordinary public host', () => {
        expect(() => assertSecureUrl('http://dav.example.com/'))
            .toThrow(InsecureWebDavUrl);
    });

    it('refuses a non-http scheme outright', () => {
        expect(() => assertSecureUrl('ftp://dav.example.com/'))
            .toThrow(InsecureWebDavUrl);
    });

    it('refuses an out-of-range octet that a loose regex would admit', () => {
        expect(() => assertSecureUrl('http://10.0.0.999/'))
            .toThrow(InsecureWebDavUrl);
    });
});

describe('WebDavClientService', () => {
    let credentials: MockedObject<CredentialsStorageService>;
    let secrets: MockedObject<WebDavSecretStore>;
    let hostAccess: MockedObject<HostAccessService>;
    let service: WebDavClientService;
    let calls: {
        url: string;
        method: string;
        headers: Record<string, string>;
    }[];

    beforeEach(() => {
        calls = [];
        getPatcher().patch('fetch', (url: string, opts: any) => {
            calls.push({ url, method: opts.method, headers: { ...(opts.headers ?? {}) } });
            return Promise.resolve(new Response('', { status: 200 }));
        });
        credentials = spyObj<CredentialsStorageService>('CredentialsStorageService', ['get']);
        secrets = spyObj<WebDavSecretStore>('WebDavSecretStore', ['get']);
        hostAccess = spyObj<HostAccessService>('HostAccessService', ['ensureOrigins', 'originsGranted']);
        hostAccess.ensureOrigins.mockResolvedValue(true);
        hostAccess.originsGranted.mockResolvedValue(true);
        TestBed.configureTestingModule({
            providers: [
                WebDavClientService,
                { provide: CredentialsStorageService, useValue: credentials },
                { provide: WebDavSecretStore, useValue: secrets },
                { provide: HostAccessService, useValue: hostAccess },
            ],
        });
        service = TestBed.inject(WebDavClientService);
    });

    // getPatcher() is a module-level singleton that is never reset. Without this the
    // stub leaks into every later spec in the Karma run that builds a client.
    afterEach(() => getPatcher().restore('fetch'));

    const authOf = (i: number) => Object.entries(calls[i].headers)
        .find(([k]) => k.toLowerCase() === 'authorization')?.[1];

    const seed = (over: Record<string, unknown> = {}) => {
        credentials.get.mockResolvedValue({
            connectionId: 'c1', connectionName: 'Home', connector: 'webdav',
            baseUrl: 'https://dav.example.com/share', username: 'alice',
            provider: 'generic', ...over,
        } as any);
        secrets.get.mockResolvedValue({ password: 'app-password' });
    };

    it('builds a client that sends Basic auth from the stored secret', async () => {
        seed();

        await (await service.forConnection('c1')).createDirectory('/folder');

        expect(calls[0].method).toBe('MKCOL');
        expect(authOf(0)).toBe('Basic ' + btoa('alice:app-password'));
    });

    // A grant is per host and per install, so a connection exported from another device,
    // or one whose grant was revoked in chrome://extensions, arrives without one. Without
    // this the first listing is a bare "Network error" with no way to grant.
    it('asserts the host grant before handing back a client', async () => {
        seed();

        await service.forConnection('c1');

        expect(hostAccess.originsGranted).toHaveBeenCalledWith(['https://dav.example.com/*']);
    });

    /**
     * Check-only, and that is the behaviour under test rather than an implementation
     * detail. Every operation passes through here, a workspace restore included — that
     * lists folders at page load with no gesture behind it, so a modal there is both
     * unrequested and doomed, since chrome.permissions.request needs one. The prompt
     * belongs to Test in the dialog and to the selector's Allow-access button.
     */
    it('never opens the grant prompt from an operation', async () => {
        seed();

        await service.forConnection('c1');

        expect(hostAccess.ensureOrigins).not.toHaveBeenCalled();
    });

    it('rejects with the type the error messages recognise when the grant is missing', async () => {
        seed();
        hostAccess.originsGranted.mockResolvedValue(false);

        await expect(service.forConnection('c1')).rejects.toThrowError(HostGrantDeniedError);
    });

    it('refuses a record whose URL is plain http to a public host', async () => {
        seed({ baseUrl: 'http://dav.example.com/share' });

        await expect(service.forConnection('c1')).rejects.toThrowError(/plain http/i);
    });

    /**
     * fetchBytes is the whole of the file-bytes path — download, the text editor and the
     * video player all land here — and it is the one method the library does not carry, so
     * nothing else asserts any of this. Replacing its body with a bare
     * `fetch(baseUrl + path)` left every other spec in this suite green while no download
     * carried an Authorization header at all.
     */
    /**
     * The write transport. It used to opt out of the landing check on the reasoning that
     * "a write legitimately answers 201 with a Location elsewhere" — which misreads
     * `response.url`: that moves only on a FOLLOWED redirect, and a 201's Location header
     * is never followed. So the opt-out covered nothing real and uncovered the case that
     * matters, where a write is swallowed by a sign-in page and reported as saved.
     */
    describe('send', () => {
        let sent: Mock;

        const landingAt = (url: string, status = 201) => Object.defineProperty(new Response(null, { status }), 'url', { value: url });

        beforeEach(() => {
            sent = vi.spyOn(window, 'fetch').mockResolvedValue(new Response(null, { status: 201 }));
            seed();
        });

        // Every connector write goes through here, and only authed() is shared with
        // fetchBytes — a regression in send's own three lines is otherwise invisible.
        it('authenticates a write the same way it authenticates a read', async () => {
            await service.send('c1', 'docs/a.txt', { method: 'PUT' });

            const headers = vi.mocked(sent).mock.lastCall[1].headers as Record<string, string>;
            expect(Object.entries(headers).find(([k]) => k.toLowerCase() === 'authorization')?.[1])
                .toBe('Basic ' + btoa('alice:app-password'));
            expect(vi.mocked(sent).mock.lastCall[0])
                .toBe('https://dav.example.com/share/docs/a.txt');
        });

        it('raises the status the toasts classify on', async () => {
            sent.mockResolvedValue(new Response('', { status: 403, statusText: 'Forbidden' }));

            await expect(service.send('c1', 'a.txt', { method: 'DELETE' })).rejects.toEqual(expect.objectContaining({ status: 403 }));
        });

        it('refuses a write the server answered from somewhere else', async () => {
            sent.mockResolvedValue(landingAt('https://dav.example.com/login', 200));

            await expect(service.send('c1', 'notes.txt', { method: 'PUT' })).rejects.toThrowError(/sign-in/i);
        });

        // The inverse, so the guard cannot pass by rejecting everything: an ordinary 201
        // leaves response.url at the request URL, which is the case the opt-out was for.
        it('accepts a 201 that answered for the resource it addressed', async () => {
            sent.mockResolvedValue(landingAt('https://dav.example.com/share/notes.txt'));

            await expect(service.send('c1', 'notes.txt', { method: 'PUT' })).resolves.not.toThrow();
        });

        // MKCOL and a collection DELETE address a trailing-slashed path, and a server may
        // answer at the other spelling. That is the same resource, not a different page.
        it('accepts a collection answered at the other slash spelling', async () => {
            sent.mockResolvedValue(landingAt('https://dav.example.com/share/docs'));

            await expect(service.send('c1', 'docs/', { method: 'MKCOL' })).resolves.not.toThrow();
        });

        // assertWholeSuccess reads a 207 with response.clone().text(); a transport that
        // consumed the body first would make every partial-failure check throw instead.
        it('hands the body back unread', async () => {
            sent.mockResolvedValue(new Response('<multistatus/>', { status: 207 }));

            expect((await service.send('c1', 'docs/', { method: 'DELETE' })).bodyUsed).toBe(false);
        });

        it("encodes a rename's Destination the way it encodes the request line", async () => {
            const connector = TestBed.inject(WebDavConnector);

            await firstValueFrom(connector.rename({ connectionId: 'c1', rootId: '/', connector: 'webdav' }, 'docs/a b#%.txt', 'é\\c.txt'));

            const [url, init] = vi.mocked(sent).mock.lastCall as [
                string,
                RequestInit
            ];
            expect(url).toBe('https://dav.example.com/share/docs/a%20b%23%25.txt');
            expect((init.headers as Record<string, string>)['Destination'])
                .toBe('https://dav.example.com/share/docs/%C3%A9%5Cc.txt');
        });
    });

    describe('fetchBytes', () => {
        let bytes: Mock;

        beforeEach(() => {
            // The global, not the patched one: the library's patcher does not cover a raw
            // request, which is exactly why this method exists.
            bytes = vi.spyOn(window, 'fetch').mockResolvedValue(new Response('file bytes', { status: 200 }));
        });

        const argsOf = () => ({
            url: vi.mocked(bytes).mock.lastCall[0] as string,
            init: vi.mocked(bytes).mock.lastCall[1] as RequestInit,
        });

        const authHeader = () => Object.entries(argsOf().init.headers as Record<string, string>)
            .find(([k]) => k.toLowerCase() === 'authorization')?.[1];

        it('authenticates with the same credential the library would have sent', async () => {
            seed();

            await service.fetchBytes('c1', 'docs/report.pdf');

            expect(authHeader()).toBe('Basic ' + btoa('alice:app-password'));
        });

        // The leading slash is how the connector spells an id; the second call is the same
        // id without one. Both must address the same file, because the base carries no
        // trailing slash of its own and bare concatenation would give /sharemy%20docs/.
        it('addresses the file under the connection base, one segment at a time', async () => {
            seed();

            await service.fetchBytes('c1', '/my docs/a+b#1.txt');
            const withSlash = argsOf().url;
            await service.fetchBytes('c1', 'my docs/a+b#1.txt');

            // Per segment: a name holding an encoded slash must not become two segments.
            expect(withSlash).toBe('https://dav.example.com/share/my%20docs/a%2Bb%231.txt');
            expect(argsOf().url).toBe(withSlash);
        });

        /**
         * This fetch does not go through the library's patcher, so it needs the policy
         * stated again: we supply Basic ourselves, and a `WWW-Authenticate: Basic` 401 that
         * the browser answers on our behalf either never settles or silently retries under
         * a cached credential.
         */
        it('keeps the browser out of the credential exchange', async () => {
            seed();

            await service.fetchBytes('c1', 'a.txt');

            expect(argsOf().init.credentials).toBe('omit');
        });

        it('lets the caller add headers without dropping the credential', async () => {
            seed();

            await service.fetchBytes('c1', 'a.txt', { headers: { Range: 'bytes=0-15' } });

            expect(authHeader()).toBe('Basic ' + btoa('alice:app-password'));
            expect((argsOf().init.headers as Record<string, string>)['Range']).toBe('bytes=0-15');
        });

        it('raises the status the toasts classify on', async () => {
            seed();
            bytes.mockResolvedValue(new Response('', { status: 404, statusText: 'Not Found' }));

            await expect(service.fetchBytes('c1', 'gone.txt')).rejects.toEqual(expect.objectContaining({ status: 404 }));
        });

        // An SSO proxy whose session lapsed answers 302 to a login page and then 200 HTML.
        // Without this the login page streams to disk under the user's filename.
        it('refuses a 200 that came back from somewhere else', async () => {
            seed();
            bytes.mockResolvedValue(Response.redirect
                ? Object.defineProperty(new Response('<html>sign in</html>', { status: 200 }), 'url', { value: 'https://dav.example.com/login' })
                : new Response(''));

            await expect(service.fetchBytes('c1', 'docs/report.pdf')).rejects.toThrowError(/sign-in/i);
        });

        it('accepts a redirect that landed on the file it asked for', async () => {
            seed();
            bytes.mockResolvedValue(Object.defineProperty(new Response('file bytes', { status: 200 }), 'url', { value: 'https://dav.example.com/share/docs/report.pdf' }));

            await expect(service.fetchBytes('c1', 'docs/report.pdf')).resolves.not.toThrow();
        });

        it('hands the body back unread, so the caller streams it', async () => {
            seed();

            const response = await service.fetchBytes('c1', 'big.bin');

            expect(response.bodyUsed).toBe(false);
        });
    });

    it('rejects when no secret is stored', async () => {
        seed();
        secrets.get.mockResolvedValue(null);

        await expect(service.forConnection('c1')).rejects.toThrowError(/no password/i);
    });

    it('rejects when the record belongs to another connector', async () => {
        credentials.get.mockResolvedValue(null);

        await expect(service.forConnection('c1')).rejects.toThrowError(/not a webdav/i);
    });

    // What the connect dialog tests with: no record to read, no secret to orphan.
    it('builds a client from credentials alone, touching no storage', async () => {
        await (await service.forCredentials({
            baseUrl: 'https://dav.example.com/share', username: 'alice', password: 'app-password',
        })).createDirectory('/folder');

        expect(credentials.get).not.toHaveBeenCalled();
        expect(secrets.get).not.toHaveBeenCalled();
        expect(authOf(0)).toBe('Basic ' + btoa('alice:app-password'));
    });

    it('applies the same URL rule and grant check to a candidate', async () => {
        await expect(service.forCredentials({
            baseUrl: 'http://dav.example.com/', username: 'a', password: 'p',
        })).rejects.toThrowError(/plain http/i);

        // Check-only here too. The dialog prompts through ensureOrigins itself, under the
        // Test click, and calls this afterwards — so by the time it lands the grant either
        // exists or the user declined it, and re-prompting would reopen a dialog just
        // dismissed.
        hostAccess.originsGranted.mockResolvedValue(false);
        await expect(service.forCredentials({
            baseUrl: 'https://dav.example.com/', username: 'a', password: 'p',
        })).rejects.toThrowError(HostGrantDeniedError);
    });

    // The library sends a doubled backslash unencoded and a browser reads it as '/', so a
    // server could name a folder that leads out of the address the user connected.
    it('refuses a name that leads out of the base path, before any request', async () => {
        const client = await service.forCredentials({
            baseUrl: 'https://dav.example.com/files/alice', username: 'a', password: 'p',
        });

        for (const path of ['/..\\\\..\\\\bob', '/../bob', '/docs/../../bob']) {
            await expect(client.getDirectoryContents(path), path).rejects.toThrowError(/escapes/);
            await expect(client.stat(path), path).rejects.toThrowError(/escapes/);
        }
        expect(calls).toEqual([]);
    });

    it('still sends every name that stays inside the base path', async () => {
        for (const base of ['https://dav.example.com', 'https://dav.example.com:8443/remote.php/dav/files/alice',
            'https://dav.example.com/my files/Jos\u00e9', 'https://dav.example.com/my%20files/Jos%C3%A9']) {
            const client = await service.forCredentials({ baseUrl: base, username: 'a', password: 'p' });
            for (const name of ['a b', '50%', '%2e%2e', '..hidden', 'a\\b', '#1?x', 'Jos\u00e9', '...']) {
                calls = [];
                await client.createDirectory('/docs/' + name);
                expect(new URL(calls[0].url).href, base + ' ' + name)
                    .toBe(new URL(base + '/docs/' + encodeURIComponent(name) + '/').href);
            }
        }
    });

    // No virtual-host variant: *.host is an S3 concept and would over-request.
    it('derives one origin pattern per host, dropping the port', () => {
        expect(service.originsFor('https://dav.example.com:8443/share'))
            .toEqual(['https://dav.example.com/*']);
    });
});
