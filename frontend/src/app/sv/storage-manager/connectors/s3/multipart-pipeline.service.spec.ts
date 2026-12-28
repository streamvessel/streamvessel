import { fakeAsync, tick } from '@angular/core/testing';
import { Observable, of, throwError } from 'rxjs';
import { MultipartPipelineService } from './multipart-pipeline.service';
import { MultipartTransport } from './multipart-transport';
import { PresignMismatchError, SourceChangedError } from '../../service/multipart-errors';
import { CompletedPart, MultipartTransferRequest, PresignedPart } from '../../service/dto/multipart';
import { InFlightUploadsService } from '../../service/in-flight-uploads.service';

const SCOPE = { connectionId: 'c1', rootId: 'bucket' } as any;

/** A transport that records what the pipeline asked of it and answers at once. */
function fakeTransport(over: Partial<MultipartTransport> = {}) {
    const log: string[] = [];
    const transport: MultipartTransport = {
        create: () => { log.push('create'); return of('u-1'); },
        prepare: (_s, _k, _u, numbers) => { log.push(`prepare ${numbers[0]}-${numbers[numbers.length - 1]}`); return of(numbers.map(partNumber => ({ partNumber, url: '' }))); },
        put: (_s, _k, _u, part) => { log.push(`put ${part.partNumber}`); return of({ partNumber: part.partNumber, eTag: `"p${part.partNumber}"` }); },
        complete: (_s, _k, _u, parts, size) => { log.push(`complete ${parts.length}`); return of({ bucket: 'bucket', key: 'k', size, lastModified: '' }); },
        abort: () => { log.push('abort'); return of(undefined); },
        ...over,
    };
    return { transport, log };
}

function request(size: number, partSize = 1, concurrency = 3): MultipartTransferRequest {
    return { scope: SCOPE, key: 'k', size, partSize, concurrency, body: () => of(new Blob([])) };
}

