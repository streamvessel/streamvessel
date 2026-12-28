import type { Mock, MockedObject } from 'vitest';
import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { fakeAsync, flushMicrotasks, TestBed, tick } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { BrowserReadCorsService, EVIDENCE_TIMEOUT_MS, isHttpFromPage } from './browser-read-cors.service';
import { S3BackendService } from './s3-backend.service';
import { S3BackendConnectionService } from './s3-backend-connection.service';
import { BrowserReadBlocked } from '../../../common/cors-remedy/browser-read-blocked';
import { AllowReadOutcome, BrowserReadDiagnosis } from '../../../common/cors-remedy/read-diagnosis';
import { CorsOutcome } from '../../../service/dto/CorsOutcome';
import { S3Connection } from '../../../service/dto/S3Connection';
import { SKIP_RETRY } from '../../../../../interceptors/http-context-tokens';
import { spyObj } from '../../../../../../testing/spy-obj';

const LINK = 'https://bucket.s3.example.test/k?sig=1';
const NO_RULE: CorsOutcome = { bucket: 'media', status: 'NOT_CONFIGURED', error: null };
const RULE_ADDED: CorsOutcome = { bucket: 'media', status: 'CONFIGURED', error: null };
const OWN = { connectionId: 'conn-1', connectionName: 'Prod archive', owned: true, corsAllowed: true,
    serviceEndpoint: 'https://s3.example.test' } as S3Connection;

/** A fetch that answers only by being aborted. */
const neverAnswers = (_: string, init: RequestInit) => new Promise<Response>((_resolve, reject) => init.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));

describe('isHttpFromPage', () => {
    it('counts an http link only from an https page, where it is mixed content', () => {
        expect(isHttpFromPage('http://minio.local:9000', 'https:')).toBe(true);
        expect(isHttpFromPage('http://minio.local:9000', 'http:')).toBe(false);
        expect(isHttpFromPage('https://s3.example.test', 'https:')).toBe(false);
    });
});

