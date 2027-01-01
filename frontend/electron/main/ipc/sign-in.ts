import http from 'http';
import type { AddressInfo } from 'net';
import { Channels } from '../../shared/ipc-channels';
import type { IpcRegistrar } from './caller';

/** Long enough for a password, a second factor and a consent page; then the port is given back. */
const SIGN_IN_TIMEOUT_MS = 10 * 60_000;

/** The server accepts exactly this address, on any port (`ClientCallbacks` in the backend). */
const HOST = '127.0.0.1';
const CALLBACK_PATH = '/callback';

const page = (title: string, text: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Stream Vessel</title>
<style>:root{color-scheme:light dark}body{font:16px/1.5 system-ui,sans-serif;display:grid;place-content:center;min-height:90vh;text-align:center}</style>
</head><body><h1>${title}</h1><p>${text}</p></body></html>`;

const DONE_PAGE = page('Return to Stream Vessel', 'The app is finishing your sign-in. You can close this tab.');
const FAILED_PAGE = page('Sign-in didn\'t complete', 'Return to Stream Vessel to try again. You can close this tab.');

export interface SignInHost {
    /** Opens the system browser. */
    openExternal(url: string): Promise<void>;
    /** Brings the app back in front of the browser once the browser's part is done, in a new window if it has none. */
    showApp(): void;
}

/** One sign-in: the listener on this computer and what it is waiting for. */
interface Attempt {
    callback: string;
    /** The address the browser was sent back to, or null when the attempt was given up. */
    redirect: Promise<string | null>;
    fail(error: Error): void;
    giveUp(): void;
}

/**
 * Google and GitHub sign-in, in the system browser: Google refuses an embedded one. The server runs
 * the whole exchange with the provider and sends the browser back to a listener on this computer
 * (RFC 8252), which hands the page the address with its one-shot code. The code buys nothing
 * without the verifier, which never leaves the page.
 *
 * One attempt at a time: starting another gives the earlier one up.
 */
export function registerSignInHandlers(ipc: IpcRegistrar, host: SignInHost, timeoutMs: number = SIGN_IN_TIMEOUT_MS): void {
    let current: Attempt | undefined;

    ipc.on(Channels.SignInCancel, () => current?.giveUp());

    ipc.handle(Channels.SignInListen, async (event): Promise<string> => {
        current?.giveUp();
        const attempt = await listen(timeoutMs, () => event.sender.isDestroyed());
        // Another call may have got here first while this one waited for its port.
        current?.giveUp();
        current = attempt;
        return attempt.callback;
    });

    ipc.handle(Channels.SignInOpen, async (_event, url: string): Promise<string | null> => {
        const attempt = current;
        if (!attempt || !leadsBackTo(attempt.callback, url)) {
            throw new Error('Refusing to open an address that is not this sign-in.');
        }
        host.openExternal(url).catch(() => attempt.fail(new Error('Could not open the browser.')));
        const redirect = await attempt.redirect;
        if (redirect !== null) host.showApp();
        return redirect;
    });
}

/** Whether `url` is a web page that will send the browser back to `callback`. */
function leadsBackTo(callback: string, url: string): boolean {
    const parsed = URL.parse(url);
    return (parsed?.protocol === 'https:' || parsed?.protocol === 'http:')
        && parsed.searchParams.get('client_callback') === callback;
}

/** `pageGone`: whether the window that asked was closed, as a Mac's can be with the app still running. */
async function listen(timeoutMs: number, pageGone: () => boolean): Promise<Attempt> {
    let resolve!: (redirect: string | null) => void;
    let reject!: (error: Error) => void;
    const redirect = new Promise<string | null>((res, rej) => { resolve = res; reject = rej; });
    // The page may never ask for it: a reload between listening and opening the browser.
    redirect.catch((): undefined => undefined);

    const server = http.createServer((request, response) => {
        const answer = (status: number, body: string) => response.writeHead(status, {
            'Content-Type': 'text/html; charset=utf-8',
            'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
            'Referrer-Policy': 'no-referrer',
            'Cache-Control': 'no-store',
            Connection: 'close',
        }).end(body);
        // Any page in the browser can reach this port. Only what carries a code or the
        // server's refusal, sent to the literal address, ends the wait; the rest is turned away and the sign-in goes on.
        const url = request.headers.host === authority ? URL.parse(request.url ?? '', origin) : null;
        if (request.method !== 'GET' || url?.origin !== origin || url.pathname !== CALLBACK_PATH
            || !(url.searchParams.get('code') || url.searchParams.get('error'))) {
            answer(404, '');
            return;
        }
        // The verifier went with the page, so a code it did not wait for is no use to anyone.
        answer(200, url.searchParams.get('code') && !pageGone() ? DONE_PAGE : FAILED_PAGE);
        settle(() => resolve(url.href));
    });

    await new Promise<void>((listening, failed) => {
        server.once('error', failed);
        server.listen(0, HOST, listening);
    });
    const authority = `${HOST}:${(server.address() as AddressInfo).port}`;
    const origin = `http://${authority}`;

    const settle = (outcome: () => void) => {
        clearTimeout(timer);
        server.close();
        outcome();
    };
    const timer = setTimeout(() => settle(() => reject(new Error('The sign-in took too long.'))), timeoutMs);
    timer.unref();

    return {
        callback: origin + CALLBACK_PATH,
        redirect,
        fail: error => settle(() => reject(error)),
        giveUp: () => settle(() => resolve(null)),
    };
}
