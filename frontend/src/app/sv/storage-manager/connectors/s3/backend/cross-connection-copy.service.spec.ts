import type { MockedObject } from 'vitest';
import { HostGrantDeniedError } from '../../../../../service/client-token';
import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { NgZone } from '@angular/core';
import { fakeAsync, TestBed, tick } from '@angular/core/testing';
import { firstValueFrom, of, throwError } from 'rxjs';
import { HttpErrorResponse } from '@angular/common/http';
import { catchError } from 'rxjs/operators';
import { CrossConnectionCopyService, } from './cross-connection-copy.service';
import { MULTIPART_THRESHOLD_BYTES, RELAY_PART_BYTES } from '../../../service/multipart-plan';
import { S3BackendService } from './s3-backend.service';
import { MultipartPipelineService } from '../multipart-pipeline.service';
import { MultipartTransferRequest } from '../../../service/dto/multipart';
import { SourceChangedError } from '../../../service/multipart-errors';
import { UnsupportedOnTarget } from '../../../service/dto/unsupported-on-target';
import { ObjectMetadata } from '../../../service/dto/ObjectMetadata';
import { PackagedOriginAccessService } from '../../../../../service/packaged-origin-access.service';
import { spyObj } from '../../../../../../testing/spy-obj';

const ALWAYS_GRANTED = { provide: PackagedOriginAccessService, useValue: { ensureForTransferUrl: () => Promise.resolve(true) } };

const source = { connectionId: 'a', rootId: 'bucket-a' } as any;
const destination = { connectionId: 'b', rootId: 'bucket-b' } as any;
const object = (size: number) => ({ bucket: 'bucket-a', key: 'v/clip.mp4', size, lastModified: '' });

/** What a backend without the route answers. */
const NO_ROUTE = () => throwError(() => new HttpErrorResponse({ status: 404, statusText: 'Not Found' }));

function metadataOf(system: Record<string, any>, user: Record<string, string> = {}): ObjectMetadata {
    return {
        metadata: Object.entries(system).map(([key, value]) => ({ key, value })),
        userMetadata: Object.entries(user).map(([key, value]) => ({ key, value })),
    };
}

