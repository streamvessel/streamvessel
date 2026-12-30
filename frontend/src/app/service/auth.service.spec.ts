import type { MockedObject } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient, withXhr } from '@angular/common/http';
import { provideHttpClientTesting, HttpTestingController } from '@angular/common/http/testing';
import { Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { toArray } from 'rxjs/operators';
import { AuthService } from './auth.service';
import { AuthTokenService, CLIENT_TOKEN_KEY } from './auth-token.service';
import { FeaturesService } from './features.service';
import { AnalyticsService } from './analytics.service';
import { KeyValueStorage } from './runtime/key-value-storage';
import { FakeKeyValueStorage } from './runtime/testing/fake-key-value-storage';
import { SKIP_RETRY } from '../interceptors/http-context-tokens';
import { environment } from '../../environments/environment';
import { spyObj } from '../../testing/spy-obj';

import { ServerConfigStateService } from './server-config/server-config-state.service';
import { dedicatedInstall } from './server-config/server-features.testing';

describe('AuthService', () => {
    let service: AuthService;
    let analyticsService: MockedObject<AnalyticsService>;
    let httpMock: HttpTestingController;
    let authToken: AuthTokenService;
    let storage: FakeKeyValueStorage;
    let features: Record<string, boolean>;

    const wasTarget = environment.target;

    const signIn = () => authToken.store({
        token: 'svcs_abc',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        email: 'user@example.com'
    });

    /** One macrotask turn, which drains the promise chain logoutPackaged() starts. */
    const settle = () => new Promise<void>(resolve => setTimeout(resolve));

    beforeEach(() => {
        analyticsService = spyObj<AnalyticsService>('AnalyticsService', ['trackLogout']);
        storage = new FakeKeyValueStorage();
        features = {};

        TestBed.configureTestingModule({
            providers: [
                provideHttpClient(withXhr()),
                provideHttpClientTesting(),
                AuthService,
                { provide: Router, useValue: { navigate: () => { } } },
                { provide: FeaturesService, useValue: { isEnabled: (flag: string) => !!features[flag] } },
                { provide: AnalyticsService, useValue: analyticsService },
                { provide: KeyValueStorage, useValue: storage }
            ]
        });

        service = TestBed.inject(AuthService);
        httpMock = TestBed.inject(HttpTestingController);
        authToken = TestBed.inject(AuthTokenService);
    });

    afterEach(() => {
        environment.target = wasTarget;
        httpMock.verify();
    });

    it('should create', () => {
        expect(service).toBeTruthy();
    });

    it('should track logout event when logout() is called', () => {
        service.logout();

        expect(analyticsService.trackLogout).toHaveBeenCalled();

        const req = httpMock.expectOne(r => r.url.includes('/logout'));
        req.flush({});
    });

    it('navigates to /login after a successful logout', () => {
        const router = TestBed.inject(Router);
        const navigate = vi.spyOn(router, 'navigate').mockImplementation(() => undefined);

        service.logout();

        const req = httpMock.expectOne(r => r.url.includes('/logout'));
        req.flush({});

        expect(navigate).toHaveBeenCalledWith(['/', 'login']);
    });

    it('does not navigate and logs the error when logout fails', () => {
        const router = TestBed.inject(Router);
        const navigate = vi.spyOn(router, 'navigate').mockImplementation(() => undefined);
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);

        service.logout();

        const req = httpMock.expectOne(r => r.url.includes('/logout'));
        req.flush('boom', { status: 500, statusText: 'Server Error' });

        expect(navigate).not.toHaveBeenCalled();
        expect(consoleError).toHaveBeenCalled();
    });

    it('logs out over /logout on the web path', () => {
        service.logout();

        httpMock.expectNone(r => r.url.endsWith('/auth/token'));
        const req = httpMock.expectOne(r => r.url.endsWith('/logout'));

        expect(req.request.method).toBe('POST');
        req.flush({});
    });

    it('does not navigate to login when login is disabled', () => {
        features['DISABLE_LOGIN'] = true;
        const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockImplementation(() => undefined);

        service.login('/s3-connections', 'menu');

        expect(navigate).not.toHaveBeenCalled();
        expect(localStorage.getItem(service.SAVED_REQUEST_PATH_KEY)).toBeNull();
        expect(localStorage.getItem(service.SAVED_LOGIN_SOURCE_KEY)).toBeNull();
    });

    it('does not perform logout when login is disabled', () => {
        features['DISABLE_LOGIN'] = true;

        service.logout();

        expect(analyticsService.trackLogout).not.toHaveBeenCalled();
        httpMock.expectNone(() => true);
    });

    describe('isUserLoggedIn', () => {

        // Login availability is the only policy flag. The target determines whether an
        // enabled login is session-backed (web) or client-token-backed (extension, desktop).
        ([
            ['extension', false, 'token'],
            ['extension', true, 'signed-out'],
            ['web', false, 'cookie'],
            ['web', true, 'signed-out'],
            ['desktop', false, 'token'],
            ['desktop', true, 'signed-out'],
        ] as const).forEach(([target, disableLogin, expected]) => {
            it(`answers from the ${expected} path when target=${target} DISABLE_LOGIN=${disableLogin}`, async () => {
                await signIn();
                environment.target = target;
                features['DISABLE_LOGIN'] = disableLogin;

                const answer = firstValueFrom(service.isUserLoggedIn());

                if (expected === 'cookie') {
                    httpMock.expectOne(r => r.method === 'GET' && r.url.endsWith('/auth')).flush({ status: true });
                    expect(await answer).toBe(true);
                }
                else {
                    httpMock.expectNone(() => true);
                    expect(await answer).toBe(expected === 'token');
                }
            });
        });
    });

    describe('registrationCompleted$', () => {
        const REGISTRATION = (r: { url: string }) => r.url.endsWith('/api/users/me/registration');

        it('keeps the server\'s answer on the shared install', () => {
            let completed: boolean | undefined;
            service.registrationCompleted$().subscribe(value => completed = value);
            httpMock.expectOne(REGISTRATION).flush({ status: false });

            expect(completed).toBe(false);
        });

        // Still asked: the answer is what shows the session stuck.
        it('asks, and counts a provider\'s user as registered whatever an older server says', () => {
            TestBed.inject(ServerConfigStateService).set(dedicatedInstall());
            let completed: boolean | undefined;
            service.registrationCompleted$().subscribe(value => completed = value);
            httpMock.expectOne(REGISTRATION).flush({ status: false });

            expect(completed).toBe(true);
        });
    });

    describe('accountAccess$ on a packaged client', () => {
        const REGISTRATION = (r: {
            url: string;
        }) => r.url.endsWith('/api/users/me/registration');

        beforeEach(() => {
            environment.target = 'extension';
        });

        function seen(): string[] {
            const states: string[] = [];
            const sub = service.accountAccess$.subscribe(state => states.push(state));
            sub.unsubscribe();
            return states;
        }

        it('is signed out with no token, without asking the server', () => {
            expect(seen()).toEqual(['signed-out']);
            httpMock.expectNone(REGISTRATION);
        });

        it('waits while the answer is in flight rather than guessing', async () => {
            await signIn();
            const states: string[] = [];
            const sub = service.accountAccess$.subscribe(state => states.push(state));

            expect(states).toEqual(['waiting']);

            httpMock.expectOne(REGISTRATION).flush({ status: true });
            expect(states).toEqual(['waiting', 'ready']);
            sub.unsubscribe();
        });

        it('says the terms are outstanding when that is what the server said', async () => {
            await signIn();
            const states: string[] = [];
            const sub = service.accountAccess$.subscribe(state => states.push(state));

            httpMock.expectOne(REGISTRATION).flush({ status: false });

            expect(states).toEqual(['waiting', 'terms']);
            sub.unsubscribe();
        });

        it('does not blame the terms when the account could not be reached', async () => {
            await signIn();
            const states: string[] = [];
            const sub = service.accountAccess$.subscribe(state => states.push(state));

            httpMock.expectOne(REGISTRATION).error(new ProgressEvent('offline'));

            expect(states).toEqual(['waiting', 'unavailable']);
            sub.unsubscribe();
        });

        it('does not hand a late reader the failure it was just asked to retry', async () => {
            await signIn();
            const held = service.accountAccess$.subscribe();
            httpMock.expectOne(REGISTRATION).error(new ProgressEvent('offline'));

            service.registrationChanged();
            let ready: boolean | undefined;
            const late = service.accountReady$.subscribe(value => ready = value);

            expect(ready).toBeUndefined();

            httpMock.expectOne(REGISTRATION).flush({ status: true });
            expect(ready).toBe(true);
            late.unsubscribe();
            held.unsubscribe();
        });

        it('keeps the waiting state out of accountReady$', async () => {
            await signIn();
            const ready: boolean[] = [];
            const sub = service.accountReady$.subscribe(value => ready.push(value));

            expect(ready).toEqual([]);

            httpMock.expectOne(REGISTRATION).flush({ status: true });
            expect(ready).toEqual([true]);
            sub.unsubscribe();
        });
    });

    describe('accountReady$ on a packaged client', () => {
        const REGISTRATION = (r: {
            url: string;
        }) => r.url.endsWith('/api/users/me/registration');

        beforeEach(() => {
            environment.target = 'extension';
        });

        it('asks again when told the profile was saved', async () => {
            await signIn();
            const seen: boolean[] = [];
            const sub = service.accountReady$.subscribe(value => seen.push(value));
            httpMock.expectOne(REGISTRATION).flush({ status: false });

            service.registrationChanged();
            httpMock.expectOne(REGISTRATION).flush({ status: true });

            expect(seen).toEqual([false, true]);
            sub.unsubscribe();
        });


        // A failure must not be remembered for the life of the token.
        it('asks again on the next read after a failure', async () => {
            await signIn();
            let first: boolean | undefined;
            const failed = service.accountReady$.subscribe(value => first = value);
            httpMock.expectOne(REGISTRATION).error(new ProgressEvent('offline'));
            expect(first).toBe(false);
            failed.unsubscribe();

            let ready: boolean | undefined;
            const next = service.accountReady$.subscribe(value => ready = value);
            httpMock.expectOne(REGISTRATION).flush({ status: true });

            expect(ready).toBe(true);
            next.unsubscribe();
        });
    });

    describe('the page a sign-in resumes on', () => {

        it('hands back the interrupted page once', () => {
            service.saveRequestPath('/s3-explorer?open=abc');

            expect(service.takeSavedRequestPath()).toBe('/s3-explorer?open=abc');
            expect(service.takeSavedRequestPath()).toBeNull();
        });

        it('has nothing when nothing was saved', () => {
            expect(service.takeSavedRequestPath()).toBeNull();
        });

        it('never resumes onto a login page', () => {
            // Saving it would send the user straight back to the form they just left.
            service.saveRequestPath('/login');

            expect(service.takeSavedRequestPath()).toBeNull();
        });
    });

    describe('session state for the top bar', () => {

        it('reads the address from the stored token on a packaged build', async () => {
            environment.target = 'extension';
            features['DISABLE_LOGIN'] = false;
            await signIn();

            expect(await firstValueFrom(service.signedInEmail$)).toBe('user@example.com');
            httpMock.expectNone(() => true);
        });

        it('does not ask who you are while signed out', async () => {
            environment.target = 'web';
            features['DISABLE_LOGIN'] = false;

            const email = firstValueFrom(service.signedInEmail$);
            httpMock.expectOne(r => r.url.endsWith('/auth')).flush({ status: false });

            // NotAuthorizedInterceptor turns a /be/api 401 into a redirect to /login,
            // which would eject the user from whatever page they are on.
            httpMock.expectNone(r => r.url.endsWith('/api/users/me'));
            expect(await email).toBeNull();
        });

        it('asks the backend who you are on web, probing once however many streams watch', async () => {
            environment.target = 'web';
            features['DISABLE_LOGIN'] = false;

            const signedIn = firstValueFrom(service.signedIn$);
            const email = firstValueFrom(service.signedInEmail$);

            httpMock.expectOne(r => r.url.endsWith('/auth')).flush({ status: true });
            httpMock.expectOne(r => r.url.endsWith('/api/users/me')).flush({ email: 'web@example.com' });

            expect(await signedIn).toBe(true);
            expect(await email).toBe('web@example.com');
        });

        it('applies a web sign-out without asking again', async () => {
            environment.target = 'web';
            features['DISABLE_LOGIN'] = false;
            const states: boolean[] = [];
            service.signedIn$.subscribe(v => states.push(v));
            httpMock.expectOne(r => r.url.endsWith('/auth')).flush({ status: true });
            httpMock.expectOne(r => r.url.endsWith('/api/users/me')).flush({ email: 'web@example.com' });

            service.sessionChanged(false);

            expect(states).toEqual([true, false]);
            httpMock.expectNone(() => true);
        });
    });

    describe('on an extension build with login enabled', () => {

        beforeEach(() => {
            environment.target = 'extension';
            features['DISABLE_LOGIN'] = false;
        });

        it('reports signed in when a token is stored', async () => {
            await signIn();

            expect(await firstValueFrom(service.isUserLoggedIn())).toBe(true);
            httpMock.expectNone(() => true);
        });

        it('reports signed out when no token is stored', async () => {
            expect(await firstValueFrom(service.isUserLoggedIn())).toBe(false);
            httpMock.expectNone(() => true);
        });

        // A guard subscribing to this would otherwise never resolve.
        it('completes after one emission', async () => {
            await signIn();

            expect(await firstValueFrom(service.isUserLoggedIn().pipe(toArray()))).toEqual([true]);
        });

        it('never retries the sign-out request', async () => {
            await signIn();

            service.logout();

            const request = httpMock.expectOne(r => r.method === 'DELETE' && r.url.endsWith('/auth/token'));
            expect(request.request.context.get(SKIP_RETRY)).toBe(true);
            request.flush({});
            await settle();
        });

        it('ignores a second sign-out while the first is still in flight', async () => {
            await signIn();

            service.logout();
            service.logout();

            httpMock.expectOne(r => r.method === 'DELETE' && r.url.endsWith('/auth/token')).flush({});
            await settle();
        });

        it('allows signing out again once the first attempt has settled', async () => {
            await signIn();
            service.logout();
            httpMock.expectOne(r => r.method === 'DELETE' && r.url.endsWith('/auth/token')).flush({});
            await settle();

            await signIn();
            service.logout();

            httpMock.expectOne(r => r.method === 'DELETE' && r.url.endsWith('/auth/token')).flush({});
            await settle();
        });

        it('revokes the token and clears it on logout', async () => {
            await signIn();
            const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockImplementation(() => undefined);

            service.logout();

            httpMock.expectOne(r => r.method === 'DELETE' && r.url.endsWith('/auth/token')).flush({});
            await settle();

            expect(authToken.token).toBeNull();
            expect(storage.store.has(CLIENT_TOKEN_KEY)).toBe(false);
            expect(navigate).toHaveBeenCalledWith(['/', 'login']);
        });

        it('clears the token even when the revoke fails', async () => {
            await signIn();
            const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockImplementation(() => undefined);

            service.logout();

            httpMock.expectOne(r => r.method === 'DELETE' && r.url.endsWith('/auth/token'))
                .flush('boom', { status: 500, statusText: 'Server Error' });
            await settle();

            expect(authToken.token).toBeNull();
            expect(navigate).toHaveBeenCalledWith(['/', 'login']);
        });
    });

    describe('saved request path', () => {

        const KEY = 'savedRequestPath';
        const HOUR_MS = 60 * 60 * 1000;

        afterEach(() => localStorage.removeItem(KEY));

        it('round-trips a path it just saved, then clears it', () => {
            service.saveRequestPath('/s3-explorer?path=docs');

            expect(service.takeSavedRequestPath()).toBe('/s3-explorer?path=docs');
            expect(localStorage.getItem(KEY)).toBeNull();
        });

        it('does not save /after-login, which is a redirect hop rather than a destination', () => {
            service.saveRequestPath('/after-login');

            expect(localStorage.getItem(KEY)).toBeNull();
        });

        it('discards a path older than the resume window', () => {
            localStorage.setItem(KEY, JSON.stringify({ path: '/history', savedAt: Date.now() - 2 * HOUR_MS }));

            expect(service.takeSavedRequestPath()).toBeNull();
        });

        // A clock corrected backwards would otherwise leave the entry never expiring.
        it('discards a path stamped in the future', () => {
            localStorage.setItem(KEY, JSON.stringify({ path: '/history', savedAt: Date.now() + 2 * HOUR_MS }));

            expect(service.takeSavedRequestPath()).toBeNull();
        });

        it('keeps a path saved inside the resume window', () => {
            localStorage.setItem(KEY, JSON.stringify({ path: '/s3-connections', savedAt: Date.now() - 60_000 }));

            expect(service.takeSavedRequestPath()).toBe('/s3-connections');
        });

        // The format every existing user is carrying.
        it('discards a legacy untimestamped path and clears it', () => {
            localStorage.setItem(KEY, '/history');

            expect(service.takeSavedRequestPath()).toBeNull();
            expect(localStorage.getItem(KEY)).toBeNull();
        });

        it('discards a corrupt value rather than throwing', () => {
            localStorage.setItem(KEY, '{"path": 42}');

            expect(() => service.takeSavedRequestPath()).not.toThrow();
            expect(service.takeSavedRequestPath()).toBeNull();
        });
    });

    describe('the prompt a login attempt is attributed to', () => {

        const KEY = 'savedLoginSource';
        const HOUR_MS = 60 * 60 * 1000;

        afterEach(() => {
            localStorage.removeItem(KEY);
            localStorage.removeItem(service.SAVED_REQUEST_PATH_KEY);
        });

        it('has nothing recorded as direct', () => {
            expect(service.peekLoginSource()).toBe('direct');
        });

        it('round-trips a source it just saved, without clearing it', () => {
            service.saveLoginSource('welcome');

            expect(service.peekLoginSource()).toBe('welcome');
            expect(service.peekLoginSource()).toBe('welcome');
        });

        it('login() records the source alongside the resume path', () => {
            service.login('/s3-connections', 'connections_banner');

            expect(service.peekLoginSource()).toBe('connections_banner');
        });

        it('keeps a source saved inside the resume window', () => {
            localStorage.setItem(KEY, JSON.stringify({ source: 'mcp', savedAt: Date.now() - 60_000 }));

            expect(service.peekLoginSource()).toBe('mcp');
        });

        it('discards a source older than the resume window as direct', () => {
            localStorage.setItem(KEY, JSON.stringify({ source: 'mcp', savedAt: Date.now() - 2 * HOUR_MS }));

            expect(service.peekLoginSource()).toBe('direct');
        });

        it('discards a source stamped in the future as direct', () => {
            localStorage.setItem(KEY, JSON.stringify({ source: 'mcp', savedAt: Date.now() + 2 * HOUR_MS }));

            expect(service.peekLoginSource()).toBe('direct');
        });

        it('clearLoginSource blanks a recorded source', () => {
            service.saveLoginSource('mcp');

            service.clearLoginSource();

            expect(service.peekLoginSource()).toBe('direct');
        });

        it('clearLoginSource is a no-op when nothing was saved', () => {
            expect(() => service.clearLoginSource()).not.toThrow();
            expect(service.peekLoginSource()).toBe('direct');
        });

        it('discards a corrupt value rather than throwing', () => {
            localStorage.setItem(KEY, '{"source": 42}');

            expect(() => service.peekLoginSource()).not.toThrow();
            expect(service.peekLoginSource()).toBe('direct');
        });

        // JSON.parse accepts a bare 'null', a number, or a string as valid top-level JSON;
        // only an object has fields to read off it.
        it('discards a non-object top-level value rather than throwing', () => {
            localStorage.setItem(KEY, 'null');

            expect(() => service.peekLoginSource()).not.toThrow();
            expect(service.peekLoginSource()).toBe('direct');
        });
    });
});