/** The backend is stubbed: `GET` and `POST /be/api/s3/connections/{id}/cors?bucket=` each answer one CorsOutcome. */
describe('BrowserReadCorsService', () => {
    let service: BrowserReadCorsService;
    let http: HttpTestingController;
    let s3: MockedObject<S3BackendService>;
    let listConnections: Mock;
    let fetchSpy: Mock;

    const failure = (ranged = false) => new BrowserReadBlocked({ connectionId: 'conn-1', rootId: 'media' }, 'reports/a.pdf', LINK, ranged);
    const corsRoute = (method: string) => http.expectOne(r => r.method === method
        && r.url.endsWith('/api/s3/connections/conn-1/cors') && r.params.get('bucket') === 'media');

    beforeEach(() => {
        s3 = spyObj<S3BackendService>('S3BackendService', ['getMetadata', 'getInternalPresignedLink', 'forgetReadLinks']);
        s3.getMetadata.mockReturnValue(of({ metadata: [], userMetadata: [] }));
        s3.getInternalPresignedLink.mockReturnValue(of({ presignedLink: 'https://fresh' }));
        TestBed.configureTestingModule({
            imports: [HttpClientTestingModule],
            providers: [{ provide: S3BackendService, useValue: s3 }],
        });
        listConnections = vi.spyOn(TestBed.inject(S3BackendConnectionService), 'getConnections').mockReturnValue(of([OWN]));
        service = TestBed.inject(BrowserReadCorsService);
        http = TestBed.inject(HttpTestingController);
        fetchSpy = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
        service.fetchFn = fetchSpy;
    });

    afterEach(() => http.verify());

    describe('diagnose', () => {
        /** Diagnoses `failure`, the backend answering the rule check with `rule`. Call inside fakeAsync. */
        function diagnosed(rule: unknown = NO_RULE, options?: {
            status: number;
            statusText: string;
        }, refused = failure()): BrowserReadDiagnosis {
            let found: BrowserReadDiagnosis | undefined;
            service.diagnose(refused).subscribe(d => found = d);
            corsRoute('GET').flush(rule as object, options);
            flushMicrotasks();
            return found!;
        }

        it('states CORS when the probe reached the bucket and it has no rule for the app', fakeAsync(() => {
            expect(diagnosed()).toEqual({
                bucket: 'media', diagnosis: { kind: 'cors', sure: true }, fix: 'apply', connectionName: 'Prod archive',
            });
            // The probe skips CORS, and is stopped once the headers are in.
            const [url, init] = vi.mocked(fetchSpy).mock.lastCall;
            expect(url).toBe(LINK);
            expect(init.mode).toBe('no-cors');
            expect(init.credentials).toBe('omit');
            expect(init.signal.aborted).toBe(true);
        }));

        it('hedges when the backend cannot say (an older backend)', fakeAsync(() => {
            expect(diagnosed('Not found', { status: 404, statusText: 'Not Found' }).diagnosis).toEqual({ kind: 'cors', sure: false });
        }));

        it('says the storage was unreachable when the probe failed too', fakeAsync(() => {
            fetchSpy.mockRejectedValue(new TypeError('Failed to fetch'));

            expect(diagnosed().diagnosis).toEqual({ kind: 'unreachable' });
        }));

        it('takes a probe that never answers as no evidence', fakeAsync(() => {
            fetchSpy.mockImplementation(neverAnswers);
            let found: BrowserReadDiagnosis | undefined;
            service.diagnose(failure()).subscribe(d => found = d);
            corsRoute('GET').flush(NO_RULE);
            tick(EVIDENCE_TIMEOUT_MS);
            flushMicrotasks();

            expect(found!.diagnosis).toEqual({ kind: 'cors', sure: false });
        }));

        it('rules CORS out for a ranged read of an object stored with a Content-Encoding', fakeAsync(() => {
            s3.getMetadata.mockReturnValue(of({ metadata: [{ key: 'Content-Encoding', value: 'gzip' }], userMetadata: [] }));

            expect(diagnosed(NO_RULE, undefined, failure(true)).diagnosis).toEqual({ kind: 'not-cors', reason: 'content-encoding' });
        }));

        it('does not blame a Content-Encoding for a whole read, which decodes it', fakeAsync(() => {
            s3.getMetadata.mockReturnValue(of({ metadata: [{ key: 'Content-Encoding', value: 'gzip' }], userMetadata: [] }));

            expect(diagnosed().diagnosis).toEqual({ kind: 'cors', sure: true });
            expect(s3.getMetadata).not.toHaveBeenCalled();
        }));

        it('rules CORS out for an http endpoint read from an https page', fakeAsync(() => {
            service.pageProtocol = 'https:';
            listConnections.mockReturnValue(of([{ ...OWN, serviceEndpoint: 'http://minio.local:9000' }]));

            expect(diagnosed().diagnosis).toEqual({ kind: 'not-cors', reason: 'http' });
        }));

        it('sends a recipient of a shared connection to the owner, by the connection list', fakeAsync(() => {
            listConnections.mockReturnValue(of([{ ...OWN, owned: false }]));

            expect(diagnosed('Forbidden', { status: 403, statusText: 'Forbidden' }).fix).toBe('ask-owner');
            expect(listConnections).toHaveBeenCalledWith(true);
        }));

        // The provider owns a federated connection's rule. Even where the check failed, the
        // app offers no Allow, which could only meet PROVIDER_MANAGED and blame the keys.
        it('names the provider\'s rule on a federated connection, even when the check failed', fakeAsync(() => {
            listConnections.mockReturnValue(of([{ ...OWN, credentialMode: 'federated' }]));

            expect(diagnosed('boom', { status: 500, statusText: 'x' }).diagnosis).toEqual({ kind: 'not-cors', reason: 'provider-managed' });
        }));

        it('still diagnoses when the connections cannot be listed', fakeAsync(() => {
            listConnections.mockReturnValue(throwError(() => new Error('offline')));

            expect(diagnosed().diagnosis).toEqual({ kind: 'cors', sure: true });
        }));
    });

    describe('allow', () => {
        /** Allows `failure`, the backend answering the apply with `response`. Call inside fakeAsync. */
        function allowed(response: unknown = RULE_ADDED, options?: {
            status: number;
            statusText: string;
        }) {
            let outcome: AllowReadOutcome | undefined;
            service.allow(failure()).subscribe(o => outcome = o);
            corsRoute('POST').flush(response as object, options);
            return () => outcome;
        }

        it('adds the rule, drops the held links and checks a CORS read on a fresh link', fakeAsync(() => {
            let outcome: AllowReadOutcome | undefined;
            service.allow(failure()).subscribe(o => outcome = o);
            const apply = corsRoute('POST');
            // A refusal from the provider will refuse again: no automatic retry.
            expect(apply.request.context.get(SKIP_RETRY)).toBe(true);
            apply.flush(RULE_ADDED);
            tick(0);
            flushMicrotasks();

            expect(outcome).toEqual({ result: 'worked' });
            expect(s3.forgetReadLinks).toHaveBeenCalledWith('conn-1', 'media');
            const [url, init] = vi.mocked(fetchSpy).mock.lastCall;
            expect(url).toBe('https://fresh');
            expect(init.mode).toBeUndefined();
            expect(init.cache).toBe('no-store');
        }));

        it('tries 3 times over about 5 s before saying CORS was not the cause', fakeAsync(() => {
            fetchSpy.mockRejectedValue(new TypeError('Failed to fetch'));
            const outcome = allowed();
            tick(0);
            flushMicrotasks();
            expect(fetchSpy).toHaveBeenCalledTimes(1);
            tick(2_000);
            flushMicrotasks();
            expect(fetchSpy).toHaveBeenCalledTimes(2);
            expect(outcome()).toBeUndefined();
            tick(3_000);
            flushMicrotasks();

            expect(fetchSpy).toHaveBeenCalledTimes(3);
            expect(outcome()).toEqual({ result: 'still-failing' });
        }));

        it('gives up on a check the storage never answers, and ends as still failing', fakeAsync(() => {
            fetchSpy.mockImplementation(neverAnswers);
            const outcome = allowed();
            // Three tries, each given up after the timeout, with the retry delays between them.
            tick(3 * EVIDENCE_TIMEOUT_MS + 5_000);
            flushMicrotasks();

            expect(fetchSpy).toHaveBeenCalledTimes(3);
            expect(outcome()).toEqual({ result: 'still-failing' });
        }));

        it('passes on the provider\'s reason when the write is refused, and reads nothing', fakeAsync(() => {
            const outcome = allowed({ bucket: 'media', status: 'FAILED', error: 'AccessDenied: s3:PutBucketCORS' });
            flushMicrotasks();

            expect(outcome()).toEqual({ result: 'refused', reason: 'AccessDenied: s3:PutBucketCORS' });
            expect(fetchSpy).not.toHaveBeenCalled();
        }));

        it('says only the owner can change the rules when the backend refuses the request', fakeAsync(() => {
            const outcome = allowed({ message: 'Forbidden' }, { status: 403, statusText: 'Forbidden' });
            flushMicrotasks();

            expect(outcome()).toEqual({ result: 'refused', reason: 'Only the owner of this connection can change its CORS rules.' });
        }));

        it('makes one write for two applies to the same bucket at once', fakeAsync(() => {
            const outcomes: AllowReadOutcome[] = [];
            service.allow(failure()).subscribe(o => outcomes.push(o));
            service.allow(failure()).subscribe(o => outcomes.push(o));
            // expectOne: a second write would fail here.
            corsRoute('POST').flush(RULE_ADDED);
            tick(0);
            flushMicrotasks();

            expect(outcomes.map(o => o.result)).toEqual(['worked', 'worked']);
        }));

        it('writes again once the first apply has settled', fakeAsync(() => {
            allowed();
            tick(0);
            flushMicrotasks();

            service.allow(failure()).subscribe();
            expect(() => corsRoute('POST').flush(RULE_ADDED)).not.toThrow();
            tick(0);
            flushMicrotasks();
        }));
    });

    describe('applyRule', () => {
        it('writes the rule for a new bucket, dropping its held links once it is in', () => {
            let outcome: CorsOutcome | undefined;
            service.applyRule('conn-1', 'media').subscribe(o => outcome = o);
            corsRoute('POST').flush(RULE_ADDED);

            expect(outcome).toEqual(RULE_ADDED);
            expect(s3.forgetReadLinks).toHaveBeenCalledWith('conn-1', 'media');
            expect(fetchSpy).not.toHaveBeenCalled();
        });
    });
});
