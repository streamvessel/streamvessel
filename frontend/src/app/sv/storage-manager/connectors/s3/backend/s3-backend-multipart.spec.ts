import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { S3BackendService } from './s3-backend.service';
import { PackagedOriginAccessService } from '../../../../../service/packaged-origin-access.service';

const ALWAYS_GRANTED = { provide: PackagedOriginAccessService, useValue: { ensureForTransferUrl: () => Promise.resolve(true) } };

describe('S3BackendService multipart', () => {
    let service: S3BackendService;
    let http: HttpTestingController;
    const sd = { connectionId: 'c1', rootId: 'b1' } as any;

    beforeEach(() => {
        TestBed.configureTestingModule({
            imports: [HttpClientTestingModule],
            providers: [S3BackendService, ALWAYS_GRANTED],
        });
        service = TestBed.inject(S3BackendService);
        http = TestBed.inject(HttpTestingController);
    });

    afterEach(() => http.verify());

    it('creates an upload and returns the id', () => new Promise<void>(resolve => {
        service.createMultipartUpload(sd, 'a/b.bin', { contentType: 'video/mp4' }).subscribe(uploadId => {
            expect(uploadId).toBe('u-1');
            resolve();
        });

        const req = http.expectOne(r => r.url.endsWith('/object/multipart') && r.method === 'POST');
        expect(req.request.params.get('connectionId')).toBe('c1');
        expect(req.request.params.get('bucket')).toBe('b1');
        expect(req.request.params.get('key')).toBe('a/b.bin');
        expect(req.request.body).toEqual({ contentType: 'video/mp4' });
        req.flush({ uploadId: 'u-1' });
    }));

    it('sends part numbers in the body and the upload id as a query parameter', () => new Promise<void>(resolve => {
        service.presignUploadParts(sd, 'a/b.bin', 'u-1', [1, 2]).subscribe(parts => {
            expect(parts).toEqual([{ partNumber: 1, url: 'http://s3/1' }, { partNumber: 2, url: 'http://s3/2' }]);
            resolve();
        });

        const req = http.expectOne(r => r.url.endsWith('/object/multipart/parts'));
        expect(req.request.params.get('uploadId')).toBe('u-1');
        expect(req.request.body).toEqual({ partNumbers: [1, 2] });
        req.flush({ parts: [{ partNumber: 1, url: 'http://s3/1' }, { partNumber: 2, url: 'http://s3/2' }] });
    }));

    // The backend pins this wire name with @JsonProperty; `etag` or `ETag` would bind to null
    // and fail the whole upload after every byte was sent.
    it('sends the completion manifest with the eTag field name the backend expects', () => new Promise<void>(resolve => {
        const manifest = [{ partNumber: 1, eTag: '"abc"' }];
        service.completeMultipartUpload(sd, 'a/b.bin', 'u-1', manifest).subscribe(() => resolve());

        const req = http.expectOne(r => r.url.endsWith('/object/multipart/complete'));
        expect(req.request.params.get('uploadId')).toBe('u-1');
        expect(req.request.body).toEqual({ parts: [{ partNumber: 1, eTag: '"abc"' }] });
        req.flush({ bucket: 'b1', key: 'a/b.bin', size: 10, lastModified: '' });
    }));

    it('aborts with DELETE and the upload id', () => new Promise<void>(resolve => {
        service.abortMultipartUpload(sd, 'a/b.bin', 'u-1').subscribe(() => resolve());

        const req = http.expectOne(r => r.url.endsWith('/object/multipart') && r.method === 'DELETE');
        expect(req.request.params.get('uploadId')).toBe('u-1');
        req.flush(null, { status: 204, statusText: 'No Content' });
    }));

    it('lists unfinished uploads by connection and bucket, with the prefix only when scoped', () => new Promise<void>(resolve => {
        const scoped = { connectionId: 'c1', rootId: 'b1', rootPrefix: 'team' } as any;
        service.listUnfinishedUploads(scoped).subscribe(uploads => {
            expect(uploads).toEqual([{ bucket: 'b1', key: 'team/a.bin', uploadId: 'u-1', initiated: '2026-09-01T00:00:00Z' }]);
            service.listUnfinishedUploads(sd).subscribe(() => resolve());
            const bare = http.expectOne(r => r.url.endsWith('/object/multipart/uploads') && r.method === 'GET');
            expect(bare.request.params.has('prefix')).toBe(false);
            bare.flush([]);
        });

        const req = http.expectOne(r => r.url.endsWith('/object/multipart/uploads') && r.method === 'GET');
        expect(req.request.params.get('connectionId')).toBe('c1');
        expect(req.request.params.get('bucket')).toBe('b1');
        // scopeRoot normalises the trailing slash; the wire carries the normalised form.
        expect(req.request.params.get('prefix')).toBe('team/');
        expect(req.request.params.has('rootPrefix')).toBe(false);
        req.flush([{ bucket: 'b1', key: 'team/a.bin', uploadId: 'u-1', initiated: '2026-09-01T00:00:00Z' }]);
    }));

    it('measures one upload by key and upload id', () => new Promise<void>(resolve => {
        service.measureUnfinishedUpload(sd, 'a/b.bin', 'u-1').subscribe(parts => {
            expect(parts).toEqual({ partCount: 2, bytes: 64, lastPartAt: '2026-09-02T00:00:00Z' });
            resolve();
        });

        const req = http.expectOne(r => r.url.endsWith('/object/multipart/uploads/parts') && r.method === 'GET');
        expect(req.request.params.get('key')).toBe('a/b.bin');
        expect(req.request.params.get('uploadId')).toBe('u-1');
        req.flush({ partCount: 2, bytes: 64, lastPartAt: '2026-09-02T00:00:00Z' });
    }));
});
