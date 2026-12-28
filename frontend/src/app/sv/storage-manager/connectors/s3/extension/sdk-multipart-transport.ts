import {
    AbortMultipartUploadCommand, CompleteMultipartUploadCommand, CreateMultipartUploadCommand,
    PutObjectCommand, S3Client, StorageClass, UploadPartCommand, UploadPartCopyCommand,
} from '@aws-sdk/client-s3';
import { defer, MonoTypeOperatorFunction, Observable, of, throwError } from 'rxjs';
import { catchError, map, switchMap } from 'rxjs/operators';
import { MultipartTransport } from '../multipart-transport';
import { MultipartPipelineService } from '../multipart-pipeline.service';
import { ConnectionScope } from '../../../common/connection-scope';
import {
    CompletedPart, MultipartTransferRequest, ObjectAttributes, PartBody, PartRange, PresignedPart,
} from '../../../service/dto/multipart';
import { S3Object } from '../../../service/dto/s3-object';
import { failureStatus, isWriteConflict, WriteConflict } from '../../../service/dto/stored-file';
import { EtagUnreadableError, SourceChangedError } from '../../../service/multipart-errors';
import { goesUpInOneRequest } from '../../../service/multipart-plan';

function attributeParams(attributes?: ObjectAttributes) {
    return {
        ContentType: attributes?.contentType,
        ContentEncoding: attributes?.contentEncoding,
        ContentLanguage: attributes?.contentLanguage,
        CacheControl: attributes?.cacheControl,
        Metadata: attributes?.userMetadata,
    };
}

type SendOptions = { abortSignal: AbortSignal };

/** An SDK command refused by a pinned `If-Match` answers 412: the source moved to another
 *  revision, which no retry of the same part can fix. */
export function sourceChangedOn412<T>(): MonoTypeOperatorFunction<T> {
    return catchError(err => throwError(() => err?.$metadata?.httpStatusCode === 412
        ? new SourceChangedError() : err));
}

/** A provider that does not implement a call answers 501 (`NotImplemented`). */
export function isNotImplemented(error: unknown): boolean {
    return failureStatus(error) === 501 || (error as Error)?.name === 'NotImplemented';
}

/**
 * A write sent with `If-Match` on `pin`: a lost pin is `WriteConflict`, and a provider that does
 * not implement If-Match (501) gets the write again without it, the caller's HEAD having checked.
 */
export function sendPinned<T>(pin: string | undefined, send: (ifMatch: string | undefined) => Observable<T>): Observable<T> {
    return send(pin).pipe(catchError(error => {
        if (!pin) { return throwError(() => error); }
        if (isWriteConflict(error)) { return throwError(() => new WriteConflict()); }
        return isNotImplemented(error) ? send(undefined) : throwError(() => error);
    }));
}

/** Runs one SDK command as an observable whose teardown aborts the request while it is
 *  still in flight. Nothing here streams a body, so a settled command has nothing to abort. */
function sendCommand<T>(send: (options: SendOptions) => Promise<T>): Observable<T> {
    return new Observable<T>(observer => {
        const controller = new AbortController();
        let settled = false;
        send({ abortSignal: controller.signal }).then(
            output => {
                settled = true;
                observer.next(output);
                observer.complete();
            },
            error => {
                settled = true;
                observer.error(error);
            });
        return () => {
            if (!settled) {
                controller.abort();
            }
        };
    });
}

/**
 * A device connection's wire: the SDK's own multipart commands, signed with the connection's
 * keys. A part goes to `fetch` as the Blob slice or bytes it arrived as, so no byte of a file
 * passes through JavaScript on its way up.
 */
export class SdkMultipartTransport implements MultipartTransport {

    constructor(protected client: S3Client) {
    }

    create(scope: ConnectionScope, key: string, attributes?: ObjectAttributes): Observable<string> {
        return sendCommand(options => this.client.send(new CreateMultipartUploadCommand({
            Bucket: scope.rootId, Key: key, ...attributeParams(attributes),
        }), options)).pipe(map(output => {
            if (!output.UploadId) {
                throw new Error('S3 opened no multipart upload.');
            }
            return output.UploadId;
        }));
    }

