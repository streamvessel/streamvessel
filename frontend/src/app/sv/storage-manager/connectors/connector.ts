import { Observable } from 'rxjs';
import { PartSpan } from '../service/dto/byte-span';
import { DeletedObjects, StopSignal } from '../service/dto/delete-summary';
import { ConnectionScope } from '../common/connection-scope';
import { S3Object } from '../service/dto/s3-object';
import { ListPage } from '../service/dto/list-page';
import { ObjectMetadata } from '../service/dto/ObjectMetadata';
import { FileCopiedMoved } from '../file-actions/file-copy-move/FileCopiedMoved';
import { BytesMoved } from '../service/bytes-moved';
import { BatchPresignResult } from '../service/dto/BatchPresignResult';
import { SignedLink } from '../service/dto/signed-link';
import { UploadOutcome, UploadProgress } from './upload-progress';
import { UploadingFile } from '../service/dto/uploading-file';
import { ExplorerItem } from '../common/explorer-item';
import { ItemCapabilities, ConnectorCapabilities } from './capabilities';
import { PlacePermission } from '../common/access-level';
import { UnfinishedUpload, UnfinishedUploadParts } from '../service/dto/unfinished-upload';
import { BucketExposure } from '../service/dto/bucket-exposure';
import { BucketSizeChunk, BucketMetrics } from '../service/dto/bucket-size';
import { CreatedBucket } from '../service/dto/CreatedBucket';
import { StoredFile, WrittenFile } from '../service/dto/stored-file';
import { BrowserReadBlocked } from '../common/cors-remedy/browser-read-blocked';
import { CorsOutcome } from '../service/dto/CorsOutcome';
import { AllowReadOutcome, BrowserReadDiagnosis } from '../common/cors-remedy/read-diagnosis';
import { LocationAddresses } from './location-addresses';
import { MultipartTransferRequest } from '../service/dto/multipart';
import {
    BucketVersioningFacts, BucketVersioningStatus, ExpectedCurrent, ObjectVersionPage, RestoredVersion, VersionCursor, VersionRef,
} from '../service/dto/object-version';

/**
 * What a feature may ask of storage. Arguments are connector-opaque ids
 * (ExplorerItem.id), never display paths.
 */
export interface ListOptions {
    /** Ask the connector to omit files. A connector may ignore it; callers must not assume it held. */
    foldersOnly?: boolean;
    /**
     * Show deleted: list the folder from its history, so a deleted file shows as a row with
     * `deleted`. Only where history is offered (`historyOffered`); a connector without history ignores it.
     */
    includeDeleted?: boolean;
}

/** One folder's contents, plus what the listing said about the folder itself. */
export interface FolderListing {
    rows: ExplorerItem[];
    /**
     * The listed folder's own level, when the listing carried a row for it. Absent is
     * "unknown", not "unrestricted" — the backend always supplies this row for a plain
     * listing, including at a bucket root, but a foldersOnly listing returns
     * common prefixes only and so never carries one. Null is what the backend sends for
     * browse-only; every decode site normalizes it, and admitting it here says so rather
     * than leaving `strict: false` to hide it.
     */
    folderPermission?: PlacePermission | null;
}

/** One page of a folder, as a view loads it while the user scrolls. */
export interface FolderPage extends FolderListing {
    /** Hand back as `token` for the page after this one; absent on the last page. */
    nextToken?: string;
}

export interface PageOptions extends ListOptions {
    /** The previous page's `nextToken`; absent for the first page. */
    token?: string;
}

/** A copy the queue holds: the object's key at the source, and the key it lands at. */
export interface QueuedCopy {
    sourceKey: string;
    key: string;
}

export interface Connector {

    /** Per-connection and not necessarily fixed: Drive's granted set grows while live. */
    listRoots(connectionId: string): Observable<string[]>;

    /** Adds a root to the connection: present where `capabilities().addRoot` is true, which is
     *  S3 alone, whose roots are buckets. A scoped connection refuses it. */
    createRoot?(connectionId: string, name: string, options?: { region?: string }): Observable<CreatedBucket>;

