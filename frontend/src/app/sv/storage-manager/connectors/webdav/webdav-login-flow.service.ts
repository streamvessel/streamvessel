import { Injectable, NgZone } from '@angular/core';
import { exhaustMap, filter, from, Observable, take, throwError, timeout, timer } from 'rxjs';
import { sameOrigin, serverRootOf } from './webdav-providers';
import { outsideZone } from '../../../../utils/zone';

/** Every two seconds: often enough that approval feels immediate, rare enough to be no load. */
export const LOGIN_FLOW_POLL_MS = 2_000;

/**
 * Ours, not the protocol's. Nextcloud keeps a ticket alive for about twenty minutes, and a
 * dialog forgotten behind another window would poll the user's server for all of them.
 * Five is longer than anyone takes to sign in, including a second factor.
 */
export const LOGIN_FLOW_CAP_MS = 5 * 60_000;

const REQUEST_TIMEOUT_MS = 8_000;

/** What the server answered when asked to start a login. */
export interface LoginFlowStart {
    /** The page the user signs in on. Same origin as the server, checked. */
    loginUrl: string;
    poll: { token: string, endpoint: string };
}

/** What a successful poll hands back: an app password, minted for this connection. */
export interface LoginFlowCredentials {
    /**
     * The name to authenticate with, which is not always the one typed: a Nextcloud that
     * signs people in by email answers with the email here, and that is what Basic needs.
     */
    loginName: string;
    appPassword: string;
}

/**
 * The server does not offer Login Flow v2, or answered in a shape that cannot be trusted.
 * Both mean the same thing to the dialog: go back to the password field.
 */
export class LoginFlowUnavailable extends Error {
    constructor(reason: string) {
        super(`Login Flow v2 is not available here: ${reason}`);
        this.name = 'LoginFlowUnavailable';
    }
}

export class LoginFlowTimedOut extends Error {
    constructor() {
        super('Signing in took too long.');
        this.name = 'LoginFlowTimedOut';
    }
}

/**
 * Nextcloud's Login Flow v2: the way to obtain an app password without the user leaving
 * the app to create one by hand.
 *
 * Ask the server to start a login and it answers with a page and a ticket. The user signs
 * in on that page — on their own server, with their own password and second factor, none
 * of which passes through here — and the ticket, polled, eventually answers with a freshly
 * minted app password. That password is then used exactly as a typed one is, as Basic on
 * every request: this is a shorter way to obtain the same credential, not a second auth
 * system.
 *
 * Opening the page is the caller's business.
 *
 * Both requests are cross-origin, so the caller must hold the host grant first — the same
 * ordering the probe needs.
 */
@Injectable({ providedIn: 'root' })
export class WebDavLoginFlowService {

    constructor(private zone: NgZone) {
    }

    /**
     * Rejects with LoginFlowUnavailable for every answer that means "not here"; a network
     * failure comes through as itself, because an unreachable server is a different message
     * from one that does not offer the flow.
     */
    async start(baseUrl: string): Promise<LoginFlowStart> {
        const root = serverRootOf(baseUrl);
        if (!root) {
            throw new LoginFlowUnavailable('the address is not a web address');
        }
        // The user types their ACCOUNT password on the page this hands out, so a plaintext
        // one would show it to anyone on the LAN — a wider exposure than the app password
        // assertSecureUrl lets travel to a private address over http.
        if (!root.startsWith('https://')) {
            throw new LoginFlowUnavailable('the server is not on https');
        }
        const response = await fetch(`${root}/index.php/login/v2`, {
            method: 'POST',
            credentials: 'omit',
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        if (!response.ok) {
            throw new LoginFlowUnavailable(`the server answered ${response.status}`);
        }
        const body = await response.json().catch(() => null) as
            { login?: unknown, poll?: { token?: unknown, endpoint?: unknown } } | null;
        const loginUrl = body?.login;
        const token = body?.poll?.token;
        const endpoint = body?.poll?.endpoint;
        if (typeof loginUrl !== 'string' || typeof token !== 'string' || typeof endpoint !== 'string') {
            throw new LoginFlowUnavailable('the answer was not a login flow');
        }
        // Both are chosen by the server, so both are held to the server's own origin. The
        // login URL becomes an href the user clicks, so another origin would be the server
        // choosing where the user signs in — and a `javascript:` URL has origin "null", so
        // this rules that out too. The endpoint receives the token, and anywhere else would
        // need a host grant the user never asked for.
        if (!sameOrigin(loginUrl, root) || !sameOrigin(endpoint, root)) {
            throw new LoginFlowUnavailable('the server pointed somewhere else');
        }
        return { loginUrl, poll: { token, endpoint } };
    }

    /**
     * Polls until the user has approved, then emits once and completes. Unsubscribing stops
     * it — which is how closing the dialog cancels — and it errors with LoginFlowTimedOut
     * after LOGIN_FLOW_CAP_MS.
     *
     * exhaustMap rather than switchMap or mergeMap: a poll slower than the interval must be
     * neither cancelled nor overlapped. The success answer is handed out once, so two polls
     * in flight are two chances to read it and one to lose it.
     *
     * Outside the zone: up to 150 requests, each crossing several turns of the event loop,
     * for a dialog that only needs to redraw once, when the answer lands.
     */
    waitForCredentials(start: LoginFlowStart): Observable<LoginFlowCredentials> {
        return timer(0, LOGIN_FLOW_POLL_MS).pipe(
            exhaustMap(() => from(this.pollOnce(start))),
            filter((credentials): credentials is LoginFlowCredentials => credentials !== null),
            take(1),
            timeout({ first: LOGIN_FLOW_CAP_MS, with: () => throwError(() => new LoginFlowTimedOut()) }),
            outsideZone(this.zone),
        );
    }

    /**
     * null for "not yet". Nextcloud answers 404 until the user approves, and a dropped
     * request is treated the same way: a five-minute wait has to survive one, and the cap is
     * what bounds it. A 200 without a password is not "not yet" — it is broken, and saving a
     * connection with no password is worse than saying so.
     */
    private async pollOnce(start: LoginFlowStart): Promise<LoginFlowCredentials | null> {
        let response: Response;
        try {
            response = await fetch(start.poll.endpoint, {
                method: 'POST',
                credentials: 'omit',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: new URLSearchParams({ token: start.poll.token }),
                signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
            });
        } catch {
            return null;
        }
        if (!response.ok) {
            return null;
        }
        const body = await response.json().catch(() => null) as
            { loginName?: unknown, appPassword?: unknown } | null;
        if (typeof body?.loginName !== 'string' || typeof body?.appPassword !== 'string'
            || !body.appPassword) {
            throw new LoginFlowUnavailable('the server approved the login but sent no password');
        }
        return { loginName: body.loginName, appPassword: body.appPassword };
    }
}

