import { Injectable, NgZone } from '@angular/core';
import {
    HttpClient, HttpContext, HttpErrorResponse, HttpEventType, HttpHeaders, HttpRequest, HttpResponse,
} from '@angular/common/http';
import { defer, Observable, of, throwError, timer } from 'rxjs';
import { catchError, filter, map, retry, switchMap, tap } from 'rxjs/operators';
import { S3BackendService } from './s3-backend.service';
import { MultipartTransport } from '../multipart-transport';
import { SKIP_RETRY } from '../../../../../interceptors/http-context-tokens';
import { EtagUnreadableError, SourceChangedError } from '../../../service/multipart-errors';
import {
    CompletedPart, MultipartTransferRequest, ObjectAttributes, PartBody, PartRange, PresignedPart, UploadLink,
} from '../../../service/dto/multipart';
import { MULTIPART_THRESHOLD_BYTES } from '../../../service/multipart-plan';
import { MultipartPipelineService, PART_ATTEMPTS, PART_RETRY_BASE_MS } from '../multipart-pipeline.service';
import { HostGrantDeniedError } from '../../../../../service/client-token';
import { ConnectionScope } from '../../../common/connection-scope';
import { S3Object } from '../../../service/dto/s3-object';
import { PackagedOriginAccessService, transferHostLabel, whenGranted } from '../../../../../service/packaged-origin-access.service';
import { outsideZone } from '../../../../../utils/zone';

/** The web bundle's wire: the backend opens, presigns and completes; the browser PUTs the parts. */
@Injectable({ providedIn: 'root' })
export class PresignedMultipartTransport implements MultipartTransport {

    constructor(private http: HttpClient, private backend: S3BackendService,
                private originAccess: PackagedOriginAccessService, private zone: NgZone) {
    }

    create(scope: ConnectionScope, key: string, attributes?: ObjectAttributes): Observable<string> {
        return this.backend.createMultipartUpload(scope, key, attributes);
    }

    prepare(scope: ConnectionScope, key: string, uploadId: string,
            partNumbers: number[]): Observable<PresignedPart[]> {
        return this.backend.presignUploadParts(scope, key, uploadId, partNumbers).pipe(
            switchMap(parts => parts?.length
                ? whenGranted(transferHostLabel(parts[0].url),
                    this.originAccess.ensureForTransferUrl(parts[0].url), parts)
                : of(parts)),
        );
    }

    put(_scope: ConnectionScope, _key: string, _uploadId: string, part: PresignedPart, body: PartBody,
        _range: PartRange, onProgress?: (loaded: number) => void): Observable<CompletedPart> {
        return this.send(part.url, body, onProgress).pipe(
            map(response => {
                const eTag = part.eTag ?? response.headers.get('ETag');
                if (!eTag) {
                    throw new EtagUnreadableError();
                }
                return { partNumber: part.partNumber, eTag };
            }),
        );
    }

    /** The whole object in one PUT, with exactly the headers signed into the link. A refusal from
     *  the storage itself arrives as SinglePutRefused, apart from a failed read of the body. */
    putWhole(link: UploadLink, body: PartBody, onProgress?: (loaded: number) => void): Observable<void> {
        return whenGranted(transferHostLabel(link.url), this.originAccess.ensureForTransferUrl(link.url), link.url).pipe(
            switchMap(url => this.send(url, body, onProgress, link.headers)),
            map(() => undefined),
            catchError(error => throwError(() => error instanceof HttpErrorResponse
                && (error.status === 0 || error.status === 403) ? new SinglePutRefused(error) : error)),
        );
    }

    private send(url: string, body: PartBody, onProgress?: (loaded: number) => void,
                 headers?: Record<string, string>): Observable<HttpResponse<unknown>> {
        // SKIP_RETRY: RetryInterceptor would otherwise replay a whole part body five times on a
        // 5xx, and burn ~31s of backoff on a status-0 part before the self-heal could see it.
        return this.http.request(new HttpRequest('PUT', url, body, {
            headers: new HttpHeaders(headers ?? {}),
            reportProgress: true,
            context: new HttpContext().set(SKIP_RETRY, true),
        })).pipe(
            tap(event => {
                if (event.type === HttpEventType.UploadProgress) {
                    onProgress?.(event.loaded);
                }
            }),
            filter((event): event is HttpResponse<unknown> => event.type === HttpEventType.Response),
            // A PUT reports progress many times a second, and Zone.js would answer each report
            // with a change detection pass. Only the finished request comes back in.
            outsideZone(this.zone),
        );
    }

    /**
     * Where this session writes small objects through multipart only, recorded once multipart has
     * succeeded there, so a refusal multipart shares (a missing object, a permission) turns nothing
     * off: a connection whose backend has no upload-link route, and a bucket whose storage refused
     * the single PUT. A 403 counts at once; status 0, a refused preflight or a dropped network
     * alike, on the second object.
     */
    private readonly noUploadLinkRoute = new Set<string>();
    private readonly singlePutRefusals = new Map<string, number>();

