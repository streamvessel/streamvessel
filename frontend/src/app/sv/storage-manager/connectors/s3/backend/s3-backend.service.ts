import { inject, Injectable } from '@angular/core';
import { scopeParams } from './wire-params';
import { AbstractApiService } from "../../../../common/service/abstract-api-service";
import { catchError, defer, EMPTY, expand, forkJoin, Observable, of, shareReplay, switchMap, throwError } from "rxjs";
import { DeletedObjects, DeleteFailure, DeleteSummary, StopSignal } from "../../../service/dto/delete-summary";
import { totalFolderDelete } from "../../../service/total-folder-delete";
import { fromFetch } from 'rxjs/fetch';
import { S3Object } from "../../../service/dto/s3-object";
import mime from 'mime';
import { map } from "rxjs/operators";
import { ConnectionScope, scopeRoot, storageRef } from "../../../common/connection-scope";
import { ObjectMetadata } from "../../../service/dto/ObjectMetadata";
import { FileCopiedMoved } from "../../../file-actions/file-copy-move/FileCopiedMoved";
import { S3Service } from "../../../service/s3-service";
import { FolderPageOptions, ListPage } from "../../../service/dto/list-page";
import { collapseListingPages } from '../../../common/collapse-listing-pages';
import { UnsupportedOnTarget } from "../../../service/dto/unsupported-on-target";
import { CompletedPart, ObjectAttributes, PresignedPart, RelayedObject, RelayLinks, RelayLinksBatch, UploadLink } from "../../../service/dto/multipart";
import { UnfinishedUpload, UnfinishedUploadParts } from '../../../service/dto/unfinished-upload';
import { PackagedOriginAccessService, transferHostLabel, whenGranted } from '../../../../../service/packaged-origin-access.service';
import { BucketExposure } from '../../../service/dto/bucket-exposure';
import { BucketSizeChunk, BucketMetrics } from '../../../service/dto/bucket-size';
import { HistorySizeChunk } from '../../../service/dto/history-size';

/** The server's history-size chunk, as it is sent. */
interface HistorySizeChunkAnswer {
    noncurrentBytes: number;
    noncurrentVersions: number;
    deleteMarkers: number;
    entries: number;
    nextKeyMarker?: string | null;
    nextVersionIdMarker?: string | null;
}
import { MAX_SINGLE_COPY_BYTES } from '../../../service/multipart-plan';
import { noRetry } from '../../../../../interceptors/http-context-tokens';
import { userFacing } from '../../../../../service/user-facing-error';
import {
    answersSpan, ByteSpan, lastBytes, ObjectChanged, RangeNotHonoured, rangeHeader, sizeInContentRange,
} from '../../../service/dto/byte-span';
import { ObjectRead } from '../../../service/dto/object-read';
import { StoredFile, strongEtag, writeConflictOn412, WrittenFile } from '../../../service/dto/stored-file';
import { BROWSER_READ_BLOCKED_MESSAGE, BrowserReadBlocked } from '../../../common/cors-remedy/browser-read-blocked';
import { packagedApp, targetName } from '../../../../../service/target';
import { UploadLinks } from '../../../service/dto/upload-links';
import { HttpErrorResponse } from '@angular/common/http';
import { PlacePermission } from '../../../common/access-level';
import {
    BucketVersioningFacts, BucketVersioningStatus, ExpectedCurrent, ObjectVersion, ObjectVersionPage, RestoredVersion,
    UndeleteRequest, UndeleteResult, VersionCursor, VersionRef,
} from '../../../service/dto/object-version';
import { deletedListingPage, versionCursorOf } from '../../../common/deleted-listing';

/**
 * The backend sends `null` for "visible, nothing permitted here". Every decode site must run this:
 * a leaked null resolves to a denial downstream on a place the caller may actually have rights to.
 */
function withPlacePermission<T extends S3Object>(object: T): T {
    return object.permission === null ? { ...object, permission: 'NONE' as const } : object;
}

function withPlacePermissions(objects: S3Object[]): S3Object[] {
    return objects.map(withPlacePermission);
}

/** A fetch's bare TypeError, typed for the remedy. Packaged apps read through a host grant, never under CORS. */
function readFailure(error: unknown, scope: ConnectionScope, key: string, link: string | undefined, ranged: boolean): unknown {
    if (!(error instanceof TypeError)) { return error; }
    return packagedApp()
        ? userFacing(new Error(PACKAGED_READ_FAILED_MESSAGE, { cause: error }))
        : new BrowserReadBlocked(storageRef(scope), key, link, ranged, { cause: error });
}

/** No CORS here, so the other causes a bare TypeError stands for are named as well. */
const PACKAGED_READ_FAILED_MESSAGE = BROWSER_READ_BLOCKED_MESSAGE + ' An http endpoint fails the same way (it must use '
    + 'https), and so does reading part of a file stored compressed (with a Content-Encoding).';

function streamOf(response: Response): ReadableStream<Uint8Array> {
    return response.body!;
}

const RANGE_LINK_TTL_MS = 60_000;

/** Entries per page of Show deleted's listing: a page of rows, as `/list/page` answers. */
const FOLDER_HISTORY_PAGE = 1000;

/** Jackson writes every field, null included. */
type Wire<T> = { [K in keyof T]: T[K] | null };

