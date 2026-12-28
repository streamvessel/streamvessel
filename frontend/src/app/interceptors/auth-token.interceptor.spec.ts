import { TestBed } from '@angular/core/testing';
import { NgZone } from '@angular/core';
import { HTTP_INTERCEPTORS, HttpClient } from '@angular/common/http';
import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { AuthTokenInterceptor } from './auth-token.interceptor';
import { AuthTokenService } from '../service/auth-token.service';
import { KeyValueStorage } from '../service/runtime/key-value-storage';
import { FakeKeyValueStorage } from '../service/runtime/testing/fake-key-value-storage';

describe('AuthTokenInterceptor', () => {
    const BASE = '/be';
    const ignore = { next: () => { }, error: () => { } };
    let http: HttpClient;
    let controller: HttpTestingController;
    let tokens: AuthTokenService;

    beforeEach(async () => {
        TestBed.configureTestingModule({
            imports: [HttpClientTestingModule],
            providers: [
                { provide: KeyValueStorage, useValue: new FakeKeyValueStorage() },
                { provide: HTTP_INTERCEPTORS, useClass: AuthTokenInterceptor, multi: true },
            ],
        });
        http = TestBed.inject(HttpClient);
        controller = TestBed.inject(HttpTestingController);
        tokens = TestBed.inject(AuthTokenService);
        await tokens.store({
            token: 'svcs_abc',
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
            email: 'user@example.com',
        });
    });

    afterEach(() => controller.verify());

    // A macrotask, not a microtask: invalidate() awaits clear() before it announces.
    const settle = () => new Promise(resolve => setTimeout(resolve, 0));

    function expectHeader(method: string, url: string, expected: string | null) {
        http.request(method, url).subscribe(ignore);
        const req = controller.expectOne(r => r.urlWithParams === url);
        expect(req.request.headers.get('Authorization')).toBe(expected);
        req.flush({});
    }

    it('attaches the bearer to GET /auth', () => {
        expectHeader('GET', `${BASE}/auth`, 'Bearer svcs_abc');
    });

    it('attaches the bearer to DELETE /auth/token', () => {
        expectHeader('DELETE', `${BASE}/auth/token`, 'Bearer svcs_abc');
    });

    it('attaches the bearer to GET /auth carrying a query string', () => {
        expectHeader('GET', `${BASE}/auth?x=1`, 'Bearer svcs_abc');
    });

    ([
        ['GET', `${BASE}/api/s3/connections`],
        ['POST', `${BASE}/api/s3/connections`],
        ['GET', `${BASE}/api/s3/list`],
        ['GET', `${BASE}/api/users/me`],
    ] as const).forEach(([method, url]) => {
        it(`attaches the bearer to ${method} ${url}`, () => {
            expectHeader(method, url, 'Bearer svcs_abc');
        });
    });

    ([
        ['POST', `${BASE}/auth/token/otp`],
        ['POST', `${BASE}/auth/token/otp/request`],
        ['POST', `${BASE}/auth/token/exchange`],
        ['POST', `${BASE}/auth/otp/request`],
        ['POST', `${BASE}/auth/otp/verify`],
        ['POST', `${BASE}/auth/otp/verify-link`],
    ] as const).forEach(([method, url]) => {
        it(`leaves the sign-in route ${method} ${url} untouched`, () => {
            expectHeader(method, url, null);
        });
    });

    // Routes on the backend that the server's bearer chain does not claim.
    ([
        ['GET', `${BASE}/csrf`],
        ['POST', `${BASE}/support/connection-report`],
        ['GET', `${BASE}/auth/token`],
        ['POST', `${BASE}/auth`],
        ['POST', `${BASE}/logout`],
        ['GET', `${BASE}/apix`],
        ['GET', `${BASE}e/api/s3/connections`],
        ['GET', BASE],
    ] as const).forEach(([method, url]) => {
        it(`leaves ${method} ${url} untouched`, () => {
            expectHeader(method, url, null);
        });
    });

    it('leaves a request to another origin untouched', () => {
        expectHeader('PUT', 'https://bucket.s3.example.com/photos/cat.jpg', null);
    });

    it('sends nothing when there is no token', async () => {
        await tokens.clear();
        expectHeader('GET', `${BASE}/auth`, null);
    });

    it('clears the token on a 401 from an authorized path', async () => {
        http.get(`${BASE}/auth`).subscribe(ignore);
        controller.expectOne(`${BASE}/auth`).flush(null, { status: 401, statusText: 'Unauthorized' });

        await settle();
        expect(tokens.token).toBeNull();
    });

    it('announces an involuntary sign-out when the API refuses the token', async () => {
        let announced = false;
        tokens.invalidated$.subscribe(() => announced = true);

        http.get(`${BASE}/api/s3/connections`).subscribe(ignore);
        controller.expectOne(`${BASE}/api/s3/connections`)
            .flush(null, { status: 401, statusText: 'Unauthorized' });

        await settle();
        expect(tokens.token).toBeNull();
        expect(announced).toBe(true);
    });

    // The upload and copy queues make their backend calls from outside the zone; what a lost
    // session sets off is drawn only from inside it.
    it('announces the sign-out inside the zone for a call made from outside it', async () => {
        const zone = TestBed.inject(NgZone);
        let inZone: boolean | null = null;
        tokens.invalidated$.subscribe(() => inZone = NgZone.isInAngularZone());

        zone.runOutsideAngular(() => http.get(`${BASE}/api/s3/connections`).subscribe(ignore));
        zone.runOutsideAngular(() => controller.expectOne(`${BASE}/api/s3/connections`)
            .flush(null, { status: 401, statusText: 'Unauthorized' }));

        await settle();
        expect(inZone).toBe(true);
    });

    it('stays quiet when the revoke itself reports the token was already dead', async () => {
        let announced = false;
        tokens.invalidated$.subscribe(() => announced = true);

        http.delete(`${BASE}/auth/token`).subscribe(ignore);
        controller.expectOne(`${BASE}/auth/token`)
            .flush(null, { status: 401, statusText: 'Unauthorized' });

        await settle();
        expect(tokens.token).toBeNull();
        expect(announced).toBe(false);
    });

    it('keeps the token on a 500 from an authorized path', async () => {
        http.get(`${BASE}/auth`).subscribe(ignore);
        controller.expectOne(`${BASE}/auth`).flush(null, { status: 500, statusText: 'Server Error' });

        await settle();
        expect(tokens.token).toBe('svcs_abc');
    });

    it('keeps the token on a 401 from an unauthorized path', async () => {
        http.post(`${BASE}/auth/token/otp`, {}).subscribe(ignore);
        controller.expectOne(`${BASE}/auth/token/otp`).flush(null, { status: 401, statusText: 'Unauthorized' });

        await settle();
        expect(tokens.token).toBe('svcs_abc');
    });
});
