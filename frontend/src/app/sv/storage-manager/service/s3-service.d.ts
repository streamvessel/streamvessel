import { ConnectionScope } from "../common/connection-scope";
import { Observable } from "rxjs";
import { DeletedObjects, DeleteSummary } from "./dto/delete-summary";
import { S3Object } from "./dto/s3-object";
import { ObjectMetadata } from "./dto/ObjectMetadata";
import { FileCopiedMoved } from "../file-actions/file-copy-move/FileCopiedMoved";
import { BytesMoved } from "./bytes-moved";
import { FolderPageOptions, ListPage } from './dto/list-page';
import { UnfinishedUpload, UnfinishedUploadParts } from './dto/unfinished-upload';
import { BucketExposure } from './dto/bucket-exposure';
import { BucketSizeChunk, BucketMetrics } from './dto/bucket-size';
import { HistorySizeChunk } from './dto/history-size';
import { ByteSpan } from './dto/byte-span';
import { StoredFile, WrittenFile } from './dto/stored-file';
import {
    BucketVersioningFacts, BucketVersioningStatus, ExpectedCurrent, UndeleteRequest, UndeleteResult, ObjectVersionPage, RestoredVersion, VersionCursor, VersionRef,
} from './dto/object-version';

interface S3Service {
    /**
     * Emits one page per S3 response and then completes — a single subscription
     * drains the whole listing. `startToken` RESUMES a scan abandoned part-way
     * (unsubscribed mid-drain at the cost prompt); it is not a cursor for
     * fetching "the next page". Re-subscribing per page re-drains from that
     * point and duplicates work exponentially.
     *
     * Callers MUST collect every emission. Taking only the first
     * (`firstValueFrom` / `take(1)` / `toPromise()`) silently truncates to the
     * first page on every target: the backend answers at most 1000 objects per
     * request, the same page S3 itself returns.
     */
    listFilesWithCommonPrefixPaged(storageDescriptor: ConnectionScope, prefix: string, startToken?: string): Observable<ListPage>;

    /** On the web target `S3BackendService` serves this through a presigned link. */
    getObjectStream(storageDescriptor: ConnectionScope, key: string): Observable<ReadableStream>;

    /**
     * Part of an object, as a stream: what lets an archive be browsed without downloading it.
     * Errors with `RangeNotHonoured` rather than hand back the whole object from a server that
     * ignored the Range header — see `answersSpan`.
     */
    getObjectRange(storageDescriptor: ConnectionScope, key: string, span: ByteSpan): Observable<ReadableStream<Uint8Array>>;

    /**
     * One page (at most 1000 entries) of a folder level, for a view that loads as the user scrolls.
     * Emits ONCE, then completes; pass the page's `nextContinuationToken` back as `token` for the
     * next one. A `foldersOnly` page drops the page's objects, so it may be empty while a token
     * still follows. Each call is one request: unlike `listFilesWithCommonPrefixPaged`, nothing
     * here drains.
     */
    listFolderPage(storageDescriptor: ConnectionScope, path: string, options?: FolderPageOptions): Observable<ListPage>;

    /**
     * Emits ONCE with the whole folder level, then completes. Unlike
     * `listFilesWithCommonPrefixPaged`, every target drains its own pages first — the extension
     * collapses them with a seeded `reduce`, the web pages `listFolderPage` the same way. A view
     * showing a folder pages with `listFolderPage` instead: a folder can hold millions of objects.
     * Do not add a per-page emission back: three separate consumers assumed a single one and
     * silently dropped pages.
     */
    listFilesAndSubfolders(storageDescriptor: ConnectionScope, path: string): Observable<S3Object[]>;

    /** Emits ONCE with every subfolder of `path`, then completes. See `listFilesAndSubfolders`. */
    listSubfolders(storageDescriptor: ConnectionScope, path: string): Observable<S3Object[]>;

    generatePresignedLink(storageDescriptor: ConnectionScope, key: string, duration: number): Observable<any>;

    getInternalPresignedLink(storageDescriptor: ConnectionScope, key: string): Observable<any>;