    /** What this connector can ever do. Static: per-connection and per-target gaps
     *  stay with UnsupportedOnTarget, because resolving those is async and menu
     *  construction is not. */
    capabilities(): ConnectorCapabilities;

    /** Per-item withdrawals from capabilities(). May only narrow, never widen. */
    itemCapabilities(item: ExplorerItem): ItemCapabilities;

    /** The folder id that opening this file should navigate to instead of viewing it — an
     *  archive's contents — or undefined to view it as usual. Absent: every file views. */
    openAsFolder?(item: ExplorerItem): string | undefined;

    /** The file "View" should show in this item's place — the one file a `.gz` or `.zst` holds — always
     *  read-only, or undefined to view the item itself. Absent: every item views as itself. */
    viewAs?(item: ExplorerItem): { id: string; extension: string } | undefined;

    /**
     * Why no file here can ever be changed, where that is what the connector is (a public link a
     * visitor reads). The viewer's Read-only chip carries it, and the editor raises no banner of
     * its own: there is nothing the reader could do about it. Absent: the usual reasons apply.
     */
    readonly readOnlyPlace?: string;

    /** Emits ONCE. Callers rely on completion to clear a loading flag. */
    list(scope: ConnectionScope, parentId: string, opts?: ListOptions): Observable<S3Object[]>;

    /** The view's identity contract: connectors own id/parentId/isFolder. The app must not
     *  infer them from the shape of a key. Drains its own pages, so callers do not
     *  collapse. Answers for the listed folder as well as its contents, which is what lets
     *  a pane gate on the folder it is showing without waiting on the sidebar. */
    listItems(scope: ConnectionScope, parentId: string, opts?: ListOptions): Observable<FolderListing>;

    /**
     * One page of `listItems`, at most 1000 rows, for a view that shows a folder: a bucket folder
     * can hold millions of objects, and nothing should load them all to show the first screen.
     * Emits ONCE. Only the first page answers `folderPermission`. A `foldersOnly` page can be
     * empty with a `nextToken` still to follow. Absent: the connector answers a folder in one
     * listing, which `folderPage` turns into a single, final page.
     */
    listItemsPage?(scope: ConnectionScope, parentId: string, opts?: PageOptions): Observable<FolderPage>;

    /**
     * The row a listing of `id`'s folder would hold for it, found without paging that folder:
     * the same `permission` stamping, `isFolder` for an id that names a folder written without
     * its slash, and undefined where nothing is there. An id written with its slash names the
     * folder alone: a file of that name is not the answer (S3 can hold both `docs` and `docs/`).
     * Emits once. Refusing with
     * `UnsupportedByConnector` or `UnsupportedOnTarget` (an id it cannot describe, a backend
     * without the lookup) sends the caller back to paging, as does leaving it out.
     */
    item?(scope: ConnectionScope, id: string): Observable<ExplorerItem | undefined>;

    /**
     * The addresses of a folder outside the app, which the breadcrumb copies. `folderId` is a
     * folder id as `ancestors` takes it, or one above the scope root that the breadcrumb shows
     * inert (on S3, `''` is the bucket root and `team/` a scope's parent). Emits once, then
     * completes; undefined where this folder has none. Absent: the location has no address, and
     * the breadcrumb offers no copy (Zoom, Webex, a public link).
     */
    locationAddresses?(scope: ConnectionScope, folderId: string): Observable<LocationAddresses | undefined>;

    /** Scope root first, `folderId` last, inclusive. Connectors that encode hierarchy in
     *  their ids answer without a request; others walk parents. */
    ancestors(scope: ConnectionScope, folderId: string): Observable<ExplorerItem[]>;

    /**
     * Self-draining: one subscription emits page 1..N then completes, so `take(1)`
     * truncates on extension and desktop and `switchMap` cancels a page mid-flight.
     * @see S3Service.listFilesWithCommonPrefixPaged for the full contract.
     */
    listPaged(scope: ConnectionScope, parentId: string, startToken?: string): Observable<ListPage>;

    /** `name` is the folder's own name, never a joined path: connectors that encode
     *  hierarchy in ids do the join themselves. */
    createFolder(scope: ConnectionScope, parentId: string, name: string): Observable<S3Object>;

