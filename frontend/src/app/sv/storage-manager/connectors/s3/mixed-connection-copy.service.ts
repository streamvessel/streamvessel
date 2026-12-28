import { Injectable, NgZone } from '@angular/core';
import { HttpClient, HttpContext, HttpHeaders } from '@angular/common/http';
import { SKIP_RETRY } from '../../../../interceptors/http-context-tokens';
import { HostGrantDeniedError } from '../../../../service/client-token';
import { Observable, catchError, defer, map, retry, shareReplay, switchMap, throwError, timer } from 'rxjs';
import { S3LocalService } from './extension/s3-local.service';
import { S3BackendService } from './backend/s3-backend.service';
import { MultipartPipelineService } from './multipart-pipeline.service';
import { contentEncodingOf, contentLengthOf, eTagOf, extensionOf, objectAttributes } from './object-attributes';
import { MAX_PARTS_PER_PRESIGN, RELAY_MAX_OBJECT_BYTES, RELAY_PART_BYTES, RELAY_PART_CONCURRENCY } from '../../service/multipart-plan';
import { PresignedMultipartTransport, writeThroughPresigned } from './backend/presigned-multipart-transport';
import { ConnectionScope } from '../../common/connection-scope';
import { ConnectionType, ConnectionTypeEnum } from '../../service/dto/S3Connection';
import { FileCopiedMoved } from '../../file-actions/file-copy-move/FileCopiedMoved';
import { ObjectMetadata } from '../../service/dto/ObjectMetadata';
import { S3Object } from '../../service/dto/s3-object';
import { BytesMoved, countPartBytes } from '../../service/bytes-moved';
import { UnsupportedOnTarget } from '../../service/dto/unsupported-on-target';
import { targetName } from '../../../../service/target';
import { ObjectAttributes, PartBody, PartRange } from '../../service/dto/multipart';
import { SourceChangedError } from '../../service/multipart-errors';
import { PackagedOriginAccessService, transferHostLabel, whenGranted } from '../../../../service/packaged-origin-access.service';
import { callInsideZone } from '../../../../utils/zone';

const PART_ATTEMPTS = 3;
const PART_RETRY_BASE_MS = 500;

const gib = (bytes: number) => Math.round(bytes / 1024 ** 3);

const OVER_CEILING = (size: number) =>
    `This object is ${gib(size)} GiB. Copying into an account connection goes through this browser `
    + `in ${gib(RELAY_MAX_OBJECT_BYTES)} GiB at most. Copy it between two connections on the same side, or `
    + `move it with a tool that talks to both ends directly.`;

const OVER_DEVICE_CEILING = (size: number) =>
    `This object is ${gib(size)} GiB. Copying onto this device goes through the browser in `
    + `${gib(RELAY_MAX_OBJECT_BYTES)} GiB at most, before it runs out of parts to send it in.`;

const UNKNOWN_SIZE = 'Could not read the size of the source object, so it cannot be copied safely.';

const NO_ETAG =
    'Could not read the source object ETag, so the copy cannot be checked part by part.';

const ENCODED =
    'This object is stored compressed, and the browser unpacks it on the way through, so the copy '
    + 'would be labelled wrongly at the other end. Copy it between two connections on the same side.';

/**
 * A copy with one end on this device and the other on the account. Neither side can see both:
 * the device's keys never leave this browser, and the account's never enter it.
 */
@Injectable({ providedIn: 'root' })
export class MixedConnectionCopyService {

    constructor(private local: S3LocalService,
                private backend: S3BackendService,
                private pipeline: MultipartPipelineService,
                private presigned: PresignedMultipartTransport,
                private http: HttpClient,
                private originAccess: PackagedOriginAccessService,
                private zone: NgZone) {
    }

    copy(source: ConnectionScope, sourceType: ConnectionType, sourceObject: S3Object,
         destination: ConnectionScope, destinationType: ConnectionType,
         destinationKey: string, deleteAfterCopy = false,
         onProgress?: BytesMoved): Observable<FileCopiedMoved> {
        if (deleteAfterCopy) {
            return throwError(() => new UnsupportedOnTarget('cross-connection move', targetName()));
        }
        const onDevice = (type: ConnectionType) => type === ConnectionTypeEnum.local;

        return this.metadataOf(source, sourceType, sourceObject.key).pipe(
            switchMap(metadata => {
                if (contentEncodingOf(metadata)) {
                    return throwError(() => new Error(ENCODED));
                }
                const size = contentLengthOf(metadata) ?? sourceObject.size;
                // Not knowing is not the same as zero: falling through would write a real file
                // as an empty one and report it copied.
                if (!Number.isFinite(size) || size < 0) {
                    return throwError(() => new Error(UNKNOWN_SIZE));
                }
                const attributes = objectAttributes(metadata);

                if (!size) {
                    // An empty file is not a folder marker: with no extension it loses its type.
                    const ext = extensionOf(destinationKey);
                    return onDevice(destinationType)
                        ? this.local.saveObject(destination, destinationKey, '', ext)
                        : this.backend.saveObject(destination, destinationKey, '', ext);
                }
                // The dispatcher sends only a crossing here, so the other end is the account.
                return onDevice(destinationType)
                    ? this.toDevice(source, sourceObject.key, destination, destinationKey, size,
                                    attributes, eTagOf(metadata), onProgress)
                    : this.toAccount(source, sourceObject.key, destination, destinationKey, size,
                                     attributes, eTagOf(metadata), onProgress);
            }),
            map(destinationObject => ({ sourceObject, destinationObject, moved: false })),
        );
    }