    /**
     * A short-lived presigned GET for a viewer to load straight from the bucket: a media element
     * streams it and seeks with Range, and needs no CORS. The extension and desktop sign it locally
     * rather than reading the object, which `getInternalPresignedLink` does there. Undefined
     * where the page could not load the link: the viewer then reads the object instead.
     */
    getViewLink(storageDescriptor: ConnectionScope, key: string): Observable<string | undefined>;

    /**
     * The link the viewer's Open in new tab sends the browser to: shown, not saved, for a file
     * whose name says it is passive (`tabSafeType`), typed by that name; any other file gets the
     * plain link it always had. Only the tab uses it, so a provider that refused the response
     * overrides would cost that button and nothing else.
     */
    getTabLink(storageDescriptor: ConnectionScope, key: string): Observable<string>;

    /**
     * The link a browser download starts from: always an attachment, whatever the file's type.
     * Undefined where the browser would not take it, for a plain-http server off this machine.
     */
    getSaveLink(storageDescriptor: ConnectionScope, key: string): Observable<string | undefined>;

    getInternalUploadPresignedLink(storageDescriptor: ConnectionScope, key: string): Observable<any>;

    getObjectContent(storageDescriptor: ConnectionScope, key: string): Observable<string>;

    /** The object's bytes as stored and its ETag where the answer carries one. */
    getObjectFile(storageDescriptor: ConnectionScope, key: string): Observable<StoredFile>;

    /** `ifMatch` makes the write conditional: a 412 fails with `WriteConflict`. */
    saveObject(storageDescriptor: ConnectionScope, key: string, content: string | Blob, ext: string,
               ifMatch?: string): Observable<WrittenFile>;

    deleteObject(storageDescriptor: ConnectionScope, key: string): Observable<Object>;

    deleteObjectsWithPrefix(storageDescriptor: ConnectionScope, keyPrefix: string,
                            onDeleted?: DeletedObjects): Observable<DeleteSummary>;

    createFolder(storageDescriptor: ConnectionScope, keyPrefix: string): Observable<S3Object>;

    /**
     * The row a listing of `key`'s folder would hold for it, in one lookup rather than a page
     * of that folder: a HEAD, then (when no object answers) one listing of `<key>/` with
     * MaxKeys 1. `key` written with its trailing slash names the folder alone: no HEAD, so an
     * object of the same name without the slash is never the answer. Emits ONCE: the object (with the
     * level the caller holds there, stamped as a listing stamps it), a folder as an object
     * whose key ends in '/', or undefined when neither exists. A target that cannot answer
     * errors with `UnsupportedOnTarget`, and the caller pages the folder instead.
     */
    describeObject(storageDescriptor: ConnectionScope, key: string): Observable<S3Object | undefined>;

    getMetadata(storageDescriptor: ConnectionScope, key: string): Observable<ObjectMetadata>;

    saveMetadata(storageDescriptor: ConnectionScope, key: string, objectMetadata: ObjectMetadata): Observable<ObjectMetadata>;

    copyObject(storageDescriptor: ConnectionScope,
               sourceObject: S3Object,
               destinationBucket: string,
               destinationKey: string,
               deleteAfterCopy: boolean,
               destinationStorageDescriptor?: ConnectionScope,
               onProgress?: BytesMoved): Observable<FileCopiedMoved>;

    /**
     * Emits ONCE with every unfinished multipart upload under the scope's bucket and root
     * prefix, then completes. Every target drains its own pages first, like
     * listFilesAndSubfolders. Whether one is abandoned is the caller's reading of `initiated`.
     */
    listUnfinishedUploads(storageDescriptor: ConnectionScope): Observable<UnfinishedUpload[]>;

    /** Emits ONCE with the parts uploaded so far for one upload, then completes. */
    measureUnfinishedUpload(storageDescriptor: ConnectionScope, key: string, uploadId: string): Observable<UnfinishedUploadParts>;

    /** Aborts one upload and deletes its parts. NoSuchUpload is success: the upload is gone. */
    abortMultipartUpload(storageDescriptor: ConnectionScope, key: string, uploadId: string): Observable<void>;

    /**
     * What an anonymous caller can read from the bucket `scope` names. Emits exactly once and
     * completes. Errors only for `UnsupportedByConnector` and a connection that no longer exists
     * (`S3LocalService.connectionFor` throwing when the record is gone) — those are the two ways the
     * check cannot even start. Every outcome the probe itself can produce, including every way it can
     * fail to reach the bucket at all, arrives as a reading with a reason, never as an error.
     */
    checkExposure(scope: ConnectionScope): Observable<BucketExposure>;