    delete(scope: ConnectionScope, id: string): Observable<unknown>;

    /** Present only where the server renames in one step. `newName` is a name, never a path.
     *  Refuses a taken name with NameTakenError. */
    rename?(scope: ConnectionScope, id: string, newName: string): Observable<unknown>;

    /**
     * Present where a folder moves within one connection in one step (This PC: one rename on a
     * drive). A move consults it before it walks a folder, as Rename consults `rename`: true when
     * the folder moved whole to `destinationId` (a folder id, ending `/`), false where it could not,
     * with nothing changed, and the walk then moves it file by file. Never merges into a folder
     * already at `destinationId`: that is the walk's. Emits once.
     */
    moveFolder?(source: ConnectionScope, id: string, destination: ConnectionScope, destinationId: string): Observable<boolean>;

    /**
     * Brings a trashed file or folder back where it was, or on S3 a deleted one (a row with
     * `deleted`, from Show deleted). Present where `capabilities().restore`; gated per item by
     * `itemCapabilities`. Emits once.
     */
    restore?(scope: ConnectionScope, id: string): Observable<unknown>;

    // ── a file's history: present where `capabilities().history` (S3); gated per item and per bucket ──
    // Versioned reads are methods of their own, never an optional argument on a required one: a
    // wrapper that forwards two arguments would drop it and show the current bytes as an old version.

    /** The scope's bucket's versioning. Emits once. */
    readVersioning?(scope: ConnectionScope): Observable<BucketVersioningStatus>;

    /** The bucket's versioning with the owner's facts beside it (Maintenance, Show deleted). Emits once. */
    readVersioningFacts?(scope: ConnectionScope): Observable<BucketVersioningFacts>;

    /** Deletes one version or delete marker for good: Version history's Delete version. Emits once. */
    deleteVersion?(scope: ConnectionScope, ref: VersionRef): Observable<void>;

    /** ONE page of `id`'s history, newest first; pass `next` back for the page after. Nothing drains. */
    listVersions?(scope: ConnectionScope, id: string, cursor?: VersionCursor): Observable<ObjectVersionPage>;

    /** Copies `ref` on top of the current file; a file changed since `expected` fails with `WriteConflict`. Emits once. */
    restoreVersion?(scope: ConnectionScope, ref: VersionRef, expected?: ExpectedCurrent): Observable<RestoredVersion>;

    /** One version's bytes as stored, as `readFile` reads the current file. */
    readVersion?(scope: ConnectionScope, ref: VersionRef): Observable<StoredFile>;

    versionStream?(scope: ConnectionScope, ref: VersionRef): Observable<ReadableStream>;

    /**
     * A link signed for one version: `media` for a viewer to stream, `tab` to show in a tab,
     * `download` to save. Undefined for `media` and `download` where the page cannot load the link
     * (a device's plain http endpoint): read the version instead, as for the current file.
     */
    versionLink?(scope: ConnectionScope, ref: VersionRef, use: 'media' | 'tab' | 'download'): Observable<string | undefined>;

    /** The first `maxBytes` of one version. */
    versionHead?(scope: ConnectionScope, ref: VersionRef, maxBytes: number): Observable<Blob>;

    /** One version's metadata, as `getProperties` reads the current file's. */
    versionProperties?(scope: ConnectionScope, ref: VersionRef): Observable<ObjectMetadata>;

    /** Emits exactly once. Where `capabilities().stopFolderDelete`, `stop` ends it after the current page. */
    deletePrefix(scope: ConnectionScope, id: string, onDeleted?: DeletedObjects, stop?: StopSignal): Observable<unknown>;

    /**
     * Whether two connections with the same `rootId` reach one bucket, so that an id means the same
     * object through either. False where that cannot be established. Emits once. Absent: false.
     */
    sameBucket?(a: ConnectionScope, b: ConnectionScope): Observable<boolean>;

    copy(scope: ConnectionScope,
         sourceObject: S3Object,
         destinationRootId: string,
         destinationId: string,
         deleteAfterCopy: boolean,
         destinationScope?: ConnectionScope,
         onProgress?: BytesMoved): Observable<FileCopiedMoved>;

