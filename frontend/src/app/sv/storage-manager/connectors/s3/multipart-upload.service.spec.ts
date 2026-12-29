import type { MockedObject } from 'vitest';
import { HostGrantDeniedError } from '../../../../service/client-token';
import { HttpEventType } from '@angular/common/http';
import { HttpClientTestingModule, HttpTestingController, TestRequest } from '@angular/common/http/testing';
import { TestBed, fakeAsync, tick } from '@angular/core/testing';
import { NgZone } from '@angular/core';
import { of, throwError } from 'rxjs';
import { MultipartUploadService } from './multipart-upload.service';
import { S3BackendService } from './backend/s3-backend.service';
import { UploadingFile } from '../../service/dto/uploading-file';
import { DynamicS3ConnectionService } from '../../service/dynamic-s3-connection.service';
import { UploadProgressEvent } from '../../file-actions/file-upload/file-upload-processor/UploadProgressData';
import { MIN_PART_BYTES } from '../../service/multipart-plan';
import { PackagedOriginAccessService } from '../../../../service/packaged-origin-access.service';
import { spyObj } from '../../../../../testing/spy-obj';

/** A Blob whose `size` lies, so a multi-part upload can be driven without allocating gigabytes.
 *  `slice` returns real (tiny) blobs so the HTTP layer has something to send. */
function hugeFile(size: number): Blob {
    const real = new Blob([new Uint8Array([1, 2, 3])]);
    return {
        size,
        type: 'application/octet-stream',
        slice: (start: number, end: number) => ({ ...real, size: end - start }) as Blob,
    } as unknown as Blob;
}

function makeUploadingFile(size: number): UploadingFile {
    const f = new UploadingFile();
    f.batchId = 'b1';
    f.storageDescriptor = { connectionId: 'c1', rootId: 'b1' } as any;
    f.key = 'big.bin';
    f.fileHandle = { file: hugeFile(size) } as any;
    return f;
}

