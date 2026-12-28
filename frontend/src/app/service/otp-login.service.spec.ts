import type { MockedObject } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient, withXhr } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { firstValueFrom } from 'rxjs';
import { OtpLoginService } from './otp-login.service';
import { AnalyticsService } from './analytics.service';
import { PackagedOriginAccessService } from './packaged-origin-access.service';
import { AuthTokenService } from './auth-token.service';
import { HostGrantDeniedError } from './client-token';
import { KeyValueStorage } from './runtime/key-value-storage';
import { FakeKeyValueStorage } from './runtime/testing/fake-key-value-storage';
import { SKIP_RETRY } from '../interceptors/http-context-tokens';
import { environment } from '../../environments/environment';
import { spyObj } from '../../testing/spy-obj';

describe('OtpLoginService', () => {

    let service: OtpLoginService;
    let httpMock: HttpTestingController;
    let analytics: MockedObject<AnalyticsService>;
    let origins: MockedObject<PackagedOriginAccessService>;
    let tokens: AuthTokenService;

    beforeEach(() => {
        analytics = spyObj<AnalyticsService>('AnalyticsService', ['trackLogin']);
        origins = spyObj<PackagedOriginAccessService>('PackagedOriginAccessService', ['ensureOrigins', 'contains']);

        TestBed.configureTestingModule({
            providers: [
                OtpLoginService,
                provideHttpClient(withXhr()),
                provideHttpClientTesting(),
                { provide: AnalyticsService, useValue: analytics },
                { provide: PackagedOriginAccessService, useValue: origins },
                { provide: KeyValueStorage, useValue: new FakeKeyValueStorage() }
            ]
        });

        service = TestBed.inject(OtpLoginService);
        httpMock = TestBed.inject(HttpTestingController);
        tokens = TestBed.inject(AuthTokenService);
    });

    afterEach(() => httpMock.verify());

    it('should post the address to the request endpoint on a relative URL', () => {
        service.request('alex@example.com').subscribe();

        const req = httpMock.expectOne('/be/auth/otp/request');
        expect(req.request.method).toBe('POST');
        expect(req.request.body).toEqual({ email: 'alex@example.com' });
        req.flush(null, { status: 202, statusText: 'Accepted' });
    });

    it('should post the code and the address to the verify endpoint', () => {
        service.verifyCode('alex@example.com', '123456', 'direct').subscribe();

        const req = httpMock.expectOne('/be/auth/otp/verify');
        expect(req.request.method).toBe('POST');
        expect(req.request.body).toEqual({ email: 'alex@example.com', code: '123456' });
        req.flush({ success: true });
    });

    it('should post only the token to the verify-link endpoint', () => {
        service.verifyLink('a-token', 'direct').subscribe();

        const req = httpMock.expectOne('/be/auth/otp/verify-link');
        expect(req.request.method).toBe('POST');
        expect(req.request.body).toEqual({ token: 'a-token' });
        req.flush({ success: true });
    });

    it('should opt every call out of automatic retry', () => {
        service.request('alex@example.com').subscribe();
        service.verifyCode('alex@example.com', '123456', 'direct').subscribe();
        service.verifyLink('a-token', 'direct').subscribe();

        for (const url of ['/be/auth/otp/request', '/be/auth/otp/verify', '/be/auth/otp/verify-link']) {
            const req = httpMock.expectOne(url);
            expect(req.request.context.get(SKIP_RETRY), `${url} must not be retried — RetryInterceptor would re-send it up to 5 times`).toBe(true);
            req.flush(null, { status: 202, statusText: 'Accepted' });
        }
    });

    it('should report a login once the code is accepted, with the source it was given', () => {
        service.verifyCode('alex@example.com', '123456', 'welcome').subscribe();
        httpMock.expectOne('/be/auth/otp/verify').flush({ success: true });

        expect(analytics.trackLogin).toHaveBeenCalledWith('email', 'welcome');
    });

    it('should report a login once the link is accepted, with the source it was given', () => {
        service.verifyLink('a-token', 'mcp').subscribe();
        httpMock.expectOne('/be/auth/otp/verify-link').flush({ success: true });

        expect(analytics.trackLogin).toHaveBeenCalledWith('email', 'mcp');
    });

    it('should not report a login when the code is rejected', () => {
        service.verifyCode('alex@example.com', '000000', 'direct').subscribe({ error: () => undefined });
        httpMock.expectOne('/be/auth/otp/verify').flush({ success: false, error: 'Invalid or expired code' }, { status: 401, statusText: 'Unauthorized' });

        expect(analytics.trackLogin).not.toHaveBeenCalled();
    });

    it('should surface the status code so callers can tell 400 from everything else', () => {
        let status = 0;
        service.request('nope').subscribe({ error: error => status = error.status });
        httpMock.expectOne('/be/auth/otp/request').flush({}, { status: 400, statusText: 'Bad Request' });

        expect(status).toBe(400);
    });

    describe('packaged client', () => {

        const REQUEST_URL = 'https://app.streamvessel.com/be/auth/token/otp/request';
        const VERIFY_URL = 'https://app.streamvessel.com/be/auth/token/otp';

        let wasTarget: string;
        let wasBackEndUrl: string;
        let wasBackEndPort: string;

        const tokenBody = () => ({
            token: 'svcs_abc',
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
            user: { email: 'stored@example.com' }
        });

        beforeEach(() => {
            wasTarget = environment.target;
            wasBackEndUrl = environment.backEndUrl;
            wasBackEndPort = environment.backEndPort;
            environment.target = 'extension';
            environment.backEndUrl = 'https://app.streamvessel.com';
            environment.backEndPort = '';
            origins.ensureOrigins.mockResolvedValue(true);
            service = TestBed.inject(OtpLoginService);
        });

        afterEach(() => {
            environment.target = wasTarget;
            environment.backEndUrl = wasBackEndUrl;
            environment.backEndPort = wasBackEndPort;
        });

        it('requests the code from the token endpoint', async () => {
            service.request('user@example.com').subscribe();
            await Promise.resolve();

            const req = httpMock.expectOne(REQUEST_URL);
            expect(req.request.method).toBe('POST');
            expect(req.request.body).toEqual({ email: 'user@example.com' });
            req.flush(null, { status: 202, statusText: 'Accepted' });
        });

        it('ensures the backend host grant before requesting', async () => {
            service.request('user@example.com').subscribe();
            await Promise.resolve();

            expect(origins.ensureOrigins).toHaveBeenCalledTimes(1);
            expect(vi.mocked(origins.ensureOrigins).mock.lastCall[1]).toEqual(['https://app.streamvessel.com/*']);
            httpMock.expectOne(REQUEST_URL).flush(null, { status: 202, statusText: 'Accepted' });
        });

        it('fails with HostGrantDeniedError and sends nothing when the grant is refused', async () => {
            origins.ensureOrigins.mockResolvedValue(false);
            let failure: unknown = null;

            service.request('user@example.com').subscribe({ error: error => failure = error });
            await Promise.resolve();

            expect(failure).toBeInstanceOf(HostGrantDeniedError);
            httpMock.expectNone(() => true);
        });

        it('verifies against the token endpoint and stores the returned token', async () => {
            const done = firstValueFrom(service.verifyCode('user@example.com', '123456', 'direct'));

            const req = httpMock.expectOne(VERIFY_URL);
            expect(req.request.method).toBe('POST');
            expect(req.request.body).toEqual({ email: 'user@example.com', code: '123456' });
            req.flush(tokenBody());
            await done;

            expect(tokens.token).toBe('svcs_abc');
            expect(await firstValueFrom(tokens.email$)).toBe('stored@example.com');
        });

        it('still emits void from verifyCode', async () => {
            let received: unknown = 'never emitted';

            const done = new Promise<void>(resolve => service.verifyCode('user@example.com', '123456', 'direct')
                .subscribe({ next: value => received = value, complete: () => resolve() }));
            httpMock.expectOne(VERIFY_URL).flush(tokenBody());
            await done;

            expect(received).toBeUndefined();
        });

        it('tracks the login only after the token is stored', async () => {
            const done = firstValueFrom(service.verifyCode('user@example.com', '123456', 'account_panel'));

            httpMock.expectOne(VERIFY_URL).flush(tokenBody());
            expect(analytics.trackLogin).not.toHaveBeenCalled();
            await done;

            expect(analytics.trackLogin).toHaveBeenCalledTimes(1);

            expect(analytics.trackLogin).toHaveBeenCalledWith('email', 'account_panel');
            expect(tokens.token).toBe('svcs_abc');
        });

        it('keeps the web build on /auth/otp/request', () => {
            environment.target = 'web';
            service = TestBed.inject(OtpLoginService);

            service.request('user@example.com').subscribe();

            httpMock.expectOne('/be/auth/otp/request').flush(null);
            expect(origins.ensureOrigins).not.toHaveBeenCalled();
        });

    });
});
