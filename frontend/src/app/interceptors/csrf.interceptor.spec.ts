import type { MockedObject } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { HttpClient, HTTP_INTERCEPTORS, provideHttpClient, withInterceptorsFromDi, withXhr } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { of } from 'rxjs';
import { CsrfInterceptor } from './csrf.interceptor';
import { FeaturesService } from '../service/features.service';
import { CookieAccessor } from '../service/runtime/cookie-accessor';
import { spyObj } from '../../testing/spy-obj';

describe('CsrfInterceptor', () => {
    let http: HttpClient;
    let httpMock: HttpTestingController;
    let cookieAccessor: MockedObject<CookieAccessor>;
    let disableCsrf: boolean;

    beforeEach(() => {
        disableCsrf = false;
        cookieAccessor = spyObj<CookieAccessor>('CookieAccessor', ['get']);

        TestBed.configureTestingModule({
            providers: [
                provideHttpClient(withXhr(), withInterceptorsFromDi()),
                provideHttpClientTesting(),
                { provide: HTTP_INTERCEPTORS, useClass: CsrfInterceptor, multi: true },
                { provide: CookieAccessor, useValue: cookieAccessor },
                { provide: FeaturesService, useValue: { isEnabled: (f: string) => f === 'DISABLE_CSRF' && disableCsrf } }
            ]
        });

        http = TestBed.inject(HttpClient);
        httpMock = TestBed.inject(HttpTestingController);
    });

    afterEach(() => {
        httpMock.verify();
    });

    it('attaches X-XSRF-TOKEN and withCredentials to a POST when the cookie exists', () => {
        cookieAccessor.get.mockReturnValue(of({ value: 'token-123' } as any));

        http.post('/be/logout', '').subscribe();

        const req = httpMock.expectOne('/be/logout');
        expect(req.request.headers.get('X-XSRF-TOKEN')).toBe('token-123');
        expect(req.request.withCredentials).toBe(true);
        req.flush({});
    });

    it('leaves GET requests untouched', () => {
        http.get('/be/auth').subscribe();

        const req = httpMock.expectOne('/be/auth');
        expect(cookieAccessor.get).not.toHaveBeenCalled();
        expect(req.request.headers.has('X-XSRF-TOKEN')).toBe(false);
        expect(req.request.withCredentials).toBe(false);
        req.flush({});
    });

    it('passes a POST through unchanged when the cookie is absent (web stub path)', () => {
        cookieAccessor.get.mockReturnValue(of(null as any));

        http.post('/be/logout', '').subscribe();

        const req = httpMock.expectOne('/be/logout');
        expect(req.request.headers.has('X-XSRF-TOKEN')).toBe(false);
        expect(req.request.withCredentials).toBe(false);
        req.flush({});
    });

    it('passes everything through when DISABLE_CSRF is enabled', () => {
        disableCsrf = true;

        http.post('/be/logout', '').subscribe();

        const req = httpMock.expectOne('/be/logout');
        expect(cookieAccessor.get).not.toHaveBeenCalled();
        expect(req.request.headers.has('X-XSRF-TOKEN')).toBe(false);
        req.flush({});
    });

    it('never attaches the backend token to a non-backend (external) POST', () => {
        cookieAccessor.get.mockReturnValue(of({ value: 'token-123' } as any));

        // e.g. NgGa4Service.sendViaXhr posts to google-analytics.com via HttpClient
        http.post('https://www.google-analytics.com/mp/collect', '').subscribe();

        const req = httpMock.expectOne('https://www.google-analytics.com/mp/collect');
        expect(req.request.headers.has('X-XSRF-TOKEN')).toBe(false);
        expect(req.request.withCredentials).toBe(false);
        req.flush('');
    });
});