/** A version page as the server sends it. */
interface WireVersionPage {
    versions: Wire<ObjectVersion>[];
    folders?: string[] | null;
    nextKeyMarker?: string | null;
    nextVersionIdMarker?: string | null;
}

type WireRestoredVersion = Wire<RestoredVersion>;

/** Jackson writes every field, null included; the app's types say absent. */
function withoutNulls<T extends object>(value: T): Partial<T> {
    return Object.fromEntries(Object.entries(value).filter(([, field]) => field !== null && field !== undefined)) as Partial<T>;
}

function versionParams(scope: ConnectionScope, ref: VersionRef): Record<string, string> {
    return { connectionId: scope.connectionId, bucket: scope.rootId, key: ref.key, versionId: ref.versionId };
}

/** A version cursor as the request's `keyMarker` and `versionIdMarker`. */
function versionCursorParams(cursor: VersionCursor | undefined): Record<string, string> {
    return {
        ...(cursor ? { keyMarker: cursor.keyMarker } : {}),
        ...(cursor?.versionIdMarker ? { versionIdMarker: cursor.versionIdMarker } : {}),
    };
}

/** A version page's entries, and the cursor to its next page if it has one. */
function versionPageOf(page: WireVersionPage): { entries: ObjectVersion[]; next?: VersionCursor } {
    return {
        // A null level is "may see it, do nothing", as on a listed file; every other null is absent.
        entries: page.versions.map(version => ({
            ...withoutNulls(version),
            ...(version.permission === null ? { permission: 'NONE' as const } : {}),
        }) as ObjectVersion),
        ...(page.nextKeyMarker
            ? { next: { keyMarker: page.nextKeyMarker, ...(page.nextVersionIdMarker ? { versionIdMarker: page.nextVersionIdMarker } : {}) } }
            : {}),
    };
}

/** What one page of `/list/page` lists: one level, its sub-folders only, or everything at any depth. */
type ListMode = 'children' | 'folders' | 'all';

/** A page as the backend sends it. */
interface WirePage {
    items: S3Object[];
    nextContinuationToken?: string | null;
}

/**
 * Every page from `start` on, one emission per request. Each request is one page, so `expand`
 * fetches the next from the last and never re-drains.
 */
function drain<P extends { nextContinuationToken?: string | null }>(
    page: (token?: string) => Observable<P>, start?: string, going: () => boolean = () => true): Observable<P> {
    return page(start).pipe(expand(last => last.nextContinuationToken && going() ? page(last.nextContinuationToken) : EMPTY));
}

interface WireFolderDeletePage {
    deleted: number;
    deletedKeys?: string[];
    refused: DeleteFailure[];
    nextContinuationToken?: string | null;
}

function fromWirePage(page: WirePage): ListPage {
    return {
        files: withPlacePermissions(page.items),
        ...(page.nextContinuationToken ? { nextContinuationToken: page.nextContinuationToken } : {}),
    };
}

/**
 * `GET /s3/connections/{id}/item` as the backend sends it. "Missing" and "a folder" are answers,
 * not errors: `exists` false, or `isFolder` true for a key that only prefixes objects.
 */
export interface WireItem {
    exists: boolean;
    isFolder?: boolean;
    size?: number;
    etag?: string;
    lastModified?: string;
    contentType?: string;
    /** The caller's level at the key, stamped as the listing stamps a row; null is browse-only. */
    permission?: PlacePermission | null;
}

/** What a backend without the item route answers it with. */
const ROUTE_MISSING = new Set([404, 405, 501]);

/**
 * Whether a failure of the item route means the backend has no such route, which holds for every
 * key. A 404 or 501 the storage answered (a bucket that has gone, a HEAD the provider does not
 * implement) carries the provider in its ErrorResponse body; Spring's own "no handler" 404 does not.
 */
function itemRouteMissing(error: HttpErrorResponse): boolean {
    return ROUTE_MISSING.has(error.status) && !error.error?.provider;
}

@Injectable({
    providedIn: 'root'
})
export class S3BackendService extends AbstractApiService implements S3Service{
    API_ROUTE = '/s3';

    private readonly originAccess = inject(PackagedOriginAccessService);

    private readonly rangeLinks = new Map<string, { at: number; link$: Observable<string> }>();

    /** `GET /s3/list/page`, the one paged listing, at most 1000 entries per request. */
    private listPage(storageDescriptor: ConnectionScope, path: string, mode: ListMode, token?: string): Observable<ListPage> {
        if (!storageDescriptor.rootId) {
            return throwError(() => userFacing(new Error('Pick a bucket first.')));
        }
        return this.http.get<WirePage>(this.getApiRoute() + '/list/page', {
            params: {
                ...scopeParams(storageDescriptor),
                path: path,
                mode: mode,
                ...(token ? { continuationToken: token } : {}),
            }
        }).pipe(map(fromWirePage));
    }

    listFilesWithCommonPrefixPaged(
        storageDescriptor: ConnectionScope,
        prefix: string,
        startToken?: string,
    ): Observable<ListPage> {
        return drain(token => this.listPage(storageDescriptor, prefix, 'all', token), startToken);
    }

