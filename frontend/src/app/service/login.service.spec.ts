import type { MockedObject } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { DOCUMENT } from '@angular/core';
import { HttpClient, provideHttpClient, withXhr } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { NEVER, Subject, firstValueFrom, of, throwError } from 'rxjs';
import { LoginProvider, LoginService } from './login.service';
import { SignInCancelled, WebAuthFlow } from './runtime/web-auth-flow';
import { AnalyticsService } from './analytics.service';
import type { LoginSource } from './login-source';
import { AuthTokenService } from './auth-token.service';
import { PackagedOriginAccessService } from './packaged-origin-access.service';
import { HostGrantDeniedError } from './client-token';
import { SKIP_RETRY } from '../interceptors/http-context-tokens';
import { environment } from '../../environments/environment';
import { spyObj } from '../../testing/spy-obj';

describe('LoginService web redirect', () => {
    let service: LoginService;
    let documentMock: {
        location: MockedObject<Location>;
    };
    let analytics: MockedObject<AnalyticsService>;

    beforeEach(() => {
        documentMock = { location: spyObj<Location>('Location', ['replace']) };
        analytics = spyObj<AnalyticsService>('AnalyticsService', ['trackLogin']);

        TestBed.configureTestingModule({
            providers: [
                LoginService,
                { provide: DOCUMENT, useValue: documentMock },
                { provide: HttpClient, useValue: {} },
                { provide: WebAuthFlow, useValue: {} },
                { provide: AnalyticsService, useValue: analytics },
                { provide: AuthTokenService, useValue: {} },
                { provide: PackagedOriginAccessService, useValue: {} },
            ]
        });

        service = TestBed.inject(LoginService);
    });

    // None of these subscribe, which is what pins the redirect as eager.
    it('should redirect to the backend authorization endpoint with a root-relative URL', () => {
        service.login('github', 'menu');

        expect(documentMock.location.replace).toHaveBeenCalledWith('/be/oauth2/authorization/github');
        expect(analytics.trackLogin).toHaveBeenCalledWith('github', 'menu');
    });

    it('should default to the google provider', () => {
        service.login(undefined, 'welcome');

        expect(documentMock.location.replace).toHaveBeenCalledWith('/be/oauth2/authorization/google');
    });
});

