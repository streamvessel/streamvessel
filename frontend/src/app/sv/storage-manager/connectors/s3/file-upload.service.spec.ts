import type { MockedObject } from 'vitest';
import { NgZone } from '@angular/core';
import { fakeAsync, flushMicrotasks, tick } from '@angular/core/testing';
import { EMPTY, from, lastValueFrom, mergeMap, NEVER, Observable, of, Subject, tap, throwError, toArray } from 'rxjs';
import { UploadConfirmationService } from './backend/upload-confirmation.service';
import { FileUploadService } from './file-upload.service';
import { HttpClient, HttpErrorResponse, HttpEvent, HttpEventType, HttpRequest, HttpResponse } from '@angular/common/http';
import { S3BackendService } from './backend/s3-backend.service';
import { UploadingFile } from '../../service/dto/uploading-file';
import { S3ClientService } from './extension/s3-client.service';
import { CredentialsStorageService } from '../../service/credentials-storage.service';
import { HostAccessService } from '../../service/host-access.service';
import { MultipartUploadService } from './multipart-upload.service';
import { MultipartPipelineService } from './multipart-pipeline.service';
import { InFlightUploadsService } from '../../service/in-flight-uploads.service';
import { CreateMultipartUploadCommand, PutObjectCommand, UploadPartCommand } from '@aws-sdk/client-s3';
import { MAX_SINGLE_PUT_BYTES, MULTIPART_THRESHOLD_BYTES, SMALL_FILE_UPLOAD_CONCURRENCY } from '../../service/multipart-plan';
import { CorsBlockedError, EtagUnreadableError, PresignMismatchError } from '../../service/multipart-errors';
import { UploadProgressEvent } from '../../file-actions/file-upload/file-upload-processor/UploadProgressData';
import { AnalyticsService } from '../../../../service/analytics.service';
import { PackagedOriginAccessService } from '../../../../service/packaged-origin-access.service';
import { fakeS3Client, ticksDuring } from './testing/fake-s3-client';
import { spyObj } from '../../../../../testing/spy-obj';

function makeToUpload(): UploadingFile {
    const f = new UploadingFile();
    f.batchId = 'b1';
    f.storageDescriptor = { connectionId: 'cid', rootId: 'test-bucket' } as any;
    f.key = 'some/key.txt';
    f.fileHandle = { file: new Blob([new Uint8Array([1, 2, 3])]) } as any;
    return f;
}

function sized(size: number): UploadingFile {
    const f = makeToUpload();
    f.fileHandle = { file: { size, type: 'application/octet-stream' } } as any;
    return f;
}