describe('CrossConnectionCopyService', () => {
    let service: CrossConnectionCopyService;
    let http: HttpTestingController;
    let backend: MockedObject<S3BackendService>;
    let pipeline: MockedObject<MultipartPipelineService>;
    let lastRequest: MultipartTransferRequest;

    beforeEach(() => {
        backend = spyObj<S3BackendService>('S3BackendService', [
            'getMetadata', 'getInternalPresignedLink', 'saveObject', 'createRelayLinks', 'createUploadLink'
        ]);
        // The tests below drive the per-call path, as against a backend without the relay route.
        backend.createRelayLinks.mockImplementation(NO_ROUTE);
        backend.createUploadLink.mockImplementation(NO_ROUTE);
        backend.getMetadata.mockReturnValue(of(metadataOf({
            'Content-Type': 'video/mp4',
            'Content-Length': 3 * RELAY_PART_BYTES,
            'ETag': '"abc-2"',
        })));
        backend.getInternalPresignedLink.mockReturnValue(of({ presignedLink: 'https://a/get' } as any));

        pipeline = spyObj<MultipartPipelineService>('MultipartPipelineService', ['run']);
        pipeline.run.mockImplementation((request: MultipartTransferRequest) => {
            lastRequest = request;
            return of({ bucket: 'bucket-b', key: request.key, size: request.size, lastModified: '' });
        });

        TestBed.configureTestingModule({
            imports: [HttpClientTestingModule],
            providers: [
                ALWAYS_GRANTED,
                CrossConnectionCopyService,
                { provide: S3BackendService, useValue: backend },
                { provide: MultipartPipelineService, useValue: pipeline },
            ],
        });
        service = TestBed.inject(CrossConnectionCopyService);
        http = TestBed.inject(HttpTestingController);
    });

    afterEach(() => http.verify());

    const copy = (size = 3 * RELAY_PART_BYTES) => service.copy(source, object(size), destination, 'v/clip.mp4', false);

    // This is the web target's cross-connection copy, where an 18 GB copy between two cloud
    // connections otherwise shows nothing at all until it finishes.
    it('counts the parts the pipeline has written', async () => {
        const reported: number[] = [];
        await firstValueFrom(service.copy(source, object(3 * RELAY_PART_BYTES), destination, 'v/clip.mp4', false, loaded => reported.push(loaded)));

        lastRequest.onProgress!(1, 1000);
        lastRequest.onProgress!(2, 500);
        // A retried part restarts its own count at zero.
        lastRequest.onProgress!(1, 1000);

        expect(reported).toEqual([1000, 1500, 1500]);
    });

    it('asks for no progress when the caller wants none', async () => {
        await firstValueFrom(copy());

        expect(lastRequest.onProgress).toBeFalsy();
    });

    it('takes its size and plan from the metadata call, not the listing', async () => {
        await firstValueFrom(copy(999));

        expect(lastRequest.size).toBe(3 * RELAY_PART_BYTES);
        // The relay must not use planParts, whose part size grows with the object.
        expect(lastRequest.partSize).toBe(RELAY_PART_BYTES);
    });

    // Without this the attributes can be dropped from a multipart copy with every other test still green.
    it('hands the source attributes to the create call', async () => {
        backend.getMetadata.mockReturnValue(of(metadataOf({ 'Content-Type': 'video/mp4', 'Cache-Control': 'max-age=60', 'ETag': '"e"' }, { owner: 'ada' })));

        await firstValueFrom(copy());

        expect(lastRequest.attributes).toEqual({
            contentType: 'video/mp4', contentLanguage: undefined,
            cacheControl: 'max-age=60', userMetadata: { owner: 'ada' },
        });
    });

    it('reads a part with an end-inclusive Range and the source ETag', async () => {
        copy().subscribe();
        lastRequest.body({ partNumber: 2, start: 100, end: 200 }).subscribe();
        await Promise.resolve();

        const request = http.expectOne('https://a/get');
        expect(request.request.headers.get('Range')).toBe('bytes=100-199');
        expect(request.request.headers.get('If-Match')).toBe('"abc-2"');
        // A blob part over 5 MiB is refused outright on a machine low on disk.
        expect(request.request.responseType).toBe('arraybuffer');
        request.flush(new Uint8Array(100).buffer);
    });

    // A server that ignores Range answers 200 with the whole object, and every part would then
    // be the whole object -- a corrupt destination with no error anywhere.
    it('refuses a body that is not exactly the requested span', async () => {
        copy().subscribe();
        const failure = firstValueFrom(lastRequest.body({ partNumber: 1, start: 0, end: 100 }).pipe(catchError(e => of(e))));
        await Promise.resolve();
        http.expectOne('https://a/get').flush(new Uint8Array(999).buffer);

        expect((await failure).message).toBe('Source returned 999 bytes for a 100-byte range');
    });

    it('reports a 412 as a changed source', async () => {
        copy().subscribe();
        const failure = firstValueFrom(lastRequest.body({ partNumber: 1, start: 0, end: 100 }).pipe(catchError(e => of(e))));
        await Promise.resolve();
        http.expectOne('https://a/get')
            .flush(null, { status: 412, statusText: 'Precondition Failed' });

        expect(await failure).toEqual(expect.any(SourceChangedError));
    });

    it('shares one presigned URL across the parts of a window', async () => {
        copy().subscribe();
        lastRequest.body({ partNumber: 1, start: 0, end: 10 }).subscribe();
        lastRequest.body({ partNumber: 2, start: 10, end: 20 }).subscribe();
        await Promise.resolve();

        expect(backend.getInternalPresignedLink).toHaveBeenCalledTimes(1);
        const reads = http.match('https://a/get');
        expect(reads.length).toBe(2);
        reads.forEach(read => read.flush(new Uint8Array(10).buffer));
    });

    it('re-presigns the source at a window boundary', async () => {
        copy().subscribe();
        lastRequest.body({ partNumber: 100, start: 0, end: 1 }).subscribe();
        expect(backend.getInternalPresignedLink).toHaveBeenCalledTimes(1);

        lastRequest.body({ partNumber: 101, start: 0, end: 1 }).subscribe();
        expect(backend.getInternalPresignedLink).toHaveBeenCalledTimes(2);
        await Promise.resolve();

        http.match('https://a/get').forEach(read => read.flush(new Uint8Array(1).buffer));
    });

    // A shared connection caps every presign at 60 minutes, which one window of parts can
    // outlast on a slow link. Without this the retry replays the same dead URL three times.
    it('re-presigns the source after a failed read', async () => {
        copy().subscribe();
        lastRequest.body({ partNumber: 1, start: 0, end: 10 }).subscribe({ error: () => undefined });
        await Promise.resolve();
        http.expectOne('https://a/get').flush(null, { status: 403, statusText: 'Forbidden' });
        expect(backend.getInternalPresignedLink).toHaveBeenCalledTimes(1);

        lastRequest.body({ partNumber: 1, start: 0, end: 10 }).subscribe({ error: () => undefined });
        await Promise.resolve();

        expect(backend.getInternalPresignedLink).toHaveBeenCalledTimes(2);
        http.expectOne('https://a/get').flush(new Uint8Array(10).buffer);
    });

    it('refuses an object that would need more parts than S3 allows', async () => {
        backend.getMetadata.mockReturnValue(of(metadataOf({ 'Content-Length': 10_001 * RELAY_PART_BYTES, 'ETag': '"e"' })));

        await expect(firstValueFrom(copy())).rejects.toThrowError(/too large/i);
        expect(pipeline.run).not.toHaveBeenCalled();
    });

    // The browser decodes the response before the relay sees it, so the length guard would
    // reject every part of a stored gzip -- three times over, re-reading each time.
    it('refuses an object stored with a Content-Encoding', async () => {
        backend.getMetadata.mockReturnValue(of(metadataOf({ 'Content-Length': 100, 'Content-Encoding': 'gzip', 'ETag': '"e"' })));

        await expect(firstValueFrom(copy())).rejects.toThrowError(/Content-Encoding/i);
        expect(pipeline.run).not.toHaveBeenCalled();
    });

    // If-Match is the only thing standing between a multi-part read and a destination stitched
    // from two revisions, so proceeding without one is not a degraded mode.
    it('refuses to relay an object whose ETag it could not read', async () => {
        backend.getMetadata.mockReturnValue(of(metadataOf({ 'Content-Length': 100 })));

        await expect(firstValueFrom(copy())).rejects.toThrowError(/ETag/i);
        expect(pipeline.run).not.toHaveBeenCalled();
    });

    // Otherwise the plan is NaN parts, and the failure surfaces as an empty-manifest 400.
    it('refuses when it cannot read the source size', async () => {
        backend.getMetadata.mockReturnValue(of(metadataOf({ 'ETag': '"e"' })));

        await expect(firstValueFrom(service.copy(source, object(undefined as any), destination, 'v/clip.mp4', false))).rejects.toThrowError(/size/i);
        expect(pipeline.run).not.toHaveBeenCalled();
    });

    // Folder markers are zero-byte objects, so every folder paste reaches this.
    it('writes a zero-byte object directly rather than through the pipeline', async () => {
        backend.getMetadata.mockReturnValue(of(metadataOf({ 'Content-Length': 0 })));
        backend.saveObject.mockReturnValue(of({ bucket: 'bucket-b', key: 'v/', size: 0, lastModified: '' }));

        const result = await firstValueFrom(service.copy(source, object(0), destination, 'v/', false));

        expect(backend.saveObject).toHaveBeenCalledWith(destination, 'v/', '', '');
        expect(pipeline.run).not.toHaveBeenCalled();
        expect(result.destinationObject.key).toBe('v/');
    });

    // saveObject derives the content type from the extension, so an empty file keeps its own
    // rather than landing as an unnamed blob.
    it('gives a zero-byte file the extension of its destination key', async () => {
        backend.getMetadata.mockReturnValue(of(metadataOf({ 'Content-Length': 0 })));
        backend.saveObject.mockReturnValue(of({ bucket: 'bucket-b', key: 'v/notes.txt', size: 0, lastModified: '' }));

        await firstValueFrom(service.copy(source, object(0), destination, 'v/notes.txt', false));

        expect(backend.saveObject).toHaveBeenCalledWith(destination, 'v/notes.txt', '', 'txt');
    });

    // One PUT stops at the multipart threshold, whatever link the backend offers.
    it('still copies an object just above the threshold through multipart', async () => {
        const size = MULTIPART_THRESHOLD_BYTES + 1;
        backend.createRelayLinks.mockReturnValue(of({
            metadata: metadataOf({ 'Content-Length': size, 'ETag': '"e"' }),
            sourceUrl: 'https://a/get',
            upload: { url: 'https://b/put', headers: {} },
        }));

        await firstValueFrom(copy(size));

        expect(pipeline.run).toHaveBeenCalled();
        expect(lastRequest.size).toBe(size);
        expect(backend.getMetadata).not.toHaveBeenCalled();
    });

    it('refuses a cross-connection move', async () => {
        await expect(firstValueFrom(service.copy(source, object(10), destination, 'v/clip.mp4', true))).rejects.toThrowError(UnsupportedOnTarget);
    });
});