describe('LoginService packaged sign-in', () => {
    const AUTHORIZE = 'https://app.streamvessel.test/be/oauth2/authorization/google';
    const EXCHANGE = 'https://app.streamvessel.test/be/auth/token/exchange';
    const CALLBACK = 'https://abcdef.chromiumapp.org/';
    const TOKEN_BODY = { token: 'svcs_abc', expiresAt: '2030-01-01T00:00:00Z', user: { email: 'user@example.com' } };

    let service: LoginService;
    let http: HttpTestingController;
    let webAuthFlow: MockedObject<WebAuthFlow>;
    let origins: MockedObject<PackagedOriginAccessService>;
    let tokens: MockedObject<AuthTokenService>;
    let analytics: MockedObject<AnalyticsService>;
    let original: {
        target: string;
        backEndUrl: string;
        backEndPort: string;
    };

    beforeEach(() => {
        original = {
            target: environment.target,
            backEndUrl: environment.backEndUrl,
            backEndPort: environment.backEndPort,
        };
        environment.target = 'extension';
        environment.backEndUrl = 'https://app.streamvessel.test';
        environment.backEndPort = '';

        webAuthFlow = spyObj<WebAuthFlow>('WebAuthFlow', ['getRedirectUri', 'prepareRedirectUri', 'launch', 'cancel']);
        webAuthFlow.prepareRedirectUri.mockResolvedValue(CALLBACK);
        webAuthFlow.launch.mockReturnValue(of(CALLBACK + '?code=one-shot-code'));

        origins = spyObj<PackagedOriginAccessService>('PackagedOriginAccessService', ['ensureOrigins']);
        origins.ensureOrigins.mockResolvedValue(true);

        tokens = spyObj<AuthTokenService>('AuthTokenService', ['store']);
        tokens.store.mockResolvedValue(undefined);

        analytics = spyObj<AnalyticsService>('AnalyticsService', ['trackLogin']);

        TestBed.configureTestingModule({
            providers: [
                LoginService,
                provideHttpClient(withXhr()),
                provideHttpClientTesting(),
                { provide: DOCUMENT, useValue: { location: spyObj<Location>('Location', ['replace']) } },
                { provide: WebAuthFlow, useValue: webAuthFlow },
                { provide: AnalyticsService, useValue: analytics },
                { provide: AuthTokenService, useValue: tokens },
                { provide: PackagedOriginAccessService, useValue: origins },
            ]
        });

        service = TestBed.inject(LoginService);
        http = TestBed.inject(HttpTestingController);
    });

    afterEach(() => {
        http.verify();
        environment.target = original.target;
        environment.backEndUrl = original.backEndUrl;
        environment.backEndPort = original.backEndPort;
    });

    /** Polls, not ticks: pkceChallenge awaits crypto.subtle.digest, which never settles on a microtask. */
    async function reachExchange(provider: LoginProvider = 'google', source: LoginSource = 'welcome') {
        const done = { value: false, error: undefined as unknown };
        service.login(provider, source).subscribe({
            complete: () => done.value = true,
            error: (e: unknown) => done.error = e,
        });
        for (let attempt = 0; attempt < 50 && !(vi.mocked(webAuthFlow.launch).mock.calls.length > 0) && !done.error; attempt++) {
            await new Promise(resolve => setTimeout(resolve));
        }
        // Everything between launch() and the POST is microtasks.
        await new Promise(resolve => setTimeout(resolve));
        return done;
    }

    it('asks for the backend host grant before opening any window', async () => {
        origins.ensureOrigins.mockResolvedValue(false);

        await expect(firstValueFrom(service.login(undefined, 'welcome'))).rejects.toThrowError(HostGrantDeniedError);

        expect(webAuthFlow.launch).not.toHaveBeenCalled();
    });

    it('opens the backend authorization URL with only a callback and a valid challenge', async () => {
        await reachExchange();

        const [authUrl, interactive] = vi.mocked(webAuthFlow.launch).mock.lastCall;
        const url = new URL(authUrl);

        expect(url.origin + url.pathname).toBe(AUTHORIZE);
        expect(url.searchParams.get('client_callback')).toBe(CALLBACK);
        // the server matches [A-Za-z0-9_-]{43} exactly; anything else 404s with nothing
        // on screen to explain it.
        expect(url.searchParams.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect(interactive).toBe(true);
        for (const owned of ['client_id', 'scope', 'redirect_uri', 'state']) {
            expect(url.searchParams.has(owned), `${owned} belongs to the backend`).toBe(false);
        }

        http.expectOne(EXCHANGE).flush(TOKEN_BODY);
    });

    it('trades the returned code for a token and stores it', async () => {
        const done = await reachExchange();

        const request = http.expectOne(EXCHANGE);
        expect(request.request.method).toBe('POST');
        expect(request.request.body.code).toBe('one-shot-code');
        expect(request.request.body.codeVerifier).toBeTruthy();
        // The code is one-shot, so RetryInterceptor must never re-send it.
        expect(request.request.context.get(SKIP_RETRY)).toBe(true);
        request.flush(TOKEN_BODY);
        await new Promise(resolve => setTimeout(resolve));

        expect(tokens.store).toHaveBeenCalledWith({
            token: 'svcs_abc',
            expiresAt: '2030-01-01T00:00:00Z',
            email: 'user@example.com',
        });
        expect(done.value).toBe(true);
    });

    it('records the sign-in only once the token is in hand', async () => {
        await reachExchange('github');

        expect(analytics.trackLogin).not.toHaveBeenCalled();

        http.expectOne(EXCHANGE).flush(TOKEN_BODY);
        await new Promise(resolve => setTimeout(resolve));

        expect(analytics.trackLogin).toHaveBeenCalledWith('github', 'welcome');
    });

    it('forwards whichever source the caller passed in, not a hardcoded one', async () => {
        await reachExchange('google', 'mcp');
        http.expectOne(EXCHANGE).flush(TOKEN_BODY);
        await new Promise(resolve => setTimeout(resolve));

        expect(analytics.trackLogin).toHaveBeenCalledWith('google', 'mcp');
    });

    it('fails before the exchange when the window returns nothing usable', async () => {
        webAuthFlow.launch.mockReturnValue(throwError(() => new Error('The user did not approve access.')));
        await expect(firstValueFrom(service.login(undefined, 'welcome')), 'user closed the window').rejects.toThrow();

        webAuthFlow.launch.mockReturnValue(of(CALLBACK));
        await expect(firstValueFrom(service.login(undefined, 'welcome')), 'callback carried no code').rejects.toThrow();

        expect(analytics.trackLogin).not.toHaveBeenCalled();
    });

    it('signs the desktop app in the same way, on the callback its listener has', async () => {
        environment.target = 'desktop';
        const listener = 'http://127.0.0.1:49152/callback';
        webAuthFlow.prepareRedirectUri.mockResolvedValue(listener);
        webAuthFlow.launch.mockReturnValue(of(listener + '?code=desktop-code'));

        const done = await reachExchange();

        const [authUrl] = vi.mocked(webAuthFlow.launch).mock.lastCall;
        expect(new URL(authUrl).searchParams.get('client_callback')).toBe(listener);
        const request = http.expectOne(EXCHANGE);
        expect(request.request.body.code).toBe('desktop-code');
        request.flush(TOKEN_BODY);
        await new Promise(resolve => setTimeout(resolve));
        expect(done.value).toBe(true);
    });

    it('tells no other server the code when the server changed meanwhile', async () => {
        const browser = new Subject<string>();
        webAuthFlow.launch.mockReturnValue(browser);
        const done = await reachExchange();

        environment.backEndUrl = 'https://other.example';
        browser.next(CALLBACK + '?code=one-shot-code');
        await new Promise(resolve => setTimeout(resolve));

        expect(done.error).toBeInstanceOf(Error);
        http.expectNone(() => true);
        expect(tokens.store).not.toHaveBeenCalled();
    });

    it('waits for the browser only while the browser has the sign-in', async () => {
        Object.assign(webAuthFlow, { cancellable: true });
        const browser = new Subject<string>();
        webAuthFlow.launch.mockReturnValue(browser);
        expect(service.waitingForBrowser).toBe(false);

        await reachExchange();
        expect(service.waitingForBrowser).toBe(true);

        browser.next(CALLBACK + '?code=one-shot-code');
        await new Promise(resolve => setTimeout(resolve));
        const exchange = http.expectOne(EXCHANGE);
        expect(service.waitingForBrowser, 'nothing left to cancel during the exchange').toBe(false);
        exchange.flush(TOKEN_BODY);
    });

    it('has nothing to cancel where the user closes a window instead', async () => {
        Object.assign(webAuthFlow, { cancellable: false });
        webAuthFlow.launch.mockReturnValue(NEVER);
        await reachExchange();
        expect(service.waitingForBrowser).toBe(false);
    });

    it('stores nothing once given up, even with the code already traded', async () => {
        Object.assign(webAuthFlow, { cancellable: true });
        const done = await reachExchange();
        service.cancel();
        http.expectOne(EXCHANGE).flush(TOKEN_BODY);
        await new Promise(resolve => setTimeout(resolve));

        expect(done.error).toBeInstanceOf(SignInCancelled);
        expect(tokens.store).not.toHaveBeenCalled();
    });

    it('opens no browser for a sign-in given up while it was being prepared', async () => {
        Object.assign(webAuthFlow, { cancellable: true });
        let listening!: (callback: string) => void;
        webAuthFlow.prepareRedirectUri.mockReturnValue(new Promise<string>(resolve => listening = resolve));
        const failed = expect(firstValueFrom(service.login('google', 'welcome'))).rejects.toThrowError(SignInCancelled);
        await new Promise(resolve => setTimeout(resolve));
        service.cancel();
        listening(CALLBACK);
        await failed;
        expect(webAuthFlow.launch).not.toHaveBeenCalled();
    });

    it('lets the extension\'s sign-in finish after the user leaves the page', async () => {
        Object.assign(webAuthFlow, { cancellable: false });
        const done = await reachExchange();
        service.cancel();
        http.expectOne(EXCHANGE).flush(TOKEN_BODY);
        await new Promise(resolve => setTimeout(resolve));
        expect(done.value).toBe(true);
        expect(tokens.store).toHaveBeenCalledTimes(1);
    });

    it('passes a cancel on to the flow', () => {
        service.cancel();

        expect(webAuthFlow.cancel).toHaveBeenCalledTimes(1);
    });
});
