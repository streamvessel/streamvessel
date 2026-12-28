import { Injectable, NgZone } from '@angular/core';
import { defer, merge, Observable, of, Subject, throwError } from 'rxjs';
import { catchError, map, switchMap, tap } from 'rxjs/operators';
import { tallyParts, UploadingFile } from '../../service/dto/uploading-file';
import { DynamicS3ConnectionService } from '../../service/dynamic-s3-connection.service';
import { UploadProgressEvent } from '../../file-actions/file-upload/file-upload-processor/UploadProgressData';
import {
    CorsBlockedError, EtagUnreadableError, isCorsShaped, isPreflightShaped,
} from '../../service/multipart-errors';
import { corsVerdict, CorsVerdict, outcomeFor } from '../../common/cors-remedy/cors-verdict';
import { PART_CONCURRENCY, planParts } from '../../service/multipart-plan';
import { MultipartPipelineService } from './multipart-pipeline.service';
import { PresignedMultipartTransport } from './backend/presigned-multipart-transport';
import { inSubscribersZone } from '../../../../utils/zone';
import { reportReadings, UploadOutcome, UploadProgress } from '../upload-progress';
import { countPartBytes } from '../../service/bytes-moved';

interface UploadState {
    repaired: boolean;
    /** Set by the first part to return a readable ETag, which proves CORS is not the problem. */
    anyPartSucceeded: boolean;
}

@Injectable({ providedIn: 'root' })
export class MultipartUploadService {

    constructor(private connections: DynamicS3ConnectionService,
                private pipeline: MultipartPipelineService,
                private presigned: PresignedMultipartTransport,
                private zone: NgZone) {
    }

    upload(file: UploadingFile, onProgress?: UploadProgress): Observable<UploadOutcome> {
        // Per subscription, not per call: a second subscriber would otherwise inherit `repaired`
        // from the first and never abort on cancel.
        return defer(() => {
            const state: UploadState = { repaired: false, anyPartSucceeded: false };
            return this.runOnce(file, state, onProgress).pipe(
                catchError(error => this.repairCorsAndRetry(file, state, error, onProgress)),
            );
        });
    }

    /**
     * A stale rule shows up on the first part as an unreadable ETag or as a blocked preflight, and
     * only the first is unambiguous — status 0 is equally plain network loss. So the escalation
     * turns on whether the CORS write itself succeeded, which proves the network is up.
     */
    private repairCorsAndRetry(file: UploadingFile, state: UploadState, error: unknown,
                               onProgress?: UploadProgress): Observable<UploadOutcome> {
        // A readable ETag anywhere proves the rule is not the problem, so a later failure must
        // not abort the uploaded parts, rewrite the bucket policy and restart from byte 0.
        if (state.repaired || state.anyPartSucceeded || !isCorsShaped(error)) {
            return throwError(() => error);
        }
        state.repaired = true;

        // Only an unreadable ETag proves the bytes arrived and the header was absent. A status-0
        // original is equally plain network loss, so no verdict drawn from it may be recorded.
        const proved = error instanceof EtagUnreadableError;

        return this.writeCorsRule(file, error, proved).pipe(
            switchMap(verdict => {
                if (verdict === 'hopeless') {
                    return throwError(() => new CorsBlockedError(proved ? 'hopeless' : 'inferred'));
                }
                return defer(() => this.runOnce(file, state, onProgress)).pipe(
                    catchError(second => throwError(
                        () => this.escalate(second, error, verdict === 'written'))),
                );
            }),
        );
    }

    private writeCorsRule(file: UploadingFile, error: unknown,
                          proved: boolean): Observable<CorsVerdict> {
        const { connectionId, rootId: bucket } = file.storageDescriptor;
        return this.connections.getConnection(connectionId).pipe(
            // An unreachable backend explains a status-0 part at least as well as CORS does, so
            // rethrowing the original keeps the failure retryable.
            catchError(() => throwError(() => error)),
            switchMap(connection => {
                if (connection?.corsAllowed === false) {
                    return throwError(() => new CorsBlockedError(proved ? 'opted-out' : 'inferred'));
                }
                return this.connections.setCorsForAllBuckets(connectionId).pipe(
                    // 'hopeless': a restart is wasted. 'unverified': the escalation keeps the failure retryable.
                    map(outcomes => corsVerdict(outcomeFor(outcomes, bucket))),
                    catchError(() => of<CorsVerdict>('unverified')),
                );
            }),
        );
    }

    private escalate(second: unknown, original: unknown, corsWritten: boolean): unknown {
        if (second instanceof EtagUnreadableError) {
            return new CorsBlockedError('hopeless');
        }
        if (isPreflightShaped(second) && corsWritten) {
            return new CorsBlockedError('inferred');
        }
        return isCorsShaped(second) ? original : second;
    }

    private runOnce(file: UploadingFile, state: UploadState, onProgress?: UploadProgress): Observable<UploadOutcome> {
        const blob = file.fileHandle.file;
        const { partSize } = planParts(blob.size);
        const progress$ = new Subject<number>();
        const tally = tallyParts(file);

        const transfer$ = this.pipeline.run({
            scope: file.storageDescriptor,
            key: file.key,
            size: blob.size,
            partSize,
            concurrency: PART_CONCURRENCY,
            attributes: { contentType: blob.type || undefined },
            body: range => of(blob.slice(range.start, range.end)),
            onProgress: countPartBytes(sum => progress$.next(sum)),
            onPlanned: tally.onPlanned,
            onPartSucceeded: () => {
                state.anyPartSucceeded = true;
                tally.onPartSucceeded();
            },
        }, this.presigned).pipe(
            tap({ next: () => progress$.complete(), error: () => progress$.complete() }),
            map(() => ({ status: 'completed', uploadingFile: file } as UploadProgressEvent)),
        );

        const reported$ = progress$.pipe(map(sum => ({
            status: 'uploading', loaded: sum, total: blob.size, uploadingFile: file,
        } as UploadProgressEvent)));

        // The pipeline raises each part's progress outside the Angular zone, and the readings
        // are reported out there: at most one per window, none after the outcome. Only the
        // outcome goes on, to the caller's zone.
        return merge(reported$, transfer$).pipe(reportReadings(onProgress), inSubscribersZone(this.zone));
    }
}