    /** A presigned GET the browser may fetch, once any host grant it needs is in place. */
    private readableLink(storageDescriptor: ConnectionScope, key: string): Observable<string> {
        return this.getInternalPresignedLink(storageDescriptor, key).pipe(
            // fetch(undefined) resolves 'undefined' against the app's own URL, which the
            // SPA answers with index.html and a 200 — so the relay would ship that.
            switchMap(({ presignedLink }) => presignedLink
                ? whenGranted(transferHostLabel(presignedLink),
                    this.originAccess.ensureForTransferUrl(presignedLink), presignedLink)
                : throwError(() => new Error('The backend returned no link for this object'))),
        );
    }

    /**
     * Browsing an archive is a few reads of one object in quick succession, and a link per read
     * would put a backend round trip in front of each. Range is not part of the presigned
     * signature, so one link serves them all; it is kept briefly, well inside any presign's life.
     */
    private readLink(storageDescriptor: ConnectionScope, key: string): { cacheKey: string; link$: Observable<string> } {
        const cacheKey = JSON.stringify([storageDescriptor.connectionId, storageDescriptor.rootId, key]);
        for (const [held, entry] of this.rangeLinks) {
            if (Date.now() - entry.at >= RANGE_LINK_TTL_MS) { this.rangeLinks.delete(held); }
        }
        let entry = this.rangeLinks.get(cacheKey);
        if (!entry) {
            entry = { at: Date.now(), link$: this.readableLink(storageDescriptor, key).pipe(
                // refCount: a request nobody waits for any more is cancelled; a link that arrived is kept.
                shareReplay({ bufferSize: 1, refCount: true })) };
            this.rangeLinks.set(cacheKey, entry);
        }
        return { cacheKey, link$: entry.link$ };
    }

    /** Drops one bucket's cached read links: a refused answer may be cached under the old URL. */
    forgetReadLinks(connectionId: string, bucket: string): void {
        // A read link's key starts with these two, as `readLink` builds it.
        const prefix = JSON.stringify([connectionId, bucket]).slice(0, -1) + ',';
        for (const held of this.rangeLinks.keys()) {
            if (held.startsWith(prefix)) { this.rangeLinks.delete(held); }
        }
    }

    getObjectRange(storageDescriptor: ConnectionScope, key: string, span: ByteSpan): Observable<ReadableStream<Uint8Array>> {
        return this.fetched(storageDescriptor, key, span).pipe(map(streamOf));
    }

    getObjectStream(storageDescriptor: ConnectionScope, key: string): Observable<ReadableStream> {
        return this.fetched(storageDescriptor, key, 'whole').pipe(map(streamOf));
    }

    /**
     * An Azure blob's bytes with their ETag; `ObjectChanged` when it is no longer `ifMatch`. Azure
     * answers no suffix range, so the end of a blob is asked for by its size, which the server knows.
     */
    readRevision(storageDescriptor: ConnectionScope, key: string, span: ByteSpan | 'whole',
                 ifMatch?: string): Observable<ObjectRead> {
        const read = (asked: ByteSpan | 'whole', size?: number) => this.fetched(storageDescriptor, key, asked, {
            // A name read again soon may hold another blob: never from the browser's cache.
            cache: 'no-store', ...(ifMatch ? { headers: { 'If-Match': ifMatch } } : {}),
            // Past the end of a blob whose size was just told: it has shrunk since.
        }, size === undefined ? [412] : [412, 416]).pipe(map(response => {
            const total = sizeInContentRange(response.headers.get('Content-Range'));
            if (size !== undefined && total !== undefined && total !== size) {
                void response.body!.cancel();
                throw new ObjectChanged();
            }
            return { stream: streamOf(response), etag: strongEtag(response.headers.get('ETag')) };
        }));
        if (span === 'whole' || !('suffix' in span)) { return read(span); }
        // The link is asked for beside the size, and kept for the read that follows.
        return forkJoin([
            this.describeObject(storageDescriptor, key), this.readLink(storageDescriptor, key).link$,
        ]).pipe(switchMap(([object]) => {
            if (!object || object.key.endsWith('/')) {
                return throwError(() => new Error('The object could not be read (404)'));
            }
            return object.size ? read(lastBytes(object.size, span.suffix), object.size)
                : of({ stream: new Response('').body! });
        }));
    }

    /** One GET of the object through its read link, checked to hold what was asked for. A status in
     *  `changed` says the object is another revision by now. */
    private fetched(storageDescriptor: ConnectionScope, key: string, span: ByteSpan | 'whole',
                    init: { cache?: RequestCache; headers?: Record<string, string> } = {},
                    changed: number[] = []): Observable<Response> {
        const { cacheKey, link$ } = this.readLink(storageDescriptor, key);
        const whole = span === 'whole';
        let tried: string | undefined;
        return link$.pipe(
            switchMap(link => fromFetch(tried = link, {
                ...init, headers: { ...init.headers, ...(whole ? {} : { Range: rangeHeader(span) }) },
            })),
            map(response => {
                const length = response.headers.get('Content-Length');
                if (whole ? !response.ok
                    : !answersSpan(span, response.status, length === null ? undefined : Number(length))) {
                    // Nothing will read it, and an unread body holds the connection open.
                    void response.body?.cancel();
                    throw changed.includes(response.status) ? new ObjectChanged()
                        : response.ok ? new RangeNotHonoured()
                        : new Error(`The object could not be read (${response.status})`);
                }
                if (!response.body) {
                    throw new Error('The object came back with no content');
                }
                return response;
            }),
            catchError(error => {
                // An expired or refused link must not be handed to the next read.
                this.rangeLinks.delete(cacheKey);
                return throwError(() => readFailure(error, storageDescriptor, key, tried, !whole));
            }),
        );
    }

