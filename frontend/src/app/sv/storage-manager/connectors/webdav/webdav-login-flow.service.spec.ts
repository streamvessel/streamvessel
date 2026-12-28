import type { Mock } from 'vitest';
import { NgZone } from '@angular/core';
import { fakeAsync, TestBed, tick } from '@angular/core/testing';
import { LOGIN_FLOW_CAP_MS, LOGIN_FLOW_POLL_MS, LoginFlowCredentials, LoginFlowStart, LoginFlowTimedOut, LoginFlowUnavailable, WebDavLoginFlowService, } from './webdav-login-flow.service';

const BASE = 'https://cloud.example.com/remote.php/dav/files/alice/';
const START: LoginFlowStart = {
    loginUrl: 'https://cloud.example.com/login/v2/flow/abc',
    poll: { token: 'tok en+/=', endpoint: 'https://cloud.example.com/login/v2/poll' },
};
const GRANTED = { server: 'https://cloud.example.com', loginName: 'alice@example.com', appPassword: 'minted-app-pw' };

const json = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }));
const empty = (status: number) => Promise.resolve(new Response('', { status }));

describe('WebDavLoginFlowService.start', () => {
    let service: WebDavLoginFlowService;
    let fetchSpy: Mock;

    beforeEach(() => {
        TestBed.configureTestingModule({ providers: [WebDavLoginFlowService] });
        service = TestBed.inject(WebDavLoginFlowService);
        fetchSpy = vi.spyOn(window, 'fetch').mockImplementation(() => undefined);
    });

    const answer = { poll: START.poll, login: START.loginUrl };

    it('asks the server root, not the DAV path, to start a login', async () => {
        fetchSpy.mockReturnValue(json(answer));

        await service.start(BASE);

        const [url, init] = vi.mocked(fetchSpy).mock.lastCall;
        expect(url).toBe('https://cloud.example.com/index.php/login/v2');
        expect(init.method).toBe('POST');
        // The browser's own credential machinery stays out, as on every WebDAV request.
        expect(init.credentials).toBe('omit');
    });

    // serverRootOf cuts at /remote.php rather than taking the origin, for this case.
    it('keeps a subdirectory install\'s path', async () => {
        fetchSpy.mockReturnValue(json({
            poll: { token: 't', endpoint: 'https://example.com/nextcloud/login/v2/poll' },
            login: 'https://example.com/nextcloud/login/v2/flow/x',
        }));

        await service.start('https://example.com/nextcloud/remote.php/dav/files/alice/');

        expect(vi.mocked(fetchSpy).mock.lastCall[0]).toBe('https://example.com/nextcloud/index.php/login/v2');
    });

    it('hands back the page to open and the ticket to poll with', async () => {
        fetchSpy.mockReturnValue(json(answer));

        expect(await service.start(BASE)).toEqual(START);
    });

    /**
     * "Try it, fall back silently" depends on these all reading as one thing: the server
     * does not offer the flow, so the dialog goes back to the password field. ownCloud
     * answers 404 here, and so does any Nextcloud an admin has locked down.
     */
    it('reads a 404 as a server without the flow', async () => {
        fetchSpy.mockReturnValue(empty(404));

        await expect(service.start(BASE)).rejects.toEqual(expect.any(LoginFlowUnavailable));
    });

    it('reads a page that is not JSON as a server without the flow', async () => {
        fetchSpy.mockReturnValue(Promise.resolve(new Response('<html>sign in</html>', { status: 200 })));

        await expect(service.start(BASE)).rejects.toEqual(expect.any(LoginFlowUnavailable));
    });

    it('reads an answer missing its ticket as a server without the flow', async () => {
        fetchSpy.mockReturnValue(json({ login: START.loginUrl }));

        await expect(service.start(BASE)).rejects.toEqual(expect.any(LoginFlowUnavailable));
    });

    /**
     * The login URL becomes an href the user clicks, so a server that names another host
     * there is choosing where the user signs in. Same-origin keeps the user on the server
     * they typed — and rules out a `javascript:` URL outright, whose origin is "null".
     */
    it('refuses a sign-in page on another origin', async () => {
        fetchSpy.mockReturnValue(json({ poll: START.poll, login: 'https://evil.example.net/phish' }));

        await expect(service.start(BASE)).rejects.toEqual(expect.any(LoginFlowUnavailable));
    });

    it('refuses a sign-in page that is not a web address at all', async () => {
        fetchSpy.mockReturnValue(json({ poll: START.poll, login: 'javascript:alert(1)' }));

        await expect(service.start(BASE)).rejects.toEqual(expect.any(LoginFlowUnavailable));
    });

    // The poll endpoint receives the token, and needs a host grant of its own if it is
    // anywhere else — which is a prompt for a host the user never named.
    it('refuses a poll endpoint on another origin', async () => {
        fetchSpy.mockReturnValue(json({
            poll: { token: 't', endpoint: 'https://collector.example.net/poll' }, login: START.loginUrl,
        }));

        await expect(service.start(BASE)).rejects.toEqual(expect.any(LoginFlowUnavailable));
    });

    // `.origin` alone reads blob:https://host/x as https://host.
    it('refuses a sign-in page under another scheme with the same origin', async () => {
        fetchSpy.mockReturnValue(json({ poll: START.poll, login: 'blob:https://cloud.example.com/x' }));

        await expect(service.start(BASE)).rejects.toEqual(expect.any(LoginFlowUnavailable));
    });

    // The user types their account password on that page; over http the LAN reads it.
    it('does not start over plain http, even to a private address', async () => {
        await expect(service.start('http://192.168.1.10/remote.php/dav/files/alice/')).rejects.toEqual(expect.any(LoginFlowUnavailable));
        expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('lets a network failure through as itself, not as "no flow here"', async () => {
        fetchSpy.mockReturnValue(Promise.reject(new TypeError('Failed to fetch')));

        await expect(service.start(BASE)).rejects.toEqual(expect.any(TypeError));
    });
});

describe('WebDavLoginFlowService.waitForCredentials', () => {
    let service: WebDavLoginFlowService;
    let fetchSpy: Mock;

    /**
     * Not `new Response(...)`: a real body is read through actual stream I/O, which
     * fakeAsync's tick() cannot drive, so `json()` never settles under fake timers and every
     * test that reads a body times out silently. A plain resolved promise is a microtask
     * tick() does flush.
     */
    const json = (body: unknown, status = 200) => Promise.resolve({
        ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body),
    } as unknown as Response);

    beforeEach(() => {
        TestBed.configureTestingModule({ providers: [WebDavLoginFlowService] });
        service = TestBed.inject(WebDavLoginFlowService);
        fetchSpy = vi.spyOn(window, 'fetch').mockImplementation(() => undefined);
    });

    const collect = () => {
        const got: {
            creds?: LoginFlowCredentials;
            error?: unknown;
            done: boolean;
        } = { done: false };
        const sub = service.waitForCredentials(START).subscribe({
            next: c => got.creds = c,
            error: e => got.error = e,
            complete: () => got.done = true,
        });
        return { got, sub };
    };

    // Nextcloud answers 404 until the user has approved, then 200 once.
    it('keeps asking through 404s and hands back the credentials when they arrive', fakeAsync(() => {
        let calls = 0;
        fetchSpy.mockImplementation(() => ++calls < 3 ? empty(404) : json(GRANTED));

        const { got } = collect();
        tick(LOGIN_FLOW_POLL_MS * 3);

        expect(got.creds).toEqual({ loginName: 'alice@example.com', appPassword: 'minted-app-pw' });
        expect(got.done).toBe(true);
    }));

    it('posts the token form-encoded, with credentials omitted', fakeAsync(() => {
        fetchSpy.mockReturnValue(json(GRANTED));

        collect();
        tick(0);

        const [url, init] = vi.mocked(fetchSpy).mock.lastCall;
        expect(url).toBe(START.poll.endpoint);
        expect(init.method).toBe('POST');
        expect(init.credentials).toBe('omit');
        expect(String(init.body)).toBe('token=tok+en%2B%2F%3D');
    }));

    it('asks every two seconds, no faster', fakeAsync(() => {
        fetchSpy.mockReturnValue(empty(404));

        const { sub } = collect();
        tick(0);
        expect(fetchSpy).toHaveBeenCalledTimes(1);
        tick(LOGIN_FLOW_POLL_MS - 1);
        expect(fetchSpy).toHaveBeenCalledTimes(1);
        tick(1);
        expect(fetchSpy).toHaveBeenCalledTimes(2);
        sub.unsubscribe();
    }));

    it('never has two polls in flight at once', fakeAsync(() => {
        let release!: (r: Response) => void;
        fetchSpy.mockImplementation(() => new Promise<Response>(resolve => release = resolve));

        const { sub } = collect();
        tick(LOGIN_FLOW_POLL_MS * 5);

        expect(fetchSpy).toHaveBeenCalledTimes(1);
        release(new Response('', { status: 404 }));
        sub.unsubscribe();
    }));

    it('gives up after five minutes', fakeAsync(() => {
        fetchSpy.mockReturnValue(empty(404));

        const { got } = collect();
        tick(LOGIN_FLOW_CAP_MS);

        expect(got.error).toEqual(expect.any(LoginFlowTimedOut));
    }));

    // Closing the dialog unsubscribes; nothing may keep asking after that.
    it('stops asking the moment it is cancelled', fakeAsync(() => {
        fetchSpy.mockReturnValue(empty(404));

        const { sub } = collect();
        tick(LOGIN_FLOW_POLL_MS * 2);
        const before = vi.mocked(fetchSpy).mock.calls.length;
        sub.unsubscribe();
        tick(LOGIN_FLOW_POLL_MS * 10);

        expect(vi.mocked(fetchSpy).mock.calls.length).toBe(before);
    }));

    // A five-minute wait has to survive a dropped packet; the cap is what bounds it.
    it('rides out a failed poll', fakeAsync(() => {
        let calls = 0;
        fetchSpy.mockImplementation(() => ++calls === 1 ? Promise.reject(new TypeError('Failed to fetch')) : json(GRANTED));

        const { got } = collect();
        tick(LOGIN_FLOW_POLL_MS * 2);

        expect(got.creds?.appPassword).toBe('minted-app-pw');
    }));

    // Saving a connection with no password is worse than saying the flow broke.
    it('fails rather than handing back a grant with no password in it', fakeAsync(() => {
        fetchSpy.mockReturnValue(json({ server: 'x', loginName: 'alice' }));

        const { got } = collect();
        tick(0);

        expect(got.error).toEqual(expect.any(LoginFlowUnavailable));
    }));

    it('fails rather than handing back an empty password', fakeAsync(() => {
        fetchSpy.mockReturnValue(json({ server: 'x', loginName: 'alice', appPassword: '' }));

        const { got } = collect();
        tick(0);

        expect(got.error).toEqual(expect.any(LoginFlowUnavailable));
    }));

    it('polls outside the Angular zone and delivers inside it', async () => {
        const zone = TestBed.inject(NgZone);
        const insideAtFetch: boolean[] = [];
        fetchSpy.mockImplementation(() => {
            insideAtFetch.push(NgZone.isInAngularZone());
            return json(GRANTED);
        });

        // Read in the subscriber itself: a `.then` chained under zone.run would run in the
        // zone whatever the service did.
        const deliveredInside = await new Promise<boolean>(resolve => zone.run(() => service.waitForCredentials(START).subscribe(() => resolve(NgZone.isInAngularZone()))));

        expect(insideAtFetch).toEqual([false]);
        expect(deliveredInside).toBe(true);
    });
});
