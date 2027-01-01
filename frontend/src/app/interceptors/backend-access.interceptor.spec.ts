import type { MockedObject } from 'vitest';
import { fakeAsync, TestBed, tick } from '@angular/core/testing';
import { HttpClient, HTTP_INTERCEPTORS, provideHttpClient, withInterceptorsFromDi, withXhr } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { BackendAccessInterceptor } from './backend-access.interceptor';
import { RetryInterceptor } from './retry-interceptor.service';
import { PackagedOriginAccessService } from '../service/packaged-origin-access.service';
import { HostGrantDeniedError } from '../service/client-token';
import { environment } from '../../environments/environment';
import { spyObj } from '../../testing/spy-obj';

describe('BackendAccessInterceptor', () => {
    let http: HttpClient;
    let httpMock: HttpTestingController;
    let access: MockedObject<PackagedOriginAccessService>;
    let wasTarget: string;
    let wasUrl: string;
    let wasPort: string;

    const BACKEND = 'https://app.example.com/be';

    // Karma reads environment.ts, where the target is the web build.
    const packaged = () => {
        environment.target = 'extension';
        environment.backEndUrl = 'https://app.example.com';
        environment.backEndPort = '';
    };

    beforeEach(() => {
        wasTarget = environment.target;
        wasUrl = environment.backEndUrl;
        wasPort = environment.backEndPort;
        packaged();
        access = spyObj<PackagedOriginAccessService>('PackagedOriginAccessService', ['contains']);
        access.contains.mockResolvedValue(true);

        TestBed.configureTestingModule({
            providers: [
                provideHttpClient(withXhr(), withInterceptorsFromDi()),
                provideHttpClientTesting(),
                { provide: PackagedOriginAccessService, useValue: access },
                // The real retry interceptor, outside this one, exactly as the app wires them.
                { provide: HTTP_INTERCEPTORS, useClass: RetryInterceptor, multi: true },
                { provide: HTTP_INTERCEPTORS, useClass: BackendAccessInterceptor, multi: true },
            ],
        });
        http = TestBed.inject(HttpClient);
        httpMock = TestBed.inject(HttpTestingController);
    });

    afterEach(() => {
        environment.target = wasTarget;
        environment.backEndUrl = wasUrl;
        environment.backEndPort = wasPort;
        httpMock.verify();
    });

    it('never sends a backend request Chrome has no permission for, and is not retried', fakeAsync(() => {
        access.contains.mockResolvedValue(false);
        let caught: unknown;

        http.get(BACKEND + '/api/s3/connections').subscribe({ error: err => caught = err });
        // One turn, not the retry window: a refusal that is retried has not arrived yet.
        tick();

        expect(caught instanceof HostGrantDeniedError).toBe(true);
        expect((caught as HostGrantDeniedError).host).toBe('app.example.com');
        httpMock.expectNone(() => true);
    }));

    it('sends it untouched when the permission is held', fakeAsync(() => {
        let answered = false;

        http.get(BACKEND + '/api/s3/connections').subscribe(() => answered = true);
        tick();
        httpMock.expectOne(BACKEND + '/api/s3/connections').flush([]);

        expect(answered).toBe(true);
    }));

    // Signing in, moving a connection and the bucket picker each obtain the grant by their own
    // route, so a refusal must not be remembered.
    it('starts sending again once the permission is allowed, with no reload', fakeAsync(() => {
        access.contains.mockResolvedValue(false);
        http.get(BACKEND + '/api/s3/connections').subscribe({ error: () => { } });
        tick(31000);
        httpMock.expectNone(() => true);

        access.contains.mockResolvedValue(true);
        let answered = false;
        http.get(BACKEND + '/api/s3/connections').subscribe(() => answered = true);
        tick();
        httpMock.expectOne(BACKEND + '/api/s3/connections').flush([]);

        expect(answered).toBe(true);
    }));

    // A presigned PUT goes straight to the storage provider and has its own grant.
    it('leaves a request that is not to the backend alone', fakeAsync(() => {
        access.contains.mockResolvedValue(false);
        let answered = false;

        http.put('https://bucket.s3.example.com/key', 'body').subscribe(() => answered = true);
        tick();
        httpMock.expectOne('https://bucket.s3.example.com/key').flush(null);

        expect(answered).toBe(true);
        expect(access.contains).not.toHaveBeenCalled();
    }));

    it('turns a blocked answer into the permission error when the grant went away mid-session', fakeAsync(() => {
        let caught: unknown;
        access.contains.mockResolvedValue(true);

        http.get(BACKEND + '/api/s3/list').subscribe({ error: err => caught = err });
        tick();
        access.contains.mockResolvedValue(false);
        httpMock.expectOne(BACKEND + '/api/s3/list')
            .error(new ProgressEvent('error'), { status: 0, statusText: 'Unknown Error' });
        tick(31000);

        expect(caught instanceof HostGrantDeniedError).toBe(true);

        // And the memory of the grant is gone, so the next one never leaves.
        let second: unknown;
        http.get(BACKEND + '/api/s3/list').subscribe({ error: err => second = err });
        tick(31000);
        expect(second instanceof HostGrantDeniedError).toBe(true);
        httpMock.expectNone(() => true);
    }));

    // Offline, DNS, a blocked port: status 0 with the permission still held is a real failure.
    it('passes a blocked answer through, and still retries it, when the permission is held', fakeAsync(() => {
        let caught: any;

        http.get(BACKEND + '/api/s3/list').subscribe({ error: err => caught = err });
        tick();
        for (let attempt = 0; attempt < 6; attempt++) {
            httpMock.expectOne(BACKEND + '/api/s3/list')
                .error(new ProgressEvent('error'), { status: 0, statusText: 'Unknown Error' });
            tick(31000);
        }

        expect(caught instanceof HostGrantDeniedError).toBe(false);
        expect(caught.status).toBe(0);
    }));

    it('does not ask on the web', fakeAsync(() => {
        environment.target = 'web';

        http.get('/be/api/s3/connections').subscribe();
        tick();
        httpMock.expectOne('/be/api/s3/connections').flush([]);

        expect(access.contains).not.toHaveBeenCalled();
    }));

    // Its HostPermissions answers yes to everything: nothing is granted per host there.
    it('asks on desktop too, which always has access', fakeAsync(() => {
        environment.target = 'desktop';
        access.contains.mockResolvedValue(true);

        http.get(BACKEND + '/api/s3/connections').subscribe();
        tick();
        httpMock.expectOne(BACKEND + '/api/s3/connections').flush([]);

        expect(access.contains).toHaveBeenCalled();
    }));
});