describe('FileUploadService', () => {
    let svc: FileUploadService;
    let http: MockedObject<HttpClient>;
    let s3BackendService: MockedObject<S3BackendService>;
    let s3ClientService: MockedObject<S3ClientService>;
    let credentialsStorageService: MockedObject<CredentialsStorageService>;
    let hostAccess: MockedObject<HostAccessService>;
    let multipartUpload: MockedObject<MultipartUploadService>;
    let originAccess: MockedObject<PackagedOriginAccessService>;
    let analytics: MockedObject<AnalyticsService>;
    let zone: NgZone;
    let confirmations: MockedObject<UploadConfirmationService>;

    beforeEach(() => {
        zone = new NgZone({ enableLongStackTrace: false });
        http = spyObj<HttpClient>('HttpClient', ['request', 'get', 'post']);
        s3BackendService = spyObj<S3BackendService>('S3BackendService', ['getInternalUploadPresignedLink', 'getInternalUploadPresignedLinks']);
        s3ClientService = spyObj<S3ClientService>('S3ClientService', ['getS3Client']);
        credentialsStorageService = spyObj<CredentialsStorageService>('CredentialsStorageService', ['getS3']);
        hostAccess = spyObj<HostAccessService>('HostAccessService', ['recoverByConnectionId']);
        multipartUpload = spyObj<MultipartUploadService>('MultipartUploadService', ['upload']);
        originAccess = spyObj<PackagedOriginAccessService>('PackagedOriginAccessService', ['ensureForTransferUrl']);
        originAccess.ensureForTransferUrl.mockResolvedValue(true);
        analytics = spyObj<AnalyticsService>('AnalyticsService', ['trackMultipartFallback']);
        confirmations = spyObj<UploadConfirmationService>('UploadConfirmationService', ['confirm']);
        // Default: the batch route 404s, as an older backend's does, so specs stubbing only the
        // single link keep exercising it.
        s3BackendService.getInternalUploadPresignedLinks.mockReturnValue(throwError(() => new HttpErrorResponse({ status: 404, statusText: 'Not Found' })));

        svc = new FileUploadService(http, s3BackendService, s3ClientService, credentialsStorageService, hostAccess, multipartUpload, analytics, originAccess, zone, new MultipartPipelineService(new InFlightUploadsService()), confirmations);
    });

    // Nothing here may read the file: a Blob slice goes to fetch as it is, which the browser
    // streams from disk itself. Reading it in JavaScript (lib-storage's Upload did, chunk by
    // chunk through a shared async generator) cost a change detection pass per chunk inside the
    // zone and a corrupted upload outside it.
    describe('an upload to a device connection', () => {
        let sent: any[];

        function fileOf(size: number, type = 'text/plain'): UploadingFile {
            const f = makeToUpload();
            const file = new File([new Uint8Array(size)], 'f.bin', { type });
            vi.spyOn(file, 'stream');
            vi.spyOn(file, 'arrayBuffer');
            f.fileHandle = { file } as any;
            return f;
        }

        beforeEach(() => {
            sent = [];
            hostAccess.recoverByConnectionId.mockImplementation((_id: string, op: () => Observable<any>) => op());
            credentialsStorageService.getS3.mockResolvedValue({ connectionId: 'cid' } as any);
            s3ClientService.getS3Client.mockResolvedValue(fakeS3Client(async (command: any) => {
                sent.push(command);
                if (command instanceof CreateMultipartUploadCommand) {
                    return { UploadId: 'u-1' };
                }
                if (command instanceof UploadPartCommand) {
                    return { ETag: `"p${command.input.PartNumber}"` };
                }
                return {};
            }));
        });

        it('hands a small file to S3 whole and unread, with its type', async () => {
            const toUpload = fileOf(1024);

            const events = await lastValueFrom(svc.uploadViaLocalS3Client(toUpload).pipe(toArray()));

            const put = sent.find(c => c instanceof PutObjectCommand);
            expect(put.input.Bucket).toBe('test-bucket');
            expect(put.input.Key).toBe('some/key.txt');
            expect(put.input.ContentType).toBe('text/plain');
            expect(put.input.Body instanceof Blob).toBe(true);
            expect((put.input.Body as Blob).size).toBe(1024);
            expect(toUpload.fileHandle.file.stream).not.toHaveBeenCalled();
            expect(toUpload.fileHandle.file.arrayBuffer).not.toHaveBeenCalled();
            expect(events[events.length - 1].status).toBe('completed');
        });

        it('sends a large file as slices, never reading it', async () => {
            const toUpload = fileOf(MULTIPART_THRESHOLD_BYTES + 1);

            const events = await lastValueFrom(svc.uploadViaLocalS3Client(toUpload).pipe(toArray()));

            const parts = sent.filter(c => c instanceof UploadPartCommand).map(c => c.input);
            expect(parts.map(p => [p.PartNumber, (p.Body as Blob).size]).sort((a, b) => a[0] - b[0]))
                .toEqual([[1, MULTIPART_THRESHOLD_BYTES], [2, 1]]);
            expect(parts.every(p => p.Body instanceof Blob)).toBe(true);
            expect(toUpload.fileHandle.file.stream).not.toHaveBeenCalled();
            expect(events[events.length - 1].status).toBe('completed');
        });

        it('tallies a multipart write\'s parts on the file, and none for a single PUT', async () => {
            const large = fileOf(MULTIPART_THRESHOLD_BYTES + 1);
            const small = fileOf(1024);

            await lastValueFrom(svc.uploadViaLocalS3Client(large));
            await lastValueFrom(svc.uploadViaLocalS3Client(small));

            expect(large.parts).toEqual({ done: 2, total: 2 });
            expect(small.parts).toBeUndefined();
        });

        // Three hundred small files are three hundred of these in a row, and a pass per turn
        // of each one's wire is what freezes the tab.
        it('costs the same change detection passes whatever the wire costs', async () => {
            const answeringOver = (turns: number) => s3ClientService.getS3Client.mockResolvedValue(fakeS3Client(async () => {
                for (let i = 0; i < turns; i++) {
                    await new Promise(resolve => setTimeout(resolve));
                }
                return { ETag: '"p"' };
            }));
            answeringOver(1);
            const few = await ticksDuring(zone, () => lastValueFrom(svc.uploadViaLocalS3Client(fileOf(64))));
            answeringOver(8);
            const many = await ticksDuring(zone, () => lastValueFrom(svc.uploadViaLocalS3Client(fileOf(64))));

            expect(many).toBe(few);
        });

        // The upload panel redraws on a reading by itself, so readings stay outside the zone.
        it('keeps readings outside the Angular zone and reports completion inside it', async () => {
            const seen: string[] = [];
            const readings: boolean[] = [];

            await zone.run(() => lastValueFrom(svc.uploadViaLocalS3Client(fileOf(64), () => readings.push(NgZone.isInAngularZone())).pipe(tap(event => seen.push(`${event.status}:${NgZone.isInAngularZone()}`)))));

            expect(seen, 'the stream carries the outcome alone').toEqual(['completed:true']);
            expect(readings.length).toBeGreaterThan(0);
            expect(readings).not.toContain(true);
        });

        it('turns a failed write into an error row rather than an error', async () => {
            s3ClientService.getS3Client.mockResolvedValue(fakeS3Client(async () => { throw Object.assign(new Error('denied'), { name: 'AccessDenied' }); }));

            const events = await lastValueFrom(svc.uploadViaLocalS3Client(fileOf(64)).pipe(toArray()));

            expect(events[events.length - 1].status).toBe('error');
        });

        // A connectivity failure has to reach recoverMissingGrant, which primes the host and
        // retries; swallowing it into an error row would leave the batch stuck on a host prompt
        // that never came.
        it('lets a connectivity failure through to the grant recovery', async () => {
            s3ClientService.getS3Client.mockResolvedValue(fakeS3Client(async () => { throw new TypeError('Failed to fetch'); }));

            await expect(lastValueFrom(svc.uploadViaLocalS3Client(fileOf(64)))).rejects.toThrowError(TypeError);
        });
    });

    // The PUT reports progress up to twenty times a second, and Zone.js answers each report
    // with a change detection pass.
    describe('a single PUT moves bytes outside the Angular zone', () => {
        it('throttles progress, keeps it outside the Angular zone and reports completion inside it', fakeAsync(() => {
            const events = new Subject<HttpEvent<any>>();
            s3BackendService.getInternalUploadPresignedLink.mockReturnValue(of({ presignedLink: 'https://b.example.com/put' } as any));
            http.request.mockReturnValue(events);
            const seen: string[] = [];
            const readings: boolean[] = [];
            zone.run(() => svc.uploadFileViaPresignedLink(sized(10), () => readings.push(NgZone.isInAngularZone()))
                .subscribe(event => seen.push(`${event.status}:${NgZone.isInAngularZone()}`)));
            flushMicrotasks();

            zone.runOutsideAngular(() => {
                for (let loaded = 1; loaded <= 5; loaded++) {
                    events.next({ type: HttpEventType.UploadProgress, loaded, total: 10 } as any);
                }
            });
            tick(200);
            zone.runOutsideAngular(() => {
                events.next(new HttpResponse({ body: {} }));
                events.complete();
            });

            expect(readings.length).toBeGreaterThan(0);
            expect(readings.length).toBeLessThan(5);
            expect(readings).not.toContain(true);
            expect(seen, 'the stream carries the outcome alone').toEqual(['completed:true']);
        }));
    });

    describe('the upload links of a folder of small files', () => {
        const linkOf = (key: string) => `https://b.test/${key}`;

        function folderOf(count: number): UploadingFile[] {
            return Array.from({ length: count }, (_, i) => {
                const file = sized(10);
                file.key = `folder/${i}.txt`;
                return file;
            });
        }

        function signsBatches(): void {
            s3BackendService.getInternalUploadPresignedLinks.mockImplementation((_scope, keys) => of({ links: keys.map(key => ({ key, url: linkOf(key) })), expiresInMinutes: 60 }));
        }

        /** Queues and uploads `files` as the executor does, and answers how many completed. */
        function uploadAll(files: UploadingFile[]): number {
            s3BackendService.getInternalUploadPresignedLink.mockImplementation((_scope, key) => of({ presignedLink: linkOf(key) }));
            http.request.mockReturnValue(of(new HttpResponse<any>({ status: 200 })));
            let completed = 0;
            svc.uploadsQueued(files);
            zone.run(() => from(files).pipe(mergeMap(file => svc.uploadFileViaPresignedLink(file), SMALL_FILE_UPLOAD_CONCURRENCY)).subscribe(event => completed += event.status === 'completed' ? 1 : 0));
            flushMicrotasks();
            tick(1000);
            return completed;
        }

        it('are signed in ceil(500 / 100) = 5 requests, not one per file', fakeAsync(() => {
            const files = folderOf(500);
            signsBatches();

            expect(uploadAll(files)).toBe(500);

            const signingRequests = vi.mocked(s3BackendService.getInternalUploadPresignedLink).mock.calls.length + vi.mocked(s3BackendService.getInternalUploadPresignedLinks).mock.calls.length;
            expect(signingRequests, 'requests that sign upload links').toBe(5);
            const sentTo = vi.mocked(http.request).mock.calls.map(([request]) => (request as unknown as HttpRequest<unknown>).url);
            expect(sentTo).toEqual(files.map(file => linkOf(file.key)));
        }));

        // Upload only: the server signs these links create-only, and the PUT must send what it signed.
        it('send the headers a link was signed with, from the batch and from the single fallback', fakeAsync(() => {
            const files = folderOf(2);
            s3BackendService.getInternalUploadPresignedLinks.mockImplementation((_scope, keys) => of({
                links: keys.slice(0, 1).map(key => ({ key, url: linkOf(key), headers: { 'If-None-Match': '*' } })),
                expiresInMinutes: 60,
            }));
            s3BackendService.getInternalUploadPresignedLink.mockImplementation((_scope, key) =>
                of({ presignedLink: linkOf(key), headers: { 'If-None-Match': '*' } }));
            http.request.mockReturnValue(of(new HttpResponse<any>({ status: 200 })));
            svc.uploadsQueued(files);
            zone.run(() => from(files).pipe(mergeMap(file => svc.uploadFileViaPresignedLink(file))).subscribe());
            flushMicrotasks();
            tick(1000);

            const sent = vi.mocked(http.request).mock.calls.map(([request]) => request as unknown as HttpRequest<unknown>);
            expect(sent.map(request => request.headers.get('If-None-Match'))).toEqual(['*', '*']);
        }));

        // An Upload only person's file: the owner sees it once the backend hears the PUT succeeded.
        it('report a PUT the backend asked to hear about, once it has succeeded', fakeAsync(() => {
            const files = folderOf(3);
            s3BackendService.getInternalUploadPresignedLinks.mockImplementation((_scope, keys) => of({
                links: keys.map((key, i) => ({ key, url: linkOf(key), confirmUpload: i < 2 ? true : undefined })),
                expiresInMinutes: 60,
            }));
            http.request.mockImplementation(((request: HttpRequest<unknown>) => request.url.endsWith('/1.txt')
                ? throwError(() => new HttpErrorResponse({ status: 412, statusText: 'Precondition Failed' }))
                : of(new HttpResponse<any>({ status: 200 }))) as any);
            svc.uploadsQueued(files);
            zone.run(() => from(files).pipe(mergeMap(file => svc.uploadFileViaPresignedLink(file))).subscribe({ error: () => undefined }));
            flushMicrotasks();
            tick(1000);

            expect(confirmations.confirm.mock.calls.map(([, key]) => key)).toEqual(['folder/0.txt']);
            expect(confirmations.confirm.mock.calls[0][0]).toBe(files[0].storageDescriptor);
        }));

        it('report a PUT through the single link when it asks', fakeAsync(() => {
            const file = folderOf(1)[0];
            s3BackendService.getInternalUploadPresignedLink.mockReturnValue(
                of({ presignedLink: linkOf(file.key), confirmUpload: true }));
            http.request.mockReturnValue(of(new HttpResponse<any>({ status: 200 })));
            zone.run(() => svc.uploadFileViaPresignedLink(file).subscribe());
            flushMicrotasks();
            tick(1000);

            expect(confirmations.confirm).toHaveBeenCalledWith(file.storageDescriptor, file.key);
        }));

        // The upload queue asks from outside the zone. The links and the PUTs need nothing from it
        // (the interceptors enter it for a 401), so a folder costs no change detection pass.
        it('cost no entry to the zone when the folder is uploaded from outside it', fakeAsync(() => {
            const files = folderOf(50);
            signsBatches();
            http.request.mockReturnValue(of(new HttpResponse<any>({ status: 200 })));
            let entries = 0;
            zone.onUnstable.subscribe(() => entries++);
            const delivered: boolean[] = [];

            zone.runOutsideAngular(() => {
                svc.uploadsQueued(files);
                from(files).pipe(mergeMap(file => svc.uploadFileViaPresignedLink(file), SMALL_FILE_UPLOAD_CONCURRENCY))
                    .subscribe(() => delivered.push(NgZone.isInAngularZone()));
            });
            flushMicrotasks();
            tick(1000);

            expect(delivered.length).toBe(50);
            expect(delivered).not.toContain(true);
            expect(entries).toBe(0);
        }));

        it('are each signed alone when their batch is refused, and every file still goes up', fakeAsync(() => {
            expect(uploadAll(folderOf(8))).toBe(8);

            expect(s3BackendService.getInternalUploadPresignedLinks).toHaveBeenCalledTimes(1);
            expect(s3BackendService.getInternalUploadPresignedLink).toHaveBeenCalledTimes(8);
        }));

        it('are dropped with their batch, so its next upload signs afresh', () => {
            const files = folderOf(3);
            signsBatches();
            http.request.mockReturnValue(EMPTY);
            svc.uploadsQueued(files);
            svc.uploadFileViaPresignedLink(files[0]).subscribe();

            svc.releaseUploadLinks('b1');
            svc.uploadFileViaPresignedLink(files[1]).subscribe();

            expect(vi.mocked(s3BackendService.getInternalUploadPresignedLinks).mock.calls.map(([, keys]) => keys))
                .toEqual([files.map(file => file.key), [files[1].key]]);
        });

        it('are never signed for a large file, which goes up in parts', () => {
            multipartUpload.upload.mockReturnValue(EMPTY);
            svc.uploadsQueued([sized(MULTIPART_THRESHOLD_BYTES + 1)]);
            svc.uploadFileViaPresignedLink(sized(MULTIPART_THRESHOLD_BYTES + 1)).subscribe();

            expect(s3BackendService.getInternalUploadPresignedLinks).not.toHaveBeenCalled();
        });
    });

    describe('uploadFileViaPresignedLink routing', () => {
        it('uses the single PUT at exactly the multipart threshold', () => {
            s3BackendService.getInternalUploadPresignedLink.mockReturnValue(EMPTY);
            svc.uploadFileViaPresignedLink(sized(MULTIPART_THRESHOLD_BYTES)).subscribe().unsubscribe();
            expect(multipartUpload.upload).not.toHaveBeenCalled();
            expect(s3BackendService.getInternalUploadPresignedLink).toHaveBeenCalled();
        });

        it('uses multipart one byte above the threshold', () => {
            multipartUpload.upload.mockReturnValue(EMPTY);
            svc.uploadFileViaPresignedLink(sized(MULTIPART_THRESHOLD_BYTES + 1)).subscribe().unsubscribe();
            expect(multipartUpload.upload).toHaveBeenCalled();
            expect(s3BackendService.getInternalUploadPresignedLink).not.toHaveBeenCalled();
        });

        it('uses multipart at the 5 GiB cap', () => {
            multipartUpload.upload.mockReturnValue(EMPTY);
            svc.uploadFileViaPresignedLink(sized(MAX_SINGLE_PUT_BYTES)).subscribe().unsubscribe();
            expect(multipartUpload.upload).toHaveBeenCalled();
        });
    });

    describe('the host a presigned PUT goes to', () => {
        const PRESIGNED = 'https://b.s3.eu-west-1.amazonaws.com/k?sig=1';

        it('is granted before the file is sent', async () => {
            s3BackendService.getInternalUploadPresignedLink.mockReturnValue(of({ presignedLink: PRESIGNED } as any));

            svc.uploadFileViaPresignedLink(sized(1)).subscribe({ error: () => undefined });
            await Promise.resolve();

            expect(originAccess.ensureForTransferUrl).toHaveBeenCalledWith(PRESIGNED);
        });

        // A refusal must not reach the multipart CORS repair, which rewrites the bucket.
        it('fails the upload when the grant is refused, without sending anything', async () => {
            s3BackendService.getInternalUploadPresignedLink.mockReturnValue(of({ presignedLink: PRESIGNED } as any));
            originAccess.ensureForTransferUrl.mockResolvedValue(false);
            let failed: unknown;

            svc.uploadFileViaPresignedLink(sized(1)).subscribe({ error: err => failed = err });
            await Promise.resolve();
            await Promise.resolve();

            expect(failed).toBeTruthy();
            expect(http.request).not.toHaveBeenCalled();
        });
    });

    describe('single-PUT fallback when CORS blocks the ETag read', () => {
        const OVER = MULTIPART_THRESHOLD_BYTES + 1;

        /** Runs one upload that fails with `error`, then re-arms the spy for the next one. */
        function afterFailingWith(error: unknown): void {
            multipartUpload.upload.mockReturnValue(throwError(() => error));
            s3BackendService.getInternalUploadPresignedLink.mockReturnValue(EMPTY);
            svc.uploadFileViaPresignedLink(sized(OVER)).subscribe({ error: () => undefined }).unsubscribe();
            multipartUpload.upload.mockClear();
            multipartUpload.upload.mockReturnValue(EMPTY);
        }

        // Every other test here stubs the presign with EMPTY, so without this one `singlePut` could
        // return EMPTY and stay green.
        it('falls back to a single PUT that completes', async () => {
            multipartUpload.upload.mockReturnValue(throwError(() => new CorsBlockedError('hopeless')));
            s3BackendService.getInternalUploadPresignedLink.mockReturnValue(of({ presignedLink: 'http://s3.test/put' } as any));
            http.request.mockReturnValue(of(new HttpResponse<any>({ status: 200 })));
            const events: UploadProgressEvent[] = [];

            svc.uploadFileViaPresignedLink(sized(OVER)).subscribe(event => events.push(event));
            // The host grant resolves before the PUT, a microtask after subscribing.
            await Promise.resolve();

            expect(events.map(e => e.status)).toContain('completed');
        });

        // What fails after the detour is the single PUT, so the multipart tally must not stay.
        it('drops the multipart tally when it falls back', () => {
            const file = sized(OVER);
            multipartUpload.upload.mockImplementation(f => {
                f.parts = { done: 1, total: 2 };
                return throwError(() => new CorsBlockedError('hopeless'));
            });
            s3BackendService.getInternalUploadPresignedLink.mockReturnValue(EMPTY);

            svc.uploadFileViaPresignedLink(file).subscribe({ error: () => undefined }).unsubscribe();

            expect(file.parts).toBeUndefined();
        });

        it('falls back on a raw unreadable ETag too', () => {
            multipartUpload.upload.mockReturnValue(throwError(() => new EtagUnreadableError()));
            s3BackendService.getInternalUploadPresignedLink.mockReturnValue(EMPTY);

            svc.uploadFileViaPresignedLink(sized(OVER)).subscribe({ error: () => undefined }).unsubscribe();

            expect(s3BackendService.getInternalUploadPresignedLink).toHaveBeenCalled();
        });

        // Above the cap a single PUT is not a legal alternative, so the error must surface.
        it('does not fall back above the 5 GiB cap', () => {
            multipartUpload.upload.mockReturnValue(throwError(() => new CorsBlockedError('hopeless')));
            let failure: any = null;

            svc.uploadFileViaPresignedLink(sized(MAX_SINGLE_PUT_BYTES + 1))
                .subscribe({ error: err => failure = err });

            expect(failure.name).toBe('CorsBlockedError');
            expect(s3BackendService.getInternalUploadPresignedLink).not.toHaveBeenCalled();
        });

        it('does not fall back on a raw unreadable ETag above the 5 GiB cap either', () => {
            multipartUpload.upload.mockReturnValue(throwError(() => new EtagUnreadableError()));
            let failure: any = null;

            svc.uploadFileViaPresignedLink(sized(MAX_SINGLE_PUT_BYTES + 1))
                .subscribe({ error: err => failure = err });

            expect(failure.name).toBe('EtagUnreadableError');
            expect(s3BackendService.getInternalUploadPresignedLink).not.toHaveBeenCalled();
        });

        it('does not fall back on an unrelated multipart error', () => {
            multipartUpload.upload.mockReturnValue(throwError(() => new PresignMismatchError()));
            let failure: any = null;

            svc.uploadFileViaPresignedLink(sized(OVER)).subscribe({ error: err => failure = err });

            expect(failure.name).toBe('PresignMismatchError');
            expect(s3BackendService.getInternalUploadPresignedLink).not.toHaveBeenCalled();
        });

        // Unsubscribing is how the executor cancels. It must not look like a CORS failure and
        // resurrect the upload as a single PUT.
        it('does not fall back when the subscription is cancelled mid-multipart', () => {
            multipartUpload.upload.mockReturnValue(NEVER);

            svc.uploadFileViaPresignedLink(sized(OVER)).subscribe().unsubscribe();

            expect(s3BackendService.getInternalUploadPresignedLink).not.toHaveBeenCalled();
        });

        it('reports the fallback once, as a detour', () => {
            multipartUpload.upload.mockReturnValue(throwError(() => new CorsBlockedError('hopeless')));
            s3BackendService.getInternalUploadPresignedLink.mockReturnValue(EMPTY);

            svc.uploadFileViaPresignedLink(sized(OVER)).subscribe({ error: () => undefined }).unsubscribe();

            expect(analytics.trackMultipartFallback).toHaveBeenCalledTimes(1);

            expect(analytics.trackMultipartFallback).toHaveBeenCalledWith('detour');
        });

        it('skips multipart for the rest of the session once a block is proved', () => {
            afterFailingWith(new CorsBlockedError('hopeless'));

            svc.uploadFileViaPresignedLink(sized(OVER)).subscribe().unsubscribe();

            expect(multipartUpload.upload).not.toHaveBeenCalled();
            expect(analytics.trackMultipartFallback).toHaveBeenCalledWith('memo');
        });

        it('memoizes an opt-out block the same way', () => {
            afterFailingWith(new CorsBlockedError('opted-out'));

            svc.uploadFileViaPresignedLink(sized(OVER)).subscribe().unsubscribe();

            expect(multipartUpload.upload).not.toHaveBeenCalled();
        });

        // The composite key is what stops one provider's verdict silencing multipart for a
        // same-named bucket on another connection.
        it('still attempts multipart for the same bucket name under a different connection', () => {
            afterFailingWith(new CorsBlockedError('hopeless'));

            const elsewhere = sized(OVER);
            elsewhere.storageDescriptor = { connectionId: 'other-cid', rootId: 'test-bucket' } as any;
            svc.uploadFileViaPresignedLink(elsewhere).subscribe().unsubscribe();

            expect(multipartUpload.upload).toHaveBeenCalled();
        });

        it('still attempts multipart for a different bucket on the same connection', () => {
            afterFailingWith(new CorsBlockedError('hopeless'));

            const other = sized(OVER);
            other.storageDescriptor = { connectionId: 'cid', rootId: 'other-bucket' } as any;
            svc.uploadFileViaPresignedLink(other).subscribe().unsubscribe();

            expect(multipartUpload.upload).toHaveBeenCalled();
        });

        // Above the cap there is no alternative, so a recorded verdict must not suppress the
        // attempt.
        it('still attempts multipart above the 5 GiB cap despite a recorded block', () => {
            afterFailingWith(new CorsBlockedError('hopeless'));

            svc.uploadFileViaPresignedLink(sized(MAX_SINGLE_PUT_BYTES + 1)).subscribe().unsubscribe();

            expect(multipartUpload.upload).toHaveBeenCalled();
        });

        it('falls back on an inferred block but does not record it', () => {
            afterFailingWith(new CorsBlockedError('inferred'));
            expect(s3BackendService.getInternalUploadPresignedLink).toHaveBeenCalled();

            svc.uploadFileViaPresignedLink(sized(OVER)).subscribe().unsubscribe();

            expect(multipartUpload.upload).toHaveBeenCalled();
        });

        // anyPartSucceeded was set, which means a part DID return a readable ETag — proof the
        // bucket is fine, not proof it is blocked.
        it('does not record a raw unreadable ETag', () => {
            afterFailingWith(new EtagUnreadableError());

            svc.uploadFileViaPresignedLink(sized(OVER)).subscribe().unsubscribe();

            expect(multipartUpload.upload).toHaveBeenCalled();
        });
    });

    // A batch's files start several at a time, so the first few all ask for the client
    // before any of them has it.
    describe('the batch client', () => {
        const batchClient = (file: UploadingFile): Promise<any> => (svc as any).batchClient(file);

        beforeEach(() => {
            credentialsStorageService.getS3.mockReturnValue(Promise.resolve({ connectionId: 'cid' } as any));
        });

        it('builds one client for files that ask before it is built', async () => {
            const client = { destroy: vi.fn() };
            s3ClientService.getS3Client.mockReturnValue(Promise.resolve(client as any));

            const clients = await Promise.all([batchClient(makeToUpload()), batchClient(makeToUpload()),
                batchClient(makeToUpload())]);

            expect(s3ClientService.getS3Client).toHaveBeenCalledTimes(1);
            expect(clients.every(each => each === client)).toBe(true);
        });

        it('builds again after a build failed, so a retry after a grant is not handed the failure', async () => {
            const client = { destroy: vi.fn() };
            s3ClientService.getS3Client.mockReturnValueOnce(Promise.reject(Object.assign(new TypeError('Failed to fetch'), { name: 'TypeError' }))).mockReturnValueOnce(Promise.resolve(client as any));

            await expect(batchClient(makeToUpload())).rejects.toThrow();

            expect(await batchClient(makeToUpload())).toBe(client);
            expect(s3ClientService.getS3Client).toHaveBeenCalledTimes(2);
        });

        it('destroys a client released while it was still being built', async () => {
            const client = { destroy: vi.fn() };
            let arrive!: (built: any) => void;
            s3ClientService.getS3Client.mockReturnValue(new Promise(resolve => arrive = resolve));

            const building = batchClient(makeToUpload());
            svc.releaseBatchClient('b1');
            arrive(client);
            await building;
            await Promise.resolve();

            expect(client.destroy).toHaveBeenCalledTimes(1);
        });
    });

    describe('uploadViaLocalS3Client', () => {

        // Test A — recovery wiring
        it('wraps uploadViaLocalS3Client through recoverByConnectionId', () => {
            const toUpload = makeToUpload();
            // recovery returns EMPTY so we don't run the actual Upload class —
            // we just assert the wiring.
            hostAccess.recoverByConnectionId.mockReturnValue(EMPTY);
            svc.uploadViaLocalS3Client(toUpload).subscribe().unsubscribe();
            expect(hostAccess.recoverByConnectionId).toHaveBeenCalledWith('cid', expect.any(Function));
        });

        // Test C — factory idempotency across invocations (retry-safe)
        it('factory inside recoverByConnectionId is idempotent across invocations (retry-safe)', () => new Promise<void>(resolve => {
            // Simulate retry: recoverByConnectionId invokes the factory TWICE.
            // The first call represents the CORS-fail path that triggers host-access
            // recovery; the second call is the retry after the grant.
            // If the factory were NOT idempotent (e.g. it deleted the cache on entry),
            // the second invocation would re-fetch credentials and reconstruct S3Client
            // unnecessarily — or worse, blow up. This test guards against that regression.
            let factoryCalls = 0;
            hostAccess.recoverByConnectionId.mockImplementation((cid: string, op: () => Observable<any>) => {
                const trackedOp = () => { factoryCalls++; return op(); };
                // First invocation: subscribe and immediately abandon (simulating
                // the pre-grant attempt that is discarded by the recovery flow).
                trackedOp().subscribe({ next: () => { }, error: () => { }, complete: () => { } });
                // Second invocation: return as the caller-visible observable.
                return trackedOp();
            });

            credentialsStorageService.getS3.mockReturnValue(Promise.resolve({
                connectionId: 'cid',
                bucket: 'test-bucket',
            } as any));
            s3ClientService.getS3Client.mockReturnValue(Promise.resolve({
                send: () => Promise.resolve({}),
                config: { region: 'us-east-1' },
                middlewareStack: { add: () => { } },
            } as any));

            const toUpload = makeToUpload();
            // Ensure cache starts empty so the full credentials path is exercised.
            delete (svc as any).s3Clients[toUpload.batchId];

            svc.uploadViaLocalS3Client(toUpload).subscribe({
                next: () => { },
                error: () => expect.fail('retry path should not error'),
                complete: () => {
                    // Factory invoked twice (the simulated retry): assert the contract.
                    expect(factoryCalls).toBe(2);
                    // Cache must hold the client built on the SECOND (retry) invocation —
                    // i.e. the factory remained idempotent: it didn't wipe the cache on entry.
                    expect((svc as any).s3Clients[toUpload.batchId]).toBeTruthy();
                    resolve();
                },
            });
        }));

        // Test B — non-connectivity Upload error completes via next+complete so the batch unsticks.
        // A non-connectivity error (e.g. EntityTooLarge, AccessDenied post-send) is NOT recoverable
        // by a permission prompt — there's nothing to grant. So the inner Observable preserves the
        // status:'error' row UX AND completes, allowing the upload lane to move on
        // to the next file.
        it('completes the inner Observable on a NON-connectivity Upload error so the upload lane moves on', () => new Promise<void>(resolve => {
            hostAccess.recoverByConnectionId.mockImplementation((cid: string, op: () => Observable<any>) => op());
            credentialsStorageService.getS3.mockReturnValue(Promise.resolve({
                connectionId: 'cid',
                bucket: 'test-bucket',
            } as any));
            // Reject with a NON-connectivity error — recovery can't help here, so the inner
            // Observable must complete cleanly to keep the batch moving.
            s3ClientService.getS3Client.mockReturnValue(Promise.resolve({
                send: () => Promise.reject(Object.assign(new Error('object too large'), { name: 'EntityTooLarge' })),
                config: { region: 'us-east-1' },
                middlewareStack: { add: () => { } },
            } as any));

            const toUpload = makeToUpload();
            delete (svc as any).s3Clients[toUpload.batchId];

            const events: any[] = [];
            svc.uploadViaLocalS3Client(toUpload).subscribe({
                next: (e) => events.push(e),
                error: () => {
                    throw new Error('non-connectivity errors must NOT propagate via observer.error — they go via next+complete to preserve the batch');
                },
                // observer.next followed by observer.complete is synchronous in the .catch
                // callstack, so the error event is always emitted before complete fires.
                complete: () => {
                    const errorEvent = events.find(e => e.status === 'error');
                    expect(errorEvent, 'expected a status:error next event before complete').toBeTruthy();
                    resolve();
                },
            });
        }));

        // The row's reason text and its Retry eligibility both come from this mapping,
        // so the event has to carry it — otherwise the row renders an empty reason.
        it('attaches a mapped uploadError to the error event on a non-connectivity failure', () => new Promise<void>(resolve => {
            hostAccess.recoverByConnectionId.mockImplementation((cid: string, op: () => Observable<any>) => op());
            credentialsStorageService.getS3.mockReturnValue(Promise.resolve({
                connectionId: 'cid',
                bucket: 'test-bucket',
            } as any));
            s3ClientService.getS3Client.mockReturnValue(Promise.resolve({
                send: () => Promise.reject(Object.assign(new Error('object too large'), { name: 'EntityTooLarge' })),
                config: { region: 'us-east-1' },
                middlewareStack: { add: () => { } },
            } as any));

            const toUpload = makeToUpload();
            delete (svc as any).s3Clients[toUpload.batchId];

            const events: any[] = [];
            svc.uploadViaLocalS3Client(toUpload).subscribe({
                next: (e) => events.push(e),
                error: () => expect.fail('a non-connectivity error must not propagate via observer.error'),
                complete: () => {
                    const errorEvent = events.find(e => e.status === 'error');
                    expect(errorEvent.uploadError.code).toBe('SIZE_REJECTED');
                    expect(errorEvent.uploadError.retryable).toBe(false);
                    expect(errorEvent.uploadError.message).toContain('too large by the server');
                    resolve();
                },
            });
        }));

        // Test D — connectivity Upload error propagates via observer.error so recoverMissingGrant
        // can catch it and open the priming dialog. This is the path that makes upload recovery
        // actually fire — Codex's P1 finding.
        //
        // BEFORE the fix: the .catch handler called next({status:'error'}) + complete() for ALL
        // errors, so the inner Observable completed successfully from recoverMissingGrant's
        // perspective. catchError never saw the connectivity error, no dialog opened, no retry.
        //
        // AFTER the fix: connectivity errors propagate via observer.error → recovery's catchError
        // fires → priming dialog opens → on grant, factory re-invokes (Test C confirms idempotency).
        // The upload lane is torn down on this code path, which is acceptable because
        // every queued file in the batch would hit the same CORS block anyway.
        it('emits observer.error on a connectivity Upload error so recoverMissingGrant can catch and prompt', () => new Promise<void>(resolve => {
            hostAccess.recoverByConnectionId.mockImplementation((cid: string, op: () => Observable<any>) => op());
            credentialsStorageService.getS3.mockReturnValue(Promise.resolve({
                connectionId: 'cid',
                bucket: 'test-bucket',
            } as any));
            // Reject with a CORS / connectivity error (the shape S3LocalService.handleTypeError
            // observes — TypeError from the browser fetch).
            s3ClientService.getS3Client.mockReturnValue(Promise.resolve({
                send: () => Promise.reject(Object.assign(new TypeError('Failed to fetch'), { name: 'TypeError' })),
                config: { region: 'us-east-1' },
                middlewareStack: { add: () => { } },
            } as any));

            const toUpload = makeToUpload();
            delete (svc as any).s3Clients[toUpload.batchId];

            const events: any[] = [];
            svc.uploadViaLocalS3Client(toUpload).subscribe({
                next: (e) => events.push(e),
                error: (err) => {
                    // Recovery's catchError sees this. The contract:
                    // - error propagated via observer.error (not next+complete);
                    // - original error preserved so isConnectivityError matches;
                    // - NO status:'error' next event (the dialog is the user-facing surface;
                    //   a stale error row in the progress UI would be redundant noise).
                    expect(err?.name).toBe('TypeError');
                    expect(events.find(e => e.status === 'error'), 'no status:error next should be emitted; observer.error replaces that path').toBeUndefined();
                    resolve();
                },
                complete: () => {
                    throw new Error('connectivity errors must NOT complete cleanly — they must propagate via observer.error so recoverMissingGrant can intercept');
                },
            });
        }));

    });
});