    /** Nothing to sign: every part is sent with the connection's own credentials. */
    prepare(_scope: ConnectionScope, _key: string, _uploadId: string,
            partNumbers: number[]): Observable<PresignedPart[]> {
        return of(partNumbers.map(partNumber => ({ partNumber, url: '' })));
    }

    put(scope: ConnectionScope, key: string, uploadId: string, part: PresignedPart, body: PartBody,
        range: PartRange, onProgress?: (loaded: number) => void): Observable<CompletedPart> {
        return sendCommand(options => this.client.send(new UploadPartCommand({
            Bucket: scope.rootId, Key: key, UploadId: uploadId, PartNumber: part.partNumber,
            Body: body,
        }), options)).pipe(map(output => {
            if (!output.ETag) {
                throw new EtagUnreadableError();
            }
            // fetch reports no upload progress, so a part is counted when it lands.
            onProgress?.(range.end - range.start);
            return { partNumber: part.partNumber, eTag: output.ETag };
        }));
    }

    complete(scope: ConnectionScope, key: string, uploadId: string, parts: CompletedPart[],
             size: number): Observable<S3Object> {
        return sendCommand(options => this.client.send(new CompleteMultipartUploadCommand({
            Bucket: scope.rootId, Key: key, UploadId: uploadId,
            MultipartUpload: { Parts: parts.map(part => ({ PartNumber: part.partNumber, ETag: part.eTag })) },
        }), options)).pipe(map(() => ({ bucket: scope.rootId, key, size, lastModified: new Date().toISOString() })));
    }

    abort(scope: ConnectionScope, key: string, uploadId: string): Observable<unknown> {
        return sendCommand(options => this.client.send(new AbortMultipartUploadCommand({
            Bucket: scope.rootId, Key: key, UploadId: uploadId,
        }), options));
    }
}

/**
 * The `x-amz-copy-source` value for one object. The SDK sends it as a raw header and S3
 * URL-decodes it, so an unencoded key with a `%` names another object, and one with
 * non-ASCII characters is not a valid header at all. Encoded per segment, keeping the slashes.
 */
export function copySourceOf(bucket: string, key: string, versionId?: string): string {
    const source = `${bucket}/${key.split('/').map(encodeURIComponent).join('/')}`;
    return versionId ? `${source}?versionId=${encodeURIComponent(versionId)}` : source;
}

/** The object a part copy reads, pinned to one revision by its ETag. */
export interface CopySource {
    bucket: string;
    key: string;
    eTag: string;
    /** One version of it, for a restore; absent copies the current object. */
    versionId?: string;
}

/**
 * A copy within one device connection, for an object over S3's 5 GiB CopyObject ceiling: each
 * part is an UploadPartCopy of one range of the source, so no byte passes through the browser
 * and the request carries no `body`. Every part is pinned to the source's ETag, so a
 * source overwritten mid-copy fails the next part instead of assembling two revisions.
 */
export class SdkCopyPartTransport extends SdkMultipartTransport {

    constructor(client: S3Client, private source: CopySource) {
        super(client);
    }

    /** `range.end` is EXCLUSIVE; `CopySourceRange`'s end is not. */
    override put(scope: ConnectionScope, key: string, uploadId: string, part: PresignedPart, _body: undefined,
                 range: PartRange, onProgress?: (loaded: number) => void): Observable<CompletedPart> {
        return sendCommand(options => this.client.send(new UploadPartCopyCommand({
            Bucket: scope.rootId, Key: key, UploadId: uploadId, PartNumber: part.partNumber,
            CopySource: copySourceOf(this.source.bucket, this.source.key, this.source.versionId),
            CopySourceRange: `bytes=${range.start}-${range.end - 1}`,
            CopySourceIfMatch: this.source.eTag,
        }), options)).pipe(
            map(output => {
                const eTag = output.CopyPartResult?.ETag;
                if (!eTag) {
                    throw new EtagUnreadableError();
                }
                onProgress?.(range.end - range.start);
                return { partNumber: part.partNumber, eTag };
            }),
            sourceChangedOn412(),
        );
    }
}

