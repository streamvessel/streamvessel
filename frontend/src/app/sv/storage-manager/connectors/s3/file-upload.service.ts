import { Injectable, NgZone } from '@angular/core';
import { catchError, from, merge, Observable, of, Subject, switchMap, tap, throwError } from "rxjs";
import { UploadProgressEvent } from "../../file-actions/file-upload/file-upload-processor/UploadProgressData";
import { HttpClient, HttpContext, HttpEvent, HttpEventType, HttpHeaders, HttpRequest } from "@angular/common/http";
import { S3Object } from "../../service/dto/s3-object";
import { filter, map } from "rxjs/operators";
import { S3BackendService } from "./backend/s3-backend.service";
import { tallyParts, UploadingFile } from "../../service/dto/uploading-file";
import { AbstractApiService } from "../../../common/service/abstract-api-service";
import { S3ClientService } from "./extension/s3-client.service";
import { S3Client } from '@aws-sdk/client-s3';
import { CredentialsStorageService } from "../../service/credentials-storage.service";
import { HostAccessService } from '../../service/host-access.service';
import { isConnectivityError } from '../../common/connectivity-error';
import { SKIP_RETRY } from '../../../../interceptors/http-context-tokens';
import { mapUploadError } from '../../file-actions/file-upload/upload-error';
import { MultipartUploadService } from './multipart-upload.service';
import { goesUpInOneRequest, MAX_SINGLE_PUT_BYTES, PART_CONCURRENCY, planParts } from '../../service/multipart-plan';
import { MultipartPipelineService } from './multipart-pipeline.service';
import { writeThroughSdk } from './extension/sdk-multipart-transport';
import { countPartBytes } from '../../service/bytes-moved';
import { blockedOnEtag, provesBucketBlocked } from '../../service/multipart-errors';
import { AnalyticsService } from '../../../../service/analytics.service';
import { PackagedOriginAccessService, transferHostLabel, whenGranted } from '../../../../service/packaged-origin-access.service';
import { relayUploadOutsideZone, UploadOutcome, UploadProgress } from '../upload-progress';
import { BatchedLinkSource } from './batched-link-source';
import { UploadConfirmationService } from './backend/upload-confirmation.service';
import { SignedPut } from '../../service/dto/upload-links';
import { scopedStorageKey } from '../../common/connection-scope';

/** The most keys the server signs in one request (`S3Service.MAX_KEYS_PER_UPLOAD_LINKS_REQUEST`). */
export const UPLOAD_LINKS_PER_REQUEST = 100;

@Injectable({
    providedIn: 'root'
})
export class FileUploadService extends AbstractApiService {
    API_ROUTE = '/s3';

    /**
     * One S3Client per upload batch. This service is providedIn:'root', so entries
     * must be released when a batch settles -- otherwise every upload gesture leaves a
     * client (middleware stack, resolved config, HTTP handler) alive for the whole
     * session. See releaseBatchClient().
     *
     * Holds the client while it is still being built, not only once it is: several files of a
     * batch start at once, and each would otherwise build a client of its own (an STS call and a
     * region probe) and leave all but the last undestroyed. A build that fails is dropped, so a
     * retry after a grant builds again rather than reading the failure back.
     */
    private s3Clients: Record<string, Promise<S3Client>> = {};

    /**
     * Buckets proved unable to expose ETag. An inferred verdict is equally plain network loss, and
     * recording it would switch per-part retry off for the session on a blip.
     */
    private multipartBlocked = new Set<string>();

    /** By batch, then scope; see BatchedLinkSource. */
    private linkSources = new Map<string, Map<string, BatchedLinkSource<SignedPut>>>();

    constructor(override http: HttpClient,
                private s3BackendService: S3BackendService,
                private s3ClientService: S3ClientService,
                private credentialsStorageService: CredentialsStorageService,
                private hostAccess: HostAccessService,
                private multipartUpload: MultipartUploadService,
                private analytics: AnalyticsService,
                private originAccess: PackagedOriginAccessService,
                private zone: NgZone,
                private pipeline: MultipartPipelineService,
                private uploadConfirmations: UploadConfirmationService) {
        super(http);
    }

    uploadFileViaPresignedLink(uploadingFile: UploadingFile, onProgress?: UploadProgress): Observable<UploadOutcome> {
        const size = uploadingFile.fileHandle.file.size;
        if (goesUpInOneRequest(size)) {
            return this.singlePut(uploadingFile, onProgress);
        }
        if (size <= MAX_SINGLE_PUT_BYTES && this.multipartBlocked.has(this.blockedKey(uploadingFile))) {
            this.analytics.trackMultipartFallback('memo');
            return this.singlePut(uploadingFile, onProgress);
        }
        return this.multipartUpload.upload(uploadingFile, onProgress).pipe(
            catchError(error => this.fallbackToSinglePut(uploadingFile, error, onProgress)),
        );
    }