    private metadataOf(scope: ConnectionScope, type: ConnectionType,
                       key: string): Observable<ObjectMetadata> {
        return type === ConnectionTypeEnum.local
            ? this.local.getMetadata(scope, key)
            : this.backend.getMetadata(scope, key);
    }

    private toDevice(source: ConnectionScope, sourceKey: string, destination: ConnectionScope,
                     destinationKey: string, size: number, attributes: ObjectAttributes,
                     eTag: string | undefined, onProgress?: BytesMoved): Observable<S3Object> {
        if (size > RELAY_MAX_OBJECT_BYTES) {
            return throwError(() => new Error(OVER_DEVICE_CEILING(size)));
        }
        if (!eTag) {
            return throwError(() => new Error(NO_ETAG));
        }
        // Symmetric with toAccount: parts read by range, written by the device's own commands.
        return this.local.uploadParts({
            scope: destination,
            key: destinationKey,
            size,
            partSize: RELAY_PART_BYTES,
            concurrency: RELAY_PART_CONCURRENCY,
            attributes,
            body: this.accountReader(source, sourceKey, eTag),
            onProgress: onProgress && countPartBytes(onProgress),
        });
    }

    /** Reads the account object by range, one presigned link per window of parts, dropped on a
     *  failed read: a shared connection caps every presign at an hour, which a long transfer
     *  outlasts. */
    private accountReader(source: ConnectionScope, sourceKey: string,
                          eTag: string): (range: PartRange) => Observable<PartBody> {
        let cached: { window: number; url$: Observable<string> } | null = null;
        const url = (partNumber: number) => {
            const window = Math.floor((partNumber - 1) / MAX_PARTS_PER_PRESIGN);
            if (cached?.window !== window) {
                cached = {
                    window,
                    url$: this.backend.getInternalPresignedLink(source, sourceKey).pipe(
                        switchMap(({ presignedLink }) => whenGranted(
                            transferHostLabel(presignedLink),
                            this.originAccess.ensureForTransferUrl(presignedLink), presignedLink)),
                        shareReplay(1),
                    ),
                };
            }
            return cached.url$;
        };
        const once = (range: PartRange) => url(range.partNumber).pipe(
            switchMap(link => this.http.get(link, {
                // Not 'blob': Chrome refuses one over 5 MiB when free disk is low.
                responseType: 'arraybuffer',
                // This service retries a part itself; the interceptor retrying underneath it
                // multiplies the wait and cannot be cancelled.
                context: new HttpContext().set(SKIP_RETRY, true),
                headers: new HttpHeaders({
                    // Range's end is INCLUSIVE on the wire; PartRange's is not.
                    Range: `bytes=${range.start}-${range.end - 1}`,
                    'If-Match': eTag,
                }),
            })),
            map(bytes => {
                if (bytes.byteLength !== range.end - range.start) {
                    throw new Error(
                        `Asked for ${range.end - range.start} bytes of ${sourceKey} and got ${bytes.byteLength}.`);
                }
                // Handed on as a Blob: see readToBlob for why never as bytes.
                return new Blob([bytes]);
            }),
        );
        return range => defer(() => once(range)).pipe(
            retry({
                count: PART_ATTEMPTS - 1,
                delay: (error, attempt) => {
                    // A declined host is an answer, not a hiccup: retrying asks the same
                    // question again, and a changed source is not something to retry through.
                    if (error?.status === 412 || error instanceof HostGrantDeniedError) {
                        throw error;
                    }
                    cached = null;
                    return timer(PART_RETRY_BASE_MS * attempt);
                },
            }),
            catchError(error => throwError(
                () => (error?.status === 412 ? new SourceChangedError() : error))),
            // The device write that asks for these parts runs outside the zone; a backend
            // call keeps it, and the bytes go back out to the write.
            callInsideZone(this.zone),
        );
    }

    private toAccount(source: ConnectionScope, sourceKey: string, destination: ConnectionScope,
                      destinationKey: string, size: number, attributes: ObjectAttributes,
                      eTag: string | undefined, onProgress?: BytesMoved): Observable<S3Object> {
        if (size > RELAY_MAX_OBJECT_BYTES) {
            return throwError(() => new Error(OVER_CEILING(size)));
        }
        if (!eTag) {
            return throwError(() => new Error(NO_ETAG));
        }
        return writeThroughPresigned(this.pipeline, this.presigned, {
            scope: destination,
            key: destinationKey,
            size,
            partSize: RELAY_PART_BYTES,
            concurrency: RELAY_PART_CONCURRENCY,
            attributes,
            // Already wrapped, and the write here runs inside the zone, so the delivery
            // lands where the presigned write expects it.
            body: range => this.local.readRange(source, sourceKey, range, eTag),
            onProgress: onProgress && countPartBytes(onProgress),
        });
    }
}
