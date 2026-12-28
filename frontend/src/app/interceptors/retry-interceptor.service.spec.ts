import { fakeAsync, TestBed, tick } from '@angular/core/testing';
import { HttpClient, HttpContext, HttpHeaders, HTTP_INTERCEPTORS, provideHttpClient, withInterceptorsFromDi, withXhr } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Observable } from 'rxjs';
import { MAX_RETRY_AFTER_MS, RETRY_TIMING, RetryInterceptor, RetryTiming } from './retry-interceptor.service';
import { RECORDINGS_PROVIDER, SKIP_RETRY } from './http-context-tokens';

/** A small seeded generator (mulberry32), so a spread of waits is the same on every run. */
function seededRandom(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
        state = (state + 0x6D2B79F5) >>> 0;
        let t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

describe('RetryInterceptor', () => {
    let http: HttpClient;
    let httpMock: HttpTestingController;
    /** Draws 1 by default, so a pinned wait below is the full backoff. */
    let timing: RetryTiming;

    beforeEach(() => {
        timing = { random: () => 1, now: () => Date.UTC(2026, 10, 21, 12, 0, 0) };
        TestBed.configureTestingModule({
            providers: [
                provideHttpClient(withXhr(), withInterceptorsFromDi()),
                provideHttpClientTesting(),
                { provide: HTTP_INTERCEPTORS, useClass: RetryInterceptor, multi: true },
                { provide: RETRY_TIMING, useFactory: () => timing },
            ],
        });
        http = TestBed.inject(HttpClient);
        httpMock = TestBed.inject(HttpTestingController);
    });

    afterEach(() => httpMock.verify());

    it('does not retry a request carrying SKIP_RETRY', () => {
        const context = new HttpContext().set(SKIP_RETRY, true);
        let failed = false;

        http.put('/upload', 'body', { context }).subscribe({ error: () => failed = true });

        httpMock.expectOne('/upload').flush('boom', { status: 503, statusText: 'Service Unavailable' });

        expect(failed).toBe(true);
        // A second attempt would show up as another open request.
        httpMock.expectNone('/upload');
    });

    // TestRequest.error() wraps whatever it is given in an HttpErrorResponse, so a refusal
    // thrown by an interceptor closer to the wire cannot be produced through the mock backend.
    it('gives up on an error that is not a response at all, rather than sending again', fakeAsync(() => {
        const refusal = new Error('the request was never sent');
        let attempts = 0;
        let caught: unknown;
        // Counts subscriptions, not calls: retry resubscribes to the observable handle returned,
        // it does not call handle again.
        const refused = new Observable<never>(subscriber => {
            attempts++;
            subscriber.error(refusal);
        });

        new RetryInterceptor(timing)
            .intercept({ context: new HttpContext() } as any, { handle: () => refused } as any)
            .subscribe({ error: err => caught = err });
        tick(31000);

        expect(attempts).toBe(1);
        expect(caught).toBe(refusal);
    }));

    it('does not retry a 4xx', () => {
        let failed = false;

        http.get('/thing').subscribe({ error: () => failed = true });

        httpMock.expectOne('/thing').flush('nope', { status: 400, statusText: 'Bad Request' });

        expect(failed).toBe(true);
        httpMock.expectNone('/thing');
    });

    // An older backend answers a route it lacks with 501, and a provider its NotImplemented
    // through the backend with one too; no wait changes either answer.
    it('does not retry a 501, even one relaying a provider', fakeAsync(() => {
        for (const body of ['', { errorCode: 'NotImplemented', provider: 'AWS' }]) {
            let failed = false;

            http.get('/thing').subscribe({ error: () => failed = true });

            httpMock.expectOne('/thing').flush(body, { status: 501, statusText: 'Not Implemented' });

            expect(failed, JSON.stringify(body)).toBe(true);
            tick(60_000);
            httpMock.expectNone('/thing');
        }
    }));

    it('still retries a 500', fakeAsync(() => {
        let result: any;

        http.get('/thing').subscribe(r => result = r);

        httpMock.expectOne('/thing').flush('boom', { status: 500, statusText: 'Internal Server Error' });
        tick(1000);
        httpMock.expectOne('/thing').flush({ ok: true });

        expect(result).toEqual({ ok: true });
    }));

    it('retries a 429 with the same backoff', fakeAsync(() => {
        let result: any;

        http.get('/thing').subscribe(r => result = r);

        httpMock.expectOne('/thing').flush({ fieldErrors: [{ errorCode: 'SlowDown' }] }, { status: 429, statusText: 'Too Many Requests' });
        tick(999);
        httpMock.expectNone('/thing');
        tick(1);
        httpMock.expectOne('/thing').flush({ ok: true });

        expect(result).toEqual({ ok: true });
    }));

    it('retries a relayed provider answer only twice, so its error shows within about 3 s', fakeAsync(() => {
        const provider = { status: 503, message: 'Reduce your request rate.' };
        let caught: any;

        http.get('/thing').subscribe({ error: e => caught = e });

        httpMock.expectOne('/thing').flush({ fieldErrors: [{ errorCode: 'SlowDown' }], provider }, { status: 429, statusText: 'x' });
        tick(1000);
        httpMock.expectOne('/thing').flush({ fieldErrors: [{ errorCode: 'SlowDown' }], provider }, { status: 429, statusText: 'x' });
        tick(2000);
        httpMock.expectOne('/thing').flush({ fieldErrors: [{ errorCode: 'SlowDown' }], provider }, { status: 429, statusText: 'x' });

        expect(caught?.status).toBe(429);
        tick(10000);
        httpMock.expectNone('/thing');
    }));

    it('does not retry a recordings provider asking to slow down', fakeAsync(() => {
        const context = new HttpContext().set(RECORDINGS_PROVIDER, true);
        let caught: any;

        http.get('/meetings', { context }).subscribe({ error: e => caught = e });

        httpMock.expectOne('/meetings').flush({ errorCode: 'ZoomRefused' }, { status: 429, statusText: 'x' });
        tick(31000);

        expect(caught?.status).toBe(429);
        httpMock.expectNone('/meetings');
    }));

    it('retries a recordings provider failure only twice', fakeAsync(() => {
        const context = new HttpContext().set(RECORDINGS_PROVIDER, true);
        let caught: any;

        http.get('/meetings', { context }).subscribe({ error: e => caught = e });

        for (const wait of [1000, 2000]) {
            httpMock.expectOne('/meetings').flush('', { status: 502, statusText: 'x' });
            tick(wait);
        }
        httpMock.expectOne('/meetings').flush('', { status: 502, statusText: 'x' });

        expect(caught?.status).toBe(502);
        tick(10000);
        httpMock.expectNone('/meetings');
    }));

    it("keeps five retries for a 5xx of the server's own", fakeAsync(() => {
        let caught: any;

        http.get('/thing').subscribe({ error: e => caught = e });

        for (let attempt = 0; attempt < 6; attempt++) {
            httpMock.expectOne('/thing').flush('boom', { status: 500, statusText: 'x' });
            tick(1000 * Math.pow(2, attempt));
        }

        expect(caught?.status).toBe(500);
        httpMock.expectNone('/thing');
    }));

    it('does not retry a 502 saying the storage never answered', () => {
        for (const errorCode of ['UnknownHost', 'StorageUnreachable']) {
            let failed = false;

            http.get('/thing').subscribe({ error: () => failed = true });

            httpMock.expectOne('/thing').flush({ fieldErrors: [{ field: 'serviceEndpoint', errorCode }] }, { status: 502, statusText: 'Bad Gateway' });

            expect(failed, errorCode).toBe(true);
            httpMock.expectNone('/thing');
        }
    });

    // A federated connection's refusals. Each is coded at the top and on its first
    // field error, as the server's CodedErrorResponse sends it.
    it("never retries a federated connection's refusals: no wait changes them", () => {
        const refusals: [number, string][] = [
            [403, 'FederatedConnectionLocked'],
            [403, 'FederatedAccessRevoked'],
            [403, 'ProviderPolicyMissing'],
            [403, 'ProviderLookupRefused'],
            [403, 'ProviderLookupEndpointNotAllowed'],
            [409, 'FederatedSignInRequired'],
            [503, 'FederatedKeysUnavailable'],
        ];
        for (const [status, errorCode] of refusals) {
            let failed = false;

            http.get('/thing').subscribe({ error: () => failed = true });

            httpMock.expectOne('/thing').flush(
                { httpStatus: status, errorCode, fieldErrors: [{ field: 'connection', errorCode }] },
                { status, statusText: 'x' });

            expect(failed, errorCode).toBe(true);
            httpMock.expectNone('/thing');
        }
    });

    // A binary request's error body is unread by HttpClient; the code in it must still count.
    describe('a binary request', () => {
        const json = new HttpHeaders({ 'Content-Type': 'application/json' });
        const keysUnavailable = JSON.stringify({
            errorCode: 'FederatedKeysUnavailable', fieldErrors: [{ field: 'connection', errorCode: 'FederatedKeysUnavailable' }],
        });
        const bytes = (text: string) => new TextEncoder().encode(text).buffer as ArrayBuffer;

        it('reads a JSON arraybuffer body, so FederatedKeysUnavailable is not retried and reaches the caller', () => {
            let caught: any;
            http.get('/object/content', { responseType: 'arraybuffer' }).subscribe({ error: e => caught = e });

            httpMock.expectOne('/object/content').flush(bytes(keysUnavailable), { status: 503, statusText: 'x', headers: json });

            expect(caught?.status).toBe(503);
            expect(caught?.error?.errorCode).toBe('FederatedKeysUnavailable');
            httpMock.expectNone('/object/content');
        });

        it('reads a JSON blob body the same way', async () => {
            const caught = new Promise<any>(resolve =>
                http.get('/file/content', { responseType: 'blob' }).subscribe({ error: resolve }));

            httpMock.expectOne('/file/content').flush(new Blob([keysUnavailable]), { status: 503, statusText: 'x', headers: json });

            expect((await caught).error?.errorCode).toBe('FederatedKeysUnavailable');
            httpMock.expectNone('/file/content');
        });

        it('still retries a JSON body without such a code', fakeAsync(() => {
            let failed = false;
            http.get('/object/content', { responseType: 'arraybuffer' }).subscribe({ error: () => failed = true });

            httpMock.expectOne('/object/content').flush(bytes('{"message":"busy"}'), { status: 503, statusText: 'x', headers: json });
            tick(1000);
            httpMock.expectOne('/object/content').flush(new ArrayBuffer(0));

            expect(failed).toBe(false);
        }));

        it('leaves a body that is not JSON as it came, such as a storage\'s XML', fakeAsync(() => {
            let caught: any;
            http.get('/part', { responseType: 'arraybuffer', context: new HttpContext().set(SKIP_RETRY, true) })
                .subscribe({ error: e => caught = e });

            httpMock.expectOne('/part').flush(bytes('<Error><Code>SlowDown</Code></Error>'),
                { status: 503, statusText: 'x', headers: new HttpHeaders({ 'Content-Type': 'application/xml' }) });

            expect(caught.error instanceof ArrayBuffer).toBe(true);
        }));

        it('leaves a body that claims JSON but is not', () => {
            let caught: any;
            http.get('/part', { responseType: 'arraybuffer', context: new HttpContext().set(SKIP_RETRY, true) })
                .subscribe({ error: e => caught = e });

            httpMock.expectOne('/part').flush(bytes('<html>'), { status: 503, statusText: 'x', headers: json });

            expect(caught.error instanceof ArrayBuffer).toBe(true);
        });
    });

    it('still retries a 503 that is not a federated refusal', fakeAsync(() => {
        let caught: any;
        http.get('/thing').subscribe({ error: e => caught = e });
        httpMock.expectOne('/thing').flush({ errorCode: 'Other' }, { status: 503, statusText: 'x' });
        tick(1000);
        httpMock.expectOne('/thing').flush('', { status: 200, statusText: 'OK' });
        expect(caught).toBeUndefined();
    }));

    it('retries a 502 that names no cause', fakeAsync(() => {
        let result: any;

        http.get('/thing').subscribe(r => result = r);

        httpMock.expectOne('/thing').flush('', { status: 502, statusText: 'Bad Gateway' });
        tick(1000);
        httpMock.expectOne('/thing').flush({ ok: true });

        expect(result).toEqual({ ok: true });
    }));

    it('retries a 5xx with backoff and delivers the eventual success', fakeAsync(() => {
        let result: any;
        let failed = false;

        http.get('/thing').subscribe({
            next: value => result = value,
            error: () => failed = true,
        });

        httpMock.expectOne('/thing').flush('boom', { status: 503, statusText: 'Service Unavailable' });

        // First retry delay: baseDelayMs(1000) * 2^(retryCount(1)-1) = 1000ms.
        tick(1000);

        httpMock.expectOne('/thing').flush({ ok: true });

        expect(result).toEqual({ ok: true });
        expect(failed, 'the retried request must not surface as an error').toBe(false);
    }));

    describe('spreading retries out', () => {
        function failWith(url: string, status: number, retryAfter?: string): void {
            const headers = retryAfter === undefined ? undefined : new HttpHeaders({ 'Retry-After': retryAfter });
            httpMock.expectOne(url).flush('', { status, statusText: 'x', headers });
        }

        /** Sent again exactly `ms` after the failure, not a millisecond sooner. */
        function expectSentAgainAfter(url: string, ms: number): void {
            if (ms > 0) {
                tick(ms - 1);
                httpMock.expectNone(url);
            }
            tick(ms > 0 ? 1 : 0);
            httpMock.expectOne(url).flush({ ok: true });
        }

        it('sends four requests that failed together again at four different moments, all within the backoff', fakeAsync(() => {
            timing.random = seededRandom(42);
            for (let i = 0; i < 4; i++) {
                http.get('/sign').subscribe();
            }
            httpMock.match('/sign').forEach(request => request.flush('boom', { status: 503, statusText: 'Service Unavailable' }));

            const times: number[] = [];
            for (let elapsed = 1; elapsed <= 1000 && times.length < 4; elapsed++) {
                tick(1);
                httpMock.match('/sign').forEach(request => {
                    times.push(elapsed);
                    request.flush({ ok: true });
                });
            }

            expect(times.length, 'every request is sent again within the first backoff').toBe(4);
            expect(new Set(times).size, `not in lockstep: ${times}`).toBe(4);
            expect(Math.max(...times)).toBeLessThan(1000);
        }));

        it('waits a random share of each attempt\'s backoff: full jitter', fakeAsync(() => {
            const draws = [0.5, 0.25, 0];
            timing.random = () => draws.shift()!;
            http.get('/thing').subscribe();

            failWith('/thing', 500);
            tick(499);
            httpMock.expectNone('/thing');
            tick(1);
            // The second backoff is 2 s; a quarter of it.
            failWith('/thing', 500);
            tick(499);
            httpMock.expectNone('/thing');
            tick(1);
            failWith('/thing', 500);
            expectSentAgainAfter('/thing', 0);
        }));

        it('waits as many seconds as Retry-After says, instead of the backoff', fakeAsync(() => {
            timing.random = () => 0;
            http.get('/thing').subscribe();

            failWith('/thing', 503, '7');
            expectSentAgainAfter('/thing', 7000);
        }));

        it('waits until the HTTP date Retry-After names, by the clock', fakeAsync(() => {
            timing.random = () => 0;
            http.get('/thing').subscribe();

            failWith('/thing', 429, new Date(timing.now() + 4000).toUTCString());
            expectSentAgainAfter('/thing', 4000);
        }));

        it('waits the jittered backoff, not nothing, for a Retry-After of 0 or a date already past', fakeAsync(() => {
            timing.random = () => 0.5;
            for (const value of ['0', new Date(timing.now() - 60_000).toUTCString()]) {
                http.get('/thing').subscribe();
                failWith('/thing', 503, value);
                expectSentAgainAfter('/thing', 500);
            }
        }));

        it('gives up at once on a Retry-After longer than the budget, rather than wait it out', fakeAsync(() => {
            let caught: any;
            http.get('/thing').subscribe({ error: e => caught = e });

            failWith('/thing', 429, '86400');

            expect(caught?.status).toBe(429);
            tick(MAX_RETRY_AFTER_MS * 2);
            httpMock.expectNone('/thing');
        }));

        it('gives up once a request\'s Retry-After waits would add up past the budget', fakeAsync(() => {
            timing.random = () => 0;
            let caught: any;
            http.get('/thing').subscribe({ error: e => caught = e });

            failWith('/thing', 503, '30');
            tick(30_000);
            failWith('/thing', 503, '30');
            tick(30_000);
            // 60 s waited: a third 30 s would pass MAX_RETRY_AFTER_MS.
            failWith('/thing', 503, '30');

            expect(MAX_RETRY_AFTER_MS).toBe(60_000);
            expect(caught?.status).toBe(503);
            tick(MAX_RETRY_AFTER_MS);
            httpMock.expectNone('/thing');
        }));

        it('falls back to the jittered backoff for a Retry-After it cannot read', fakeAsync(() => {
            timing.random = () => 0.5;
            // Date.parse alone reads every one of these but 'soon' as a date in 2001.
            for (const value of ['soon', '1.5', '-5', '+10', '10,5', 'soon 1', '2026-11-21T12:00:10Z']) {
                http.get('/thing').subscribe();
                failWith('/thing', 503, value);
                expectSentAgainAfter('/thing', 500);
            }
        }));

        it('lets Retry-After neither retry a 4xx nor add attempts', fakeAsync(() => {
            let refused: any;
            http.get('/bad').subscribe({ error: e => refused = e });
            failWith('/bad', 400, '1');
            tick(5000);
            httpMock.expectNone('/bad');
            expect(refused?.status).toBe(400);

            const provider = { status: 503, message: 'Reduce your request rate.' };
            const retryAfter = new HttpHeaders({ 'Retry-After': '1' });
            let caught: any;
            http.get('/thing').subscribe({ error: e => caught = e });
            // Retry-After 1 s against a backoff of 1 s, then 2 s: the longer wins.
            for (const wait of [1000, 2000, 0]) {
                httpMock.expectOne('/thing').flush({ provider }, { status: 503, statusText: 'x', headers: retryAfter });
                tick(wait);
            }
            expect(caught?.status).toBe(503);
            httpMock.expectNone('/thing');
        }));

        it('waits Retry-After on a recordings provider failure too, keeping its two retries', fakeAsync(() => {
            const context = new HttpContext().set(RECORDINGS_PROVIDER, true);
            let caught: any;
            http.get('/meetings', { context }).subscribe({ error: e => caught = e });

            for (let attempt = 0; attempt < 2; attempt++) {
                failWith('/meetings', 503, '3');
                tick(2999);
                httpMock.expectNone('/meetings');
                tick(1);
            }
            failWith('/meetings', 503);

            expect(caught?.status).toBe(503);
        }));
    });
});