describe('MultipartPipelineService', () => {
    let inFlight: InFlightUploadsService;
    let pipeline: MultipartPipelineService;

    beforeEach(() => {
        inFlight = new InFlightUploadsService();
        pipeline = new MultipartPipelineService(inFlight);
    });

    it('prepares parts in windows of 100 and completes with every part exactly once, in order', () => {
        let manifest: CompletedPart[] = [];
        const prepared: number[][] = [];
        const { transport } = fakeTransport({
            complete: (_s, _k, _u, parts) => { manifest = parts; return of({} as any); },
            put: (_s, _k, _u, part) => of({ partNumber: part.partNumber, eTag: `"p${part.partNumber}"` }),
            // Prepared in reverse, so the manifest is sorted by the pipeline or not at all.
            prepare: (_s, _k, _u, numbers) => { prepared.push(numbers); return of(numbers.map(partNumber => ({ partNumber, url: '' })).reverse()); },
        });

        pipeline.run(request(150), transport).subscribe();

        expect(prepared.map(w => [w[0], w[w.length - 1]])).toEqual([[1, 100], [101, 150]]);
        expect(manifest.map(p => p.partNumber)).toEqual(Array.from({ length: 150 }, (_, i) => i + 1));
    });

    // S3 assembles exactly the parts the manifest lists, so a short window would become a
    // truncated object with every status green.
    it('refuses a window that came back short, and aborts the upload it opened', () => {
        const { transport, log } = fakeTransport({
            prepare: (_s, _k, _u, numbers) => of(numbers.slice(1).map(partNumber => ({ partNumber, url: '' }))),
        });
        let failure: unknown;

        pipeline.run(request(3), transport).subscribe({ error: err => failure = err });

        expect(failure).toBeInstanceOf(PresignMismatchError);
        expect(log).toContain('abort');
    });

    it('retries a failed part after preparing it afresh', fakeAsync(() => {
        let attempts = 0;
        const { transport, log } = fakeTransport({
            put: (_s, _k, _u, part) => ++attempts === 1
                ? throwError(() => new Error('expired'))
                : of({ partNumber: part.partNumber, eTag: `"p${part.partNumber}"` }),
        });
        let result: unknown;

        pipeline.run(request(1), transport).subscribe(value => result = value);
        tick(1000);

        expect(result).toBeDefined();
        expect(log.filter(entry => entry === 'prepare 1-1').length).toBe(2);
        expect(log).not.toContain('abort');
    }));

    it('does not retry a source that changed under the part', fakeAsync(() => {
        let attempts = 0;
        const { transport } = fakeTransport({ put: () => { attempts++; return throwError(() => new SourceChangedError()); } });
        let failure: unknown;

        pipeline.run(request(1), transport).subscribe({ error: err => failure = err });
        tick(5000);

        expect(failure).toBeInstanceOf(SourceChangedError);
        expect(attempts).toBe(1);
    }));

    it('aborts an upload torn down before it completed', () => {
        const { transport, log } = fakeTransport({ put: () => new Observable<CompletedPart>(() => undefined) });

        pipeline.run(request(1), transport).subscribe().unsubscribe();

        expect(log).toContain('abort');
    });

    it('hands the transport the part range it planned, and counts it once it landed', () => {
        const { transport } = fakeTransport();
        const ranges: [
            number,
            number
        ][] = [];
        const progress: [
            number,
            number
        ][] = [];
        const req: MultipartTransferRequest = {
            ...request(5, 2), body: range => { ranges.push([range.start, range.end]); return of(new Blob([])); },
            onProgress: (part, loaded) => progress.push([part, loaded]),
        };

        pipeline.run(req, transport).subscribe();

        expect(ranges).toEqual([[0, 2], [2, 4], [4, 5]]);
        expect(progress).toEqual([[1, 2], [2, 2], [3, 1]]);
    });

    it('announces its part count before it opens the upload', () => {
        const { transport, log } = fakeTransport();
        const req: MultipartTransferRequest = { ...request(5, 2), onPlanned: count => log.push(`planned ${count}`) };

        pipeline.run(req, transport).subscribe();

        expect(log.slice(0, 2)).toEqual(['planned 3', 'create']);
    });

    it('prepares only the parts it was asked for on a retry', fakeAsync(() => {
        const prepared: PresignedPart[][] = [];
        let attempts = 0;
        const { transport } = fakeTransport({
            prepare: (_s, _k, _u, numbers) => { const parts = numbers.map(partNumber => ({ partNumber, url: `v${prepared.length}` })); prepared.push(parts); return of(parts); },
            put: (_s, _k, _u, part) => ++attempts === 2 && part.url === 'v0'
                ? throwError(() => new Error('expired'))
                : of({ partNumber: part.partNumber, eTag: '"p"' }),
        });

        pipeline.run(request(2, 1, 1), transport).subscribe();
        tick(1000);

        expect(prepared.map(w => w.map(p => p.partNumber))).toEqual([[1, 2], [2]]);
    }));

    it('registers the upload id while it runs and forgets it on completion', () => {
        const seen: boolean[] = [];
        const { transport } = fakeTransport({
            put: (_s, _k, _u, part) => { seen.push(inFlight.has(SCOPE, 'u-1')); return of({ partNumber: part.partNumber, eTag: '"p"' }); },
        });

        pipeline.run(request(1), transport).subscribe();

        expect(seen).toEqual([true]);
        expect(inFlight.has(SCOPE, 'u-1')).toBe(false);
    });

    it('forgets the upload id when the upload errors', () => {
        const { transport } = fakeTransport({ put: () => throwError(() => new SourceChangedError()) });

        pipeline.run(request(1), transport).subscribe({ error: () => undefined });

        expect(inFlight.has(SCOPE, 'u-1')).toBe(false);
    });

    it('forgets the upload id when torn down mid-flight', () => {
        const { transport } = fakeTransport({ put: () => new Observable<CompletedPart>(() => undefined) });

        const subscription = pipeline.run(request(1), transport).subscribe();
        expect(inFlight.has(SCOPE, 'u-1')).toBe(true);
        subscription.unsubscribe();

        expect(inFlight.has(SCOPE, 'u-1')).toBe(false);
    });
});
