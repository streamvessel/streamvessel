import type { MockedObject } from 'vitest';
import { TestBed, fakeAsync, tick } from '@angular/core/testing';
import { Observable, firstValueFrom, of, throwError } from 'rxjs';
import { MixedConnectionCopyService } from './mixed-connection-copy.service';
import { S3LocalService } from './extension/s3-local.service';
import { S3BackendService } from './backend/s3-backend.service';
import { MultipartPipelineService } from './multipart-pipeline.service';
import { ConnectionTypeEnum } from '../../service/dto/S3Connection';
import { ObjectMetadata } from '../../service/dto/ObjectMetadata';
import { S3Object } from '../../service/dto/s3-object';
import { HttpClient, HttpErrorResponse, HttpEventType, HttpRequest, HttpResponse } from '@angular/common/http';
import { MULTIPART_THRESHOLD_BYTES } from '../../service/multipart-plan';
import { SKIP_RETRY } from '../../../../interceptors/http-context-tokens';
import { PackagedOriginAccessService } from '../../../../service/packaged-origin-access.service';
import { spyObj } from '../../../../../testing/spy-obj';

const DEVICE = { connectionId: 'dev', rootId: 'device-bucket' } as any;
const ACCOUNT = { connectionId: 'acct', rootId: 'account-bucket' } as any;

const metadataOf = (base: Record<string, any>, over: Record<string, any>): ObjectMetadata => ({
    metadata: Object.entries({ ...base, ...over }).map(([key, value]) => ({ key, value })),
    userMetadata: [],
} as unknown as ObjectMetadata);

const deviceMetadata = (over: Record<string, any> = {}): ObjectMetadata => metadataOf({ ETag: '"e1"', ContentLength: 4096, ContentType: 'image/png' }, over);

const accountMetadata = (over: Record<string, any> = {}): ObjectMetadata => metadataOf({ etag: '"e1"', 'content-length': '4096', 'content-type': 'image/png' }, over);

const source = { key: 'a/photo.png', size: 4096 } as S3Object;

