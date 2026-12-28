import { Injectable } from '@angular/core';
import { concat, defer, from, Observable, of, timer } from 'rxjs';
import { finalize, map, mergeMap, retry, switchMap, tap, toArray } from 'rxjs/operators';
import { HostGrantDeniedError } from '../../../../service/client-token';
import {
    EtagUnreadableError, PresignMismatchError, SourceChangedError,
} from '../../service/multipart-errors';
import { partNumberWindows, sliceRange } from '../../service/multipart-plan';
import { CompletedPart, MultipartTransferRequest, PresignedPart } from '../../service/dto/multipart';
import { S3Object } from '../../service/dto/s3-object';
import { MultipartTransport } from './multipart-transport';
import { InFlightUploadsService } from '../../service/in-flight-uploads.service';

export const PART_ATTEMPTS = 3;
export const PART_RETRY_BASE_MS = 500;

/** S3 assembles exactly the parts the manifest lists, so an unnoticed gap here is a truncated
 *  object with no error anywhere. */
function requireExactly(parts: PresignedPart[], partNumbers: number[]): PresignedPart[] {
    const returned = new Set((parts ?? []).map(part => part?.partNumber));
    if (returned.size !== partNumbers.length || !partNumbers.every(n => returned.has(n))) {
        throw new PresignMismatchError();
    }
    return parts;
}

/**
 * One multipart upload, whichever wire carries it: the plan, the windows, the concurrency,
 * the per-part retry and the manifest live here; the transport sends the requests.
 */
@Injectable({ providedIn: 'root' })
export class MultipartPipelineService {

    constructor(private inFlight: InFlightUploadsService) {
    }

    /** Each subscription owns its uploadId, registers it while open, and aborts it on teardown. */
    run(request: MultipartTransferRequest, transport: MultipartTransport): Observable<S3Object> {
        return defer(() => {
            let openedUploadId: string | null = null;
            let pendingUploadId: string | null = null;
            const count = Math.ceil(request.size / request.partSize);
            request.onPlanned?.(count);
            return transport.create(request.scope, request.key, request.attributes).pipe(
                tap(uploadId => {
                    openedUploadId = uploadId;
                    pendingUploadId = uploadId;
                    this.inFlight.add(request.scope, uploadId);
                }),
                switchMap(uploadId => this.transferAllWindows(request, transport, uploadId, count)),
                tap(() => pendingUploadId = null),
                finalize(() => {
                    if (openedUploadId) {
                        this.inFlight.remove(request.scope, openedUploadId);
                    }
                    if (pendingUploadId) {
                        transport.abort(request.scope, request.key, pendingUploadId)
                            .subscribe({ error: () => undefined });
                    }
                }),
            );
        });
    }

    private transferAllWindows(request: MultipartTransferRequest, transport: MultipartTransport,
                               uploadId: string, count: number): Observable<S3Object> {
        const windows = partNumberWindows(count)
            .map(partNumbers => this.transferWindow(request, transport, uploadId, partNumbers));
        return concat(...windows).pipe(
            toArray(),
            map(collected => collected.flat().sort((a, b) => a.partNumber - b.partNumber)),
            switchMap(parts => transport.complete(
                request.scope, request.key, uploadId, parts, request.size)),
        );
    }

    private transferWindow(request: MultipartTransferRequest, transport: MultipartTransport,
                           uploadId: string, partNumbers: number[]): Observable<CompletedPart[]> {
        return transport.prepare(request.scope, request.key, uploadId, partNumbers).pipe(
            map(parts => requireExactly(parts, partNumbers)),
            switchMap(parts => from(parts).pipe(
                mergeMap(part => this.transferPart(request, transport, uploadId, part),
                    request.concurrency),
                toArray(),
            )),
        );
    }

    private transferPart(request: MultipartTransferRequest, transport: MultipartTransport,
                         uploadId: string, part: PresignedPart): Observable<CompletedPart> {
        const { start, end } = sliceRange(part.partNumber, request.partSize, request.size);
        const range = { partNumber: part.partNumber, start, end };
        let current = part;
        const body = request.body ? defer(() => request.body!(range)) : of(undefined);
        return body.pipe(
            switchMap(partBody => transport.put(request.scope, request.key, uploadId, current, partBody,
                range, loaded => request.onProgress?.(part.partNumber, loaded))),
            tap(() => {
                request.onPartSucceeded?.();
                // Final bump — the last progress report can fall short of the part size.
                request.onProgress?.(part.partNumber, end - start);
            }),
            retry({
                count: PART_ATTEMPTS - 1,
                delay: (error, attempt) => {
                    if (error instanceof EtagUnreadableError || error instanceof SourceChangedError
                        || error instanceof HostGrantDeniedError) {
                        throw error;
                    }
                    // Re-prepare rather than replay — the likeliest cause is an expired URL.
                    return timer(PART_RETRY_BASE_MS * Math.pow(2, attempt - 1)).pipe(
                        switchMap(() => transport.prepare(
                            request.scope, request.key, uploadId, [part.partNumber])),
                        map(fresh => requireExactly(fresh, [part.partNumber])),
                        tap(fresh => current = fresh[0]),
                    );
                },
            }),
        );
    }
}
