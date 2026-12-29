import type { Mock } from 'vitest';
import { HTTP_INTERCEPTORS, provideHttpClient, withInterceptorsFromDi, withXhr } from '@angular/common/http';
import { HttpClientTestingModule, HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { fakeAsync, TestBed, tick } from '@angular/core/testing';
import { firstValueFrom } from 'rxjs';
import { S3BackendService } from './s3-backend.service';
import { UnsupportedOnTarget } from '../../../service/dto/unsupported-on-target';
import { PackagedOriginAccessService } from '../../../../../service/packaged-origin-access.service';
import { BucketExposure } from '../../../service/dto/bucket-exposure';
import { BucketSizeChunk, BucketMetrics } from '../../../service/dto/bucket-size';
import { isEndpointMissing } from '../../../service/maintenance.service';
import { MAX_SINGLE_COPY_BYTES } from '../../../service/multipart-plan';
import { SKIP_RETRY } from '../../../../../interceptors/http-context-tokens';
import { RETRY_TIMING, RetryInterceptor } from '../../../../../interceptors/retry-interceptor.service';
import { permissionMessage } from '../../../../../service/app-messages.service';
import { WriteConflict } from '../../../service/dto/stored-file';
import { BrowserReadBlocked } from '../../../common/cors-remedy/browser-read-blocked';
import { PartialDeleteError } from '../../../service/dto/partial-delete-error';
import { DeleteStoppedError } from '../../../service/dto/delete-summary';

const ALWAYS_GRANTED = { provide: PackagedOriginAccessService, useValue: { ensureForTransferUrl: () => Promise.resolve(true) } };

describe('S3BackendService paged listing', () => {
    let service: S3BackendService;
    let http: HttpTestingController;
    const sd = { connectionId: 'c', rootId: 'b' } as any;

    beforeEach(() => {
        TestBed.configureTestingModule({
            imports: [HttpClientTestingModule],
            providers: [S3BackendService, ALWAYS_GRANTED],
        });
        service = TestBed.inject(S3BackendService);
        http = TestBed.inject(HttpTestingController);
    });

    afterEach(() => http.verify());

    // The backend answers at most one page, and this drains them page by page.
    it('emits one page per request until the backend sends no token', () => {
        const pages: any[] = [];
        let completed = false;
        service.listFilesWithCommonPrefixPaged(sd, 'p').subscribe({
            next: page => pages.push(page), complete: () => completed = true,
        });

        const first = http.expectOne(r => r.url.endsWith('/s3/list/page') && r.params.get('path') === 'p');
        expect(first.request.params.get('mode')).toBe('all');
        expect(first.request.params.get('continuationToken')).toBeNull();
        first.flush({ items: [{ bucket: 'b', key: 'p/a.txt', size: 1, lastModified: '' }], nextContinuationToken: 't1' });
        const second = http.expectOne(r => r.url.endsWith('/s3/list/page'));
        expect(second.request.params.get('continuationToken')).toBe('t1');
        second.flush({ items: [{ bucket: 'b', key: 'p/b.txt', size: 1, lastModified: '' }], nextContinuationToken: null });

        expect(pages.map(page => page.files[0].key)).toEqual(['p/a.txt', 'p/b.txt']);
        expect(pages[0].nextContinuationToken).toBe('t1');
        expect(pages[1].nextContinuationToken).toBeUndefined();
        expect(completed).toBe(true);
    });

    it('refuses to list a scope with no bucket, without sending a request', () => {
        let error: any;

        service.listFilesWithCommonPrefixPaged({ connectionId: 'c', rootId: '' } as any, '').subscribe({ error: e => error = e });

        http.expectNone(r => r.url.endsWith('/s3/list/page'));
        expect(error?.message).toBe('Pick a bucket first.');
    });

    it('resumes from a start token', () => {
        service.listFilesWithCommonPrefixPaged(sd, 'p', 'token-from-a-previous-scan').subscribe();

        const req = http.expectOne(r => r.url.endsWith('/s3/list/page'));
        expect(req.request.params.get('mode')).toBe('all');
        expect(req.request.params.get('continuationToken')).toBe('token-from-a-previous-scan');
        req.flush({ items: [] });
    });

    it('asks for one folder page, folders only when told to', () => {
        let page: any;
        service.listFolderPage(sd, 'p/', { foldersOnly: true, token: 't2' }).subscribe(p => page = p);

        const req = http.expectOne(r => r.url.endsWith('/s3/list/page'));
        expect(req.request.params.get('path')).toBe('p/');
        expect(req.request.params.get('mode')).toBe('folders');
        expect(req.request.params.get('continuationToken')).toBe('t2');
        req.flush({ items: [{ bucket: 'b', key: 'p/x/' }], nextContinuationToken: 't3' });
        expect(page).toEqual({ files: [{ bucket: 'b', key: 'p/x/' }], nextContinuationToken: 't3' });
    });

    it('drains every page of a whole-folder listing into one emission', () => {
        const emitted: any[][] = [];
        service.listFilesAndSubfolders(sd, 'p/').subscribe(rows => emitted.push(rows));

        const first = http.expectOne(r => r.url.endsWith('/s3/list/page'));
        expect(first.request.params.get('mode')).toBe('children');
        first.flush({ items: [{ bucket: 'b', key: 'p/a.txt' }], nextContinuationToken: 't1' });
        http.expectOne(r => r.url.endsWith('/s3/list/page') && r.params.get('continuationToken') === 't1')
            .flush({ items: [{ bucket: 'b', key: 'p/b.txt' }] });

        expect(emitted.length).toBe(1);
        expect(emitted[0].map(row => row.key)).toEqual(['p/a.txt', 'p/b.txt']);
    });

    describe('deleteObjectsWithPrefix', () => {
        const folderPage = () => http.expectOne(r => r.url.endsWith('/object/folder/page'));

        it('deletes page by page until the backend sends no token, then emits one total', () => {
            const counts: number[] = [];
            const summaries: any[] = [];
            service.deleteObjectsWithPrefix(sd, 'team/', page => counts.push(page.count))
                .subscribe(summary => summaries.push(summary));

            const first = folderPage();
            expect(first.request.method).toBe('DELETE');
            expect(first.request.params.get('keyPrefix')).toBe('team/');
            expect(first.request.params.get('continuationToken')).toBeNull();
            first.flush({ deleted: 1000, refused: [], nextContinuationToken: 't1' });
            const second = folderPage();
            expect(second.request.params.get('continuationToken')).toBe('t1');
            second.flush({ deleted: 204, refused: [], nextContinuationToken: null });

            expect(counts).toEqual([1000, 204]);
            expect(summaries).toEqual([{ deleted: 1204, errors: [] }]);
        });

        it('sends nothing when asked to stop before the first page', async () => {
            const result = firstValueFrom(service.deleteObjectsWithPrefix(sd, 'team/', undefined, { requested: true }))
                .catch(error => error);

            expect(await result).toBeInstanceOf(DeleteStoppedError);
            http.expectNone(r => r.url.endsWith('/object/folder/page'));
        });

        it('sends no further page once asked to stop, and ends with DeleteStoppedError', async () => {
            const stop = { requested: false };
            const counts: number[] = [];
            const result = firstValueFrom(service.deleteObjectsWithPrefix(sd, 'team/', page => counts.push(page.count), stop))
                .catch(error => error);

            const first = folderPage();
            stop.requested = true;
            first.flush({ deleted: 1000, refused: [], nextContinuationToken: 't1' });

            expect(await result).toBeInstanceOf(DeleteStoppedError);
            expect(counts).toEqual([1000]);
            http.expectNone(r => r.url.endsWith('/object/folder/page'));
        });

        it('still reports what was refused before a stop', async () => {
            const stop = { requested: false };
            const result = firstValueFrom(service.deleteObjectsWithPrefix(sd, 'team/', undefined, stop)).catch(error => error);

            const first = folderPage();
            stop.requested = true;
            first.flush({ deleted: 999, refused: [{ key: 'team/locked.pdf', code: 'AccessDenied' }], nextContinuationToken: 't1' });

            expect(await result).toBeInstanceOf(PartialDeleteError);
        });

        it('finishes as usual when asked to stop on its last page', async () => {
            const stop = { requested: false };
            const result = firstValueFrom(service.deleteObjectsWithPrefix(sd, 'team/', undefined, stop));

            const first = folderPage();
            stop.requested = true;
            first.flush({ deleted: 4, refused: [], nextContinuationToken: null });

            expect(await result).toEqual({ deleted: 4, errors: [] });
        });

        it('never retries a page, so a lost answer cannot hide its count', () => {
            service.deleteObjectsWithPrefix(sd, 'team/').subscribe({ error: () => undefined });

            const first = folderPage();
            expect(first.request.context.get(SKIP_RETRY)).toBe(true);
            first.flush({ deleted: 0, refused: [], nextContinuationToken: null });
        });

        it('stops at a failed page, after reporting the pages before it', async () => {
            const counts: number[] = [];
            const result = firstValueFrom(service.deleteObjectsWithPrefix(sd, 'team/', page => counts.push(page.count)));

            folderPage().flush({ deleted: 1000, refused: [], nextContinuationToken: 't1' });
            folderPage().flush('down', { status: 502, statusText: 'Bad Gateway' });

            await expect(result).rejects.toThrow();
            expect(counts).toEqual([1000]);
        });

        it('names a refused key once, however many pages refused it', async () => {
            const result = firstValueFrom(service.deleteObjectsWithPrefix(sd, 'team/'));

            folderPage().flush({ deleted: 0, refused: [{ key: 'team/locked', code: 'AccessDenied' }], nextContinuationToken: 't1' });
            folderPage().flush({ deleted: 2, refused: [{ key: 'team/locked', code: 'AccessDenied' }], nextContinuationToken: null });

            const error = await result.catch(caught => caught);
            expect(error.errors).toEqual([{ key: 'team/locked', code: 'AccessDenied' }]);
        });

        it('fails with what survived once every page is done', async () => {
            const result = firstValueFrom(service.deleteObjectsWithPrefix(sd, 'team/'));

            folderPage().flush({ deleted: 1, refused: [{ key: 'team/locked', code: 'AccessDenied' }], nextContinuationToken: 't1' });
            folderPage().flush({ deleted: 5, refused: [], nextContinuationToken: null });

            const error = await result.catch(caught => caught);
            expect(error).toEqual(expect.any(PartialDeleteError));
            expect(error.deleted).toBe(6);
            expect(error.errors).toEqual([{ key: 'team/locked', code: 'AccessDenied' }]);
        });
    });

    // The backend decides what is passive (the server: S3Service.tabSafeType); this only asks.
    it('asks the backend for the inline tab link', () => new Promise<void>(resolve => {
        service.getTabLink(sd, 'pics/a.png').subscribe(link => {
            expect(link).toBe('https://signed/tab');
            resolve();
        });

        const req = http.expectOne(r => r.url.endsWith('/object'));
        expect(req.request.params.get('key')).toBe('pics/a.png');
        expect(req.request.params.get('internal')).toBe('true');
        expect(req.request.params.get('inline')).toBe('true');
        req.flush({ presignedLink: 'https://signed/tab' });
    }));

    describe('getObjectRange', () => {
        let fetchSpy: Mock;
        const SIGNED = 'https://s3.example.test/signed';
        const presign = () => http.expectOne(r => r.url.endsWith('/object'));

        beforeEach(() => { fetchSpy = vi.spyOn(window, 'fetch').mockImplementation(() => undefined); });

        it('asks for the span, and reuses one link across an archive\'s reads', async () => {
            fetchSpy.mockImplementation(() => Promise.resolve(new Response('part', { status: 206 })));

            const first = firstValueFrom(service.getObjectRange(sd, 'a.zip', { suffix: 22 }));
            presign().flush({ presignedLink: SIGNED });
            await first;
            await firstValueFrom(service.getObjectRange(sd, 'a.zip', { start: 0, end: 30 }));

            http.expectNone(r => r.url.endsWith('/object'));
            expect(vi.mocked(fetchSpy).mock.calls.map(([, init]) => (init.headers as Record<string, string>)['Range']))
                .toEqual(['bytes=-22', 'bytes=0-29']);
        });

        it('refuses the whole object from a server that ignored Range, and drops the link', async () => {
            fetchSpy.mockImplementation(() => Promise.resolve(new Response('whole', {
                status: 200, headers: { 'Content-Length': '5000' },
            })));

            const failed = firstValueFrom(service.getObjectRange(sd, 'a.zip', { start: 10, end: 20 })).catch(e => e);
            presign().flush({ presignedLink: SIGNED });
            expect((await failed).name).toBe('RangeNotHonoured');

            const again = firstValueFrom(service.getObjectRange(sd, 'a.zip', { start: 10, end: 20 })).catch(e => e);
            presign().flush({ presignedLink: SIGNED });
            await again;
        });
    });

    describe('getObjectStream', () => {
        let fetchSpy: Mock;

        beforeEach(() => {
            fetchSpy = vi.spyOn(window, 'fetch').mockImplementation(() => undefined);
        });

        const presign = () => http.expectOne(r => r.url.endsWith('/object'));
        const SIGNED = 'https://s3.example.test/signed';

        it('reads the object from a presigned link', async () => {
            fetchSpy.mockResolvedValue(new Response(new Blob(['hi']).stream()));

            const stream = firstValueFrom(service.getObjectStream(sd, 'a/b.txt'));
            const request = presign();
            expect(request.request.params.get('key')).toBe('a/b.txt');
            expect(request.request.params.get('internal')).toBe('true');
            request.flush({ presignedLink: SIGNED });
            await Promise.resolve();

            expect(vi.mocked(fetchSpy).mock.lastCall[0]).toBe(SIGNED);
            expect(await new Response(await stream).text()).toBe('hi');
        });

        it('reports a refused read by status', async () => {
            fetchSpy.mockResolvedValue(new Response('<Error/>', { status: 403 }));

            const failed = firstValueFrom(service.getObjectStream(sd, 'k')).catch(e => e);
            presign().flush({ presignedLink: SIGNED });

            expect((await failed).message).toContain('403');
        });

        it('points a TypeError at Apply CORS, keeping the original', async () => {
            const original = new TypeError('Failed to fetch');
            fetchSpy.mockRejectedValue(original);

            const failed = firstValueFrom(service.getObjectStream(sd, 'k')).catch(e => e);
            presign().flush({ presignedLink: SIGNED });

            const error = await failed;
            expect(error.message).toContain('Apply CORS');
            // The same TypeError is all a decoding failure gives too, so CORS is not claimed as certain.
            expect(error.message).toContain('most likely');
            expect(error.cause).toBe(original);
            // Or the explorer replaces it with "Could not load this folder."
            expect(permissionMessage(error)).toBe(error.message);
            // What the remedy needs to find the cause and fix it.
            expect(error).toEqual(expect.any(BrowserReadBlocked));
            expect(error.connectionId).toBe('c');
            expect(error.bucket).toBe('b');
            expect(error.key).toBe('k');
            expect(error.link).toBe(SIGNED);
        });

        it('signs a fresh link once the bucket\'s held links are forgotten', async () => {
            fetchSpy.mockImplementation(() => Promise.resolve(new Response('x')));

            const first = firstValueFrom(service.getObjectStream(sd, 'k'));
            presign().flush({ presignedLink: SIGNED });
            await first;
            const held = firstValueFrom(service.getObjectStream(sd, 'k'));
            http.expectNone(r => r.url.endsWith('/object'));
            await held;

            service.forgetReadLinks('other', 'b');
            const stillHeld = firstValueFrom(service.getObjectStream(sd, 'k'));
            http.expectNone(r => r.url.endsWith('/object'));
            await stillHeld;

            service.forgetReadLinks('c', 'b');
            const fresh = firstValueFrom(service.getObjectStream(sd, 'k'));
            presign().flush({ presignedLink: SIGNED });
            await fresh;
        });

        it('aborts the fetch when unsubscribed before the response arrives', async () => {
            let signal!: AbortSignal;
            fetchSpy.mockImplementation((_url: string, init: RequestInit) => {
                signal = init.signal!;
                return new Promise<Response>(() => { });
            });

            const sub = service.getObjectStream(sd, 'k').subscribe();
            presign().flush({ presignedLink: SIGNED });
            await Promise.resolve();
            sub.unsubscribe();

            expect(signal.aborted).toBe(true);
        });

        it('does not abort once the body has been delivered', async () => {
            let signal!: AbortSignal;
            fetchSpy.mockImplementation((_url: string, init: RequestInit) => {
                signal = init.signal!;
                return Promise.resolve(new Response(new Blob(['hi']).stream()));
            });

            const stream = firstValueFrom(service.getObjectStream(sd, 'k'));
            presign().flush({ presignedLink: SIGNED });
            await stream;

            expect(signal.aborted).toBe(false);
        });

        // The SPA answers any path with index.html and a 200, so an unchecked
        // fetch(undefined) would upload the app's own markup as the object.
        it('refuses a presign response carrying no link', async () => {
            const failed = firstValueFrom(service.getObjectStream(sd, 'k')).catch(e => e);
            presign().flush({});

            expect((await failed).message).toMatch(/no link/i);
            expect(fetchSpy).not.toHaveBeenCalled();
        });

        // An AbortError is a DOMException, not a TypeError — so cancelling a transfer
        // must not tell the user to go and check their CORS configuration.
        it('passes an aborted read through without blaming CORS', async () => {
            const aborted = new DOMException('aborted', 'AbortError');
            fetchSpy.mockRejectedValue(aborted);

            const failed = firstValueFrom(service.getObjectStream(sd, 'k')).catch(e => e);
            presign().flush({ presignedLink: SIGNED });

            expect(await failed).toBe(aborted);
        });

        it('cancels the presign request when unsubscribed before it answers', () => {
            const sub = service.getObjectStream(sd, 'k').subscribe();
            const request = presign();

            sub.unsubscribe();

            expect(request.cancelled).toBe(true);
        });
    });

    it('refuses a cross-connection copyObject with a typed error notification, issuing no request', () => new Promise<void>(resolve => {
        const destination = { connectionId: 'other', rootId: 'b2' } as any;

        service.copyObject(sd, { bucket: 'b', key: 'k' } as any, 'b2', 'k', false, destination).subscribe({
            next: () => expect.fail('should not emit'),
            error: (err) => {
                expect(err instanceof UnsupportedOnTarget).toBe(true);
                expect(err.operation).toBe('cross-connection copy');
                resolve();
            },
        });

        http.expectNone(() => true);
    }));

    describe('checkExposure', () => {
        const FIXTURE: BucketExposure = {
            bucket: 'b',
            listing: 'public',
            objects: 'unknown',
            objectsReason: 'inconclusive',
            probedKey: 'a.txt',
            checkedAt: '2026-09-21T00:00:00Z',
        };

        it('calls the exposure endpoint with connectionId and bucket', () => new Promise<void>(resolve => {
            service.checkExposure(sd).subscribe(() => resolve());

            const req = http.expectOne(r => r.url.endsWith('/object/bucket/exposure') && r.method === 'GET');
            expect(req.request.params.get('connectionId')).toBe('c');
            expect(req.request.params.get('bucket')).toBe('b');
            req.flush(FIXTURE);
        }));

        it('decodes a well-formed response unchanged', () => new Promise<void>(resolve => {
            service.checkExposure(sd).subscribe(exposure => {
                expect(exposure).toEqual(FIXTURE);
                resolve();
            });

            http.expectOne(r => r.url.endsWith('/object/bucket/exposure')).flush(FIXTURE);
        }));

        it('propagates a 404 as an error isEndpointMissing recognises, not a reading', () => new Promise<void>(resolve => {
            service.checkExposure(sd).subscribe({
                next: () => expect.fail('should not emit a reading'),
                error: (err) => {
                    expect(isEndpointMissing(err)).toBe(true);
                    resolve();
                },
            });

            http.expectOne(r => r.url.endsWith('/object/bucket/exposure'))
                .flush(null, { status: 404, statusText: 'Not Found' });
        }));

        it('propagates a 405 as an error isEndpointMissing recognises, not a reading', () => new Promise<void>(resolve => {
            service.checkExposure(sd).subscribe({
                next: () => expect.fail('should not emit a reading'),
                error: (err) => {
                    expect(isEndpointMissing(err)).toBe(true);
                    resolve();
                },
            });

            http.expectOne(r => r.url.endsWith('/object/bucket/exposure'))
                .flush(null, { status: 405, statusText: 'Method Not Allowed' });
        }));

        // The connection was refused, not the bucket — only the backend decides bucket readings.
        it('propagates a 403 as an error rather than a reading', () => new Promise<void>(resolve => {
            service.checkExposure(sd).subscribe({
                next: () => expect.fail('should not emit a reading'),
                error: (err) => {
                    expect(isEndpointMissing(err)).toBe(false);
                    expect(err.status).toBe(403);
                    resolve();
                },
            });

            http.expectOne(r => r.url.endsWith('/object/bucket/exposure'))
                .flush(null, { status: 403, statusText: 'Forbidden' });
        }));
    });

    describe('measureBucketChunk', () => {
        const CHUNK: BucketSizeChunk = { bucket: 'b', bytes: 123, objects: 4 };

        it('calls the size endpoint with connectionId and bucket, and no prefix or continuationToken keys', () => new Promise<void>(resolve => {
            service.measureBucketChunk(sd).subscribe(() => resolve());

            const req = http.expectOne(r => r.url.endsWith('/object/bucket/size') && r.method === 'GET');
            expect(req.request.params.get('connectionId')).toBe('c');
            expect(req.request.params.get('bucket')).toBe('b');
            expect(req.request.params.has('prefix')).toBe(false);
            expect(req.request.params.has('continuationToken')).toBe(false);
            req.flush(CHUNK);
        }));

        it('adds prefix for a scoped descriptor', () => new Promise<void>(resolve => {
            const scoped = { connectionId: 'c', rootId: 'b', rootPrefix: 'team/' } as any;
            service.measureBucketChunk(scoped).subscribe(() => resolve());

            const req = http.expectOne(r => r.url.endsWith('/object/bucket/size'));
            expect(req.request.params.get('prefix')).toBe('team/');
            req.flush(CHUNK);
        }));

        it('adds continuationToken when a resume position is given', () => new Promise<void>(resolve => {
            service.measureBucketChunk(sd, 't1').subscribe(() => resolve());

            const req = http.expectOne(r => r.url.endsWith('/object/bucket/size'));
            expect(req.request.params.get('continuationToken')).toBe('t1');
            req.flush(CHUNK);
        }));

        it('decodes the body unchanged, restarted included', () => new Promise<void>(resolve => {
            const restarted: BucketSizeChunk = { ...CHUNK, restarted: true };
            service.measureBucketChunk(sd).subscribe(chunk => {
                expect(chunk).toEqual(restarted);
                resolve();
            });

            http.expectOne(r => r.url.endsWith('/object/bucket/size')).flush(restarted);
        }));

        it('propagates a 501 as an error rather than a reading', () => new Promise<void>(resolve => {
            service.measureBucketChunk(sd).subscribe({
                next: () => expect.fail('should not emit a reading'),
                error: (err) => {
                    expect(err.status).toBe(501);
                    resolve();
                },
            });

            http.expectOne(r => r.url.endsWith('/object/bucket/size'))
                .flush(null, { status: 501, statusText: 'Not Implemented' });
        }));
    });

    describe('measureHistoryChunk', () => {
        const ANSWER = { bucket: 'b', noncurrentBytes: 50, noncurrentVersions: 2, deleteMarkers: 1, entries: 6 };

        it('asks the history size route from the start, and reads the end of the walk', () => new Promise<void>(resolve => {
            service.measureHistoryChunk(sd).subscribe(chunk => {
                expect(chunk).toEqual({ noncurrentBytes: 50, noncurrentVersions: 2, deleteMarkers: 1, entries: 6 });
                resolve();
            });

            const req = http.expectOne(r => r.url.endsWith('/object/bucket/versions/size') && r.method === 'GET');
            expect(req.request.params.get('bucket')).toBe('b');
            expect(req.request.params.has('keyMarker')).toBe(false);
            expect(req.request.params.has('prefix')).toBe(false);
            req.flush({ ...ANSWER, nextKeyMarker: null, nextVersionIdMarker: null });
        }));

        it('sends the position and the scope prefix, and hands back the next position', () => new Promise<void>(resolve => {
            const scoped = { connectionId: 'c', rootId: 'b', rootPrefix: 'team/' } as any;
            service.measureHistoryChunk(scoped, { keyMarker: 'k', versionIdMarker: 'v' }).subscribe(chunk => {
                expect(chunk.next).toEqual({ keyMarker: 'k2', versionIdMarker: 'v2' });
                resolve();
            });

            const req = http.expectOne(r => r.url.endsWith('/object/bucket/versions/size'));
            expect(req.request.params.get('prefix')).toBe('team/');
            expect(req.request.params.get('keyMarker')).toBe('k');
            expect(req.request.params.get('versionIdMarker')).toBe('v');
            req.flush({ ...ANSWER, nextKeyMarker: 'k2', nextVersionIdMarker: 'v2' });
        }));
    });

    describe('readBucketMetrics', () => {
        const METRICS: BucketMetrics = { bucket: 'b', bytes: 999, objects: 7, reportedAt: '2026-09-21T00:00:00Z' };

        it('calls the metrics endpoint with connectionId and bucket', () => new Promise<void>(resolve => {
            service.readBucketMetrics(sd).subscribe(() => resolve());

            const req = http.expectOne(r => r.url.endsWith('/object/bucket/metrics') && r.method === 'GET');
            expect(req.request.params.get('connectionId')).toBe('c');
            expect(req.request.params.get('bucket')).toBe('b');
            req.flush(METRICS);
        }));

        it('decodes the body unchanged', () => new Promise<void>(resolve => {
            service.readBucketMetrics(sd).subscribe(metrics => {
                expect(metrics).toEqual(METRICS);
                resolve();
            });

            http.expectOne(r => r.url.endsWith('/object/bucket/metrics')).flush(METRICS);
        }));

        it('propagates a 501 as an error rather than a reading', () => new Promise<void>(resolve => {
            service.readBucketMetrics(sd).subscribe({
                next: () => expect.fail('should not emit a reading'),
                error: (err) => {
                    expect(err.status).toBe(501);
                    resolve();
                },
            });

            http.expectOne(r => r.url.endsWith('/object/bucket/metrics'))
                .flush(null, { status: 501, statusText: 'Not Implemented' });
        }));
    });
});

// The API's field is `bucket` and the scope calls it `rootId`. Nothing else pins
// the mapping, and a mismatch returns empty listings with the suite green.
describe('S3BackendService wire contract', () => {
    let service: S3BackendService;
    let http: HttpTestingController;

    beforeEach(() => {
        TestBed.configureTestingModule({
            imports: [HttpClientTestingModule],
            providers: [S3BackendService, ALWAYS_GRANTED],
        });
        service = TestBed.inject(S3BackendService);
        http = TestBed.inject(HttpTestingController);
    });

    afterEach(() => http.verify());

    it('sends rootId as bucket, and never sends rootId', () => {
        service.listFilesAndSubfolders({ connectionId: 'c', rootId: 'my-bucket' } as any, 'p/')
            .subscribe();

        const req = http.expectOne(r => r.url.endsWith('/list/page'));
        expect(req.request.params.get('bucket')).toBe('my-bucket');
        expect(req.request.params.get('rootId')).toBeNull();
        expect(req.request.params.get('connectionId')).toBe('c');
        req.flush({ items: [] });
    });

    // scopeParams must keep name-picking its fields: a spread leaks every field the
    // scope grows, which is how rootId= once shipped.
    it('never sends connector, even when the scope carries one', () => {
        service.listFilesAndSubfolders({ connectionId: 'c', rootId: 'my-bucket', connector: 's3' } as any, 'p/').subscribe();

        const req = http.expectOne(r => r.url.endsWith('/list/page'));
        expect(req.request.params.get('connector')).toBeNull();
        expect(req.request.params.get('bucket')).toBe('my-bucket');
        req.flush({ items: [] });
    });

    it('forwards rootPrefix for a scoped connection', () => {
        service.listFilesAndSubfolders({ connectionId: 'c', rootId: 'my-bucket', rootPrefix: 'team/' } as any, 'team/p/')
            .subscribe();

        const req = http.expectOne(r => r.url.endsWith('/list/page'));
        expect(req.request.params.get('bucket')).toBe('my-bucket');
        expect(req.request.params.get('rootPrefix')).toBe('team/');
        req.flush({ items: [] });
    });
});

describe('S3BackendService permission decoding', () => {
    let service: S3BackendService;
    let http: HttpTestingController;
    const SCOPE = { connectionId: 'c1', rootId: 'bucket' } as any;

    beforeEach(() => {
        TestBed.configureTestingModule({
            imports: [HttpClientTestingModule],
            providers: [S3BackendService, ALWAYS_GRANTED],
        });
        service = TestBed.inject(S3BackendService);
        http = TestBed.inject(HttpTestingController);
    });

    afterEach(() => http.verify());

    it('maps a browse-only null to NONE on a listing', () => {
        let rows: any[] = [];
        service.listFilesAndSubfolders(SCOPE, 'invoices').subscribe(r => rows = r);
        http.expectOne(req => req.url.endsWith('/s3/list/page'))
            .flush({ items: [{ bucket: 'b', key: 'invoices/a.txt', size: 1, lastModified: 'x', permission: null }] });
        expect(rows[0].permission).toBe('NONE');
    });

    it('passes a real level through untouched', () => {
        let rows: any[] = [];
        service.listSubfolders(SCOPE, 'invoices').subscribe(r => rows = r);
        http.expectOne(req => req.url.endsWith('/s3/list/page'))
            .flush({ items: [{ bucket: 'b', key: 'invoices/x/', size: 0, lastModified: 'x', permission: 'READ' }] });
        expect(rows[0].permission).toBe('READ');
    });

    // The two assertions differ: absent means "no answer, use the connection maximum", null means "browse only".
    it('maps a browse-only null to NONE on the paged listing', () => {
        let page: any;
        service.listFilesWithCommonPrefixPaged(SCOPE, 'invoices').subscribe(p => page = p);
        http.expectOne(req => req.url.endsWith('/s3/list/page'))
            .flush({ items: [{ bucket: 'b', key: 'invoices/a.txt', size: 1, lastModified: 'x', permission: null }] });
        expect(page.files[0].permission).toBe('NONE');
    });

    it('leaves an absent permission absent', () => {
        let page: any;
        service.listFilesWithCommonPrefixPaged(SCOPE, 'invoices').subscribe(p => page = p);
        http.expectOne(req => req.url.endsWith('/s3/list/page'))
            .flush({ items: [{ bucket: 'b', key: 'invoices/a.txt', size: 1, lastModified: 'x' }] });
        expect(page.files[0].permission).toBeUndefined();
    });

    it('normalizes the copy response, whose value reaches fileEntry through a spread', () => {
        let result: any;
        service.copyObject(SCOPE, { key: 'a/x.txt', size: 4 } as any, 'b', 'b/x.txt', false)
            .subscribe(r => result = r);
        http.expectOne(req => req.url.endsWith('/object/copy'))
            .flush({ bucket: 'b', key: 'b/x.txt', size: null, lastModified: 'x', permission: null });
        expect(result.destinationObject.permission).toBe('NONE');
    });

    // Past 5 GiB the server copies in parts and can outlast the ingress; a retried POST would start
    // a second copy racing the first.
    it('never retries a copy over 5 GiB, and leaves smaller ones retryable', () => {
        service.copyObject(SCOPE, { key: 'big.bin', size: MAX_SINGLE_COPY_BYTES + 1 } as any, 'b', 'c.bin', true)
            .subscribe();
        expect(http.expectOne(req => req.url.endsWith('/object/copy')).request.context.get(SKIP_RETRY)).toBe(true);

        service.copyObject(SCOPE, { key: 'small.bin', size: MAX_SINGLE_COPY_BYTES } as any, 'b', 'd.bin', true)
            .subscribe();
        expect(http.expectOne(req => req.url.endsWith('/object/copy')).request.context.get(SKIP_RETRY)).toBe(false);
    });

    it('normalizes the save-content response', () => {
        let saved: any;
        service.saveObject(SCOPE, 'notes.md', 'hi', 'md').subscribe(o => saved = o);
        http.expectOne(req => req.url.endsWith('/object/content'))
            .flush({ bucket: 'b', key: 'notes.md', size: 2, lastModified: 'x', permission: null });
        expect(saved.permission).toBe('NONE');
    });

    // As text the response was decoded as UTF-8, and a Latin-1 file came back with
    // replacement characters that a save then wrote over the original bytes.
    it('reads content as bytes, with the ETag where the backend sends one', async () => {
        const read = firstValueFrom(service.getObjectFile(SCOPE, 'notes.txt'));
        const req = http.expectOne(r => r.url.endsWith('/object/content'));
        expect(req.request.responseType).toBe('arraybuffer');
        req.flush(new Uint8Array([0x63, 0xE9]).buffer, { headers: { ETag: '"v1"' } });

        const file = await read;
        expect(Array.from(file.bytes)).toEqual([0x63, 0xE9]);
        expect(file.etag).toBe('"v1"');
    });

    it('sends the file as the body, with its type as a parameter', async () => {
        service.saveObject(SCOPE, 'notes.md', 'h\u00e9', 'md').subscribe();
        const { request } = http.expectOne(r => r.url.endsWith('/object/content'));
        expect(request.headers.get('Content-Type')).toBe('application/octet-stream');
        expect(request.params.get('contentType')).toBe('text/markdown');
        expect(await (request.body as Blob).text()).toBe('h\u00e9');
    });

    it('names no type for an extension it does not know', () => {
        service.saveObject(SCOPE, 'folder/', '', '').subscribe();
        const { request } = http.expectOne(r => r.url.endsWith('/object/content'));
        expect(request.params.has('contentType')).toBe(false);
        expect((request.body as Blob).size).toBe(0);
    });

    it('sends the revision it read as If-Match, and none without one', () => {
        service.saveObject(SCOPE, 'notes.md', 'hi', 'md', '"v1"').subscribe();
        expect(http.expectOne(r => r.url.endsWith('/object/content')).request.headers.get('If-Match')).toBe('"v1"');

        service.saveObject(SCOPE, 'notes.md', 'hi', 'md').subscribe();
        expect(http.expectOne(r => r.url.endsWith('/object/content')).request.headers.has('If-Match')).toBe(false);
    });

    // Overwrite sends no condition, so a 412 then is the server's own and must not loop back
    // to the conflict banner.
    it('reports a 412 to a write without If-Match as it is', () => {
        let failure: unknown;
        service.saveObject(SCOPE, 'notes.md', 'hi', 'md').subscribe({ error: e => failure = e });
        http.expectOne(r => r.url.endsWith('/object/content'))
            .flush(null, { status: 412, statusText: 'Precondition Failed' });
        expect(failure).not.toEqual(expect.any(WriteConflict));
    });

    it('reports a 412 as a conflict', () => {
        let failure: unknown;
        service.saveObject(SCOPE, 'notes.md', 'hi', 'md', '"v1"').subscribe({ error: e => failure = e });
        http.expectOne(r => r.url.endsWith('/object/content'))
            .flush(null, { status: 412, statusText: 'Precondition Failed' });
        expect(failure).toEqual(expect.any(WriteConflict));
    });

    it('normalizes the multipart-complete response', () => {
        let done: any;
        service.completeMultipartUpload(SCOPE, 'big.bin', 'u1', []).subscribe(o => done = o);
        http.expectOne(req => req.url.endsWith('/object/multipart/complete'))
            .flush({ bucket: 'b', key: 'big.bin', size: 9, lastModified: 'x', permission: null });
        expect(done.permission).toBe('NONE');
    });
});

// The one-item lookup a link in a viewed file is answered with (the server's item route), instead of
// paging the folder it sits in.
describe('S3BackendService.describeObject', () => {
    let service: S3BackendService;
    let http: HttpTestingController;
    const sd = { connectionId: 'c 1', rootId: 'b', rootPrefix: 'team/' } as any;
    const itemRequest = (r: any) => r.url.endsWith('/s3/connections/c%201/item');

    beforeEach(() => {
        TestBed.configureTestingModule({
            imports: [HttpClientTestingModule],
            providers: [S3BackendService, ALWAYS_GRANTED],
        });
        service = TestBed.inject(S3BackendService);
        http = TestBed.inject(HttpTestingController);
    });

    afterEach(() => http.verify());

    it('asks for the key with its bucket and scope, and answers a file with its level', async () => {
        const answer = firstValueFrom(service.describeObject(sd, 'team/docs/a.md'));

        const req = http.expectOne(itemRequest);
        expect(req.request.method).toBe('GET');
        expect(req.request.params.get('bucket')).toBe('b');
        expect(req.request.params.get('rootPrefix')).toBe('team/');
        expect(req.request.params.get('key')).toBe('team/docs/a.md');
        expect(req.request.params.has('connectionId')).toBe(false);
        req.flush({ exists: true, isFolder: false, size: 12, etag: '"e"', lastModified: '2026-11-01T00:00:00Z',
            contentType: 'text/markdown', permission: 'READ' });

        expect(await answer).toEqual({ bucket: 'b', key: 'team/docs/a.md', size: 12,
            lastModified: '2026-11-01T00:00:00Z', permission: 'READ' } as any);
    });

    it('answers a folder as a slashed key, and decodes browse-only to NONE', async () => {
        const answer = firstValueFrom(service.describeObject(sd, 'team/docs/guide'));
        http.expectOne(itemRequest).flush({ exists: true, isFolder: true, permission: null });

        const object = await answer;
        expect(object.key).toBe('team/docs/guide/');
        expect(object.permission).toBe('NONE');
    });

    // Sv-be reads a key ending in '/' as the folder alone and skips its HEAD.
    it('sends a slashed key with its slash, and answers the folder', async () => {
        const answer = firstValueFrom(service.describeObject(sd, 'team/docs/'));
        const req = http.expectOne(itemRequest);
        expect(req.request.params.get('key')).toBe('team/docs/');
        req.flush({ exists: true, isFolder: true, permission: 'FULL' });

        expect(await answer).toEqual({ bucket: 'b', key: 'team/docs/', size: 0, lastModified: undefined,
            permission: 'FULL' } as any);
    });

    it('sends an unslashed key bare, and takes the object the backend answers first', async () => {
        const answer = firstValueFrom(service.describeObject(sd, 'team/docs'));
        const req = http.expectOne(itemRequest);
        expect(req.request.params.get('key')).toBe('team/docs');
        req.flush({ exists: true, isFolder: false, size: 7, permission: 'FULL' });

        expect((await answer).key).toBe('team/docs');
    });

    // Not what the server answers; were it to, paging the folder finds the folder.
    it('refuses with UnsupportedOnTarget when a slashed key is answered with an object', async () => {
        const answer = firstValueFrom(service.describeObject(sd, 'team/docs/'));
        http.expectOne(itemRequest).flush({ exists: true, isFolder: false, size: 7, permission: 'FULL' });

        await expect(answer).rejects.toEqual(expect.any(UnsupportedOnTarget));
    });

    it('answers undefined for a key with nothing there', async () => {
        const answer = firstValueFrom(service.describeObject(sd, 'team/docs/missing.md'));
        http.expectOne(itemRequest).flush({ exists: false });

        expect(await answer).toBeUndefined();
    });

    it('refuses with UnsupportedOnTarget where the backend has no item route, and stops asking', async () => {
        for (const [status, statusText] of [[404, 'Not Found'], [405, 'Method Not Allowed'], [501, 'Not Implemented']] as const) {
            const connection = { ...sd, connectionId: `c${status}` };
            const request = (r: any) => r.url.endsWith(`/s3/connections/c${status}/item`);
            const first = firstValueFrom(service.describeObject(connection, 'team/a.md'));
            http.expectOne(request).flush('', { status, statusText });
            await expect(first, statusText).rejects.toBeInstanceOf(UnsupportedOnTarget);

            await expect(firstValueFrom(service.describeObject(connection, 'team/b.md')), statusText).rejects.toBeInstanceOf(UnsupportedOnTarget);
            http.expectNone(request);
        }
    });

    // A 404 can also be one connection that has gone, so another connection still asks.
    it('remembers a missing route per connection', async () => {
        const first = firstValueFrom(service.describeObject(sd, 'team/a.md'));
        http.expectOne(itemRequest).flush('', { status: 404, statusText: 'Not Found' });
        await expect(first).rejects.toEqual(expect.any(UnsupportedOnTarget));

        const other = firstValueFrom(service.describeObject({ ...sd, connectionId: 'c2' }, 'team/a.md'));
        http.expectOne((r: any) => r.url.endsWith('/s3/connections/c2/item')).flush({ exists: false });
        expect(await other).toBeUndefined();
    });

    // The storage's 403 (a policy scoped to a prefix answers a missing key so) and the backend's
    // for a key outside a share: paging that one folder gives the real answer or the real error.
    it('refuses a 403 for this lookup only, so the caller pages, and asks again next time', async () => {
        for (const body of [{ errorCode: 'AccessDenied', provider: 'AWS' },
            { reason: 'OUT_OF_SCOPE', message: 'Not permitted by the shared access level' }]) {
            const answer = firstValueFrom(service.describeObject(sd, 'team/a.md'));
            http.expectOne(itemRequest).flush(body, { status: 403, statusText: 'Forbidden' });
            await expect(answer, JSON.stringify(body)).rejects.toBeInstanceOf(UnsupportedOnTarget);
        }

        const next = firstValueFrom(service.describeObject(sd, 'team/b.md'));
        http.expectOne(itemRequest).flush({ exists: false });
        expect(await next).toBeUndefined();
    });

    // A bucket that has gone (a stale workspace) is the storage's 404, which names its provider:
    // the route is there, so it is not remembered as missing.
    it('refuses a storage 404 for this lookup only, never latching the route as missing', async () => {
        const answer = firstValueFrom(service.describeObject(sd, 'team/a.md'));
        http.expectOne(itemRequest).flush({ errorCode: 'NoSuchBucket', provider: 'AWS', httpStatus: 404, fieldErrors: [] }, { status: 404, statusText: 'Not Found' });
        await expect(answer).rejects.toEqual(expect.any(UnsupportedOnTarget));

        const next = firstValueFrom(service.describeObject(sd, 'team/b.md'));
        http.expectOne(itemRequest).flush({ exists: false });
        expect(await next).toBeUndefined();
    });

    // A provider that does not implement the HEAD answers NotImplemented: the route is there.
    it('refuses a storage 501 for this lookup only, never latching the route as missing', async () => {
        const answer = firstValueFrom(service.describeObject(sd, 'team/a.md'));
        http.expectOne(itemRequest).flush({ errorCode: 'NotImplemented', provider: 'AWS', httpStatus: 501, fieldErrors: [] }, { status: 501, statusText: 'Not Implemented' });
        await expect(answer).rejects.toEqual(expect.any(UnsupportedOnTarget));

        const next = firstValueFrom(service.describeObject(sd, 'team/b.md'));
        http.expectOne(itemRequest).flush({ exists: false });
        expect(await next).toBeUndefined();
    });

    it('latches on Spring\'s own "no handler" 404', async () => {
        const first = firstValueFrom(service.describeObject(sd, 'team/a.md'));
        http.expectOne(itemRequest).flush({ timestamp: '2026-12-04T00:00:00Z', status: 404, error: 'Not Found', path: '/api/s3/connections/c%201/item' }, { status: 404, statusText: 'Not Found' });
        await expect(first).rejects.toEqual(expect.any(UnsupportedOnTarget));

        await expect(firstValueFrom(service.describeObject(sd, 'team/b.md'))).rejects.toEqual(expect.any(UnsupportedOnTarget));
        http.expectNone(itemRequest);
    });

    it('passes any other failure through', async () => {
        const answer = firstValueFrom(service.describeObject(sd, 'team/a.md'));
        http.expectOne(itemRequest).flush({ errorCode: 'InternalError' }, { status: 500, statusText: 'Server Error' });

        await expect(answer).rejects.toEqual(expect.objectContaining({ status: 500 }));
    });
});

// Behind the real RetryInterceptor, an older backend's 501 reaches the fallback at once
// instead of after every backoff.
describe('S3BackendService.describeObject behind RetryInterceptor', () => {
    let service: S3BackendService;
    let http: HttpTestingController;
    const sd = { connectionId: 'c', rootId: 'b' } as any;
    const itemRequest = (r: any) => r.url.endsWith('/s3/connections/c/item');

    beforeEach(() => {
        TestBed.configureTestingModule({
            providers: [
                provideHttpClient(withXhr(), withInterceptorsFromDi()),
                provideHttpClientTesting(),
                { provide: HTTP_INTERCEPTORS, useClass: RetryInterceptor, multi: true },
                { provide: RETRY_TIMING, useValue: { random: () => 1, now: () => 0 } },
                S3BackendService, ALWAYS_GRANTED,
            ],
        });
        service = TestBed.inject(S3BackendService);
        http = TestBed.inject(HttpTestingController);
    });

    afterEach(() => http.verify());

    it('refuses a 501 with UnsupportedOnTarget after one request, with no backoff', fakeAsync(() => {
        let refusal: unknown;
        service.describeObject(sd, 'a.md').subscribe({ error: error => refusal = error });

        http.expectOne(itemRequest).flush('', { status: 501, statusText: 'Not Implemented' });
        expect(refusal).toEqual(expect.any(UnsupportedOnTarget));
        // Long past every backoff: a retry would show up as another request.
        tick(120_000);
        http.expectNone(itemRequest);
    }));
});

describe('S3BackendService deleted files', () => {
    let service: S3BackendService;
    let http: HttpTestingController;
    const sd = { connectionId: 'c', rootId: 'b', ownsConnection: true } as any;

    beforeEach(() => {
        TestBed.configureTestingModule({
            imports: [HttpClientTestingModule],
            providers: [S3BackendService, ALWAYS_GRANTED],
        });
        service = TestBed.inject(S3BackendService);
        http = TestBed.inject(HttpTestingController);
    });

    afterEach(() => http.verify());

    it('reads a deleted file\'s null level as see-only, so its row offers no action', async () => {
        const listed = firstValueFrom(service.listFolderPage(sd, 'docs/', { includeDeleted: true }));
        http.expectOne(r => r.url.endsWith('/object/versions')).flush({
            versions: [{ key: 'docs/gone.txt', versionId: 'm', latest: true, deleteMarker: true, lastModified: 't2',
                size: null, permission: null, history: 'NONE' }],
            folders: [], nextKeyMarker: null, nextVersionIdMarker: null,
        });
        const page = await listed;
        expect(page.files[0]).toMatchObject({ key: 'docs/gone.txt', permission: 'NONE', history: 'NONE' });
    });

    it('lists Show deleted through the folder\'s history, a level at a time, and pages on with its cursor', async () => {
        const first = firstValueFrom(service.listFolderPage(sd, 'docs/', { includeDeleted: true }));
        const req = http.expectOne(r => r.url.endsWith('/object/versions'));
        expect(req.request.params.get('prefix')).toBe('docs/');
        expect(req.request.params.get('delimiter')).toBe('/');
        expect(req.request.params.get('keyMarker')).toBeNull();
        req.flush({
            versions: [
                { key: 'docs/gone.txt', versionId: 'm', latest: true, deleteMarker: true, lastModified: 't2', size: null },
                { key: 'docs/gone.txt', versionId: 'g', latest: false, deleteMarker: false, lastModified: 't1', size: 5 },
            ],
            folders: ['docs/old/'],
            nextKeyMarker: 'docs/gone.txt', nextVersionIdMarker: 'g',
        });
        const page = await first;
        expect(page.files).toEqual([
            { bucket: 'b', key: 'docs/gone.txt', size: 5, lastModified: 't1', deleted: true },
            { bucket: 'b', key: 'docs/old/' },
        ]);

        void firstValueFrom(service.listFolderPage(sd, 'docs/', { includeDeleted: true, token: page.nextContinuationToken }));
        const next = http.expectOne(r => r.url.endsWith('/object/versions'));
        expect(next.request.params.get('keyMarker')).toBe('docs/gone.txt');
        expect(next.request.params.get('versionIdMarker')).toBe('g');
        next.flush({ versions: [], folders: [] });
    });

    it('reads an older backend\'s bare versioning answer as one that has no deleted files to offer', async () => {
        const facts = firstValueFrom(service.getBucketVersioningFacts(sd));
        http.expectOne(r => r.url.endsWith('/connections/c/versioning')).flush({ status: 'ON' });
        expect(await facts).toEqual({ status: 'ON', canChange: false, deletedFiles: false });
    });

    it('reads the facts a current backend gives', async () => {
        const facts = firstValueFrom(service.getBucketVersioningFacts(sd));
        http.expectOne(r => r.url.endsWith('/connections/c/versioning')).flush({
            status: 'ON', canChange: true, managedByProvider: false, mfaDelete: false, objectLock: false,
            oldVersionExpiry: 'KEPT_UNTIL_DELETED', expireOldVersionsAfterDays: null,
        });
        expect(await facts).toEqual(expect.objectContaining({ canChange: true, deletedFiles: true, oldVersionExpiry: 'KEPT_UNTIL_DELETED' }));
    });

    it('undeletes and deletes a version on their routes', () => {
        service.undelete(sd, { keys: ['a.txt'] }).subscribe();
        const undelete = http.expectOne(r => r.url.endsWith('/object/versions/undelete'));
        expect(undelete.request.method).toBe('POST');
        expect(undelete.request.body).toEqual({ keys: ['a.txt'] });
        undelete.flush({ restored: 1, nothingToRestore: 0, notDeleted: 0 });

        service.deleteObjectVersion(sd, { key: 'a.txt', versionId: 'v1' }).subscribe();
        const purge = http.expectOne(r => r.url.endsWith('/object/versions') && r.method === 'DELETE');
        expect(purge.request.params.get('versionId')).toBe('v1');
        purge.flush(null);
    });
});