    listFolderPage(storageDescriptor: ConnectionScope, path: string,
                   options: FolderPageOptions = {}): Observable<ListPage> {
        if (options.includeDeleted) {
            return this.listFolderHistoryPage(storageDescriptor, path, options);
        }
        return this.listPage(storageDescriptor, path, options.foldersOnly ? 'folders' : 'children', options.token);
    }

    /** Show deleted's page: the folder's history through `GET /object/versions` with a delimiter, owner only. */
    private listFolderHistoryPage(storageDescriptor: ConnectionScope, path: string,
                                  options: FolderPageOptions): Observable<ListPage> {
        if (!storageDescriptor.rootId) {
            return throwError(() => userFacing(new Error('Pick a bucket first.')));
        }
        const params: Record<string, string> = {
            connectionId: storageDescriptor.connectionId, bucket: storageDescriptor.rootId,
            prefix: path, delimiter: '/', limit: String(FOLDER_HISTORY_PAGE),
            ...versionCursorParams(versionCursorOf(options.token)),
        };
        return this.http.get<WireVersionPage>(this.getApiRoute() + '/object/versions', { params }).pipe(
            map(page => deletedListingPage(storageDescriptor.rootId, {
                folders: page.folders ?? [],
                ...versionPageOf(page),
            }, options.foldersOnly)));
    }

    listFilesAndSubfolders(storageDescriptor: ConnectionScope, prefix: string): Observable<S3Object[]> {
        return this.wholeFolder(storageDescriptor, prefix, false);
    }

    listSubfolders(storageDescriptor: ConnectionScope, prefix: string): Observable<S3Object[]> {
        return this.wholeFolder(storageDescriptor, prefix, true);
    }

    /** The whole level, a page per request: the backend no longer answers a folder in one. */
    private wholeFolder(storageDescriptor: ConnectionScope, path: string, foldersOnly: boolean): Observable<S3Object[]> {
        return drain(token => this.listFolderPage(storageDescriptor, path, { foldersOnly, token })).pipe(
            map(page => page.files),
            collapseListingPages(),
        );
    }

    generatePresignedLink(storageDescriptor: ConnectionScope, key: string, durationSeconds: number): Observable<any> {
        return this.http.get(this.getApiRoute() + '/object', {
            params: {
                ...scopeParams(storageDescriptor),
                key: key,
                expirationMinutes: Math.max(1, Math.ceil(durationSeconds / 60))
            }
        });
    }

    getViewLink(storageDescriptor: ConnectionScope, key: string): Observable<string> {
        return this.getInternalPresignedLink(storageDescriptor, key).pipe(
            map(({ presignedLink }) => presignedLink));
    }

    /** Every link the backend signs for the app itself is an attachment but the tab's. */
    getSaveLink(storageDescriptor: ConnectionScope, key: string): Observable<string> {
        return this.getViewLink(storageDescriptor, key);
    }

    /** The backend decides what is passive; one that predates `inline` ignores it and answers
     *  the attachment link, which downloads as it always did. */
    getTabLink(storageDescriptor: ConnectionScope, key: string): Observable<string> {
        return this.http.get<{ presignedLink: string }>(this.getApiRoute() + '/object', {
            params: { ...scopeParams(storageDescriptor), key, internal: true, inline: true },
        }).pipe(map(({ presignedLink }) => presignedLink));
    }

    getInternalPresignedLink(storageDescriptor: ConnectionScope, key: string): Observable<any> {
        return this.http.get(this.getApiRoute() + '/object', {
            params: {
                ...scopeParams(storageDescriptor),
                key: key,
                internal: true
            }
        });
    }

    getInternalUploadPresignedLink(storageDescriptor: ConnectionScope, key: string): Observable<any> {
        return this.http.get(this.getApiRoute() + '/object', {
            params: {
                ...scopeParams(storageDescriptor),
                key: key,
                internal: true,
                upload: true
            }
        });
    }

    /** A single-PUT link that stores `attributes`, as the multipart create would. An older
     *  backend answers 404 or 405; one that cannot sign an attribute, 400. */
    createUploadLink(storageDescriptor: ConnectionScope, key: string,
                     attributes: ObjectAttributes = {}): Observable<UploadLink> {
        return this.http.post<UploadLink>(this.getApiRoute() + '/object/upload-link', attributes,
            { params: this.multipartParams(storageDescriptor, key) });
    }

    /** The source's metadata, its GET link and the destination PUT, in one call. */
    createRelayLinks(source: ConnectionScope, sourceKey: string,
                     destination: ConnectionScope, key: string): Observable<RelayLinks> {
        return this.http.post<RelayLinks>(this.getApiRoute() + '/object/relay-links', null, {
            params: {
                sourceConnectionId: source.connectionId,
                sourceBucket: source.rootId,
                sourceKey,
                ...this.multipartParams(destination, key),
            },
        });
    }