    /**
     * Moves one file's bytes. The caller owns order and concurrency, and builds the
     * destination key, so the UploadingFile it passes is the one progress rows are
     * matched against by identity.
     *
     * The stream carries the outcome alone ('completed' or 'error'), in the zone the caller
     * subscribed from: the upload queue subscribes from outside, so that a folder is not a change
     * detection pass per file. What draws, such as a sign-in, enters the zone itself (`callInsideZone`).
     * Bytes sent go to `onProgress` as they move, outside the zone wherever they move there.
     */
    upload(scope: ConnectionScope, file: UploadingFile, onProgress?: UploadProgress): Observable<UploadOutcome>;

    /**
     * How many uploads like `file` may run at once on this connection. Files that get the same
     * answer share one queue with that limit, and queues run side by side, so a connector that
     * answers 1 for every file keeps its uploads strictly in order. Absent means 1. A connector
     * answers more than 1 only for uploads that cannot race each other, such as two into the
     * same new folder: S3 has no folders to create, and WebDAV shares each folder's MKCOL
     * between the files waiting on it (`WebDavConnector.ensureCollections`).
     */
    uploadConcurrency?(scope: ConnectionScope, file: UploadingFile): number;

    /** Files the upload queue just took in, in send order, so a connector may prepare for them. Must not throw. */
    uploadsQueued?(scope: ConnectionScope, files: readonly UploadingFile[]): void;

    /**
     * Objects the copy queue just listed, each with the key it lands at in `destination`, so a
     * connector may prepare their copies. Must not throw.
     */
    copiesQueued?(scope: ConnectionScope, destination: ConnectionScope, batchId: string,
                  copies: readonly QueuedCopy[]): void;

    /**
     * Removes those of `folders` that a move has emptied, where a folder outlives its files (Azure with
     * a hierarchical namespace). All of them lie in one moved folder, which is among them. One that still
     * holds anything stays, by the storage's own refusal and not by a listing. Emits the folders still
     * there. Absent: the storage keeps no emptied folder, or the connector sees to it itself.
     */
    removeEmptiedFolders?(scope: ConnectionScope, folders: readonly string[]): Observable<readonly string[]>;

    /** Release what a batch held. Its files may never settle, so it cannot self-clean. */
    releaseBatch(batchId: string): void;

    /** Release everything, on the progress panel closing. */
    releaseAll(): void;

    /** Runs in the zone the caller asks from, as `upload` does: the copy relay asks from outside. */
    downloadStream(scope: ConnectionScope, id: string): Observable<ReadableStream>;

    mediaUrl(scope: ConnectionScope, id: string): Observable<any>;

    /**
     * A URL the browser loads straight from storage, so an `<img>`, `<video>` or `<audio>`
     * streams it and seeks with Range requests and no byte passes through JavaScript. Emits
     * undefined for an item no plain URL can reach (an entry inside an archive). Absent: no
     * item has one — a request needs a header a `src` cannot carry — and a viewer buffers
     * `downloadStream` instead. Never an object URL, so it is never revoked.
     */
    streamingUrl?(scope: ConnectionScope, id: string): Observable<string | undefined>;

    /**
     * The link the viewer's Open in new tab sends the browser to, where it differs from
     * `streamingUrl`: one a tab shows rather than downloads. Undefined for an item no plain
     * URL reaches. Absent: the tab gets `streamingUrl`. With neither, the file is read whole, and
     * only a passive one opens (`tabObjectUrl`).
     */
    tabUrl?(scope: ConnectionScope, id: string): Observable<string | undefined>;

    /** Whether an item here may have a link of its own, known before asking for one. Absent: wherever
     *  `tabUrl` or `streamingUrl` exists. */
    signsLinks?(scope: ConnectionScope): boolean;

    /**
     * A link the browser saves by itself instead of showing. Undefined for an item no plain URL
     * reaches; absent: none has one. The caller checks it before leaving the page to it.
     */
    saveUrl?(scope: ConnectionScope, id: string): Observable<string | undefined>;