// Drives the REAL pipeline. Everything above stubs it, so this is the only place the wiring
// between the relay and the transfer is exercised at all.
describe('CrossConnectionCopyService with the real pipeline', () => {
    let originAccess: MockedObject<PackagedOriginAccessService>;
    let service: CrossConnectionCopyService;
    let http: HttpTestingController;
    let backend: MockedObject<S3BackendService>;

    beforeEach(() => {
        backend = spyObj<S3BackendService>('S3BackendService', [
            'getMetadata', 'getInternalPresignedLink', 'createMultipartUpload', 'presignUploadParts', 'completeMultipartUpload',
            'abortMultipartUpload', 'createRelayLinks', 'createRelayLinksBatch', 'createUploadLink'
        ]);
        backend.createRelayLinks.mockImplementation(NO_ROUTE);
        backend.createRelayLinksBatch.mockImplementation(NO_ROUTE);
        backend.createUploadLink.mockImplementation(NO_ROUTE);
        backend.getMetadata.mockReturnValue(of(metadataOf({ 'Content-Type': 'video/mp4', 'Content-Length': 100, 'ETag': '"abc"' }, { owner: 'ada' })));
        backend.getInternalPresignedLink.mockReturnValue(of({ presignedLink: 'https://a/get' } as any));
        backend.createMultipartUpload.mockReturnValue(of('u-1'));
        backend.presignUploadParts.mockReturnValue(of([{ partNumber: 1, url: 'https://b/put/1' }]));
        backend.completeMultipartUpload.mockReturnValue(of({ bucket: 'bucket-b', key: 'v/clip.mp4', size: 100, lastModified: '' }));
        backend.abortMultipartUpload.mockReturnValue(of(undefined as any));

        originAccess = spyObj<PackagedOriginAccessService>('PackagedOriginAccessService', ['ensureForTransferUrl']);
        originAccess.ensureForTransferUrl.mockResolvedValue(true);

        TestBed.configureTestingModule({
            imports: [HttpClientTestingModule],
            providers: [
                { provide: PackagedOriginAccessService, useValue: originAccess },
                CrossConnectionCopyService,
                MultipartPipelineService,
                { provide: S3BackendService, useValue: backend },
            ],
        });
        service = TestBed.inject(CrossConnectionCopyService);
        http = TestBed.inject(HttpTestingController);
    });

    afterEach(() => http.verify());

    it('reads the source and writes it to the destination', fakeAsync(() => {
        let result: any;
        service.copy(source, object(100), destination, 'v/clip.mp4', false)
            .subscribe(value => result = value);
        tick();

        expect(backend.createMultipartUpload).toHaveBeenCalledWith(destination, 'v/clip.mp4', {
            contentType: 'video/mp4', contentLanguage: undefined,
            cacheControl: undefined, userMetadata: { owner: 'ada' },
        });

        const read = http.expectOne('https://a/get');
        expect(read.request.headers.get('Range')).toBe('bytes=0-99');
        read.flush(new Uint8Array(100).buffer);
        tick();

        const write = http.expectOne('https://b/put/1');
        // A Blob, never bytes: see readToBlob for why.
        expect(write.request.body instanceof Blob, 'the part is sent as a Blob').toBe(true);
        expect((write.request.body as Blob).size).toBe(100);
        write.flush(null, { headers: { ETag: '"p1"' }, status: 200, statusText: 'OK' });
        tick();

        expect(backend.completeMultipartUpload).toHaveBeenCalledWith(destination, 'v/clip.mp4', 'u-1', [{ partNumber: 1, eTag: '"p1"' }]);
        expect(result.destinationObject.key).toBe('v/clip.mp4');
        expect(backend.abortMultipartUpload).not.toHaveBeenCalled();
    }));

    // The destination host is granted and the source is not, so the refusal happens inside the
    // part retry. Retrying it re-presigns and asks again — three dialogs for one Cancel.
    // The part PUT is subscribed outside the Angular zone -- each of its progress reports would
    // otherwise be a change detection pass -- so the finished copy has to be brought back in.
    it('answers inside the Angular zone', fakeAsync(() => {
        const zone = TestBed.inject(NgZone);
        let answeredInZone: boolean | null = null;
        zone.run(() => service.copy(source, object(100), destination, 'v/clip.mp4', false)
            .subscribe(() => answeredInZone = NgZone.isInAngularZone()));
        tick();
        http.expectOne('https://a/get').flush(new Uint8Array(100).buffer);
        tick();
        http.expectOne('https://b/put/1').flush(null, { headers: { ETag: '"p1"' }, status: 200, statusText: 'OK' });
        tick();

        expect(answeredInZone).toBe(true);
    }));

    it('asks once when the source host is refused, rather than on every retry', fakeAsync(() => {
        originAccess.ensureForTransferUrl.mockImplementation((url: string) => Promise.resolve(!url.startsWith('https://a/')));
        let failure: unknown;

        service.copy(source, object(100), destination, 'v/clip.mp4', false)
            .subscribe({ error: error => failure = error });
        tick(5000);

        expect(failure).toEqual(expect.any(HostGrantDeniedError));
        const sourceAsks = vi.mocked(originAccess.ensureForTransferUrl).mock.calls.filter(([url]) => (url as string).startsWith('https://a/'));
        expect(sourceAsks.length).toBe(1);
    }));

    it('does not retry a part whose source changed under it', fakeAsync(() => {
        let failure: any;
        service.copy(source, object(100), destination, 'v/clip.mp4', false)
            .subscribe({ error: error => failure = error });
        tick();

        const reads = http.match('https://a/get');
        expect(reads.length).toBe(1);
        reads[0].flush(null, { status: 412, statusText: 'Precondition Failed' });
        tick(5000);

        expect(failure).toEqual(expect.any(SourceChangedError));
        // A retry would re-read here. It re-presigns the DESTINATION, which cannot help.
        expect(http.match('https://a/get').length).toBe(0);
        expect(backend.abortMultipartUpload).toHaveBeenCalled();
    }));

    describe('a small object', () => {
        const SMALL = 76;
        const smallMetadata = () => metadataOf({ 'Content-Type': 'text/plain', 'Content-Length': SMALL, 'ETag': '"b53e"' });

        beforeEach(() => {
            // What the per-call path would read.
            backend.getMetadata.mockReturnValue(of(smallMetadata()));
            backend.createRelayLinks.mockReturnValue(of({
                metadata: smallMetadata(),
                sourceUrl: 'https://a/relay-get',
                upload: { url: 'https://b/put', headers: { 'content-type': 'text/plain' }, permission: 'WRITE' },
            }));
        });

        const copySmall = () => service.copy(source, object(SMALL), destination, 'repo/.git/objects/b5/3efbdb', false);

        describe('a folder of them, queued ahead', () => {
            const relayOf = (sourceKey: string) => ({
                metadata: smallMetadata(),
                sourceUrl: `https://a/get/${sourceKey}`,
                upload: { url: `https://b/put/${sourceKey}`, headers: {}, permission: 'WRITE' as const },
            });
            const objectsOf = (count: number) => Array.from({ length: count }, (_, i) => ({
                sourceKey: `folder/${i}.txt`, key: `copy/folder/${i}.txt`,
            }));

            /** Copies each object as the queue does, one after another, and answers how many landed. */
            function copyAll(objects: {
                sourceKey: string;
                key: string;
            }[]): number {
                let landed = 0;
                for (const { sourceKey, key } of objects) {
                    service.copy(source, { bucket: 'bucket-a', key: sourceKey, size: SMALL, lastModified: '' }, destination, key, false).subscribe(() => landed++);
                    tick();
                    http.expectOne(`https://a/get/${sourceKey}`).flush(new Uint8Array(SMALL).buffer);
                    tick();
                    http.expectOne(`https://b/put/${sourceKey}`).flush(null, { status: 200, statusText: 'OK' });
                    tick();
                }
                return landed;
            }

            beforeEach(() => {
                backend.createRelayLinks.mockImplementation((_source: any, sourceKey: string) => of(relayOf(sourceKey)));
            });

            // FileCopyMoveService queues a listed page before its first copy starts.
            it('are relayed with 4 backend calls, not one per object: 8 first, then a hundred at a time', fakeAsync(() => {
                const objects = objectsOf(250);
                backend.createRelayLinksBatch.mockImplementation((_source: any, _destination: any, batch: {
                    sourceKey: string;
                    key: string;
                }[]) => of({
                    relays: batch.map(({ sourceKey, key }) => ({ sourceKey, key, links: relayOf(sourceKey) })),
                    expiresInMinutes: 60,
                }));

                service.copiesQueued(source, destination, 'batch-1', objects);

                expect(copyAll(objects)).toBe(250);
                const backendCalls = vi.mocked(backend.createRelayLinks).mock.calls.length + vi.mocked(backend.createRelayLinksBatch).mock.calls.length;
                expect(backendCalls, 'relay-links calls').toBe(4);
                expect(vi.mocked(backend.createRelayLinksBatch).mock.calls.map(([, , batch]) => batch.length))
                    .toEqual([8, 100, 100, 42]);
            }));

            it('fall back to one relay call each on a backend without the batch route', fakeAsync(() => {
                const objects = objectsOf(5);
                service.copiesQueued(source, destination, 'batch-1', objects);

                expect(copyAll(objects)).toBe(5);
                expect(backend.createRelayLinksBatch).toHaveBeenCalledTimes(1);
                expect(backend.createRelayLinks).toHaveBeenCalledTimes(5);
            }));

            it('are signed one at a time again once their batch is released', fakeAsync(() => {
                const objects = objectsOf(3);
                service.copiesQueued(source, destination, 'batch-1', objects);
                service.releaseBatch('batch-1');

                expect(copyAll(objects)).toBe(3);
                expect(backend.createRelayLinksBatch).not.toHaveBeenCalled();
                expect(backend.createRelayLinks).toHaveBeenCalledTimes(3);
            }));
        });

        // A .git folder is thousands of these, so each must cost one backend call.
        it('copies it with one backend call and one PUT, no multipart', fakeAsync(() => {
            let result: any;
            const reported: number[] = [];
            service.copy(source, object(SMALL), destination, 'repo/.git/objects/b5/3efbdb', false, loaded => reported.push(loaded)).subscribe(value => result = value);
            tick();

            expect(backend.createMultipartUpload).not.toHaveBeenCalled();
            expect(backend.getMetadata).not.toHaveBeenCalled();
            expect(backend.getInternalPresignedLink).not.toHaveBeenCalled();
            expect(backend.createRelayLinks).toHaveBeenCalledTimes(1);
            expect(backend.createRelayLinks).toHaveBeenCalledWith(source, 'v/clip.mp4', destination, 'repo/.git/objects/b5/3efbdb');

            const read = http.expectOne('https://a/relay-get');
            expect(read.request.headers.get('Range')).toBe('bytes=0-75');
            expect(read.request.headers.get('If-Match')).toBe('"b53e"');
            read.flush(new Uint8Array(SMALL).buffer);
            tick();

            const put = http.expectOne('https://b/put');
            expect(put.request.method).toBe('PUT');
            expect(put.request.body instanceof Blob, 'sent as a Blob').toBe(true);
            expect((put.request.body as Blob).size).toBe(SMALL);
            // Signed into the link: a header missing or different fails the signature.
            expect(put.request.headers.get('content-type')).toBe('text/plain');
            put.flush(null, { status: 200, statusText: 'OK' });
            tick();

            expect(backend.presignUploadParts).not.toHaveBeenCalled();
            expect(backend.completeMultipartUpload).not.toHaveBeenCalled();
            expect(result.destinationObject.key).toBe('repo/.git/objects/b5/3efbdb');
            // What a multipart completion answered: the row must not fall back to the maximum.
            expect(result.destinationObject.permission).toBe('WRITE');
            expect(reported[reported.length - 1]).toBe(SMALL);
        }));

        it('answers inside the Angular zone', fakeAsync(() => {
            const zone = TestBed.inject(NgZone);
            let answeredInZone: boolean | null = null;
            zone.run(() => copySmall().subscribe(() => answeredInZone = NgZone.isInAngularZone()));
            tick();
            http.expectOne('https://a/relay-get').flush(new Uint8Array(SMALL).buffer);
            tick();
            http.expectOne('https://b/put').flush(null, { status: 200, statusText: 'OK' });
            tick();

            expect(answeredInZone).toBe(true);
        }));

        it('does not retry a read whose source changed under it', fakeAsync(() => {
            let failure: unknown;
            copySmall().subscribe({ error: error => failure = error });
            tick();
            http.expectOne('https://a/relay-get').flush(null, { status: 412, statusText: 'Precondition Failed' });
            tick(5000);

            expect(failure).toEqual(expect.any(SourceChangedError));
            expect(http.match(() => true).length).toBe(0);
        }));

        // A hand-written CORS rule that does not allow the signed headers refuses the PUT's
        // preflight (status 0); a part PUT sends none of them, so multipart still gets through.
        it('falls back to multipart when the storage refuses the PUT, then skips the PUT there', fakeAsync(() => {
            let first: any;
            copySmall().subscribe(value => first = value);
            tick();
            http.expectOne('https://a/relay-get').flush(new Uint8Array(SMALL).buffer);
            tick();
            // Signed headers a provider rejects; a part PUT sends none of them.
            http.expectOne('https://b/put').flush(null, { status: 403, statusText: 'Forbidden' });
            tick(2000);
            expect(backend.createMultipartUpload).toHaveBeenCalledTimes(1);
            http.expectOne('https://a/relay-get').flush(new Uint8Array(SMALL).buffer);
            tick();
            http.expectOne('https://b/put/1').flush(null, { headers: { ETag: '"p1"' }, status: 200, statusText: 'OK' });
            tick();
            expect(backend.completeMultipartUpload).toHaveBeenCalledTimes(1);
            expect(first, 'the copy succeeds through multipart').toBeTruthy();

            copySmall().subscribe();
            tick();
            http.expectOne('https://a/relay-get').flush(new Uint8Array(SMALL).buffer);
            tick();
            http.expectNone('https://b/put');
            http.expectOne('https://b/put/1').flush(null, { headers: { ETag: '"p1"' }, status: 200, statusText: 'OK' });
            tick();
            expect(backend.createMultipartUpload).toHaveBeenCalledTimes(2);
        }));

        // A source bucket that refuses the read is not the destination refusing the PUT.
        it('does not fall back to multipart when the source read fails', fakeAsync(() => {
            let failure: any;
            copySmall().subscribe({ error: error => failure = error });
            tick();
            // A failed read drops the link, so the retries ask for a fresh one.
            for (let attempt = 1; attempt <= 3; attempt++) {
                http.expectOne(request => request.url.startsWith('https://a/')).error(new ProgressEvent('error'));
                tick(2000);
            }

            expect(failure?.status).toBe(0);
            expect(backend.createMultipartUpload).not.toHaveBeenCalled();
        }));

        it('stops asking for relay links once a copy has worked without the route', fakeAsync(() => {
            backend.createRelayLinks.mockImplementation(NO_ROUTE);
            const once = () => {
                copySmall().subscribe();
                tick();
                http.expectOne('https://a/get').flush(new Uint8Array(SMALL).buffer);
                tick();
                http.expectOne('https://b/put/1').flush(null, { headers: { ETag: '"p1"' }, status: 200, statusText: 'OK' });
                tick();
            };
            once();
            once();

            expect(backend.createRelayLinks).toHaveBeenCalledTimes(1);
            // And the upload-link route, missing as well, is asked once.
            expect(backend.createUploadLink).toHaveBeenCalledTimes(1);
            expect(backend.getMetadata).toHaveBeenCalledTimes(2);
        }));

        // A 404 is also a missing object: nothing is remembered from a copy that failed.
        it('keeps asking for relay links after a 404 whose copy failed', fakeAsync(() => {
            backend.createRelayLinks.mockImplementation(NO_ROUTE);
            backend.getMetadata.mockImplementation(NO_ROUTE);
            copySmall().subscribe({ error: () => undefined });
            copySmall().subscribe({ error: () => undefined });
            tick();

            expect(backend.createRelayLinks).toHaveBeenCalledTimes(2);
        }));

        // An attribute a signature cannot carry: multipart stamps it instead.
        it('goes through multipart when the backend could not sign the attributes', fakeAsync(() => {
            backend.createRelayLinks.mockReturnValue(of({
                metadata: smallMetadata(), sourceUrl: 'https://a/relay-get', upload: null,
            }));
            copySmall().subscribe();
            tick();

            expect(backend.createUploadLink).not.toHaveBeenCalled();
            expect(backend.createMultipartUpload).toHaveBeenCalled();
            http.expectOne('https://a/relay-get').flush(new Uint8Array(SMALL).buffer);
            tick();
            http.expectOne('https://b/put/1').flush(null, { headers: { ETag: '"p1"' }, status: 200, statusText: 'OK' });
            tick();
        }));

        // A backend without the relay route: the per-call reads, then one PUT if it has the
        // upload-link route.
        it('falls back to the per-call reads on a backend without the relay route', fakeAsync(() => {
            backend.createRelayLinks.mockImplementation(NO_ROUTE);
            backend.createUploadLink.mockReturnValue(of({ url: 'https://b/put', headers: {} }));
            copySmall().subscribe();
            tick();

            expect(backend.getMetadata).toHaveBeenCalled();
            http.expectOne('https://a/get').flush(new Uint8Array(SMALL).buffer);
            tick();
            http.expectOne('https://b/put').flush(null, { status: 200, statusText: 'OK' });
            tick();

            expect(backend.createUploadLink).toHaveBeenCalledWith(destination, 'repo/.git/objects/b5/3efbdb', {
                contentType: 'text/plain', contentLanguage: undefined, cacheControl: undefined, userMetadata: {},
            });
            expect(backend.createMultipartUpload).not.toHaveBeenCalled();
        }));
    });
});