    /** The relay links of many objects at once, at most 100 (the server's `POST /object/relay-links/batch`). */
    createRelayLinksBatch(source: ConnectionScope, destination: ConnectionScope,
                          objects: readonly RelayedObject[]): Observable<RelayLinksBatch> {
        return this.http.post<RelayLinksBatch>(this.getApiRoute() + '/object/relay-links/batch', { objects }, {
            params: {
                sourceConnectionId: source.connectionId,
                sourceBucket: source.rootId,
                connectionId: destination.connectionId,
                bucket: destination.rootId,
            },
        });
    }

    /** The same links as getInternalUploadPresignedLink, for many keys of one bucket at once. */
    getInternalUploadPresignedLinks(storageDescriptor: ConnectionScope, keys: readonly string[]): Observable<UploadLinks> {
        return this.http.post<UploadLinks>(this.getApiRoute() + '/object/upload-links', { keys }, {
            params: scopeParams(storageDescriptor),
        });
    }

    createMultipartUpload(storageDescriptor: ConnectionScope, key: string,
                          attributes: ObjectAttributes = {}): Observable<string> {
        return this.http.post<{ uploadId: string }>(
            this.getApiRoute() + '/object/multipart',
            attributes,
            { params: this.multipartParams(storageDescriptor, key) },
        ).pipe(map(response => response.uploadId));
    }

    presignUploadParts(storageDescriptor: ConnectionScope, key: string, uploadId: string,
                       partNumbers: number[]): Observable<PresignedPart[]> {
        return this.http.post<{ parts: PresignedPart[] }>(
            this.getApiRoute() + '/object/multipart/parts',
            { partNumbers },
            { params: this.multipartParams(storageDescriptor, key, uploadId) },
        ).pipe(map(response => response.parts));
    }

    completeMultipartUpload(storageDescriptor: ConnectionScope, key: string, uploadId: string,
                            parts: CompletedPart[]): Observable<S3Object> {
        return this.http.post<S3Object>(
            this.getApiRoute() + '/object/multipart/complete',
            { parts },
            { params: this.multipartParams(storageDescriptor, key, uploadId) },
        ).pipe(map(withPlacePermission));
    }

    abortMultipartUpload(storageDescriptor: ConnectionScope, key: string,
                         uploadId: string): Observable<void> {
        return this.http.delete<void>(this.getApiRoute() + '/object/multipart',
            { params: this.multipartParams(storageDescriptor, key, uploadId) });
    }

    /** Paths deliberately distinct from the create/presign/abort ones: a backend without these
     *  handlers answers 404 here, where a GET on an existing POST path would answer 405. */
    listUnfinishedUploads(storageDescriptor: ConnectionScope): Observable<UnfinishedUpload[]> {
        const params: Record<string, string> = {
            connectionId: storageDescriptor.connectionId,
            bucket: storageDescriptor.rootId,
        };
        const prefix = scopeRoot(storageDescriptor);
        if (prefix) {
            params['prefix'] = prefix;
        }
        return this.http.get<UnfinishedUpload[]>(this.getApiRoute() + '/object/multipart/uploads', { params });
    }

    measureUnfinishedUpload(storageDescriptor: ConnectionScope, key: string, uploadId: string): Observable<UnfinishedUploadParts> {
        return this.http.get<UnfinishedUploadParts>(this.getApiRoute() + '/object/multipart/uploads/parts',
            { params: this.multipartParams(storageDescriptor, key, uploadId) });
    }

    /** Named explicitly rather than spreading the descriptor: `rootPrefix` is not a parameter
     *  these endpoints accept, and an undefined value serialises as the string "undefined". */
    private multipartParams(storageDescriptor: ConnectionScope, key: string, uploadId?: string) {
        const params: Record<string, string> = {
            connectionId: storageDescriptor.connectionId,
            bucket: storageDescriptor.rootId,
            key,
        };
        if (uploadId) {
            params['uploadId'] = uploadId;
        }
        return params;
    }

    getObjectContent(storageDescriptor: ConnectionScope, key: string): Observable<string> {
        return this.getInternalPresignedLink(storageDescriptor, key).pipe(
            switchMap(presignedLinkObject => this.http.get(presignedLinkObject.presignedLink,
                { responseType: "text" })
            )
        )
    }

    /** As bytes, never `responseType: 'text'`, which decodes as UTF-8 and drops a BOM. The ETag
     *  is read where the backend sends one; until then it is absent
     *  and a save goes unconditional, as it always has. */
    getObjectFile(storageDescriptor: ConnectionScope, key: string): Observable<StoredFile> {
        return this.http.get(this.getApiRoute() + '/object/content', {
            params: {
                ...scopeParams(storageDescriptor),
                key: key
            },
            responseType: 'arraybuffer',
            observe: 'response',
        }).pipe(map(response => ({
            bytes: new Uint8Array(response.body ?? new ArrayBuffer(0)),
            etag: strongEtag(response.headers.get('ETag')),
        })));
    }