    /**
     * The first `maxBytes` of a file, without reading the rest: a ranged read. Absent: callers
     * read `downloadStream` and cancel it once they have enough (`readHead`).
     */
    readHead?(scope: ConnectionScope, id: string, maxBytes: number): Observable<Blob>;

    /**
     * Bytes `span.start` up to (not including) `span.end` of a file, as one Blob, never bytes: a
     * part of a copy that moves in parts (`uploadParts`). `size` is the whole file's size the
     * caller planned its parts around; a file that is no longer that size fails with
     * `SourceChangedError`, so two revisions are never assembled. Unsubscribing stops the read.
     * Runs in the zone it is asked from, as `downloadStream` does: the copy relay asks from
     * outside. Absent: the file is read whole, through `downloadStream`.
     */
    readRange?(scope: ConnectionScope, id: string, span: PartSpan, size: number): Observable<Blob>;

    /**
     * Writes one object in parts, each part asked of `request.body` as the upload reaches it, so
     * no more than `request.concurrency` parts are held at once, over the wire the connection
     * already writes with, into `scope`. Emits the written object once. Delivers
     * in the zone it is asked from. Absent: a copy hands `upload` the whole file.
     */
    uploadParts?(scope: ConnectionScope, request: Omit<MultipartTransferRequest, 'scope'>): Observable<S3Object>;

    /**
     * Writes `id` from an http(s) link the storage fetches itself, so none of its bytes pass the
     * page (This PC, whose disk process fetches it). The link is signed where the source signs its
     * links: no credential goes with it. A folder's `<name>/` id makes the folder. Emits the size
     * written once; bytes so far go to `onProgress`. Delivers in the zone it is asked from.
     * Absent: a copy reads the file and writes it.
     */
    saveFromUrl?(scope: ConnectionScope, id: string, url: string, onProgress?: BytesMoved): Observable<number>;

    /**
     * Whether folder `outerId` of `outer` is or holds `innerId` of `inner`, where the two are scopes
     * of this connection that are not the same storage yet can reach one place (This PC's roots:
     * Documents lies under Home). A copy there would list its own output, so it is refused.
     * Absent: two roots of one connection never overlap.
     */
    holds?(outer: ConnectionScope, outerId: string, inner: ConnectionScope, innerId: string): Observable<boolean>;

    /**
     * Whether its trash would take each item, asked before a delete is shown as done with Undo:
     * what it will not take is asked about at once instead (This PC's Recycle Bin refuses a file
     * over its maximum). Deletes nothing. Absent: the trash takes whatever `delete` is given.
     */
    trashTakes?(scope: ConnectionScope, ids: readonly string[]): Observable<boolean[]>;

    /** Where Delete moves things, worded where this runs ('the Trash' off Windows); absent: the type's. */
    readonly trashName?: string;

    /** Shows the item in the computer's own file manager. Absent: storage the computer cannot browse. */
    showInFolder?(scope: ConnectionScope, id: string): Observable<void>;

    /** Opens the item with the computer's default program; false where the person declined. Absent likewise. */
    openWithDefault?(scope: ConnectionScope, id: string): Observable<boolean>;

    /**
     * Adds a folder the person picks in the computer's own dialog as a root of its own (This PC's
     * pins), the root's id once added, undefined when they cancel. Takes no path: the page never names
     * one. Absent where roots are not the person's to add this way. Emits once.
     */
    pinFolder?(connectionId: string): Observable<string | undefined>;

    /** Whether a root is one `pinFolder` added, which `unpinRoot` takes away. Absent likewise. */
    isPinnedRoot?(rootId: string): boolean;

    /** Takes a pinned root away; what it holds is left as it is. Absent likewise. Emits once. */
    unpinRoot?(connectionId: string, rootId: string): Observable<void>;

    /**
     * Emits whenever the folder a pane shows was changed from outside the app (another program),
     * once a burst of changes is over, so the pane lists it again. That folder only, never what lies
     * below it. Never completes; unsubscribing stops the watch. Absent where nothing can be watched.
     */
    watchFolder?(scope: ConnectionScope, folderId: string): Observable<void>;

