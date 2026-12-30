import { Inject, Injectable, InjectionToken, NgZone } from '@angular/core';
import { HttpBackend, HttpClient, HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { catchError, combineLatest, filter, firstValueFrom, map, of, skip, startWith, timeout } from 'rxjs';
import { KeyValueStorage } from '../runtime/key-value-storage';
import { AuthService } from '../auth.service';
import { ServerAddressService } from '../server-address.service';
import { backendBase, backendOrigin } from '../backend-url';
import { packagedApp } from '../target';
import { isPublicLinkUrl } from '../is-logged-in.guard';
import { AuthTokenService } from '../auth-token.service';
import { FeaturesService } from '../features.service';
import { loginAvailable } from '../login-availability';
import { usesClientToken } from '../client-token';
import { sameConfig, ServerConfigStateService } from './server-config-state.service';
import { ServerConfig, ServerConfigState, parseServerConfig } from './server-config';

/** Kept per server: an answer belongs to the server that gave it. */
export const SERVER_CONFIG_CACHE_PREFIX = 'server_config:';

export interface ServerConfigTiming {
    /** How long one ask may take before it counts as no answer. */
    timeoutMs: number;
    /** How often the web app asks again while it has nothing to go by. */
    retryMs: number;
    /** The same for a signed-in packaged app, which runs on its build flags meanwhile. */
    packagedRetryMs: number;
    /** How long a packaged app's startup waits for its kept answer. */
    startupWaitMs: number;
    /** How long the web app's first start, with nothing kept, waits before showing "Can't reach". */
    firstWaitMs: number;
}

export const SERVER_CONFIG_TIMING = new InjectionToken<ServerConfigTiming>('SERVER_CONFIG_TIMING', {
    providedIn: 'root',
    factory: () => ({ timeoutMs: 10_000, retryMs: 5_000, packagedRetryMs: 30_000, startupWaitMs: 1_500, firstWaitMs: 3_000 }),
});

type Outcome = Extract<ServerConfigState, { kind: 'config' | 'older' }> | { kind: 'no-answer' } | { kind: 'signed-out' };

/**
 * Asks the server which features it serves (`GET /be/api/install/config`) and keeps the last good
 * answer per server, so the next start uses it at once and asks again in the background.
 *
 * - Web: at startup, from the kept answer, or waiting for the server when there is none. With
 *   neither, the state is `unreachable` ("Can't reach Stream Vessel"), and this asks again every
 *   few seconds until the server answers.
 * - Extension and desktop app: only while signed in. Signed out, the build flags decide. Signed in
 *   with neither, they decide too, and this asks again now and then: some features need the answer.
 *
 * Both ask again on sign-in and on a change of server.
 *
 * The request goes through `HttpBackend`, past every interceptor: on web an older server answers
 * it 401 signed out, which must never send anyone to sign in, and a retry interceptor would only
 * hold the start up. A packaged app sends its token itself, and a 401 to it means the token was
 * revoked or expired: that ends the session, as any other `/api` call's 401 does.
 */
@Injectable({ providedIn: 'root' })
export class ServerConfigLoader {

    private readonly http: HttpClient;
    /** Bumped by every load and reset: an answer for an older one is dropped. */
    private generation = 0;
    private retryTimer?: ReturnType<typeof setTimeout>;
    private started = false;
    /** The server the state belongs to: a change of server never keeps the previous one's answer. */
    private origin: string | null = null;

    constructor(backend: HttpBackend,
                private storage: KeyValueStorage,
                private store: ServerConfigStateService,
                private auth: AuthService,
                private address: ServerAddressService,
                private tokens: AuthTokenService,
                private features: FeaturesService,
                private zone: NgZone,
                @Inject(SERVER_CONFIG_TIMING) private timing: ServerConfigTiming) {
        this.http = new HttpClient(backend);
    }

    /** The APP_INITIALIZER: resolves once the app has something to go by, or knows it has nothing. */
    async start(): Promise<void> {
        if (this.started) return;
        this.started = true;
        // The kept answer is keyed by the server in use, which a packaged app reads from storage.
        await this.address.hydrate();
        return packagedApp() ? this.startPackaged() : this.startWeb();
    }

    /** Asks now, from the "Can't reach" screen's Retry. */
    retryNow(): void {
        void this.load();
    }

    private async startWeb(): Promise<void> {
        const first = this.load();
        // Subscribed before the wait, so the session check runs alongside the request. Asks again on
        // every sign-in after the start, not for the session the app started with.
        this.auth.signedIn$.pipe(skip(1), filter(signedIn => signedIn))
            .subscribe(() => void this.load());
        // A public link's visitor is never held up: the page needs nothing the server switches.
        if (isPublicLinkUrl(location.pathname)) {
            return;
        }
        // A slow server shows "Can't reach" rather than a blank page; the ask goes on behind it.
        await waitAtMost(first, this.timing.firstWaitMs);
        if (this.store.state.kind === 'not-read') {
            this.store.set({ kind: 'unreachable' });
        }
    }

    private async startPackaged(): Promise<void> {
        const deadline = Date.now() + this.timing.startupWaitMs;
        // signedIn$ reads false until the stored token is read, which a parallel initializer does:
        // deciding before that would start a signed-in app on its build flags and switch later.
        if (loginAvailable(this.features) && usesClientToken()) {
            await waitAtMost(this.tokens.hydrated, this.timing.startupWaitMs);
        }
        let decided!: () => void;
        const firstDecision = new Promise<void>(resolve => decided = resolve);
        combineLatest([this.auth.signedIn$, this.address.changed$.pipe(startWith(null))])
            .subscribe(([signedIn]) => {
                if (signedIn) {
                    void this.load(decided);
                } else {
                    this.reset();
                    decided();
                }
            });
        await waitAtMost(firstDecision, Math.max(0, deadline - Date.now()));
    }

    private reset(): void {
        this.generation++;
        this.stopRetrying();
        this.store.set({ kind: 'not-read' });
    }

    /**
     * Uses the kept answer at once and asks in the background; with none kept, waits for the
     * answer. `kept` is called once the kept answer, if any, is in use.
     */
    private async load(kept?: () => void): Promise<void> {
        const generation = ++this.generation;
        this.stopRetrying();
        const origin = backendOrigin();
        if (origin !== this.origin) {
            this.origin = origin;
            this.store.set({ kind: 'not-read' });
        }
        const cached = await this.readKept(origin);
        if (generation !== this.generation) return;
        if (cached) {
            this.store.set({ kind: 'config', config: cached, fresh: false });
        }
        kept?.();
        const asked = this.ask(generation, origin);
        if (!cached) {
            await asked;
        }
    }

    private async ask(generation: number, origin: string): Promise<void> {
        const outcome = await this.fetch();
        if (generation !== this.generation) return;
        switch (outcome.kind) {
            case 'config': {
                const unchanged = sameConfig(this.store.state, outcome);
                this.store.set(outcome);
                if (!unchanged) {
                    await this.storage.set(SERVER_CONFIG_CACHE_PREFIX + origin, outcome.config).catch(() => undefined);
                }
                return;
            }
            case 'signed-out':
                // Signing out resets the state; the inside of the zone draws the sign-in page.
                this.zone.run(() => void this.tokens.invalidate());
                return;
            case 'older':
                this.store.set({ kind: 'older' });
                await this.storage.remove(SERVER_CONFIG_CACHE_PREFIX + origin).catch(() => undefined);
                return;
            default: {
                // An answer already in use stands (kept, or this session's config or `older`): a
                // re-ask at sign-in that times out must not take the running app away.
                const current = this.store.state.kind;
                if (current === 'config' || current === 'older') return;
                this.store.set({ kind: 'unreachable' });
                this.retryTimer = setTimeout(() => void this.load(),
                    packagedApp() ? this.timing.packagedRetryMs : this.timing.retryMs);
            }
        }
    }

    private fetch(): Promise<Outcome> {
        const token = this.tokens.token;
        const headers = token ? new HttpHeaders({ Authorization: `Bearer ${token}` }) : undefined;
        return firstValueFrom(this.http.get<unknown>(`${backendBase()}/api/install/config`, { headers }).pipe(
            timeout(this.timing.timeoutMs),
            map((raw): Outcome => {
                const config = parseServerConfig(raw);
                return config ? { kind: 'config', config, fresh: true } : { kind: 'no-answer' };
            }),
            catchError(error => of(outcomeOf(error, !!token))),
        ));
    }

    private async readKept(origin: string): Promise<ServerConfig | null> {
        try {
            return parseServerConfig(await this.storage.get(SERVER_CONFIG_CACHE_PREFIX + origin));
        } catch {
            return null;
        }
    }

    private stopRetrying(): void {
        clearTimeout(this.retryTimer);
        this.retryTimer = undefined;
    }
}

/**
 * 401 and 404 mean an older server: without the route, it guards `/api/**` and answers 401 signed
 * out and 404 signed in. A 401 to a request that carried a token is that token refused instead. Anything else is no answer: a timeout, a 5xx, a 429 or 408, a WAF's 403,
 * a proxy's or captive portal's page (a 200 that is not a config). Reading those as "older" would
 * drop the kept answer and show what the server switched off for the rest of the session.
 */
function outcomeOf(error: unknown, withToken: boolean): Outcome {
    if (error instanceof HttpErrorResponse && error.status === 401 && withToken) {
        return { kind: 'signed-out' };
    }
    if (error instanceof HttpErrorResponse && (error.status === 401 || error.status === 404)) {
        return { kind: 'older' };
    }
    return { kind: 'no-answer' };
}

/** Settles with `promise` or after `ms`, whichever comes first; the timer never outlives the wait. */
function waitAtMost(promise: Promise<unknown>, ms: number): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>(resolve => timer = setTimeout(resolve, ms));
    return Promise.race([promise.then(() => undefined), timeout]).finally(() => clearTimeout(timer));
}
