import type { Mock } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { HTTP_INTERCEPTORS, HttpHandler, HttpInterceptor, HttpRequest, provideHttpClient, withInterceptorsFromDi, withXhr } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { BehaviorSubject, Subject } from 'rxjs';
import { environment } from '../../../environments/environment';
import { KeyValueStorage } from '../runtime/key-value-storage';
import { FakeKeyValueStorage } from '../runtime/testing/fake-key-value-storage';
import { AuthService } from '../auth.service';
import { ServerAddressService } from '../server-address.service';
import { defaultBackendOrigin } from '../backend-url';
import { SERVER_CONFIG_CACHE_PREFIX, SERVER_CONFIG_TIMING, ServerConfigLoader } from './server-config-loader.service';
import { ServerConfigStateService } from './server-config-state.service';
import { AuthTokenService } from '../auth-token.service';

const ANSWER = {
    dedicated: false, branding: null,
    signIn: { mode: 'stream-vessel-login', google: true, github: true, email: true, consoleWatcher: null },
    features: { sharing: true, mcp: false },
};

/** Lets the loader's awaits (storage reads, the address) run up to its next request or write. */
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

class Watching implements HttpInterceptor {
    static seen: string[] = [];
    intercept(req: HttpRequest<unknown>, next: HttpHandler) {
        Watching.seen.push(req.url);
        return next.handle(req);
    }
}