describe('MultipartUploadService', () => {
    let service: MultipartUploadService;
    let http: HttpTestingController;
    let backend: MockedObject<S3BackendService>;
    let originAccess: MockedObject<PackagedOriginAccessService>;
    let connections: MockedObject<DynamicS3ConnectionService>;

    // Three parts: small enough to assert on every request, large enough to span
    // concurrency and a manifest.
    const THREE_PARTS = MIN_PART_BYTES * 2 + 100;

    beforeEach(() => {
        originAccess = spyObj<PackagedOriginAccessService>('PackagedOriginAccessService', ['ensureForTransferUrl']);
        originAccess.ensureForTransferUrl.mockResolvedValue(true);
        backend = spyObj<S3BackendService>('S3BackendService', [
            'createMultipartUpload', 'presignUploadParts', 'completeMultipartUpload', 'abortMultipartUpload'
        ]);
        connections = spyObj<DynamicS3ConnectionService>('DynamicS3ConnectionService', ['getConnection', 'setCorsForAllBuckets']);

        backend.createMultipartUpload.mockReturnValue(of('u-1'));
        backend.presignUploadParts.mockImplementation((_sd, _key, _id, numbers: number[]) => of(numbers.map(partNumber => ({ partNumber, url: `http://s3.test/part/${partNumber}` }))));
        backend.completeMultipartUpload.mockReturnValue(of({ key: 'big.bin' } as any));
        backend.abortMultipartUpload.mockReturnValue(of(void 0));

        TestBed.configureTestingModule({
            imports: [HttpClientTestingModule],
            providers: [
                { provide: PackagedOriginAccessService, useValue: originAccess },
                MultipartUploadService,
                { provide: S3BackendService, useValue: backend },
                { provide: DynamicS3ConnectionService, useValue: connections },
            ],
        });
        service = TestBed.inject(MultipartUploadService);
        http = TestBed.inject(HttpTestingController);
    });

    function flushPart(partNumber: number, eTag: string | null = `"etag-${partNumber}"`): TestRequest {
        const req = http.expectOne(`http://s3.test/part/${partNumber}`);
        req.flush(null, { headers: eTag ? { ETag: eTag } : {}, status: 200, statusText: 'OK' });
        return req;
    }

    // Parts are flushed 3, 1, 2 on purpose. mergeMap subscribes all three at once and toArray
    // collects in COMPLETION order, so flushing in ascending order would leave the manifest
    // sorted by accident and the sort() could be deleted with the suite still green.
    it('creates, presigns, uploads every part and completes with a sorted manifest', fakeAsync(() => {
        const file = makeUploadingFile(THREE_PARTS);
        const events: UploadProgressEvent[] = [];
        service.upload(file).subscribe(event => events.push(event));
        tick();

        expect(backend.createMultipartUpload)
            .toHaveBeenCalledWith(file.storageDescriptor, 'big.bin', { contentType: 'application/octet-stream' });
        expect(backend.presignUploadParts)
            .toHaveBeenCalledWith(file.storageDescriptor, 'big.bin', 'u-1', [1, 2, 3]);

        flushPart(3);
        flushPart(1);
        flushPart(2);
        tick(200);

        expect(backend.completeMultipartUpload).toHaveBeenCalledWith(file.storageDescriptor, 'big.bin', 'u-1', [{ partNumber: 1, eTag: '"etag-1"' },
            { partNumber: 2, eTag: '"etag-2"' },
            { partNumber: 3, eTag: '"etag-3"' }]);
        expect(events[events.length - 1].status).toBe('completed');
        http.verify();
    }));

    // Azure answers a block's PUT with no ETag, so the backend sends one with the link.
    it('completes with the ETag that came with the link where the storage answers none', fakeAsync(() => {
        backend.presignUploadParts.mockImplementation((_sd, _key, _id, numbers: number[]) => of(numbers.map(partNumber =>
            ({ partNumber, url: `http://s3.test/part/${partNumber}`, eTag: `block-${partNumber}` }))));
        const file = makeUploadingFile(THREE_PARTS);
        service.upload(file).subscribe();
        tick();
        [1, 2, 3].forEach(number => flushPart(number, null));
        tick(200);

        expect(backend.completeMultipartUpload).toHaveBeenCalledWith(file.storageDescriptor, 'big.bin', 'u-1',
            [1, 2, 3].map(partNumber => ({ partNumber, eTag: `block-${partNumber}` })));
    }));

    // file_upload_failed reports how far a multipart upload got.
    it('tallies on the file the parts that landed', fakeAsync(() => {
        const file = makeUploadingFile(THREE_PARTS);
        service.upload(file).subscribe();
        tick();

        expect(file.parts).toEqual({ done: 0, total: 3 });
        flushPart(2);
        tick();
        expect(file.parts).toEqual({ done: 1, total: 3 });

        flushPart(1);
        flushPart(3);
        tick(200);
        expect(file.parts).toEqual({ done: 3, total: 3 });
    }));

    // A file spanning two presign windows: 101 parts issues two calls, of 100 and 1, and the
    // manifest has to be assembled across both.
    it('presigns in windows of 100 and completes with every part exactly once', fakeAsync(() => {
        const file = makeUploadingFile(MIN_PART_BYTES * 100 + 1);
        service.upload(file).subscribe({ error: () => undefined });
        tick();

        for (let partNumber = 1; partNumber <= 100; partNumber++) {
            flushPart(partNumber);
        }
        tick();
        flushPart(101);
        tick(200);

        expect(backend.presignUploadParts).toHaveBeenCalledTimes(2);
        // Once per presign window, not once per part: 101 asks for a file this size.
        expect(originAccess.ensureForTransferUrl).toHaveBeenCalledTimes(2);
        expect(vi.mocked(backend.presignUploadParts).mock.calls[0][3].length).toBe(100);
        expect(vi.mocked(backend.presignUploadParts).mock.lastCall[3]).toEqual([101]);

        const manifest = vi.mocked(backend.completeMultipartUpload).mock.lastCall[3];
        expect(manifest.length).toBe(101);
        expect(manifest.map(p => p.partNumber)).toEqual(Array.from({ length: 101 }, (_, i) => i + 1));
    }));

    it('reports total as the file size and never emits progress above it', fakeAsync(() => {
        const file = makeUploadingFile(THREE_PARTS);
        const progress: {
            loaded: number;
            total: number;
        }[] = [];
        service.upload(file, (loaded, total) => progress.push({ loaded, total })).subscribe();
        tick();
        flushPart(1);
        flushPart(2);
        flushPart(3);
        tick(200);

        expect(progress.length).toBeGreaterThan(0);
        progress.forEach(reading => {
            expect(reading.total).toBe(THREE_PARTS);
            expect(reading.loaded).toBeLessThanOrEqual(THREE_PARTS);
        });
    }));

    // TestRequest.flush() emits only a Response, so without explicit event() calls the
    // UploadProgress branch never runs and the whole aggregation path is untested.
    it('sums in-flight bytes across concurrent parts', fakeAsync(() => {
        const file = makeUploadingFile(THREE_PARTS);
        const loaded: number[] = [];
        service.upload(file, bytes => loaded.push(bytes)).subscribe();
        tick();

        const requests = [1, 2, 3].map(n => http.expectOne(`http://s3.test/part/${n}`));
        requests.forEach(req => req.event({
            type: HttpEventType.UploadProgress, loaded: MIN_PART_BYTES / 2, total: MIN_PART_BYTES,
        }));
        tick(200);

        // Three parts each reporting half of MIN_PART_BYTES must aggregate, not overwrite.
        expect(Math.max(...loaded)).toBe(MIN_PART_BYTES * 1.5);

        requests.forEach((req, index) => req.flush(null, { headers: { ETag: `"etag-${index + 1}"` }, status: 200, statusText: 'OK' }));
        tick(200);
    }));

    // A retry re-sends a part that already reported bytes. Overwriting per part number is what
    // keeps the total honest; accumulating would push loaded past the file size.
    // The pipeline raises each part's progress outside the Angular zone -- inside it, every
    // report would be a change detection pass -- and the upload panel redraws on its readings
    // by itself, so they stay out there. The outcome comes into the zone.
    it('keeps readings outside the Angular zone and reports the outcome inside it', fakeAsync(() => {
        const zone = TestBed.inject(NgZone);
        const file = makeUploadingFile(THREE_PARTS);
        const inZone: boolean[] = [];
        let completedInZone: boolean | null = null;
        zone.run(() => service.upload(file, () => inZone.push(NgZone.isInAngularZone())).subscribe(event => {
            if (event.status === 'completed') {
                completedInZone = NgZone.isInAngularZone();
            }
        }));
        tick();

        const first = http.expectOne('http://s3.test/part/1');
        zone.runOutsideAngular(() => first.event({
            type: HttpEventType.UploadProgress, loaded: MIN_PART_BYTES / 2, total: MIN_PART_BYTES,
        }));
        first.flush(null, { headers: { ETag: '"etag-1"' }, status: 200, statusText: 'OK' });
        flushPart(2);
        flushPart(3);
        tick(200);

        expect(inZone.length).toBeGreaterThan(0);
        expect(inZone).not.toContain(true);
        expect(completedInZone).toBe(true);
    }));

    it('does not double-count a part that reports progress twice', fakeAsync(() => {
        const file = makeUploadingFile(THREE_PARTS);
        const loaded: number[] = [];
        service.upload(file, bytes => loaded.push(bytes)).subscribe();
        tick();

        const first = http.expectOne('http://s3.test/part/1');
        first.event({ type: HttpEventType.UploadProgress, loaded: 1000, total: MIN_PART_BYTES });
        tick(200);
        first.event({ type: HttpEventType.UploadProgress, loaded: 2000, total: MIN_PART_BYTES });
        tick(200);

        expect(Math.max(...loaded)).toBe(2000);

        first.flush(null, { headers: { ETag: '"etag-1"' }, status: 200, statusText: 'OK' });
        flushPart(2);
        flushPart(3);
        tick(200);
    }));

    // A trailing throttled 'uploading' arriving after 'completed' would write
    // row.uploadedBytes back below bytesToUpload, with nothing emitting afterwards
    // to correct it — a finished row stuck below 100%.
    it('never emits an uploading event after the completed event', fakeAsync(() => {
        const file = makeUploadingFile(THREE_PARTS);
        const events: UploadProgressEvent[] = [];
        service.upload(file).subscribe(event => events.push(event));
        tick();
        flushPart(1);
        flushPart(2);
        flushPart(3);
        tick(1000);

        const completedAt = events.findIndex(e => e.status === 'completed');
        expect(completedAt).toBeGreaterThanOrEqual(0);
        expect(events.slice(completedAt + 1).length).toBe(0);
    }));

    // S3 assembles exactly the parts the manifest lists and discards the rest, so a short
    // presign response would upload fewer parts, complete successfully, and leave a silently
    // truncated object behind a green row. Nothing downstream can detect that.
    describe('presign response validation', () => {
        it('fails rather than completing when the backend returns fewer URLs than requested', fakeAsync(() => {
            backend.presignUploadParts.mockReturnValue(of([{ partNumber: 1, url: 'http://s3.test/part/1' }]));
            const file = makeUploadingFile(THREE_PARTS);
            let failure: any = null;
            service.upload(file).subscribe({ error: err => failure = err });
            tick(200);

            expect(failure).toBeTruthy();
            // Refused before a single byte moved, not after uploading the parts it did get.
            http.expectNone('http://s3.test/part/1');
            expect(backend.completeMultipartUpload).not.toHaveBeenCalled();
        }));

        it('fails when the backend returns a part number that was not requested', fakeAsync(() => {
            backend.presignUploadParts.mockReturnValue(of([
                { partNumber: 1, url: 'http://s3.test/part/1' },
                { partNumber: 2, url: 'http://s3.test/part/2' },
                { partNumber: 9, url: 'http://s3.test/part/9' },
            ]));
            const file = makeUploadingFile(THREE_PARTS);
            let failure: any = null;
            service.upload(file).subscribe({ error: err => failure = err });
            tick(200);

            expect(failure).toBeTruthy();
            expect(backend.completeMultipartUpload).not.toHaveBeenCalled();
        }));

        // Re-presigning part N and being handed part M would PUT N's bytes to M's URL, so the
        // manifest would carry M twice and never mention N.
        it('does not adopt a re-presigned URL for a different part number', fakeAsync(() => {
            const file = makeUploadingFile(100);
            let failure: any = null;
            service.upload(file).subscribe({ error: err => failure = err });
            tick();

            backend.presignUploadParts.mockReturnValue(of([{ partNumber: 7, url: 'http://s3.test/part/7' }]));
            http.expectOne('http://s3.test/part/1')
                .flush('nope', { status: 500, statusText: 'Server Error' });
            tick(5000);

            http.expectNone('http://s3.test/part/7');
            expect(failure).toBeTruthy();
        }));
    });

    describe('part retry', () => {
        const ONE_PART = 100;

        // An expired part URL is a 403, so the retry must fetch a *new* URL, not replay the old one.
        it('re-presigns and retries a failed part', fakeAsync(() => {
            const file = makeUploadingFile(ONE_PART);
            service.upload(file).subscribe({ error: () => undefined });
            tick();

            http.expectOne('http://s3.test/part/1')
                .flush('expired', { status: 403, statusText: 'Forbidden' });
            tick(5000);

            expect(backend.presignUploadParts).toHaveBeenCalledTimes(2);
            expect(vi.mocked(backend.presignUploadParts).mock.lastCall[3]).toEqual([1]);
            flushPart(1);
            tick(200);
            expect(backend.completeMultipartUpload).toHaveBeenCalled();
        }));

        it('fails the file after three attempts on the same part', fakeAsync(() => {
            const file = makeUploadingFile(ONE_PART);
            let failure: any = null;
            service.upload(file).subscribe({ error: err => failure = err });
            tick();

            for (let attempt = 0; attempt < 3; attempt++) {
                http.expectOne('http://s3.test/part/1').flush('nope', { status: 500, statusText: 'Server Error' });
                tick(5000);
            }

            expect(failure).toBeTruthy();
            expect(backend.completeMultipartUpload).not.toHaveBeenCalled();
        }));

        // An unreadable ETag is not a transport failure — retrying the same part cannot fix it,
        // and doing so would waste three more part uploads before the CORS repair runs.
        it('does not retry a part whose ETag was unreadable', fakeAsync(() => {
            const file = makeUploadingFile(ONE_PART);
            service.upload(file).subscribe({ error: () => undefined });
            tick();

            flushPart(1, null);
            tick(5000);

            expect(backend.presignUploadParts).toHaveBeenCalledTimes(1);
        }));
    });

    describe('abort', () => {
        const ONE_PART = 100;

        // Unsubscribing is how the executor cancels: cancelAll$ -> takeUntil -> teardown.
        it('aborts the upload when the subscriber unsubscribes mid-transfer', fakeAsync(() => {
            const file = makeUploadingFile(ONE_PART);
            const sub = service.upload(file).subscribe({ error: () => undefined });
            tick();

            sub.unsubscribe();
            tick();

            expect(backend.abortMultipartUpload)
                .toHaveBeenCalledWith(file.storageDescriptor, 'big.bin', 'u-1');
            http.expectOne('http://s3.test/part/1'); // the cancelled request
        }));

        it('aborts when the upload fails', fakeAsync(() => {
            const file = makeUploadingFile(ONE_PART);
            service.upload(file).subscribe({ error: () => undefined });
            tick();

            for (let attempt = 0; attempt < 3; attempt++) {
                http.expectOne('http://s3.test/part/1').flush('nope', { status: 500, statusText: 'Server Error' });
                tick(5000);
            }

            expect(backend.abortMultipartUpload).toHaveBeenCalled();
        }));

        // Aborting a finished upload would delete nothing but would fire a pointless request
        // and log a confusing 404.
        it('does not abort after a successful completion', fakeAsync(() => {
            const file = makeUploadingFile(ONE_PART);
            service.upload(file).subscribe();
            tick();
            flushPart(1);
            tick(200);

            expect(backend.abortMultipartUpload).not.toHaveBeenCalled();
        }));

        it('never lets an abort failure replace the real upload error', fakeAsync(() => {
            backend.abortMultipartUpload.mockReturnValue(throwError(() => new Error('abort exploded')));
            const file = makeUploadingFile(ONE_PART);
            let failure: any = null;
            service.upload(file).subscribe({ error: err => failure = err });
            tick();

            for (let attempt = 0; attempt < 3; attempt++) {
                http.expectOne('http://s3.test/part/1').flush('nope', { status: 500, statusText: 'Server Error' });
                tick(5000);
            }

            expect(failure.message).not.toContain('abort exploded');
        }));
    });

    describe('CORS self-heal', () => {
        const ONE_PART = 100;

        beforeEach(() => {
            connections.getConnection.mockReturnValue(of({ connectionId: 'c1', corsAllowed: true } as any));
            connections.setCorsForAllBuckets.mockReturnValue(of([{ bucket: 'b1', status: 'CONFIGURED', error: null }] as any));
        });

        // A blocked request and a refused permission look nothing alike to the user, but a
        // blocked one arrives as status 0, which this path reads as stale bucket rules and
        // answers by rewriting the customer's bucket. A refusal must never reach it.
        it('does not rewrite bucket rules when the host grant is refused', fakeAsync(() => {
            originAccess.ensureForTransferUrl.mockResolvedValue(false);
            let failure: unknown;

            service.upload(makeUploadingFile(ONE_PART)).subscribe({ error: err => failure = err });
            tick(5000);

            expect(failure).toEqual(expect.any(HostGrantDeniedError));
            expect(connections.setCorsForAllBuckets).not.toHaveBeenCalled();
        }));

        function failPartOnce(shape: 'no-etag' | 'preflight') {
            const req = http.expectOne('http://s3.test/part/1');
            if (shape === 'no-etag') {
                req.flush(null, { headers: {}, status: 200, statusText: 'OK' });
            }
            else {
                req.error(new ProgressEvent('error'), { status: 0, statusText: 'Unknown Error' });
            }
        }

        // A blocked preflight is indistinguishable from a dropped connection, so it is NOT
        // exempt from the per-part retry the way an unreadable ETag is. The repair only sees
        // it once every attempt is spent.
        function exhaustPreflightAttempts() {
            for (let attempt = 0; attempt < 3; attempt++) {
                failPartOnce('preflight');
                tick(5000);
            }
        }

        it('applies CORS and restarts once when the first part ETag is unreadable', fakeAsync(() => {
            const file = makeUploadingFile(ONE_PART);
            service.upload(file).subscribe({ error: () => undefined });
            tick();
            failPartOnce('no-etag');
            tick(5000);

            expect(connections.setCorsForAllBuckets).toHaveBeenCalledWith('c1');
            expect(backend.createMultipartUpload).toHaveBeenCalledTimes(2);

            flushPart(1);
            tick(200);
            expect(backend.completeMultipartUpload).toHaveBeenCalled();
        }));

        it('gives up with CORS_ETAG_BLOCKED when the ETag is still unreadable after the repair', fakeAsync(() => {
            const file = makeUploadingFile(ONE_PART);
            let failure: any = null;
            service.upload(file).subscribe({ error: err => failure = err });
            tick();
            failPartOnce('no-etag');
            tick(5000);
            failPartOnce('no-etag');
            tick(5000);

            expect(failure.name).toBe('CorsBlockedError');
            expect(failure.reason).toBe('hopeless');
            expect(backend.createMultipartUpload).toHaveBeenCalledTimes(2); // did not loop
        }));

        it('treats a preflight failure as CORS once the CORS write succeeded', fakeAsync(() => {
            const file = makeUploadingFile(ONE_PART);
            let failure: any = null;
            service.upload(file).subscribe({ error: err => failure = err });
            tick();
            exhaustPreflightAttempts();
            exhaustPreflightAttempts();

            expect(connections.setCorsForAllBuckets).toHaveBeenCalledWith('c1');
            expect(failure.name).toBe('CorsBlockedError');
            expect(failure.reason).toBe('inferred');
        }));

        // Status 0 is equally plain network loss. If we could not even reach the backend to write
        // CORS, we have no evidence this was ever about CORS — and reporting a non-retryable
        // bucket-policy error for a Wi-Fi drop is worse than today's behaviour.
        it('leaves a preflight failure as a retryable network error when the CORS write also failed', fakeAsync(() => {
            connections.setCorsForAllBuckets.mockReturnValue(throwError(() => new Error('offline')));
            const file = makeUploadingFile(ONE_PART);
            let failure: any = null;
            service.upload(file).subscribe({ error: err => failure = err });
            tick();
            exhaustPreflightAttempts();
            exhaustPreflightAttempts();

            expect(failure.name).not.toBe('CorsBlockedError');
            expect(failure.status).toBe(0);
        }));

        // If the backend cannot even be reached to read the connection, an outage explains the
        // status-0 part at least as well as CORS does. Blaming the bucket policy here would hide
        // the Retry button on a plain network drop.
        it('rethrows the original error when the connection cannot be read', fakeAsync(() => {
            connections.getConnection.mockReturnValue(throwError(() => new Error('offline')));
            const file = makeUploadingFile(ONE_PART);
            let failure: any = null;
            service.upload(file).subscribe({ error: err => failure = err });
            tick();
            exhaustPreflightAttempts();

            expect(connections.setCorsForAllBuckets).not.toHaveBeenCalled();
            expect(failure.name).not.toBe('CorsBlockedError');
            expect(failure.status).toBe(0);
        }));

        // The connection form has a persisted "automatically apply CORS rules" checkbox. A user who
        // unchecked it does not get their bucket policy rewritten by a background repair.
        it('does not write CORS when the connection opted out', fakeAsync(() => {
            connections.getConnection.mockReturnValue(of({ connectionId: 'c1', corsAllowed: false } as any));
            const file = makeUploadingFile(ONE_PART);
            let failure: any = null;
            service.upload(file).subscribe({ error: err => failure = err });
            tick();
            failPartOnce('no-etag');
            tick(5000);

            expect(connections.setCorsForAllBuckets).not.toHaveBeenCalled();
            expect(failure.name).toBe('CorsBlockedError');
            expect(failure.reason).toBe('opted-out');
        }));

        // A status 0 is equally plain network loss, so the opt-out says nothing about the bucket.
        // Recording it would switch per-part retry off for the session on a blip.
        it('does not conclude opted-out from a status-0 failure', fakeAsync(() => {
            connections.getConnection.mockReturnValue(of({ connectionId: 'c1', corsAllowed: false } as any));
            const file = makeUploadingFile(ONE_PART);
            let failure: any = null;
            service.upload(file).subscribe({ error: err => failure = err });
            tick();
            exhaustPreflightAttempts();

            expect(failure.name).toBe('CorsBlockedError');
            expect(failure.reason).toBe('inferred');
        }));

        // The backend reads back what it wrote, so a provider that accepts
        // PutBucketCors and drops ExposeHeaders comes back FAILED rather than a false CONFIGURED.
        // Restarting would spend another part learning the same thing.
        it('gives up immediately when the CORS write did not stick', fakeAsync(() => {
            connections.setCorsForAllBuckets.mockReturnValue(of([{ bucket: 'b1', status: 'FAILED', error: 'ExposedHeadersNotPersisted' }] as any));
            const file = makeUploadingFile(ONE_PART);
            let failure: any = null;
            service.upload(file).subscribe({ error: err => failure = err });
            tick();
            failPartOnce('no-etag');
            tick(5000);

            expect(failure.name).toBe('CorsBlockedError');
            expect(failure.reason).toBe('hopeless');
            expect(backend.createMultipartUpload).toHaveBeenCalledTimes(1); // no restart
        }));

        // A FAILED write proves nothing about a status-0 part: credentials lacking
        // s3:PutBucketCORS fail the write whether or not the bucket already exposes ETag.
        it('does not conclude hopeless from a status-0 failure when the CORS write did not stick', fakeAsync(() => {
            connections.setCorsForAllBuckets.mockReturnValue(of([{ bucket: 'b1', status: 'FAILED', error: 'ExposedHeadersNotPersisted' }] as any));
            const file = makeUploadingFile(ONE_PART);
            let failure: any = null;
            service.upload(file).subscribe({ error: err => failure = err });
            tick();
            exhaustPreflightAttempts();

            expect(failure.name).toBe('CorsBlockedError');
            expect(failure.reason).toBe('inferred');
        }));

        // A provider with no CORS API reports corsAllowed true but will never send
        // Access-Control-Expose-Headers, so ETag stays unreadable no matter what we write.
        it('gives up immediately when the provider has no CORS API', fakeAsync(() => {
            connections.setCorsForAllBuckets.mockReturnValue(of([{ bucket: 'b1', status: 'NOT_SUPPORTED', error: null }] as any));
            const file = makeUploadingFile(ONE_PART);
            let failure: any = null;
            service.upload(file).subscribe({ error: err => failure = err });
            tick();
            failPartOnce('no-etag');
            tick(5000);

            expect(failure.name).toBe('CorsBlockedError');
            expect(failure.reason).toBe('hopeless');
            expect(backend.createMultipartUpload).toHaveBeenCalledTimes(1);
        }));

        // The repair exists for a bucket that never exposes ETag, which is knowable from the
        // FIRST part. Once any part has returned a readable ETag, CORS is provably fine, so a
        // later network drop must not abort the uploaded parts, rewrite the bucket policy and
        // restart a multi-GiB transfer from byte 0.
        it('does not repair once a part has already returned a readable ETag', fakeAsync(() => {
            const file = makeUploadingFile(THREE_PARTS);
            let failure: any = null;
            service.upload(file).subscribe({ error: err => failure = err });
            tick();

            flushPart(1);
            http.expectOne('http://s3.test/part/2')
                .flush(null, { headers: {}, status: 200, statusText: 'OK' });
            tick(5000);

            expect(connections.setCorsForAllBuckets).not.toHaveBeenCalled();
            expect(backend.createMultipartUpload).toHaveBeenCalledTimes(1);
            expect(failure).toBeTruthy();
        }));

        it('does not repair a status-0 failure on a later part', fakeAsync(() => {
            const file = makeUploadingFile(THREE_PARTS);
            service.upload(file).subscribe({ error: () => undefined });
            tick();

            flushPart(1);
            flushPart(3);
            for (let attempt = 0; attempt < 3; attempt++) {
                http.expectOne('http://s3.test/part/2')
                    .error(new ProgressEvent('error'), { status: 0, statusText: 'Unknown Error' });
                tick(5000);
            }

            expect(connections.setCorsForAllBuckets).not.toHaveBeenCalled();
            expect(backend.createMultipartUpload).toHaveBeenCalledTimes(1);
        }));

        // Only CONFIGURED means the rule reached the bucket. NOT_CONFIGURED and SKIPPED both
        // mean it did not, so treating them as written would let a status-0 escalate to a
        // non-retryable bucket-policy error on the next attempt — the regression this whole
        // branch is built to avoid, reached through the outcome list instead.
        ['NOT_CONFIGURED', 'SKIPPED'].forEach(status => {
            it(`treats a ${status} outcome as unverified, keeping a preflight failure retryable`, fakeAsync(() => {
                connections.setCorsForAllBuckets.mockReturnValue(of([{ bucket: 'b1', status, error: null }] as any));
                const file = makeUploadingFile(ONE_PART);
                let failure: any = null;
                service.upload(file).subscribe({ error: err => failure = err });
                tick();
                exhaustPreflightAttempts();
                exhaustPreflightAttempts();

                expect(failure.name).not.toBe('CorsBlockedError');
                expect(failure.status).toBe(0);
            }));
        });

        it('aborts the first upload before restarting', fakeAsync(() => {
            const file = makeUploadingFile(ONE_PART);
            service.upload(file).subscribe({ error: () => undefined });
            tick();
            failPartOnce('no-etag');
            tick(5000);

            expect(backend.abortMultipartUpload).toHaveBeenCalled();
        }));

        // Each pipeline run aborts the uploadId it created, so the restart's id is closed out
        // by its own teardown rather than by an operator ordering higher up.
        it('aborts the restarted upload too, not just the first', fakeAsync(() => {
            const file = makeUploadingFile(ONE_PART);
            service.upload(file).subscribe({ error: () => undefined });
            tick();
            failPartOnce('no-etag'); // repair: abort #1, CORS written, restart
            tick(5000);
            failPartOnce('no-etag'); // escalate -> CorsBlockedError
            tick(5000);

            expect(backend.abortMultipartUpload).toHaveBeenCalledTimes(2);
        }));
    });
});