    /**
     * Hands a drag of these rows to the OS, from the `dragstart` that began it, so they can be
     * dropped on another program, which copies them. True when it started one: the caller then
     * cancels the page's own drag, and a drop back into the app arrives as the OS's files. False
     * for rows the OS cannot take (inside an archive), which keep the page's own drag. Absent where
     * there are no files on this computer.
     */
    dragOut?(scope: ConnectionScope, items: readonly ExplorerItem[]): boolean;

    /**
     * Why the browser refused a read straight from storage, and the fix this user may apply.
     * Absent where reads are never refused that way.
     */
    diagnoseBrowserRead?(failure: BrowserReadBlocked): Observable<BrowserReadDiagnosis>;

    /** Adds the app's CORS rule to the failed read's bucket, then checks a read passes. Never errors. */
    allowBrowserRead?(failure: BrowserReadBlocked): Observable<AllowReadOutcome>;

    /** Adds the app's CORS rule to the scope's root, without checking a read (a new bucket's retry). Never errors. */
    applyCorsRule?(scope: ConnectionScope): Observable<CorsOutcome>;

    /**
     * The whole file as stored, with its version where the storage names one. Bytes, not
     * text: the editor detects the encoding, and a decoder on the way would have chosen
     * UTF-8 for it.
     */
    readFile(scope: ConnectionScope, id: string): Observable<StoredFile>;

    /**
     * The id prefix that relative paths in `fileId` resolve within (a Markdown file's `./a.png`,
     * `/docs/b.md`): a leading `/` starts there, and `..` cannot climb above it. Undefined if the
     * file is not under one. Absent when ids are not paths (Drive's are opaque).
     */
    relativeRoot?(scope: ConnectionScope, fileId: string): string | undefined;

    /**
     * Replaces the file with `body`. With `ifMatch`, the write happens only while the file is
     * still that revision, and a changed file fails with `WriteConflict`; a storage that
     * cannot check it writes anyway, as it did before.
     */
    writeFile(scope: ConnectionScope, id: string, body: Blob, ext: string, ifMatch?: string): Observable<WrittenFile>;

    getProperties(scope: ConnectionScope, id: string): Observable<ObjectMetadata>;

    setProperties(scope: ConnectionScope, id: string, properties: ObjectMetadata): Observable<ObjectMetadata>;

    share(scope: ConnectionScope, id: string, duration: number): Observable<SignedLink>;

    /**
     * Signs each id in turn and emits its result (link or error) as soon as it is made, then
     * completes. One id at a time, never all at once: a large selection must not become a burst
     * of requests, and unsubscribing stops before the next id.
     */
    shareBatch(scope: ConnectionScope, ids: string[], duration: number): Observable<BatchPresignResult>;

    /** Multipart uploads S3 still holds open under the scope. Emits once, every page drained.
     *  A connector with no multipart concept refuses with UnsupportedByConnector. */
    listUnfinishedUploads(scope: ConnectionScope): Observable<UnfinishedUpload[]>;

    /** The parts one unfinished upload holds so far. One call per upload; on demand. */
    measureUnfinishedUpload(scope: ConnectionScope, key: string, uploadId: string): Observable<UnfinishedUploadParts>;

    /** Deletes an unfinished upload's parts. Already gone counts as done. */
    abortMultipartUpload(scope: ConnectionScope, key: string, uploadId: string): Observable<void>;

    /**
     * What an anonymous caller can read from the bucket `scope` names. Emits exactly once and
     * completes. Errors only for `UnsupportedByConnector` and a connection that no longer exists
     * (`S3LocalService.connectionFor` throwing when the record is gone) — those are the two ways the
     * check cannot even start. Every outcome the probe itself can produce, including every way it can
     * fail to reach the bucket at all, arrives as a reading with a reason, never as an error.
     */
    checkExposure(scope: ConnectionScope): Observable<BucketExposure>;

    /** @see S3Service.measureBucketChunk for the full contract. */
    measureBucketChunk(scope: ConnectionScope, resumeFrom?: string): Observable<BucketSizeChunk>;

    /** @see S3Service.readBucketMetrics for the full contract. */
    readBucketMetrics(scope: ConnectionScope): Observable<BucketMetrics>;
}