    /** `If-Match` goes to the backend, which passes it to S3 once it supports a conditional save;
     *  one that ignores it saves as before. */
    saveObject(storageDescriptor: ConnectionScope, key: string, content: string | Blob, ext: string,
               ifMatch?: string): Observable<WrittenFile> {
        const contentType = mime.getType(ext);
        return this.http.post<WrittenFile>(this.getApiRoute() + `/object/content`, new Blob([content]),
            {
                params: {
                    ...scopeParams(storageDescriptor),
                    key: key,
                    ...(contentType ? { contentType } : {}),
                },
                // The file's own type is a parameter: the backend takes the body only as bytes.
                headers: {
                    'Content-Type': 'application/octet-stream',
                    ...(ifMatch ? { 'If-Match': ifMatch } : {}),
                },
            }
        ).pipe(
            map(withPlacePermission),
            writeConflictOn412(ifMatch),
        );
    }

    deleteObject(storageDescriptor: ConnectionScope, key: string): Observable<Object> {
        return this.http.delete(this.getApiRoute() + `/object`, {
            params: {
                ...scopeParams(storageDescriptor),
                key
            }
        })
    }

    deleteObjectsWithPrefix(storageDescriptor: ConnectionScope, keyPrefix: string,
                            onDeleted?: DeletedObjects, stop?: StopSignal): Observable<DeleteSummary> {
        const deletePage = (continuationToken?: string) =>
            this.http.delete<WireFolderDeletePage>(this.getApiRoute() + `/object/folder/page`, {
                params: {
                    ...scopeParams(storageDescriptor),
                    keyPrefix,
                    ...(continuationToken ? { continuationToken } : {}),
                },
                // A retry after a lost answer deletes the next page, so the lost one's count and
                // refusals would go unreported.
                ...noRetry(),
            });
        return defer(() => {
            let stopped = false;
            const going = () => {
                stopped = !!stop?.requested;
                return !stopped;
            };
            return (going() ? drain(deletePage, undefined, going) : EMPTY).pipe(
                map((page): DeleteSummary => ({ deleted: page.deleted, errors: page.refused, keys: page.deletedKeys })),
                totalFolderDelete(onDeleted, () => stopped),
            );
        });
    }

    createFolder(storageDescriptor: ConnectionScope, keyPrefix: string): Observable<S3Object> {
        return this.saveObject(storageDescriptor, keyPrefix + '/', '', '');
    }

    /**
     * The item routes the backend answered as a route it does not have: a backend older than the
     * route says so for every key, so asking again only adds a request to each lookup. Keyed by
     * the route itself (server and connection), because a 404 can also be a connection that has
     * gone, and a packaged app can change server without a reload.
     */
    private readonly itemRoutesMissing = new Set<string>();

    /**
     * One request (the server's lookup: a HEAD, then a one-key listing of `<key>/`; for a key sent
     * with its slash, the listing alone). A backend that
     * predates the route refuses with `UnsupportedOnTarget`, and the caller pages the folder.
     * Not found is `exists: false`, never a 404, which is what lets a 404 mean the route.
     *
     * A 403 (the storage's, as a policy scoped to a prefix answers a missing key, or the
     * backend's for a key outside the caller's share) and a 404 or 501 the storage answered refuse
     * the same way for this lookup only: paging the folder gives the real answer or the real error.
     */
    describeObject(storageDescriptor: ConnectionScope, key: string): Observable<S3Object | undefined> {
        const unsupported = () => new UnsupportedOnTarget('describeObject', targetName());
        const route = this.getApiRoute() + `/connections/${encodeURIComponent(storageDescriptor.connectionId)}/item`;
        if (this.itemRoutesMissing.has(route)) {
            return throwError(unsupported);
        }
        const bucket = storageDescriptor.rootId;
        const bare = key.replace(/\/$/, '');
        const folderOnly = key.endsWith('/');
        return this.http.get<WireItem>(route, {
            params: {
                bucket,
                ...(storageDescriptor.rootPrefix ? { rootPrefix: storageDescriptor.rootPrefix } : {}),
                // Sent with its slash, the server asks for the folder alone.
                key,
            },
        }).pipe(
            map(item => {
                // the server answers a slashed key with a folder only; anything else, page instead.
                if (folderOnly && item?.exists && !item.isFolder) {
                    throw unsupported();
                }
                return item?.exists ? withPlacePermission({
                    bucket,
                    key: item.isFolder ? bare + '/' : bare,
                    size: item.isFolder ? 0 : item.size ?? 0,
                    lastModified: item.lastModified,
                    permission: item.permission,
                } as S3Object) : undefined;
            }),
            catchError(error => {
                if (!(error instanceof HttpErrorResponse)) {
                    return throwError(() => error);
                }
                if (itemRouteMissing(error)) {
                    this.itemRoutesMissing.add(route);
                    return throwError(unsupported);
                }
                return [403, 404, 501].includes(error.status)
                    ? throwError(unsupported)
                    : throwError(() => error);
            }),
        );
    }

    getMetadata(storageDescriptor: ConnectionScope, key: string): Observable<ObjectMetadata> {
        return this.http.get<ObjectMetadata>(this.getApiRoute() + `/object/metadata`, {
            params: {
                ...scopeParams(storageDescriptor),
                key: key
            }
        })
    }

    saveMetadata(storageDescriptor: ConnectionScope, key: string, objectMetadata: ObjectMetadata): Observable<ObjectMetadata> {
        return this.http.post<ObjectMetadata>(this.getApiRoute() + `/object/metadata`, objectMetadata, {
            params: {
                ...scopeParams(storageDescriptor),
                key: key
            }
        });
    }