describe('ServerConfigLoader', () => {
    let http: HttpTestingController;
    let storage: FakeKeyValueStorage;
    let state: ServerConfigStateService;
    let signedIn$: BehaviorSubject<boolean>;
    let serverChanged$: Subject<string>;
    let tokens: {
        hydrated: Promise<void>;
        token: string | null;
        invalidate: Mock;
    };
    let savedTarget: string;
    const cacheKey = () => SERVER_CONFIG_CACHE_PREFIX + defaultBackendOrigin();

    function setUp(target: string, hydrated: Promise<void> = Promise.resolve()): ServerConfigLoader {
        tokens = { hydrated, token: null, invalidate: vi.fn().mockResolvedValue(undefined) };
        (environment as any).target = target;
        storage = new FakeKeyValueStorage();
        signedIn$ = new BehaviorSubject<boolean>(false);
        serverChanged$ = new Subject<string>();
        Watching.seen = [];
        TestBed.configureTestingModule({
            providers: [
                provideHttpClient(withXhr(), withInterceptorsFromDi()),
                provideHttpClientTesting(),
                { provide: HTTP_INTERCEPTORS, useClass: Watching, multi: true },
                { provide: KeyValueStorage, useValue: storage },
                { provide: AuthService, useValue: { signedIn$ } },
                { provide: ServerAddressService, useValue: { hydrate: () => Promise.resolve(), changed$: serverChanged$ } },
                { provide: AuthTokenService, useValue: tokens },
                { provide: SERVER_CONFIG_TIMING, useValue: { timeoutMs: 1000, retryMs: 20, packagedRetryMs: 20, startupWaitMs: 50, firstWaitMs: 200 } },
            ],
        });
        http = TestBed.inject(HttpTestingController);
        state = TestBed.inject(ServerConfigStateService);
        return TestBed.inject(ServerConfigLoader);
    }

    const configRequests = () => http.match(req => req.url.endsWith('/api/install/config'));

    beforeEach(() => { savedTarget = environment.target; });

    afterEach(() => {
        (environment as any).target = savedTarget;
    });

    describe('on web', () => {

        it('waits for the answer when nothing is kept, uses it and keeps it', async () => {
            const loader = setUp('web');
            let started = false;
            const start = loader.start().then(() => started = true);
            await settle();
            expect(started).toBe(false);

            http.expectOne('/be/api/install/config').flush(ANSWER);
            await start;

            expect(state.state).toEqual(expect.objectContaining({ kind: 'config' }));
            expect((storage.store.get(cacheKey()) as any).features.mcp).toBe(false);
        });

        it('never passes the request through the interceptors, so a 401 cannot send anyone to sign in', async () => {
            const loader = setUp('web');
            const start = loader.start();
            await settle();
            http.expectOne('/be/api/install/config').flush({}, { status: 401, statusText: 'Unauthorized' });
            await start;
            expect(Watching.seen).toEqual([]);
        });

        it('uses the kept answer at once and refreshes it in the background', async () => {
            const loader = setUp('web');
            storage.store.set(cacheKey(), { ...ANSWER, features: { sharing: false } });

            await loader.start();
            const kept = state.state;
            expect(kept.kind === 'config' && kept.config.features['sharing']).toBe(false);

            http.expectOne('/be/api/install/config').flush(ANSWER);
            await settle();
            const fresh = state.state;
            expect(fresh.kind === 'config' && fresh.config.features['sharing']).toBe(true);
        });

        // A server without the route: 401 signed out, 404 signed in.
        [
            { name: '401', status: 401, body: {} },
            { name: '404', status: 404, body: {} },
        ].forEach(({ name, status, body }) => {
            it(`reads ${name} as an older server: build flags alone, and forgets the kept answer`, async () => {
                const loader = setUp('web');
                storage.store.set(cacheKey(), ANSWER);
                await loader.start();
                http.expectOne('/be/api/install/config').flush(body, { status, statusText: 'x' });
                await settle();

                expect(state.state).toEqual({ kind: 'older' });
                expect(storage.store.has(cacheKey())).toBe(false);
            });
        });

        it("shows Can't reach after a short wait on a slow first start, and opens once the answer lands", async () => {
            const loader = setUp('web');
            const start = loader.start();
            await new Promise(resolve => setTimeout(resolve, 250));
            await start;
            expect(state.state).toEqual({ kind: 'unreachable' });

            http.expectOne('/be/api/install/config').flush(ANSWER);
            await settle();
            expect(state.state).toEqual(expect.objectContaining({ kind: 'config' }));
        });

        it('is unreachable with nothing kept and no answer, and opens once the server answers', async () => {
            const loader = setUp('web');
            const start = loader.start();
            await settle();
            http.expectOne('/be/api/install/config').flush('down', { status: 503, statusText: 'Unavailable' });
            await start;
            expect(state.state).toEqual({ kind: 'unreachable' });

            await new Promise(resolve => setTimeout(resolve, 40));
            http.expectOne('/be/api/install/config').flush(ANSWER);
            await settle();
            expect(state.state).toEqual(expect.objectContaining({ kind: 'config' }));
            expect(configRequests()).toEqual([]);
        });

        // A WAF's 403, a 429, a proxy's page: none says the server has no such route.
        [
            { name: '403', status: 403, body: {} },
            { name: '429', status: 429, body: {} },
            { name: 'a page instead of a config', status: 200, body: '<!doctype html>' },
        ].forEach(({ name, status, body }) => {
            it(`keeps the kept answer on ${name}`, async () => {
                const loader = setUp('web');
                storage.store.set(cacheKey(), ANSWER);
                await loader.start();
                http.expectOne('/be/api/install/config').flush(body, { status, statusText: 'x' });
                await settle();

                expect(state.state).toEqual(expect.objectContaining({ kind: 'config' }));
                expect(storage.store.has(cacheKey())).toBe(true);
            });
        });

        it("keeps an older server's answer when the re-ask at sign-in gets none", async () => {
            const loader = setUp('web');
            const start = loader.start();
            await settle();
            http.expectOne('/be/api/install/config').flush({}, { status: 404, statusText: 'Not found' });
            await start;

            signedIn$.next(true);
            await settle();
            http.expectOne('/be/api/install/config').flush('down', { status: 503, statusText: 'Unavailable' });
            await settle();

            expect(state.state).toEqual({ kind: 'older' });
        });

        it('keeps the kept answer when the server does not answer', async () => {
            const loader = setUp('web');
            storage.store.set(cacheKey(), ANSWER);
            await loader.start();
            http.expectOne('/be/api/install/config').error(new ProgressEvent('error'));
            await settle();
            expect(state.state).toEqual(expect.objectContaining({ kind: 'config' }));
        });

        it('asks again on a sign-in after the start', async () => {
            const loader = setUp('web');
            storage.store.set(cacheKey(), ANSWER);
            await loader.start();
            http.expectOne('/be/api/install/config').flush(ANSWER);
            await settle();

            signedIn$.next(true);
            await settle();
            http.expectOne('/be/api/install/config').flush(ANSWER);
        });
    });

    describe('in a packaged app', () => {

        it('waits for the stored token, so a signed-in start uses the kept answer from the first screen', async () => {
            let hydrate!: () => void;
            const loader = setUp('extension', new Promise<void>(resolve => hydrate = resolve));
            storage.store.set(cacheKey(), ANSWER);
            const start = loader.start();
            await settle();
            // The token is read: until now signedIn$ said false whatever was stored.
            signedIn$.next(true);
            hydrate();
            await start;

            expect(state.state).toEqual(expect.objectContaining({ kind: 'config' }));
            configRequests()[0].flush(ANSWER);
        });

        it('asks nothing while signed out: the build flags decide', async () => {
            const loader = setUp('extension');
            await loader.start();
            expect(configRequests()).toEqual([]);
            expect(state.state).toEqual({ kind: 'not-read' });
        });

        it('asks once signed in, uses the kept answer meanwhile, and lets go of it on sign-out', async () => {
            const loader = setUp('extension');
            storage.store.set(cacheKey(), { ...ANSWER, features: { sharing: false } });
            await loader.start();

            signedIn$.next(true);
            await settle();
            const kept = state.state;
            expect(kept.kind === 'config' && kept.config.features['sharing']).toBe(false);
            configRequests()[0].flush(ANSWER);
            await settle();
            const fresh = state.state;
            expect(fresh.kind === 'config' && fresh.config.features['sharing']).toBe(true);

            signedIn$.next(false);
            expect(state.state).toEqual({ kind: 'not-read' });
        });

        it('goes by the build flags when signed in with nothing kept and no answer, and asks again until signed out', async () => {
            const loader = setUp('extension');
            signedIn$.next(true);
            await loader.start();
            await settle();
            configRequests()[0].flush('down', { status: 502, statusText: 'Bad gateway' });
            await settle();
            expect(state.state).toEqual({ kind: 'unreachable' });

            await new Promise(resolve => setTimeout(resolve, 40));
            configRequests()[0].flush('down', { status: 502, statusText: 'Bad gateway' });
            await settle();
            signedIn$.next(false);
            await new Promise(resolve => setTimeout(resolve, 40));
            expect(configRequests()).toEqual([]);
        });

        it('has the answer once the server is back', async () => {
            const loader = setUp('extension');
            signedIn$.next(true);
            await loader.start();
            await settle();
            configRequests()[0].flush('down', { status: 502, statusText: 'Bad gateway' });
            await new Promise(resolve => setTimeout(resolve, 40));
            configRequests()[0].flush(ANSWER);
            await settle();
            expect(state.state.kind).toBe('config');
        });

        it('sends the token, and ends the session when the server refuses it rather than reading an older server', async () => {
            const loader = setUp('extension');
            storage.store.set(cacheKey(), ANSWER);
            tokens.token = 'svcs_revoked';
            signedIn$.next(true);
            await loader.start();
            await settle();
            const request = configRequests()[0];
            expect(request.request.headers.get('Authorization')).toBe('Bearer svcs_revoked');
            request.flush({ error: 'invalid_token' }, { status: 401, statusText: 'Unauthorized' });
            await settle();

            expect(tokens.invalidate).toHaveBeenCalled();
            expect(state.state.kind).not.toBe('older');
            expect(storage.store.has(cacheKey())).toBe(true);
        });

        it('reads a 404 to a signed-in request as an older server', async () => {
            const loader = setUp('extension');
            tokens.token = 'svcs_abc';
            signedIn$.next(true);
            await loader.start();
            await settle();
            configRequests()[0].flush({}, { status: 404, statusText: 'Not Found' });
            await settle();

            expect(state.state).toEqual({ kind: 'older' });
            expect(tokens.invalidate).not.toHaveBeenCalled();
        });

        it('asks again when the user picks another server', async () => {
            const loader = setUp('extension');
            signedIn$.next(true);
            await loader.start();
            await settle();
            configRequests()[0].flush(ANSWER);
            await settle();

            serverChanged$.next('https://other.example');
            await settle();
            expect(configRequests().length).toBe(1);
        });
    });
});