/**
 * Writes an object onto a device connection: one PutObject below the multipart threshold, the
 * pipeline over this transport above it. Callers hand over a `body` that yields each part as
 * a Blob, never a stream: nothing here pumps bytes. lib-storage's Upload did, through a shared
 * async generator that esbuild's lowering corrupts — see `docs/design-notes/transfers.md`.
 */
export function writeThroughSdk(client: S3Client, pipeline: MultipartPipelineService,
                                request: MultipartTransferRequest): Observable<S3Object> {
    if (!goesUpInOneRequest(request.size)) {
        return pipeline.run(request, new SdkMultipartTransport(client));
    }
    const whole = request.size === 0
        ? of(new Blob([]))
        : defer(() => request.body({ partNumber: 1, start: 0, end: request.size }));
    return whole.pipe(
        switchMap(body => sendCommand(options => client.send(new PutObjectCommand({
            Bucket: request.scope.rootId, Key: request.key, Body: body,
            ...attributeParams(request.attributes),
        }), options))),
        map(() => {
            request.onPartSucceeded?.();
            request.onProgress?.(1, request.size);
            return { bucket: request.scope.rootId, key: request.key, size: request.size,
                     lastModified: new Date().toISOString() };
        }),
    );
}

/** What a restore in parts stamps beyond the copy's attributes, and the pin its completion carries. */
export interface VersionRestoreParts {
    storageClass?: string;
    contentDisposition?: string;
    /** The current object's ETag the caller saw: the completion is sent with `If-Match`. */
    completionIfMatch?: string;
}

/**
 * A restore over 5 GiB: the version copied in parts onto its own key. Unlike a copy to another key,
 * it keeps the version's storage class and Content-Disposition, and its completion is pinned to the
 * current object, so a save made during the copy is not overwritten. The written version's id and
 * ETag come from the completion itself, not a later HEAD another save could have moved.
 */
export class SdkVersionRestoreTransport extends SdkCopyPartTransport {
    written?: { versionId?: string; eTag?: string };

    constructor(client: S3Client, source: CopySource, private restore: VersionRestoreParts) {
        super(client, source);
    }

    override create(scope: ConnectionScope, key: string, attributes?: ObjectAttributes): Observable<string> {
        return sendCommand(options => this.client.send(new CreateMultipartUploadCommand({
            Bucket: scope.rootId, Key: key, ...attributeParams(attributes),
            ...(this.restore.storageClass ? { StorageClass: this.restore.storageClass as StorageClass } : {}),
            ...(this.restore.contentDisposition ? { ContentDisposition: this.restore.contentDisposition } : {}),
        }), options)).pipe(map(output => {
            if (!output.UploadId) {
                throw new Error('S3 opened no multipart upload.');
            }
            return output.UploadId;
        }));
    }

    override complete(scope: ConnectionScope, key: string, uploadId: string, parts: CompletedPart[],
                      size: number): Observable<S3Object> {
        const send = (ifMatch: string | undefined) => sendCommand(options => this.client.send(new CompleteMultipartUploadCommand({
            Bucket: scope.rootId, Key: key, UploadId: uploadId,
            MultipartUpload: { Parts: parts.map(part => ({ PartNumber: part.partNumber, ETag: part.eTag })) },
            ...(ifMatch ? { IfMatch: ifMatch } : {}),
        }), options));
        return sendPinned(this.restore.completionIfMatch, send).pipe(
            map(output => {
                this.written = { versionId: output.VersionId, eTag: output.ETag };
                return { bucket: scope.rootId, key, size, lastModified: new Date().toISOString() };
            }),
        );
    }
}