    private blockedKey(uploadingFile: UploadingFile): string {
        const { connectionId, rootId: bucket } = uploadingFile.storageDescriptor;
        return `${connectionId}/${bucket}`;
    }

    clearMultipartBlocked(): void {
        this.multipartBlocked.clear();
    }

    /** Only multipart needs to read the ETag response header. */
    private fallbackToSinglePut(uploadingFile: UploadingFile, error: unknown,
                                onProgress?: UploadProgress): Observable<UploadOutcome> {
        if (!blockedOnEtag(error) || uploadingFile.fileHandle.file.size > MAX_SINGLE_PUT_BYTES) {
            return throwError(() => error);
        }
        if (provesBucketBlocked(error)) {
            this.multipartBlocked.add(this.blockedKey(uploadingFile));
        }
        this.analytics.trackMultipartFallback('detour');
        // What fails from here on is this PUT, not the parts.
        uploadingFile.parts = undefined;
        return this.singlePut(uploadingFile, onProgress);
    }

    /** Queues the small files' keys, so their links are signed in batches. */
    uploadsQueued(files: readonly UploadingFile[]): void {
        files.filter(file => goesUpInOneRequest(file.fileHandle.file.size))
            .forEach(file => this.linkSourceOf(file).queued([file.key]));
    }

    private linkSourceOf(file: UploadingFile): BatchedLinkSource<SignedPut> {
        const scope = file.storageDescriptor;
        let ofBatch = this.linkSources.get(file.batchId);
        if (!ofBatch) {
            ofBatch = new Map();
            this.linkSources.set(file.batchId, ofBatch);
        }
        // Keyed by scope too: a batch is one storage, but nothing enforces it.
        const storage = scopedStorageKey(scope);
        let source = ofBatch.get(storage);
        if (!source) {
            source = new BatchedLinkSource<SignedPut>(
                keys => this.s3BackendService.getInternalUploadPresignedLinks(scope, keys).pipe(
                    map(({ links, expiresInMinutes }) => ({
                        links: (links ?? []).map(({ key, url, headers, confirmUpload }) =>
                            ({ key, value: { url, headers, confirmUpload } })),
                        expiresInMinutes,
                    }))),
                key => this.s3BackendService.getInternalUploadPresignedLink(scope, key).pipe(
                    map(({ presignedLink, headers, confirmUpload }) =>
                        ({ url: presignedLink as string, headers, confirmUpload }))),
                { perRequest: UPLOAD_LINKS_PER_REQUEST },
            );
            ofBatch.set(storage, source);
        }
        return source;
    }

    private singlePut(uploadingFile: UploadingFile, onProgress?: UploadProgress): Observable<UploadOutcome> {
        return this.linkSourceOf(uploadingFile).linkFor(uploadingFile.key).pipe(
            switchMap(link => whenGranted(transferHostLabel(link.url),
                this.originAccess.ensureForTransferUrl(link.url), link)),
            switchMap(link => {
                // An Upload only link is signed create-only, so it carries the header to send.
                const req = new HttpRequest('PUT', link.url,
                    uploadingFile.fileHandle.file,
                    {
                        reportProgress: true, context: new HttpContext().set(SKIP_RETRY, true),
                        headers: new HttpHeaders(link.headers ?? {}),
                    }
                );
                return this.http.request<S3Object>(req).pipe(
                    // An Upload only person's file: the owner sees it once the backend is told.
                    tap((event: HttpEvent<S3Object>) => {
                        if (link.confirmUpload && event.type === HttpEventType.Response) {
                            this.uploadConfirmations.confirm(uploadingFile.storageDescriptor, uploadingFile.key);
                        }
                    }),
                    map((event: HttpEvent<S3Object>) => this.convertHttpEventToUploadEvent(event, uploadingFile)),
                    filter(event => !!event.status),
                    // The PUT reports progress many times a second, and Zone.js would answer
                    // each report with a change detection pass.
                    relayUploadOutsideZone(this.zone, onProgress),
                );
            }),
        )
    }

    uploadViaLocalS3Client(toUpload: UploadingFile, onProgress?: UploadProgress): Observable<UploadOutcome> {
        return this.hostAccess.recoverByConnectionId(
            toUpload.storageDescriptor.connectionId,
            () => {
                return from(this.batchClient(toUpload)).pipe(
                    switchMap(s3Client => this.writeToDevice(s3Client, toUpload, onProgress)),
                );
            },
        );
    }