describe('MixedConnectionCopyService', () => {

    let service: MixedConnectionCopyService;
    let local: MockedObject<S3LocalService>;
    let backend: MockedObject<S3BackendService>;
    let pipeline: MockedObject<MultipartPipelineService>;
    let http: MockedObject<HttpClient>;
    let originAccess: MockedObject<PackagedOriginAccessService>;

    beforeEach(() => {
        local = spyObj<S3LocalService>('S3LocalService', ['getMetadata', 'readRange', 'uploadParts']);
        backend = spyObj<S3BackendService>('S3BackendService', ['getMetadata', 'saveObject', 'getInternalPresignedLink', 'createUploadLink']);
        // The tests below drive multipart, as against a backend without the upload-link route.
        backend.createUploadLink.mockReturnValue(throwError(() => new HttpErrorResponse({ status: 404, statusText: 'Not Found' })));
        pipeline = spyObj<MultipartPipelineService>('MultipartPipelineService', ['run']);
        http = spyObj<HttpClient>('HttpClient', ['get', 'request']);
        http.get.mockReturnValue(of(new Uint8Array(4096).buffer));
        originAccess = spyObj<PackagedOriginAccessService>('PackagedOriginAccessService', ['ensureForTransferUrl']);
        originAccess.ensureForTransferUrl.mockResolvedValue(true);

        local.getMetadata.mockReturnValue(of(deviceMetadata()));
        backend.getMetadata.mockReturnValue(of(accountMetadata()));
        local.uploadParts.mockReturnValue(of({ key: 'b/photo.png' } as S3Object));
        backend.saveObject.mockReturnValue(of({ key: 'b/photo.png' } as S3Object));
        backend.getInternalPresignedLink.mockReturnValue(of({ presignedLink: 'https://s3.example.com/obj?sig' }));
        pipeline.run.mockReturnValue(of({ key: 'b/photo.png' } as S3Object));
        local.readRange.mockReturnValue(of(new Blob([new Uint8Array([120])])));

        TestBed.configureTestingModule({
            providers: [
                MixedConnectionCopyService,
                { provide: S3LocalService, useValue: local },
                { provide: S3BackendService, useValue: backend },
                { provide: MultipartPipelineService, useValue: pipeline },
                { provide: HttpClient, useValue: http },
                { provide: PackagedOriginAccessService, useValue: originAccess },
            ]
        });
        service = TestBed.inject(MixedConnectionCopyService);
    });

    const copy = (from: any, fromType: any, to: any, toType: any, key = 'b/photo.png', onProgress?: (loaded: number) => void) => service.copy(from, fromType, source, to, toType, key, false, onProgress);

    describe('byte progress', () => {

        it('counts the parts the pipeline has written to the account', async () => {
            const reported: number[] = [];
            await firstValueFrom(copy(DEVICE, ConnectionTypeEnum.local, ACCOUNT, ConnectionTypeEnum.cloud, 'b/photo.png', loaded => reported.push(loaded)));

            const { onProgress } = vi.mocked(pipeline.run).mock.lastCall[0];
            onProgress!(1, 1000);
            onProgress!(2, 500);
            // A retried part restarts at zero and must not be counted twice.
            onProgress!(1, 1000);

            expect(reported).toEqual([1000, 1500, 1500]);
        });

        it('counts what the device upload has written', async () => {
            const reported: number[] = [];
            await firstValueFrom(copy(ACCOUNT, ConnectionTypeEnum.cloud, DEVICE, ConnectionTypeEnum.local, 'b/photo.png', loaded => reported.push(loaded)));

            const { onProgress } = vi.mocked(local.uploadParts).mock.lastCall[0];
            onProgress!(1, 2048);

            expect(reported).toEqual([2048]);
        });

        it('asks for no progress when the caller wants none', async () => {
            await firstValueFrom(copy(DEVICE, ConnectionTypeEnum.local, ACCOUNT, ConnectionTypeEnum.cloud));

            expect(vi.mocked(pipeline.run).mock.lastCall[0].onProgress).toBeFalsy();
        });
    });

    describe('device to account', () => {

        it('reads its parts from the device and writes them through the pipeline', async () => {
            await firstValueFrom(copy(DEVICE, ConnectionTypeEnum.local, ACCOUNT, ConnectionTypeEnum.cloud));

            const request = vi.mocked(pipeline.run).mock.lastCall[0];
            expect(request.scope).toBe(ACCOUNT);
            expect(request.key).toBe('b/photo.png');
            expect(request.size).toBe(4096);
            // The device shape is PascalCase and the backend's hyphenated; reading one only
            // drops the content type with no error anywhere.
            expect(request.attributes.contentType).toBe('image/png');

            // The pipeline re-reads a range on retry, so the source has to be readable by range.
            await firstValueFrom(request.body({ partNumber: 1, start: 0, end: 16 }));
            expect(local.readRange).toHaveBeenCalledWith(DEVICE, 'a/photo.png', { partNumber: 1, start: 0, end: 16 }, '"e1"');
        });

        describe('a small object', () => {
            const LINK = { url: 'https://acct.example.com/put?sig', headers: { 'content-type': 'image/png' } };

            beforeEach(() => {
                backend.createUploadLink.mockReturnValue(of(LINK));
                local.readRange.mockReturnValue(of(new Blob([new Uint8Array(4096)])));
                (http.request as any).mockReturnValue(of({ type: HttpEventType.UploadProgress, loaded: 2048, total: 4096 }, new HttpResponse({ status: 200 })));
            });

            it('writes it with one presigned PUT, not multipart', async () => {
                const reported: number[] = [];
                await firstValueFrom(copy(DEVICE, ConnectionTypeEnum.local, ACCOUNT, ConnectionTypeEnum.cloud, 'b/photo.png', loaded => reported.push(loaded)));

                expect(pipeline.run).not.toHaveBeenCalled();
                expect(backend.createUploadLink).toHaveBeenCalledTimes(1);
                expect(backend.createUploadLink).toHaveBeenCalledWith(ACCOUNT, 'b/photo.png', expect.objectContaining({ contentType: 'image/png' }));
                expect(local.readRange).toHaveBeenCalledTimes(1);
                expect(local.readRange).toHaveBeenCalledWith(DEVICE, 'a/photo.png', { partNumber: 1, start: 0, end: 4096 }, '"e1"');
                expect(http.request).toHaveBeenCalledTimes(1);
                const put = vi.mocked((http.request as any)).mock.lastCall[0] as HttpRequest<Blob>;
                expect(put.method).toBe('PUT');
                expect(put.url).toBe(LINK.url);
                expect(put.body instanceof Blob).toBe(true);
                expect(put.body!.size).toBe(4096);
                expect(put.headers.get('content-type')).toBe('image/png');
                expect(put.context.get(SKIP_RETRY)).toBe(true);
                expect(reported).toEqual([2048, 4096]);
            });

            it('gives the copy the level the link answered', async () => {
                backend.createUploadLink.mockReturnValue(of({ ...LINK, permission: 'WRITE' as const }));
                const written = await firstValueFrom(copy(DEVICE, ConnectionTypeEnum.local, ACCOUNT, ConnectionTypeEnum.cloud));
                expect(written.destinationObject.permission).toBe('WRITE');

                backend.createUploadLink.mockReturnValue(of({ ...LINK, permission: null }));
                const browseOnly = await firstValueFrom(copy(DEVICE, ConnectionTypeEnum.local, ACCOUNT, ConnectionTypeEnum.cloud));
                expect(browseOnly.destinationObject.permission).toBe('NONE');

                // A backend older than the field leaves it unset.
                backend.createUploadLink.mockReturnValue(of(LINK));
                const older = await firstValueFrom(copy(DEVICE, ConnectionTypeEnum.local, ACCOUNT, ConnectionTypeEnum.cloud));
                expect('permission' in older.destinationObject).toBe(false);
            });

            it('goes through multipart when the backend cannot sign the attributes', async () => {
                backend.createUploadLink.mockReturnValue(throwError(() => new HttpErrorResponse({ status: 400, statusText: 'Bad Request' })));

                await firstValueFrom(copy(DEVICE, ConnectionTypeEnum.local, ACCOUNT, ConnectionTypeEnum.cloud));

                expect(pipeline.run).toHaveBeenCalled();
                expect(http.request).not.toHaveBeenCalled();
            });

            const toAccount = (to = ACCOUNT) => copy(DEVICE, ConnectionTypeEnum.local, to, ConnectionTypeEnum.cloud);
            const refuse = (status: number) => (http.request as any).mockReturnValue(throwError(() => new HttpErrorResponse({ status, statusText: 'Refused' })));

            // A 403 on a reused link answers the same every time, so it is neither retried nor tried
            // again on that bucket once multipart got through.
            it('falls back to multipart on a 403, and skips the PUT on that bucket afterwards', fakeAsync(() => {
                refuse(403);
                let done = false;
                toAccount().subscribe(() => done = true);
                tick(5000);
                expect(http.request).toHaveBeenCalledTimes(1);
                expect(pipeline.run).toHaveBeenCalledTimes(1);
                expect(done).toBe(true);

                toAccount().subscribe();
                tick(5000);
                expect(http.request).toHaveBeenCalledTimes(1);
                expect(pipeline.run).toHaveBeenCalledTimes(2);

                // Another bucket of the same connection has CORS rules of its own.
                toAccount({ ...ACCOUNT, rootId: 'other-bucket' }).subscribe();
                tick(5000);
                expect(http.request).toHaveBeenCalledTimes(2);
            }));

            // Status 0 is a refused preflight or a dropped network alike: one blip must not cost the
            // rest of the session its fast path.
            it('skips the PUT after status 0 only once it repeats', fakeAsync(() => {
                refuse(0);
                toAccount().subscribe();
                tick(5000);
                expect(http.request).toHaveBeenCalledTimes(3);
                toAccount().subscribe();
                tick(5000);
                expect(http.request).toHaveBeenCalledTimes(6);
                toAccount().subscribe();
                tick(5000);
                expect(http.request).toHaveBeenCalledTimes(6);
                expect(pipeline.run).toHaveBeenCalledTimes(3);
            }));

            // A failed read of the source is not the storage refusing the PUT.
            it('does not fall back when the source read fails', fakeAsync(() => {
                local.readRange.mockReturnValue(throwError(() => new Error('read failed')));
                let failure: unknown;
                toAccount().subscribe({ error: error => failure = error });
                tick(5000);
                expect((failure as Error).message).toBe('read failed');
                expect(pipeline.run).not.toHaveBeenCalled();
            }));

            it('stops asking for an upload link once multipart worked without the route', async () => {
                backend.createUploadLink.mockReturnValue(throwError(() => new HttpErrorResponse({ status: 405, statusText: 'Method Not Allowed' })));

                await firstValueFrom(copy(DEVICE, ConnectionTypeEnum.local, ACCOUNT, ConnectionTypeEnum.cloud));
                await firstValueFrom(copy(DEVICE, ConnectionTypeEnum.local, ACCOUNT, ConnectionTypeEnum.cloud));

                expect(backend.createUploadLink).toHaveBeenCalledTimes(1);
                expect(pipeline.run).toHaveBeenCalledTimes(2);
            });

            // A refusal multipart shares (a permission, say) is no reason to stop trying the PUT.
            it('keeps the PUT when multipart fails as well', fakeAsync(() => {
                (http.request as any).mockReturnValue(throwError(() => new HttpErrorResponse({ status: 403, statusText: 'Forbidden' })));
                pipeline.run.mockReturnValue(throwError(() => new Error('denied')));

                toAccount().subscribe({ error: () => undefined });
                tick(5000);
                toAccount().subscribe({ error: () => undefined });
                tick(5000);

                expect(backend.createUploadLink).toHaveBeenCalledTimes(2);
            }));

            it('still uses multipart just above the threshold', async () => {
                local.getMetadata.mockReturnValue(of(deviceMetadata({ ContentLength: MULTIPART_THRESHOLD_BYTES + 1 })));

                await firstValueFrom(copy(DEVICE, ConnectionTypeEnum.local, ACCOUNT, ConnectionTypeEnum.cloud));

                expect(pipeline.run).toHaveBeenCalled();
                expect(vi.mocked(pipeline.run).mock.lastCall[0].size).toBe(MULTIPART_THRESHOLD_BYTES + 1);
                expect(backend.createUploadLink).not.toHaveBeenCalled();
            });
        });

        it('refuses an object too big for the account side before uploading anything', async () => {
            local.getMetadata.mockReturnValue(of(deviceMetadata({ ContentLength: 200 * 1024 ** 3 })));

            await expect(firstValueFrom(copy(DEVICE, ConnectionTypeEnum.local, ACCOUNT, ConnectionTypeEnum.cloud))).rejects.toThrowError(/156/);
            expect(pipeline.run).not.toHaveBeenCalled();
        });
    });

    describe('account to device', () => {
        const PART = { partNumber: 1, start: 0, end: 4096 };
        const request = () => vi.mocked(local.uploadParts).mock.lastCall[0];

        // One presigned link cannot carry an 18 GB transfer: a shared connection caps every
        // presign at an hour, and one long fetch dies with the first hiccup and resumes nothing.
        it('reads the account side in parts rather than as one long fetch', async () => {
            await firstValueFrom(copy(ACCOUNT, ConnectionTypeEnum.cloud, DEVICE, ConnectionTypeEnum.local));

            await firstValueFrom(request().body(PART));

            expect(http.get).toHaveBeenCalled();
            const options = vi.mocked(http.get).mock.lastCall[1] as any;
            expect(options.headers.get('Range')).toBe('bytes=0-4095');
            expect(options.headers.get('If-Match')).toBe('"e1"');
            // A blob part over 5 MiB is refused outright on a machine low on disk.
            expect(options.responseType).toBe('arraybuffer');
        });

        // Read as an ArrayBuffer (above), handed on as a Blob: see readToBlob for why.
        it('hands each part over as a Blob', async () => {
            http.get.mockReturnValue(of(new Uint8Array(4096).buffer));

            await firstValueFrom(copy(ACCOUNT, ConnectionTypeEnum.cloud, DEVICE, ConnectionTypeEnum.local));
            const part = await firstValueFrom(request().body(PART));

            expect(part instanceof Blob).toBe(true);
            expect((part as Blob).size).toBe(4096);
        });

        // The link is reused across a window of parts, so a read that fails because the link
        // went stale has to drop it — otherwise every later part fails the same way.
        it('asks for a new link after a part fails on the old one', async () => {
            http.get.mockReturnValueOnce(throwError(() => new Error('socket hang up'))).mockReturnValueOnce(of(new Uint8Array(4096).buffer));

            await firstValueFrom(copy(ACCOUNT, ConnectionTypeEnum.cloud, DEVICE, ConnectionTypeEnum.local));
            const bytes = await firstValueFrom(request().body(PART));

            expect((bytes as Blob).size).toBe(4096);
            expect(backend.getInternalPresignedLink).toHaveBeenCalledTimes(2);
        });

        // The interceptor would otherwise retry each part five times with backoff inside every
        // one of this service's own attempts, stalling a part for a minute and a half.
        it('leaves retrying a part to this service, not the interceptor', async () => {
            await firstValueFrom(copy(ACCOUNT, ConnectionTypeEnum.cloud, DEVICE, ConnectionTypeEnum.local));
            await firstValueFrom(request().body(PART));

            const options = vi.mocked(http.get).mock.lastCall[1] as any;
            expect(options.context.get(SKIP_RETRY)).toBe(true);
        });

        // The pipeline walks the object; this side only has to answer for the range it is asked.
        it('reads exactly the range of the part it is asked for', async () => {
            const partBytes = 16 * 1024 * 1024;
            backend.getMetadata.mockReturnValue(of(accountMetadata({ 'content-length': String(partBytes + 100) })));
            (http.get as any).mockImplementation((_url: string, options: any) => {
                const [from, to] = options.headers.get('Range').slice('bytes='.length).split('-');
                return of(new Uint8Array(Number(to) - Number(from) + 1).buffer);
            });

            await firstValueFrom(copy(ACCOUNT, ConnectionTypeEnum.cloud, DEVICE, ConnectionTypeEnum.local));
            const second = await firstValueFrom(request().body({ partNumber: 2, start: partBytes, end: partBytes + 100 }));

            expect((second as Blob).size).toBe(100);
            expect((vi.mocked(http.get).mock.lastCall[1] as any).headers.get('Range'))
                .toBe(`bytes=${partBytes}-${partBytes + 99}`);
            expect(request().size).toBe(partBytes + 100);
            expect(request().partSize).toBe(partBytes);
        });

        it('stops reading when the transfer is cancelled', async () => {
            let cancelled = false;
            (http.get as any).mockReturnValue(new Observable(() => () => { cancelled = true; }));

            await firstValueFrom(copy(ACCOUNT, ConnectionTypeEnum.cloud, DEVICE, ConnectionTypeEnum.local));
            const reading = request().body(PART).subscribe();
            // The host grant settles in a microtask; cancelling before the read has started
            // proves nothing.
            await new Promise(resolve => setTimeout(resolve, 0));
            reading.unsubscribe();

            expect(cancelled, 'the part in flight has to be dropped').toBe(true);
        });

        it('does not ask again for a host the user just declined', async () => {
            originAccess.ensureForTransferUrl.mockResolvedValue(false);

            await firstValueFrom(copy(ACCOUNT, ConnectionTypeEnum.cloud, DEVICE, ConnectionTypeEnum.local));
            await firstValueFrom(request().body(PART)).catch(() => undefined);

            expect(originAccess.ensureForTransferUrl).toHaveBeenCalledTimes(1);
        });

        it('writes onto the device with the size and attributes it read', async () => {
            await firstValueFrom(copy(ACCOUNT, ConnectionTypeEnum.cloud, DEVICE, ConnectionTypeEnum.local));

            expect(local.uploadParts).toHaveBeenCalledWith(expect.objectContaining({
                scope: DEVICE, key: 'b/photo.png', size: 4096, partSize: 16 * 1024 * 1024,
                attributes: expect.objectContaining({ contentType: 'image/png' }),
                onProgress: undefined,
            }));
        });

        it('takes an object up to the relay ceiling', async () => {
            backend.getMetadata.mockReturnValue(of(accountMetadata({ 'content-length': String(100 * 1024 ** 3) })));

            await firstValueFrom(copy(ACCOUNT, ConnectionTypeEnum.cloud, DEVICE, ConnectionTypeEnum.local));

            expect(local.uploadParts).toHaveBeenCalled();
        });
    });

    // The browser decodes on the way in, so the bytes would land under a header that no longer
    // describes them.
    it('refuses an object stored with a content encoding, either way', async () => {
        local.getMetadata.mockReturnValue(of(deviceMetadata({ ContentEncoding: 'gzip' })));

        await expect(firstValueFrom(copy(DEVICE, ConnectionTypeEnum.local, ACCOUNT, ConnectionTypeEnum.cloud))).rejects.toThrowError(/unpacks it|compressed/);
    });

    // A zero-byte object is not always a folder marker: empty.json is a file, and writing it
    // with no extension loses the type the source had.
    it('keeps the type of an empty file', async () => {
        local.getMetadata.mockReturnValue(of(deviceMetadata({ ContentLength: 0 })));

        await firstValueFrom(copy(DEVICE, ConnectionTypeEnum.local, ACCOUNT, ConnectionTypeEnum.cloud, 'b/empty.json'));

        expect(backend.saveObject).toHaveBeenCalledWith(ACCOUNT, 'b/empty.json', '', 'json');
    });

    it('writes a folder marker without a transfer at all', async () => {
        local.getMetadata.mockReturnValue(of(deviceMetadata({ ContentLength: 0 })));

        await firstValueFrom(copy(DEVICE, ConnectionTypeEnum.local, ACCOUNT, ConnectionTypeEnum.cloud, 'b/folder/'));

        expect(backend.saveObject).toHaveBeenCalledWith(ACCOUNT, 'b/folder/', '', '');
        expect(pipeline.run).not.toHaveBeenCalled();
    });

    // Not knowing the size is not the same as knowing it is zero: the folder-marker branch
    // would write a real file as an empty one and call it copied.
    it('refuses rather than writing an empty object when the size is unreadable', async () => {
        local.getMetadata.mockReturnValue(of(metadataOf({ ETag: '"e1"' }, {})));

        await expect(firstValueFrom(service.copy(DEVICE, ConnectionTypeEnum.local, { key: 'a/photo.png' } as S3Object, ACCOUNT, ConnectionTypeEnum.cloud, 'b/photo.png'))).rejects.toThrowError(/size/);
        expect(backend.saveObject).not.toHaveBeenCalled();
    });

    it('refuses when the source has no ETag to pin the parts to', async () => {
        local.getMetadata.mockReturnValue(of(metadataOf({ ContentLength: 4096 }, {})));

        await expect(firstValueFrom(copy(DEVICE, ConnectionTypeEnum.local, ACCOUNT, ConnectionTypeEnum.cloud))).rejects.toThrowError(/ETag/);
        expect(pipeline.run).not.toHaveBeenCalled();
    });

    it('refuses an object too big to hold on the way onto this device', async () => {
        backend.getMetadata.mockReturnValue(of(accountMetadata({ 'content-length': String(400 * 1024 ** 3) })));

        await expect(firstValueFrom(copy(ACCOUNT, ConnectionTypeEnum.cloud, DEVICE, ConnectionTypeEnum.local))).rejects.toThrowError(/156 GiB at most/);
        expect(local.uploadParts).not.toHaveBeenCalled();
    });
});