    singlePutAllowed(scope: ConnectionScope): boolean {
        return !this.noUploadLinkRoute.has(scope.connectionId) && (this.singlePutRefusals.get(bucketOf(scope)) ?? 0) < 2;
    }

    noteNoUploadLinkRoute(scope: ConnectionScope): void {
        this.noUploadLinkRoute.add(scope.connectionId);
    }

    noteSinglePutRefused(scope: ConnectionScope, refusal: SinglePutRefused): void {
        const before = this.singlePutRefusals.get(bucketOf(scope)) ?? 0;
        this.singlePutRefusals.set(bucketOf(scope), refusal.status === 403 ? 2 : before + 1);
    }

    /** A link for one PUT that stores `attributes`; null where the backend could not sign one (400),
     *  'no-route' where it predates the route. */
    uploadLink(scope: ConnectionScope, key: string,
               attributes?: ObjectAttributes): Observable<UploadLink | null | 'no-route'> {
        return this.backend.createUploadLink(scope, key, attributes).pipe(
            catchError(error => error instanceof HttpErrorResponse && error.status === 400 ? of(null)
                : routeMissing(error) ? of('no-route' as const)
                : throwError(() => error)),
        );
    }

    complete(scope: ConnectionScope, key: string, uploadId: string,
             parts: CompletedPart[]): Observable<S3Object> {
        return this.backend.completeMultipartUpload(scope, key, uploadId, parts);
    }

    abort(scope: ConnectionScope, key: string, uploadId: string): Observable<unknown> {
        return this.backend.abortMultipartUpload(scope, key, uploadId);
    }
}

/** The storage refused a single PUT (status 0: a refused preflight or no answer; 403: its signed
 *  headers), which multipart, sending none of them, may still get past. */
export class SinglePutRefused extends Error {
    readonly status: number;

    constructor(response: HttpErrorResponse) {
        super(response.message);
        this.name = 'SinglePutRefused';
        this.status = response.status;
    }
}

/** A backend older than a route answers 404 or 405. */
export function routeMissing(error: unknown): boolean {
    return error instanceof HttpErrorResponse && (error.status === 404 || error.status === 405);
}

function bucketOf(scope: ConnectionScope): string {
    return `${scope.connectionId}\n${scope.rootId}`;
}

/**
 * Writes an object onto an account connection: one presigned PUT at or below the multipart
 * threshold, with the request's attributes signed into its link, and the pipeline above it.
 * `offered` is a link the caller already holds (null: the backend could not sign the attributes);
 * without one this asks for it. The presigned twin of writeThroughSdk.
 */
export function writeThroughPresigned(pipeline: MultipartPipelineService, transport: PresignedMultipartTransport,
                                      request: MultipartTransferRequest,
                                      offered?: UploadLink | null): Observable<S3Object> {
    if (request.size > MULTIPART_THRESHOLD_BYTES || !request.body || !transport.singlePutAllowed(request.scope)) {
        return pipeline.run(request, transport);
    }
    const link$ = offered !== undefined
        ? of(offered)
        : transport.uploadLink(request.scope, request.key, request.attributes);
    return link$.pipe(switchMap(link => {
        if (!link) {
            return pipeline.run(request, transport);
        }
        if (link === 'no-route') {
            return pipeline.run(request, transport).pipe(tap(() => transport.noteNoUploadLinkRoute(request.scope)));
        }
        return singlePut(request, transport, link).pipe(
            catchError(error => error instanceof SinglePutRefused
                ? pipeline.run(request, transport).pipe(tap(() => transport.noteSinglePutRefused(request.scope, error)))
                : throwError(() => error)),
        );
    }));
}

function singlePut(request: MultipartTransferRequest, transport: PresignedMultipartTransport,
                   link: UploadLink): Observable<S3Object> {
    request.onPlanned?.(1);
    const whole: PartRange = { partNumber: 1, start: 0, end: request.size };
    // The body is read again on each attempt, as the pipeline re-reads a failed part.
    return defer(() => request.body!(whole)).pipe(
        switchMap(body => transport.putWhole(link, body, loaded => request.onProgress?.(1, loaded))),
        retry({
            count: PART_ATTEMPTS - 1,
            delay: (error, attempt) => {
                // The link is the same on every attempt, so a 403 would only be refused again.
                if (error instanceof SourceChangedError || error instanceof HostGrantDeniedError
                    || (error instanceof SinglePutRefused && error.status === 403)) {
                    throw error;
                }
                return timer(PART_RETRY_BASE_MS * Math.pow(2, attempt - 1));
            },
        }),
        map(() => {
            request.onPartSucceeded?.();
            request.onProgress?.(1, request.size);
            const object: S3Object = { bucket: request.scope.rootId, key: request.key, size: request.size,
                                       lastModified: new Date().toISOString() };
            // The PUT completes at the storage, so the level comes from the link, null as NONE
            // (withPlacePermission).
            if (link.permission !== undefined) {
                object.permission = link.permission ?? 'NONE';
            }
            return object;
        }),
    );
}