    private batchClient(toUpload: UploadingFile): Promise<S3Client> {
        const { batchId, storageDescriptor } = toUpload;
        const cached = this.s3Clients[batchId];
        if (cached !== undefined) {
            return cached;
        }
        const building = this.credentialsStorageService.getS3(storageDescriptor.connectionId)
            .then(connection => this.s3ClientService.getS3Client(connection, storageDescriptor.rootId));
        this.s3Clients[batchId] = building;
        building.catch(() => {
            if (this.s3Clients[batchId] === building) {
                delete this.s3Clients[batchId];
            }
        });
        return building;
    }

    /**
     * The file goes up as Blob slices the browser streams itself; nothing here reads it.
     * A connectivity error is rethrown, so recoverMissingGrant can prime the host and retry;
     * anything else becomes a status:'error' row and completes, so the queue moves on.
     */
    private writeToDevice(s3Client: S3Client, toUpload: UploadingFile,
                          onProgress?: UploadProgress): Observable<UploadOutcome> {
        const file = toUpload.fileHandle.file;
        const progress$ = new Subject<number>();
        const transfer$ = writeThroughSdk(s3Client, this.pipeline, {
            scope: toUpload.storageDescriptor,
            key: toUpload.key,
            size: file.size,
            partSize: planParts(file.size).partSize,
            concurrency: PART_CONCURRENCY,
            attributes: { contentType: file.type || undefined },
            body: range => of(file.slice(range.start, range.end)),
            onProgress: countPartBytes(loaded => progress$.next(loaded)),
            ...tallyParts(toUpload),
        }).pipe(
            tap({ next: () => progress$.complete(), error: () => progress$.complete() }),
            map(() => ({ status: 'completed', uploadingFile: toUpload } as UploadProgressEvent)),
            catchError(error => isConnectivityError(error)
                // Let recoverMissingGrant's catchError see it, so the priming dialog opens and
                // the upload retries on grant.
                ? throwError(() => error)
                // Genuine post-send failure. DO NOT error: the executor's outer subscribe is
                // next-only, and erroring here would tear down the whole batch.
                : of({
                    status: 'error', uploadingFile: toUpload, error, uploadError: mapUploadError(error),
                } as UploadProgressEvent)),
        );
        const reported$ = progress$.pipe(map(loaded => ({
            status: 'uploading', loaded, total: file.size, uploadingFile: toUpload,
        } as UploadProgressEvent)));
        // Outside the zone like the single PUT: a folder is hundreds of these in a row, and
        // each turn of each one's wire inside the zone would be a change detection pass.
        return merge(reported$, transfer$).pipe(relayUploadOutsideZone(this.zone, onProgress));
    }

    private convertHttpEventToUploadEvent(event: HttpEvent<any>, toUpload: UploadingFile): UploadProgressEvent {
        let uploadProgressEvent: UploadProgressEvent;
        switch (event.type) {
            case HttpEventType.Sent:
                uploadProgressEvent = { loaded: 0, total: 0, status: "uploading", uploadingFile: toUpload };
                break;
            case HttpEventType.UploadProgress: {
                uploadProgressEvent = { loaded: event.loaded, total: event.total, status: "uploading", uploadingFile: toUpload };
                break;
            }
            case HttpEventType.Response: {
                uploadProgressEvent = { status: "completed", uploadingFile: toUpload };
                break;
            }
            default:
                console.log(`File "${toUpload.fileHandle.file.name}" surprising upload event: ${JSON.stringify(event)}.`);
                uploadProgressEvent = {uploadingFile: toUpload};
        }
        return uploadProgressEvent;
    }

    /**
     * Drops the cached client for a settled batch. Safe to call for a batch that never
     * created one (web mode never populates the cache), and safe before a retry: the
     * upload path recreates the client on demand.
     */
    /**
     * Releases every cached client. Needed because cancelUploads() deliberately leaves
     * rows pending, so batchSettled$ never fires for a stopped batch and
     * releaseBatchClient() alone would never reach it.
     */
    releaseAllClients(): void {
        Object.keys(this.s3Clients).forEach(batchId => this.releaseBatchClient(batchId));
    }

    /** Drops a settled batch's unused links, and stops a request for more still in flight. */
    releaseUploadLinks(batchId: string): void {
        this.linkSources.get(batchId)?.forEach(source => source.release());
        this.linkSources.delete(batchId);
    }

    releaseAllUploadLinks(): void {
        [...this.linkSources.keys()].forEach(batchId => this.releaseUploadLinks(batchId));
    }

    releaseBatchClient(batchId: string): void {
        const client = this.s3Clients[batchId];
        if (client === undefined) {
            return;
        }
        delete this.s3Clients[batchId];
        // A client still being built is destroyed when it arrives; one that never arrives
        // holds nothing.
        client.then(built => built.destroy?.(), () => undefined);
    }
}
