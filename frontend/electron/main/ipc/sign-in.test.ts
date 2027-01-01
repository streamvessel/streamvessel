import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'http';
import { Channels } from '../../shared/ipc-channels';
import { registerSignInHandlers } from './sign-in';

describe('registerSignInHandlers', () => {
    let handlers: Map<string, (event: unknown, ...args: any[]) => any>;
    let opened: string[];
    let shown: number;
    let pageGone: boolean;
    let openExternal: (url: string) => Promise<void>;

    const register = (timeoutMs?: number) => {
        handlers = new Map();
        const add = (channel: string, fn: (event: unknown, ...args: any[]) => any) => { handlers.set(channel, fn); };
        registerSignInHandlers({ handle: add, on: add }, { openExternal: url => openExternal(url), showApp: () => { shown++; } }, timeoutMs);
    };
    const listen = (): Promise<string> => handlers.get(Channels.SignInListen)!({ sender: { isDestroyed: () => pageGone } });
    const open = (url: string): Promise<string | null> => handlers.get(Channels.SignInOpen)!({}, url);
    const cancel = () => handlers.get(Channels.SignInCancel)!({});
    const authUrl = (callback: string) =>
        `https://sv.example/be/oauth2/authorization/google?client_callback=${encodeURIComponent(callback)}&code_challenge=x`;

    const request = (url: string, options: http.RequestOptions = {}) => new Promise<{ status: number; body: string }>((resolve, reject) => {
        http.request(url, options, response => {
            let body = '';
            response.on('data', chunk => body += chunk).on('end', () => resolve({ status: response.statusCode!, body }));
        }).on('error', reject).end();
    });

    beforeEach(() => {
        opened = [];
        shown = 0;
        pageGone = false;
        openExternal = async url => { opened.push(url); };
        register();
    });
    afterEach(() => cancel());

    it('opens the browser and hands back the address it returned to, once', async () => {
        const callback = await listen();
        assert.match(callback, /^http:\/\/127\.0\.0\.1:\d+\/callback$/);
        const redirect = open(authUrl(callback));
        assert.deepEqual(opened, [authUrl(callback)]);

        const page = await request(`${callback}?code=one-shot`);

        assert.equal(page.status, 200);
        assert.match(page.body, /Return to Stream Vessel/);
        assert.equal(await redirect, `${callback}?code=one-shot`);
        assert.equal(shown, 1);
        await assert.rejects(request(`${callback}?code=again`), /ECONNREFUSED/);
    });

    it('asks to try again, and brings the app back, when the window was closed meanwhile', async () => {
        const callback = await listen();
        const redirect = open(authUrl(callback));
        pageGone = true;

        const page = await request(`${callback}?code=one-shot`);

        assert.match(page.body, /try again/);
        await redirect;
        assert.equal(shown, 1);
    });

    it('hands back a refusal too, so the page stops waiting', async () => {
        const callback = await listen();
        const redirect = open(authUrl(callback));

        const page = await request(`${callback}?error=sign_in_failed`);

        assert.match(page.body, /didn't complete/);
        assert.equal(await redirect, `${callback}?error=sign_in_failed`);
        assert.equal(shown, 1);
    });

    it('turns away anything but the callback, and goes on waiting', async () => {
        const callback = await listen();
        const redirect = open(authUrl(callback));
        const origin = new URL(callback).origin;

        for (const [url, options] of [
            [callback, {}],
            [`${callback}?code=`, {}],
            [`${origin}/favicon.ico`, {}],
            [`${callback}?code=x`, { method: 'POST' }],
            // A name an attacker pointed at this computer.
            [`${callback}?code=x`, { headers: { Host: 'rebound.example' } }],
            [callback, { path: '//evil.example/callback?code=x' }],
            [callback, { path: 'http://[' }],
        ] as [string, http.RequestOptions][]) {
            assert.equal((await request(url, options)).status, 404, `${url} ${JSON.stringify(options)}`);
        }

        await request(`${callback}?code=real`);
        assert.equal(await redirect, `${callback}?code=real`);
    });

    it('opens only a web page that leads back to its own listener', async () => {
        await assert.rejects(open(authUrl('http://127.0.0.1:50000/callback')), /Refusing/);
        const callback = await listen();
        for (const url of [
            authUrl('http://127.0.0.1:1/callback'),
            'https://sv.example/',
            `file:///etc/passwd?client_callback=${encodeURIComponent(callback)}`,
            'not a url',
        ]) {
            await assert.rejects(open(url), /Refusing/, url);
        }
        assert.deepEqual(opened, []);
    });

    it('answers null for one the user gives up, and closes the port', async () => {
        const callback = await listen();
        const redirect = open(authUrl(callback));
        cancel();
        assert.equal(await redirect, null);
        assert.equal(shown, 0);
        await assert.rejects(request(callback), /ECONNREFUSED/);
    });

    it('gives the earlier attempt up when another starts', async () => {
        const redirect = open(authUrl(await listen()));
        const second = await listen();
        assert.equal(await redirect, null);
        const next = open(authUrl(second));
        await request(`${second}?code=2`);
        assert.equal(await next, `${second}?code=2`);
    });

    it('fails when no browser opens, and when the browser never comes back', async () => {
        openExternal = async () => { throw new Error('no handler'); };
        await assert.rejects(open(authUrl(await listen())), /Could not open the browser/);

        openExternal = async () => undefined;
        register(20);
        const callback = await listen();
        // The timer does not hold the process open by itself; the listener's socket does until then.
        await assert.rejects(open(authUrl(callback)), /too long/);
        await assert.rejects(request(callback), /ECONNREFUSED/);
    });
});