    copyObject(storageDescriptor: ConnectionScope,
               sourceObject: S3Object,
               destinationBucket: string,
               destinationKey: string,
               deleteAfterCopy: boolean,
               destinationStorageDescriptor?: ConnectionScope): Observable<FileCopiedMoved> {
        // This class is a thin HTTP wrapper and the server's DTO has no destinationConnectionId, so it
        // cannot serve this alone — DynamicS3Service routes the case to the relay.
        if (destinationStorageDescriptor && destinationStorageDescriptor.connectionId !== storageDescriptor.connectionId) {
            return throwError(() => new UnsupportedOnTarget('cross-connection copy', 'web'));
        }
        const copyRequest: CopyObjectRequest = {
            sourceBucket: storageDescriptor.rootId,
            sourceKey: sourceObject.key,
            destinationBucket: destinationBucket,
            destinationKey: destinationKey,
            deleteAfterCopy: deleteAfterCopy
        }
        return this.http.post<S3Object>(this.getApiRoute() + `/object/copy`, copyRequest, {
            params: {
                connectionId: storageDescriptor.connectionId
            },
            // Past 5 GiB the backend copies in parts and can outlast the ingress's 100 s, which
            // answers 5xx while the copy runs on. A retry would start a second copy racing it.
            ...(sourceObject.size > MAX_SINGLE_COPY_BYTES ? noRetry() : {}),
        }).pipe(
            map(s3Object => {
                const destinationObject = withPlacePermission({ ...s3Object, size: sourceObject.size });
                return { sourceObject, destinationObject, moved: deleteAfterCopy };
            })
        )
    }

    /** No `outsideZone` here, unlike the device path: this is one backend request, run in the
     *  zone its caller asks from. A
     *  404/405 (`isEndpointMissing`) and a 403 both propagate as errors rather than becoming a
     *  reading — the backend, not this method, decides what a bucket's exposure is. */
    checkExposure(storageDescriptor: ConnectionScope): Observable<BucketExposure> {
        const params: Record<string, string> = {
            connectionId: storageDescriptor.connectionId,
            bucket: storageDescriptor.rootId,
        };
        return this.http.get<BucketExposure>(this.getApiRoute() + '/object/bucket/exposure', { params });
    }

    /** Paths deliberately distinct from create/presign/abort: a backend without these handlers
     *  answers 404 here, which the page reads as "not available yet", where a GET on an existing
     *  POST path would answer 405. No `outsideZone`, unlike the device path: this is one backend
     *  request, which runs in the zone its caller asks from. */
    measureBucketChunk(storageDescriptor: ConnectionScope, resumeFrom?: string): Observable<BucketSizeChunk> {
        const params: Record<string, string> = {
            connectionId: storageDescriptor.connectionId,
            bucket: storageDescriptor.rootId,
        };
        // Named explicitly, never spread: an undefined value serialises as the string
        // "undefined", and `prefix` is what keeps a scoped connection measuring only the part
        // of the bucket it can see.
        const prefix = scopeRoot(storageDescriptor);
        if (prefix) {
            params['prefix'] = prefix;
        }
        if (resumeFrom) {
            params['continuationToken'] = resumeFrom;
        }
        return this.http.get<BucketSizeChunk>(this.getApiRoute() + '/object/bucket/size', { params });
    }

    measureHistoryChunk(storageDescriptor: ConnectionScope, start?: VersionCursor): Observable<HistorySizeChunk> {
        const params: Record<string, string> = {
            connectionId: storageDescriptor.connectionId,
            bucket: storageDescriptor.rootId,
        };
        const prefix = scopeRoot(storageDescriptor);
        if (prefix) {
            params['prefix'] = prefix;
        }
        if (start) {
            params['keyMarker'] = start.keyMarker;
            if (start.versionIdMarker) {
                params['versionIdMarker'] = start.versionIdMarker;
            }
        }
        return this.http.get<HistorySizeChunkAnswer>(this.getApiRoute() + '/object/bucket/versions/size', { params }).pipe(
            map(answer => ({
                noncurrentBytes: answer.noncurrentBytes,
                noncurrentVersions: answer.noncurrentVersions,
                deleteMarkers: answer.deleteMarkers,
                entries: answer.entries,
                ...(answer.nextKeyMarker ? { next: {
                    keyMarker: answer.nextKeyMarker,
                    ...(answer.nextVersionIdMarker ? { versionIdMarker: answer.nextVersionIdMarker } : {}),
                } } : {}),
            })),
        );
    }

    readBucketMetrics(storageDescriptor: ConnectionScope): Observable<BucketMetrics> {
        const params: Record<string, string> = {
            connectionId: storageDescriptor.connectionId,
            bucket: storageDescriptor.rootId,
        };
        return this.http.get<BucketMetrics>(this.getApiRoute() + '/object/bucket/metrics', { params });
    }

    // ── a file's history: the server's /object/versions routes (backend/docs/design-notes/versioning.md) ───────

    /** The bucket's versioning status route, owner or recipient. */
    getBucketVersioning(storageDescriptor: ConnectionScope): Observable<BucketVersioningStatus> {
        const url = `${this.getApiRoute()}/connections/${encodeURIComponent(storageDescriptor.connectionId)}/versioning`;
        return this.http.get<{ status: BucketVersioningStatus }>(url, { params: { bucket: storageDescriptor.rootId } })
            .pipe(map(answer => answer.status));
    }