    /**
     * Counts at most `CHUNK_OBJECTS` objects under the scope, starting where `resumeFrom` left
     * off or at the beginning when it is absent, and hands back the position to continue from.
     * Emits exactly once and completes — the chunk is the unit, so both connectors behave
     * identically and one HTTP request is always bounded.
     *
     * `nextToken` absent means the listing ended, however few objects this chunk counted.
     * `restarted` means the position handed in was refused (an HTTP 400 naming `InvalidArgument`
     * or `InvalidToken`, nothing broader) and the count began again from the beginning, so the
     * caller must drop whatever it had accumulated. Every other failure — a 5xx, a network
     * error — is an ordinary error that leaves the caller's stored position untouched.
     */
    measureBucketChunk(scope: ConnectionScope, resumeFrom?: string): Observable<BucketSizeChunk>;

    /**
     * One bounded piece of a walk over the bucket's history under the scope's root: old versions'
     * bytes and count and the delete markers, with where to continue. Never drains: the caller
     * loops, as with `measureBucketChunk`.
     */
    measureHistoryChunk(scope: ConnectionScope, from?: VersionCursor): Observable<HistorySizeChunk>;

    /**
     * The provider's own stored-size figure, which counts what a walk cannot see: noncurrent
     * versions, delete markers and the parts of incomplete multipart uploads. AWS endpoints
     * only; every other endpoint, and the desktop target whatever its endpoint, refuses with
     * `UnsupportedOnTarget`, which the card reads as "counting is the only way here".
     */
    readBucketMetrics(scope: ConnectionScope): Observable<BucketMetrics>;

    // ── a file's history (bucket versioning; backend/docs/design-notes/versioning.md) ───────────────

    /** The scope's bucket's versioning. Emits once. A provider without versioning is `NOT_SUPPORTED`. */
    getBucketVersioning(scope: ConnectionScope): Observable<BucketVersioningStatus>;

    /** The bucket's versioning with the owner's facts beside it. Emits once. */
    getBucketVersioningFacts(scope: ConnectionScope): Observable<BucketVersioningFacts>;

    /**
     * ONE page of exactly `key`'s history, newest first, then completes. Pass the page's `next`
     * back as `cursor` for the next one; nothing here drains, because a file saved every minute can
     * have hundreds of thousands of versions. A longer key that starts with `key` is never in it.
     */
    listObjectVersions(scope: ConnectionScope, key: string, cursor?: VersionCursor): Observable<ObjectVersionPage>;

    /** One version's bytes as stored, never decoded. */
    getVersionFile(scope: ConnectionScope, ref: VersionRef): Observable<StoredFile>;

    getVersionStream(scope: ConnectionScope, ref: VersionRef): Observable<ReadableStream>;

    /**
     * A short-lived link to one version, signed for it alone. With `inline`, one a tab shows for a
     * passive type, as `getTabLink` signs it; otherwise a download, absent where the page cannot
     * load it (a device's plain http endpoint), as `getSaveLink`.
     */
    getVersionLink(scope: ConnectionScope, ref: VersionRef, inline: boolean): Observable<string | undefined>;

    getVersionMetadata(scope: ConnectionScope, ref: VersionRef): Observable<ObjectMetadata>;

    /**
     * Copies `ref` on top of the current file, which keeps every version, so restoring the one it
     * replaced undoes it. `expected` pins what the caller saw as current: a file changed since fails
     * with `WriteConflict` and nothing is written.
     */
    restoreVersion(scope: ConnectionScope, ref: VersionRef, expected?: ExpectedCurrent): Observable<RestoredVersion>;

    /**
     * Brings deleted files back by removing the delete markers above each one's newest version.
     * `keys`, or one page of a folder from `keyMarker`: pass `nextKeyMarker` back until it is absent.
     */
    undelete(scope: ConnectionScope, request: UndeleteRequest): Observable<UndeleteResult>;

    /** Deletes one version or delete marker forever. Emits once. */
    deleteObjectVersion(scope: ConnectionScope, ref: VersionRef): Observable<void>;
}
