import { Injectable } from '@angular/core';
import { HttpClient, HttpContext, HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { defer, Observable, throwError } from 'rxjs';
import { catchError, map, shareReplay, switchMap, tap } from 'rxjs/operators';
import { S3BackendService } from './s3-backend.service';
import { MultipartPipelineService } from '../multipart-pipeline.service';
import { MAX_PARTS_PER_PRESIGN, RELAY_MAX_OBJECT_BYTES, RELAY_PART_BYTES, RELAY_PART_CONCURRENCY } from '../../../service/multipart-plan';
import { PresignedMultipartTransport, routeMissing, writeThroughPresigned } from './presigned-multipart-transport';
import { SKIP_RETRY } from '../../../../../interceptors/http-context-tokens';
import { SourceChangedError } from '../../../service/multipart-errors';
import { UnsupportedOnTarget } from '../../../service/dto/unsupported-on-target';
import { ConnectionScope, scopedStorageKey } from '../../../common/connection-scope';
import { FileCopiedMoved } from '../../../file-actions/file-copy-move/FileCopiedMoved';
import { PartRange, RelayedObject, RelayLinks } from '../../../service/dto/multipart';
import { contentEncodingOf, contentLengthOf, eTagOf, extensionOf, objectAttributes } from '../object-attributes';
import { S3Object } from '../../../service/dto/s3-object';
import { BytesMoved, countPartBytes } from '../../../service/bytes-moved';
import { PackagedOriginAccessService, transferHostLabel, whenGranted } from '../../../../../service/packaged-origin-access.service';
import { BatchedLinkSource } from '../batched-link-source';

/** What the copy holds before it moves a byte. Without the relay route only the metadata: the
 *  links are then asked for as the copy goes (`upload` undefined, not null). */
type HeldLinks = Pick<RelayLinks, 'metadata'> & Partial<RelayLinks>;

/** The most objects the server relays in one request (`S3Service.MAX_OBJECTS_PER_RELAY_LINKS_REQUEST`). */
export const RELAY_LINKS_PER_REQUEST = 100;

/**
 * The first request's size: the server reads 8 sources at once (`S3Service.RELAYS_IN_FLIGHT`), so 8
 * cost one read, and the first copies start after that rather than after a hundred.
 */
export const RELAY_LINKS_FIRST_REQUEST = 8;

/** One object's key in a relay link source: both of its keys, since either alone may repeat. */
const relayKey = ({ sourceKey, key }: RelayedObject) => `${sourceKey}\u0000${key}`;

const storagePair = (source: ConnectionScope, destination: ConnectionScope) =>
    `${scopedStorageKey(source)}\u0000${scopedStorageKey(destination)}`;

function relayedObject(relay: string): RelayedObject {
    const split = relay.indexOf('\u0000');
    return { sourceKey: relay.slice(0, split), key: relay.slice(split + 1) };
}

@Injectable({ providedIn: 'root' })
export class CrossConnectionCopyService {

    /** Connections whose backend has no relay route; their copies read the metadata alone. */
    private readonly noRelayRoute = new Set<string>();

    /** By batch, then source and destination; see BatchedLinkSource. */
    private readonly relaySources = new Map<string, Map<string, BatchedLinkSource<RelayLinks>>>();

    constructor(private http: HttpClient,
                private backend: S3BackendService,
                private pipeline: MultipartPipelineService,
                private presigned: PresignedMultipartTransport,
                private originAccess: PackagedOriginAccessService) {
    }

    copy(source: ConnectionScope, sourceObject: S3Object, destination: ConnectionScope,
         destinationKey: string, deleteAfterCopy: boolean,
         onProgress?: BytesMoved): Observable<FileCopiedMoved> {
        if (deleteAfterCopy) {
            return throwError(() => new UnsupportedOnTarget('cross-connection move', 'web'));
        }
        return this.links(source, sourceObject.key, destination, destinationKey).pipe(
            switchMap(links => {
                const size = contentLengthOf(links.metadata) ?? sourceObject.size;
                if (!Number.isFinite(size) || size < 0) {
                    return throwError(() => new Error('Could not read the size of the source object.'));
                }
                const written$: Observable<S3Object> = size === 0
                    // A zero-byte plan has no parts at all, and folder markers are zero-byte.
                    ? this.backend.saveObject(destination, destinationKey, '', extensionOf(destinationKey))
                    : this.relay(source, sourceObject.key, destination, destinationKey,
                                 size, links, onProgress);
                return written$.pipe(tap(() => {
                    // A 404 there is also a missing object, so the route counts as missing only
                    // once the copy that fell back has succeeded.
                    if (!links.sourceUrl) {
                        this.noRelayRoute.add(destination.connectionId);
                    }
                }));
            }),
            map(destinationObject => ({ sourceObject, destinationObject, moved: false })),
        );
    }

    /** Queues a batch's objects, so their relay links are signed a hundred to a request. */
    copiesQueued(source: ConnectionScope, destination: ConnectionScope, batchId: string,
                 objects: readonly RelayedObject[]): void {
        if (this.noRelayRoute.has(destination.connectionId) || objects.length === 0) {
            return;
        }
        let ofBatch = this.relaySources.get(batchId);
        if (!ofBatch) {
            ofBatch = new Map();
            this.relaySources.set(batchId, ofBatch);
        }
        const pair = storagePair(source, destination);
        let relays = ofBatch.get(pair);
        if (!relays) {
            relays = new BatchedLinkSource<RelayLinks>(
                keys => this.backend.createRelayLinksBatch(source, destination, keys.map(relayedObject)).pipe(
                    map(({ relays: answered, expiresInMinutes }) => ({
                        links: (answered ?? []).map(relay => ({ key: relayKey(relay), value: relay.links })),
                        expiresInMinutes,
                    }))),
                relay => {
                    const { sourceKey, key } = relayedObject(relay);
                    return this.backend.createRelayLinks(source, sourceKey, destination, key);
                },
                {
                    perRequest: RELAY_LINKS_PER_REQUEST,
                    firstRequest: RELAY_LINKS_FIRST_REQUEST,
                    aheadBelow: RELAY_LINKS_PER_REQUEST / 2,
                    failsAsOne: true,
                },
            );
            ofBatch.set(pair, relays);
        }
        relays.queued(objects.map(relayKey));
    }

    /** Drops a settled batch's unused relay links, and stops a request for more still in flight. */
    releaseBatch(batchId: string): void {
        this.relaySources.get(batchId)?.forEach(relays => relays.release());
        this.relaySources.delete(batchId);
    }

    releaseAll(): void {
        [...this.relaySources.keys()].forEach(batchId => this.releaseBatch(batchId));
    }

    /** The queued source holding this object, if a batch announced it. */
    private queuedRelays(source: ConnectionScope, destination: ConnectionScope,
                         relay: string): BatchedLinkSource<RelayLinks> | undefined {
        const pair = storagePair(source, destination);
        for (const ofBatch of this.relaySources.values()) {
            const relays = ofBatch.get(pair);
            if (relays?.holds(relay)) {
                return relays;
            }
        }
        return undefined;
    }

    /**
     * The source's metadata, its GET link and the destination PUT in one backend call, or from a
     * batch's request when the object was queued. A backend without the route answers 404 or 405;
     * the copy then reads the metadata alone and asks for the links as it goes.
     */
    private links(source: ConnectionScope, sourceKey: string, destination: ConnectionScope,
                  destinationKey: string): Observable<HeldLinks> {
        const perCall = () => this.backend.getMetadata(source, sourceKey).pipe(map(metadata => ({ metadata })));
        if (this.noRelayRoute.has(destination.connectionId)) {
            return perCall();
        }
        const relay = relayKey({ sourceKey, key: destinationKey });
        const queued = this.queuedRelays(source, destination, relay);
        const links$ = queued
            ? queued.linkFor(relay)
            : this.backend.createRelayLinks(source, sourceKey, destination, destinationKey);
        return links$.pipe(
            catchError(error => routeMissing(error) ? perCall() : throwError(() => error)),
        );
    }

    private granted(link: string): Observable<string> {
        return whenGranted(transferHostLabel(link), this.originAccess.ensureForTransferUrl(link), link);
    }

    private relay(source: ConnectionScope, sourceKey: string, destination: ConnectionScope,
                  destinationKey: string, size: number,
                  links: HeldLinks, onProgress?: BytesMoved): Observable<S3Object> {
        const metadata = links.metadata;
        // The browser decodes the response before the relay sees it, so a ranged read of a
        // stored gzip never matches the span it asked for and the object is uncopyable.
        if (contentEncodingOf(metadata)) {
            return throwError(() => new Error(
                'Objects stored with a Content-Encoding cannot be copied between connections in the web app.'));
        }
        if (size > RELAY_MAX_OBJECT_BYTES) {
            return throwError(() => new Error(
                'This object is too large to copy between connections in the web app.'));
        }
        const eTag = eTagOf(metadata);
        // Without it a source replaced mid-copy yields a destination stitched from two revisions,
        // with every status code green.
        if (!eTag) {
            return throwError(() => new Error(
                'Could not read the source ETag, so this copy cannot be verified.'));
        }

        // The link the relay call answered serves the first window.
        let cached: { window: number; url$: Observable<string> } | null =
            links.sourceUrl ? { window: 0, url$: this.granted(links.sourceUrl).pipe(shareReplay(1)) } : null;
        // Windows run sequentially, so one URL per window is enough. Dropping it on a failed read
        // is what re-presigns: a shared connection caps every presign at 60 minutes, which one
        // window of parts can outlast on a slow link.
        const sourceUrl = (partNumber: number) => {
            const window = Math.floor((partNumber - 1) / MAX_PARTS_PER_PRESIGN);
            if (cached?.window !== window) {
                cached = {
                    window,
                    url$: this.backend.getInternalPresignedLink(source, sourceKey).pipe(
                        switchMap(({ presignedLink }) => this.granted(presignedLink)),
                        shareReplay(1),
                    ),
                };
            }
            return cached.url$;
        };

        return writeThroughPresigned(this.pipeline, this.presigned, {
            scope: destination,
            key: destinationKey,
            size,
            partSize: RELAY_PART_BYTES,
            concurrency: RELAY_PART_CONCURRENCY,
            attributes: objectAttributes(metadata),
            body: range => this.readPart(sourceUrl, () => cached = null, eTag, range),
            onProgress: onProgress && countPartBytes(onProgress),
        }, links.upload);
    }

    private readPart(sourceUrl: (partNumber: number) => Observable<string>, invalidate: () => void,
                     eTag: string, range: PartRange): Observable<Blob> {
        const expected = range.end - range.start;
        return defer(() => sourceUrl(range.partNumber)).pipe(
            switchMap(url => this.http.get(url, {
                // Not 'blob': Chrome refuses one over 5 MiB when free disk is low.
                responseType: 'arraybuffer',
                headers: new HttpHeaders({
                    // Range's end is INCLUSIVE on the wire; sliceRange's is not.
                    Range: `bytes=${range.start}-${range.end - 1}`,
                    // Sent verbatim: the stored value is quoted, and stripping breaks it.
                    'If-Match': eTag,
                }),
                // The pipeline's own per-part retry is the one that should run.
                context: new HttpContext().set(SKIP_RETRY, true),
            })),
            map(bytes => {
                // Content-Range is not exposed to the browser, so the body length is the only way
                // to catch a server that answered 200 with the whole object.
                if (bytes.byteLength !== expected) {
                    throw new Error(`Source returned ${bytes.byteLength} bytes for a ${expected}-byte range`);
                }
                // Handed on as a Blob: see readToBlob for why never as bytes.
                return new Blob([bytes]);
            }),
            catchError(error => {
                invalidate();
                return throwError(() => error instanceof HttpErrorResponse && error.status === 412
                    ? new SourceChangedError()
                    : error);
            }),
        );
    }
}