    /**
     * The status with the owner's facts. A backend older than them answers the status alone, which
     * reads as `deletedFiles: false`, so the app leaves out what that backend cannot do. A share's
     * recipient never gets the owner's facts; a backend that tells them their history
     * (`ConnectionScope.history`) lists and restores deleted files too.
     */
    getBucketVersioningFacts(storageDescriptor: ConnectionScope): Observable<BucketVersioningFacts> {
        const url = `${this.getApiRoute()}/connections/${encodeURIComponent(storageDescriptor.connectionId)}/versioning`;
        return this.http.get<Wire<Omit<BucketVersioningFacts, 'deletedFiles'>>>(url, { params: { bucket: storageDescriptor.rootId } })
            .pipe(map(answer => {
                const facts = withoutNulls(answer) as Omit<BucketVersioningFacts, 'deletedFiles'>;
                const deletedFiles = typeof facts.canChange === 'boolean' || storageDescriptor.history !== undefined;
                return { ...facts, canChange: facts.canChange === true, deletedFiles };
            }));
    }

    undelete(storageDescriptor: ConnectionScope,
             request: UndeleteRequest): Observable<UndeleteResult> {
        return this.http.post<Wire<UndeleteResult>>(this.getApiRoute() + '/object/versions/undelete', request, {
            params: { connectionId: storageDescriptor.connectionId, bucket: storageDescriptor.rootId },
        }).pipe(map(result => withoutNulls(result) as UndeleteResult));
    }

    deleteObjectVersion(storageDescriptor: ConnectionScope, ref: VersionRef): Observable<void> {
        return this.http.delete<void>(this.getApiRoute() + '/object/versions', { params: versionParams(storageDescriptor, ref) });
    }

    listObjectVersions(storageDescriptor: ConnectionScope, key: string, cursor?: VersionCursor): Observable<ObjectVersionPage> {
        const params: Record<string, string> = {
            connectionId: storageDescriptor.connectionId, bucket: storageDescriptor.rootId, key, ...versionCursorParams(cursor),
        };
        return this.http.get<WireVersionPage>(this.getApiRoute() + '/object/versions', { params }).pipe(
            map(page => {
                const { entries, next } = versionPageOf(page);
                return { versions: entries, ...(next ? { next } : {}) };
            }));
    }

    /** Through the backend, as `getObjectFile` reads the current file: no CORS rule is needed. */
    getVersionFile(storageDescriptor: ConnectionScope, ref: VersionRef): Observable<StoredFile> {
        return this.http.get(this.getApiRoute() + '/object/versions/content', {
            params: versionParams(storageDescriptor, ref),
            responseType: 'arraybuffer',
        }).pipe(map(body => ({ bytes: new Uint8Array(body ?? new ArrayBuffer(0)) })));
    }

    /** Straight from the bucket on the version's own link, as `getObjectStream` reads the current file. */
    getVersionStream(storageDescriptor: ConnectionScope, ref: VersionRef): Observable<ReadableStream> {
        let tried: string | undefined;
        return this.getVersionLink(storageDescriptor, ref, false).pipe(
            switchMap(link => fromFetch(tried = link)),
            map(response => {
                if (!response.ok) {
                    void response.body?.cancel();
                    throw new Error(`The version could not be read (${response.status})`);
                }
                if (!response.body) { throw new Error('The version came back with no content'); }
                return response.body;
            }),
            catchError(error => throwError(() => readFailure(error, storageDescriptor, ref.key, tried, false))),
        );
    }

    getVersionLink(storageDescriptor: ConnectionScope, ref: VersionRef, inline: boolean): Observable<string> {
        return this.http.get<{ presignedLink: string }>(this.getApiRoute() + '/object/versions/link', {
            params: { ...versionParams(storageDescriptor, ref), ...(inline ? { inline: 'true' } : {}) },
        }).pipe(map(answer => answer.presignedLink));
    }

    getVersionMetadata(storageDescriptor: ConnectionScope, ref: VersionRef): Observable<ObjectMetadata> {
        return this.http.get<ObjectMetadata>(this.getApiRoute() + '/object/versions/metadata',
            { params: versionParams(storageDescriptor, ref) });
    }

    restoreVersion(storageDescriptor: ConnectionScope, ref: VersionRef, expected?: ExpectedCurrent): Observable<RestoredVersion> {
        const body = {
            key: ref.key,
            versionId: ref.versionId,
            ...(expected?.versionId ? { expectedCurrentVersionId: expected.versionId } : {}),
            ...(expected?.etag ? { expectedCurrentETag: expected.etag } : {}),
        };
        const params = { connectionId: storageDescriptor.connectionId, bucket: storageDescriptor.rootId };
        return this.http.post<WireRestoredVersion>(this.getApiRoute() + '/object/versions/restore', body, { params }).pipe(
            map(restored => withoutNulls(restored) as RestoredVersion),
            // A restore is a write the caller pinned: a lost pin reads as the editor's conflict does.
            writeConflictOn412<RestoredVersion>(expected?.versionId ?? expected?.etag),
        );
    }
}
