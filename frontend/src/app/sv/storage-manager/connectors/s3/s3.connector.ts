import { inject, Injectable, Injector, NgZone } from '@angular/core';
import { EMPTY, firstValueFrom, forkJoin, Observable, of, throwError } from 'rxjs';
import { DeletedObjects, StopSignal } from '../../service/dto/delete-summary';
import { catchError, expand, map, reduce, switchMap } from 'rxjs/operators';
import { localOnlyClient } from '../../../../service/target';
import mime from 'mime';
import { FolderListing, FolderPage, ListOptions, Connector, PageOptions, QueuedCopy } from '../connector';
import { UploadingFile } from '../../service/dto/uploading-file';
import { FileUploadService } from './file-upload.service';
import { ConnectionScope, toAbsoluteKey, toRelativeKey } from '../../common/connection-scope';
import { compareKeys, lastKey } from '../../common/key-order';
import { DynamicS3Service } from './dynamic-s3.service';
import { DynamicS3ConnectionService } from '../../service/dynamic-s3-connection.service';
import { S3Object } from '../../service/dto/s3-object';
import { ListPage } from '../../service/dto/list-page';
import { ObjectMetadata } from '../../service/dto/ObjectMetadata';
import { BytesMoved } from '../../service/bytes-moved';
import { FileCopiedMoved } from '../../file-actions/file-copy-move/FileCopiedMoved';
import { BatchPresignResult } from '../../service/dto/BatchPresignResult';
import { UploadOutcome, UploadProgress } from '../upload-progress';
import { ExplorerItem, parentOf } from '../../common/explorer-item';
import { folderChain } from '../folder-chain';
import { ItemCapabilities, ConnectorCapabilities } from '../capabilities';
import { collapseListingPages } from '../../common/collapse-listing-pages';
import { mapListing } from '../../component/file-explorer/explorer-mappers';
import { ConnectionTypeResolver } from '../../service/connection-type-resolver';
import { ConnectionTypeEnum, S3Connection } from '../../service/dto/S3Connection';
import { UnfinishedUpload, UnfinishedUploadParts } from '../../service/dto/unfinished-upload';
import { BucketExposure } from '../../service/dto/bucket-exposure';
import { BucketSizeChunk, BucketMetrics } from '../../service/dto/bucket-size';
import { CreatedBucket } from '../../service/dto/CreatedBucket';
import {
    ARCHIVE_READ_ONLY, ArchiveKind, ArchivePath, archiveKindOf, archiveRootId, archiveSegmentLabel,
    isLoneFileKind,
    isArchivePath, splitArchivePath,
} from '../../common/archive/archive-path';
import { ArchiveError, ArchiveIndex } from '../../common/archive/archive-index';
import { ArchiveBytes, ArchiveReaderService } from '../archive/archive-reader.service';
import { archiveFile, archiveFilesUnder, archiveItem, archiveListing } from '../archive/archive-listing';
import { readHeadToBlob, readToBlob } from '../../common/read-to-blob';
import { callInsideZone, outsideZone } from '../../../../utils/zone';
import { getFileNameFromPath } from '../../common/key-path';
import { isLoneFile, isLoneFileEntry, loneFileView } from '../../common/archive/lone-file';
import { StoredFile, WrittenFile } from '../../service/dto/stored-file';
import { BrowserReadBlocked } from '../../common/cors-remedy/browser-read-blocked';
import { AllowReadOutcome, BrowserReadDiagnosis } from '../../common/cors-remedy/read-diagnosis';
import { BrowserReadCorsService } from './backend/browser-read-cors.service';
import { sameEndpoint } from './extension/s3-local.service';
import { awsEndpointRegion, awsPartition, extractUrlParts, hostSuffixMatches } from '@stream-vessel/s3-endpoint-kit';
import { CrossConnectionCopyService } from './backend/cross-connection-copy.service';
import { CorsOutcome } from '../../service/dto/CorsOutcome';
import { MultipartTransferRequest } from '../../service/dto/multipart';
import { MultipartPipelineService } from './multipart-pipeline.service';
import { PresignedMultipartTransport, writeThroughPresigned } from './backend/presigned-multipart-transport';
import { LocationAddresses } from '../location-addresses';
import { s3LocationAddresses } from './s3-location-addresses';
import { goesUpInOneRequest, SMALL_FILE_UPLOAD_CONCURRENCY } from '../../service/multipart-plan';
import {
    BucketVersioningFacts, BucketVersioningStatus, ExpectedCurrent, ObjectVersionPage, RestoredVersion, VersionCursor,
    VersionRef,
} from '../../service/dto/object-version';
import { userFacing } from '../../../../service/user-facing-error';

const S3_CONNECTOR_CAPABILITIES: ConnectorCapabilities = Object.freeze({
    view: true, editText: true, copy: true, move: true,
    delete: true, download: true, properties: true, rename: true,
    // Restore is undelete, offered on a deleted row alone (`itemCapabilities`).
    trash: false, export: false, addRoot: true, restore: true,
    history: true,
    share: 'presigned', search: 'client-walk',
    write: true,
    // By copying the object onto itself with its new metadata.
    editProperties: true,
    emptyFoldersVanish: true,
    stopFolderDelete: true,
});

/** What an archive's contents may do: be looked at and saved elsewhere, nothing more. */
const ARCHIVE_ENTRY_CAPABILITIES: ItemCapabilities = Object.freeze({
    editText: false, rename: false, copy: false, move: false, delete: false, properties: false,
    // Its versions are the archive's, and nothing in it was deleted on its own.
    history: false, restore: false,
    // Nothing inside an archive has a key of its own to presign or grant.
    share: false,
    // Nothing can be put into one either: the archive is a file, and these are views of it.
    write: false,
});

/**
 * What a deleted row (Show deleted) may do: be brought back, and a file's history read. A folder
 * has no history of its own.
 */
const DELETED_CAPABILITIES: ItemCapabilities = Object.freeze({
    view: false, editText: false, rename: false, copy: false, move: false, trash: false, delete: false,
    download: false, export: false, properties: false, restore: true, history: true, share: false, write: false,
});

/** How many pages of a folder's current sub-folders one Show deleted page reads, at most. */
const LIVE_FOLDER_PAGES = 5;

/** The archive format of a file in its own right, or undefined. One inside another archive is not
 *  browsable: its bytes are not addressable by range. */
function fileArchiveKind(item: ExplorerItem): ArchiveKind | undefined {
    return !item.isFolder && !isArchivePath(item.id) ? archiveKindOf(item.name) : undefined;
}



function isAbort(error: unknown): boolean {
    return (error as { name?: string })?.name === 'AbortError';
}

function readOnlyArchive(message = ARCHIVE_READ_ONLY): Observable<never> {
    return throwError(() => new ArchiveError(message));
}

/**
 * The AWS partition a connection's buckets are named in, or undefined where it is not AWS's S3. A
 * server of the user's own on an EC2 or load balancer host is under amazonaws.com too, so the host
 * has to be one of S3's.
 */
function awsNamespace({ serviceEndpoint, region }: S3Connection): string | undefined {
    if (!serviceEndpoint?.trim()) { return awsPartition(region); }
    const named = awsEndpointRegion(serviceEndpoint);
    if (named) { return awsPartition(named); }
    // Transfer Acceleration names no region, and only the commercial partition has it.
    return hostSuffixMatches(extractUrlParts(serviceEndpoint).host.toLowerCase(), 's3-accelerate.amazonaws.com')
        ? 'aws' : undefined;
}

/** However AWS is spelled (blank, global, regional, dualstack), a bucket name is unique in its partition. */
function sameAwsNamespace(a: S3Connection, b: S3Connection): boolean {
    const namespace = awsNamespace(a);
    return !!namespace && namespace === awsNamespace(b);
}

/**
 * Delegates per call rather than holding a pre-built Observable: handleConnection
 * takes factories so recoverMissingGrant can re-invoke a branch after a grant.
 */
@Injectable({ providedIn: 'root' })
export class S3Connector implements Connector {

    /** Resolved on first use, so specs that build this connector without HttpClient need none. */
    private readonly injector = inject(Injector);
    private get readCors(): BrowserReadCorsService { return this.injector.get(BrowserReadCorsService); }
    private get pipeline(): MultipartPipelineService { return this.injector.get(MultipartPipelineService); }
    private get presigned(): PresignedMultipartTransport { return this.injector.get(PresignedMultipartTransport); }

    constructor(private s3: DynamicS3Service,
                private connections: DynamicS3ConnectionService,
                private uploads: FileUploadService,
                private crossConnectionCopy: CrossConnectionCopyService,
                private types: ConnectionTypeResolver,
                private archives: ArchiveReaderService,
                private zone: NgZone) {
    }

    capabilities(): ConnectorCapabilities {
        return S3_CONNECTOR_CAPABILITIES;
    }

    itemCapabilities(item: ExplorerItem): ItemCapabilities {
        if (isArchivePath(item.id)) { return ARCHIVE_ENTRY_CAPABILITIES; }
        if (item.deleted) { return item.isFolder ? { ...DELETED_CAPABILITIES, history: false } : DELETED_CAPABILITIES; }
        // A folder is a prefix, which has no versions of its own.
        if (item.isFolder) { return { history: false, restore: false }; }
        // Editing a .gz or .zst as text and saving would write plain text over the compressed file.
        return isLoneFile(item) ? { editText: false, restore: false } : { restore: false };
    }

    /** A lone .gz or .zst views as the file it holds, decompressed: what a log export is opened to read. */
    viewAs(item: ExplorerItem): { id: string; extension: string } | undefined {
        return loneFileView(item);
    }

    /** An archive opens as the folder of its contents; a lone .gz or .zst holds one file, so it opens as that file (`viewAs`). */
    openAsFolder(item: ExplorerItem): string | undefined {
        const kind = fileArchiveKind(item);
        return kind && !isLoneFileKind(kind) ? archiveRootId(item.id) : undefined;
    }

    listRoots(connectionId: string): Observable<string[]> {
        return this.connections.getBuckets(connectionId);
    }

    createRoot(connectionId: string, name: string, options?: { region?: string }): Observable<CreatedBucket> {
        return this.connections.createBucket(connectionId, { name, region: options?.region });
    }

    list(scope: ConnectionScope, parentId: string, opts?: ListOptions): Observable<S3Object[]> {
        const inArchive = splitArchivePath(parentId);
        if (inArchive) {
            return this.withArchive(scope, inArchive, index =>
                archiveListing(scope.rootId, inArchive, index, opts?.foldersOnly)).pipe(outsideZone(this.zone));
        }
        return opts?.foldersOnly
            ? this.s3.listSubfolders(scope, parentId)
            : this.s3.listFilesAndSubfolders(scope, parentId);
    }

    listItems(scope: ConnectionScope, parentId: string, opts?: ListOptions): Observable<FolderListing> {
        // mapListing applies its own withSlash(), so it wants the SLASH-FREE relative
        // prefix. Passing 'docs/' yields a base of 'docs//' and every name comes back
        // truncated.
        const base = toRelativeKey(scope, parentId).replace(/\/$/, '');
        return this.list(scope, parentId, opts).pipe(
            collapseListingPages(),
            map(objects => mapListing(base, objects, scope)));
    }

    listItemsPage(scope: ConnectionScope, parentId: string, opts?: PageOptions): Observable<FolderPage> {
        // An archive is indexed whole once read, so its listing is a single page.
        if (isArchivePath(parentId)) {
            return this.listItems(scope, parentId, opts);
        }
        const base = toRelativeKey(scope, parentId).replace(/\/$/, '');
        return this.s3.listFolderPage(scope, parentId, opts).pipe(
            map(page => ({
                ...mapListing(base, page.files, scope),
                ...(page.nextContinuationToken ? { nextToken: page.nextContinuationToken } : {}),
            })),
            switchMap(page => opts?.includeDeleted ? this.markDeletedFolders(scope, parentId, page) : of(page)));
    }

    /**
     * A history listing names every folder that ever held a file. One where nothing is current
     * any more is deleted: it is missing from the folder's current listing of sub-folders, read a
     * page at a time only as far as this page's last folder, at most `LIVE_FOLDER_PAGES` pages.
     * A folder past what was read, or a listing that fails, leaves the rows plain.
     */
    private markDeletedFolders(scope: ConnectionScope, parentId: string, page: FolderPage): Observable<FolderPage> {
        const folders = page.rows.filter(row => row.isFolder);
        if (!folders.length) { return of(page); }
        const lastFolder = lastKey(folders.map(folder => folder.id))!;
        const base = toRelativeKey(scope, parentId).replace(/\/$/, '');
        const livePage = (token?: string) => this.s3.listFolderPage(scope, parentId, { foldersOnly: true, ...(token ? { token } : {}) }).pipe(
            map(live => ({
                ids: mapListing(base, live.files, scope).rows.filter(row => row.isFolder).map(row => row.id),
                next: live.nextContinuationToken,
            })));
        return livePage().pipe(
            expand((live, index) => live.next && index + 1 < LIVE_FOLDER_PAGES
                && compareKeys(lastKey(live.ids) ?? '', lastFolder) < 0 ? livePage(live.next) : EMPTY),
            reduce((read, live) => ({
                ids: [...read.ids, ...live.ids],
                end: !live.next,
                // A page can hold no folders and still not be the last: what was read stops where it did.
                upTo: lastKey(live.ids) ?? read.upTo,
            }), { ids: [] as string[], end: false, upTo: undefined as string | undefined }),
            map(read => {
                const current = new Set(read.ids);
                const wasRead = (id: string) => read.end || (read.upTo !== undefined && compareKeys(id, read.upTo) <= 0);
                const deleted = (id: string) => !current.has(id) && wasRead(id);
                return folders.some(folder => deleted(folder.id))
                    ? { ...page, rows: page.rows.map(row => row.isFolder && deleted(row.id) ? { ...row, deleted: true as const } : row) }
                    : page;
            }),
            catchError(() => of(page)));
    }

    /**
     * Undelete: removes the delete markers above the newest version, for one file, or for every
     * deleted file under a folder, page after page. A file with nothing to bring back fails.
     */
    restore(scope: ConnectionScope, id: string): Observable<unknown> {
        if (isArchivePath(id)) { return readOnlyArchive(); }
        if (!id.endsWith('/')) {
            return this.s3.undelete(scope, { keys: [id] }).pipe(map(result => {
                if (result.nothingToRestore.length) {
                    throw userFacing(new Error('This file has no earlier version to bring back.'));
                }
                return result;
            }));
        }
        const page = (keyMarker?: string) => this.s3.undelete(scope, { prefix: id, ...(keyMarker ? { keyMarker } : {}) });
        return page().pipe(
            expand(result => result.nextKeyMarker ? page(result.nextKeyMarker) : EMPTY),
            reduce((total, result) => ({
                restored: total.restored + result.restored.length,
                nothingToRestore: total.nothingToRestore + result.nothingToRestore.length,
            }), { restored: 0, nothingToRestore: 0 }),
            map(total => {
                if (total.restored === 0 && total.nothingToRestore > 0) {
                    throw userFacing(new Error('No file in this folder has an earlier version to bring back.'));
                }
                return total;
            }));
    }

    /**
     * One HEAD (and, for a key no object has, a one-key listing) rather than pages of the folder;
     * inside an archive, its index. Mapped through `mapListing` like a page of the parent, so the
     * row is stamped exactly as the listing would stamp it. The id keeps its slash on the way
     * down, so `docs/` asks for the folder alone.
     */
    item(scope: ConnectionScope, id: string): Observable<ExplorerItem | undefined> {
        const bare = id.replace(/\/$/, '');
        const base = toRelativeKey(scope, parentOf(bare)).replace(/\/$/, '');
        const asRow = (object: S3Object | undefined) => object ? mapListing(base, [object], scope).rows[0] : undefined;
        const inArchive = splitArchivePath(id);
        // An archive's root (`a.zip!/`) is no entry of its own: nothing to read the index for.
        if (inArchive?.entryPath === '') {
            return of(undefined);
        }
        if (inArchive) {
            return this.withArchive(scope, inArchive, index => asRow(archiveItem(scope.rootId, inArchive, index)))
                .pipe(outsideZone(this.zone));
        }
        return bare ? this.s3.describeObject(scope, id).pipe(map(asRow)) : of(undefined);
    }

    locationAddresses(scope: ConnectionScope, folderId: string): Observable<LocationAddresses> {
        return of(s3LocationAddresses(scope.rootId, folderId));
    }

    // Derived from the key, so this costs nothing on S3. A connector whose ids carry no
    // hierarchy walks parents instead.
    ancestors(scope: ConnectionScope, folderId: string): Observable<ExplorerItem[]> {
        return folderChain(scope, folderId, archiveSegmentLabel);
    }

    listPaged(scope: ConnectionScope, parentId: string, startToken?: string): Observable<ListPage> {
        const inArchive = splitArchivePath(parentId);
        if (inArchive) {
            return this.withArchive(scope, inArchive, index => ({
                files: archiveFilesUnder(scope.rootId, inArchive, index),
            })).pipe(outsideZone(this.zone));
        }
        return this.s3.listFilesWithCommonPrefixPaged(scope, parentId, startToken);
    }

    createFolder(scope: ConnectionScope, parentId: string, name: string): Observable<S3Object> {
        if (isArchivePath(parentId)) { return readOnlyArchive(); }
        return this.s3.createFolder(scope, parentId + name);
    }

    delete(scope: ConnectionScope, id: string): Observable<unknown> {
        if (isArchivePath(id)) { return readOnlyArchive(); }
        return this.s3.deleteObject(scope, id);
    }

    deletePrefix(scope: ConnectionScope, id: string, onDeleted?: DeletedObjects, stop?: StopSignal): Observable<unknown> {
        if (isArchivePath(id)) { return readOnlyArchive(); }
        // S3 matches prefixes as plain text: without the slash, "a" would also take "a-archive/".
        return this.s3.deleteObjectsWithPrefix(scope, id.endsWith('/') ? id : `${id}/`, onDeleted, stop);
    }

    /** False too for a connection whose record the backend will not show, such as one shared with you. */
    sameBucket(a: ConnectionScope, b: ConnectionScope): Observable<boolean> {
        if (a.rootId !== b.rootId) { return of(false); }
        if (a.connectionId === b.connectionId) { return of(true); }
        return forkJoin([this.connections.getConnection(a.connectionId), this.connections.getConnection(b.connectionId)]).pipe(
            map(([one, other]) => sameEndpoint(one, other) || sameAwsNamespace(one, other)),
            catchError(() => of(false)));
    }

    copy(scope: ConnectionScope,
         sourceObject: S3Object,
         destinationRootId: string,
         destinationId: string,
         deleteAfterCopy: boolean,
         destinationScope?: ConnectionScope,
         onProgress?: BytesMoved): Observable<FileCopiedMoved> {
        if (isArchivePath(destinationId)) { return readOnlyArchive(); }
        if (isArchivePath(sourceObject.key)) {
            return readOnlyArchive('Files cannot be copied out of an archive. Download the file instead.');
        }
        // Runs in the caller's zone, as Connector.upload does.
        return this.s3.copyObject(
            scope, sourceObject, destinationRootId, destinationId, deleteAfterCopy, destinationScope,
            onProgress);
    }

    downloadStream(scope: ConnectionScope, id: string): Observable<ReadableStream> {
        const inArchive = splitArchivePath(id);
        if (inArchive) {
            return this.archiveEntry(scope, inArchive).pipe(outsideZone(this.zone));
        }
        return this.s3.getObjectStream(scope, id);
    }

    /** Inside an archive the bytes are extracted here, so the link is an object URL — revoked by
     *  the viewers that open it, as they already do for a device connection's. */
    mediaUrl(scope: ConnectionScope, id: string): Observable<any> {
        const inArchive = splitArchivePath(id);
        if (inArchive) {
            const type = mime.getType(getFileNameFromPath(inArchive.entryPath)) ?? 'application/octet-stream';
            return this.archiveEntry(scope, inArchive).pipe(
                switchMap(stream => readToBlob(stream)),
                map(blob => ({ presignedLink: URL.createObjectURL(blob.slice(0, blob.size, type)) })),
                outsideZone(this.zone),
            );
        }
        return this.s3.getInternalPresignedLink(scope, id);
    }

    /** Undefined inside an archive: its entries are extracted here and have no URL of their own. */
    streamingUrl(scope: ConnectionScope, id: string): Observable<string | undefined> {
        return isArchivePath(id) ? of(undefined) : this.s3.getViewLink(scope, id);
    }

    tabUrl(scope: ConnectionScope, id: string): Observable<string | undefined> {
        return isArchivePath(id) ? of(undefined) : this.s3.getTabLink(scope, id);
    }

    saveUrl(scope: ConnectionScope, id: string): Observable<string | undefined> {
        return isArchivePath(id) ? of(undefined) : this.s3.getSaveLink(scope, id);
    }

    readHead(scope: ConnectionScope, id: string, maxBytes: number): Observable<Blob> {
        const inArchive = splitArchivePath(id);
        const stream$: Observable<ReadableStream<Uint8Array>> = inArchive
            ? this.archiveEntry(scope, inArchive)
            : this.s3.getObjectRange(scope, id, { start: 0, end: maxBytes }).pipe(
                // A server that ignores Range is read from the start and cut off all the same, and
                // so is an object stored with Content-Encoding: gzip, whose ranged read the
                // browser fails outright. If the plain read fails too, its error is the one shown.
                catchError(() => this.s3.getObjectStream(scope, id) as Observable<ReadableStream<Uint8Array>>),
                // Started inside, which predates the interceptors entering the zone for a 401: harmless, one pass.
                callInsideZone(this.zone));
        return stream$.pipe(
            switchMap(stream => readHeadToBlob(stream, maxBytes)),
            outsideZone(this.zone),
        );
    }

    diagnoseBrowserRead(failure: BrowserReadBlocked): Observable<BrowserReadDiagnosis> {
        return this.readCors.diagnose(failure);
    }

    allowBrowserRead(failure: BrowserReadBlocked): Observable<AllowReadOutcome> {
        return this.readCors.allow(failure);
    }

    applyCorsRule(scope: ConnectionScope): Observable<CorsOutcome> {
        return this.readCors.applyRule(scope.connectionId, scope.rootId);
    }

    /** Keys are paths under the scope root; archive entries too. */
    relativeRoot(scope: ConnectionScope): string {
        return toAbsoluteKey(scope, '');
    }

    /** An archive's entry has no revision of its own, and is never written. */
    readFile(scope: ConnectionScope, id: string): Observable<StoredFile> {
        const inArchive = splitArchivePath(id);
        if (inArchive) {
            return this.archiveEntry(scope, inArchive).pipe(
                switchMap(stream => readToBlob(stream)),
                switchMap(blob => blob.arrayBuffer()),
                map(buffer => ({ bytes: new Uint8Array(buffer) })),
                outsideZone(this.zone),
            );
        }
        return this.s3.getObjectFile(scope, id);
    }

    writeFile(scope: ConnectionScope, id: string, body: Blob, ext: string, ifMatch?: string): Observable<WrittenFile> {
        if (isArchivePath(id)) { return readOnlyArchive(); }
        return this.s3.saveObject(scope, id, body, ext, ifMatch);
    }

    readVersioning(scope: ConnectionScope): Observable<BucketVersioningStatus> {
        return this.s3.getBucketVersioning(scope);
    }

    readVersioningFacts(scope: ConnectionScope): Observable<BucketVersioningFacts> {
        return this.s3.getBucketVersioningFacts(scope);
    }

    deleteVersion(scope: ConnectionScope, ref: VersionRef): Observable<void> {
        return this.s3.deleteObjectVersion(scope, ref);
    }

    listVersions(scope: ConnectionScope, id: string, cursor?: VersionCursor): Observable<ObjectVersionPage> {
        return this.s3.listObjectVersions(scope, id, cursor);
    }

    restoreVersion(scope: ConnectionScope, ref: VersionRef, expected?: ExpectedCurrent): Observable<RestoredVersion> {
        return this.s3.restoreVersion(scope, ref, expected);
    }

    readVersion(scope: ConnectionScope, ref: VersionRef): Observable<StoredFile> {
        return this.s3.getVersionFile(scope, ref);
    }

    versionStream(scope: ConnectionScope, ref: VersionRef): Observable<ReadableStream> {
        return this.s3.getVersionStream(scope, ref);
    }

    versionLink(scope: ConnectionScope, ref: VersionRef, use: 'media' | 'tab' | 'download'): Observable<string | undefined> {
        return this.s3.getVersionLink(scope, ref, use === 'tab');
    }

    /** No ranged read of a version: the head is the start of its stream, cancelled once read. */
    versionHead(scope: ConnectionScope, ref: VersionRef, maxBytes: number): Observable<Blob> {
        return this.s3.getVersionStream(scope, ref).pipe(
            switchMap(stream => readHeadToBlob(stream as ReadableStream<Uint8Array>, maxBytes)),
            outsideZone(this.zone),
        );
    }

    versionProperties(scope: ConnectionScope, ref: VersionRef): Observable<ObjectMetadata> {
        return this.s3.getVersionMetadata(scope, ref);
    }

    getProperties(scope: ConnectionScope, id: string): Observable<ObjectMetadata> {
        if (isArchivePath(id)) { return readOnlyArchive(); }
        return this.s3.getMetadata(scope, id);
    }

    setProperties(scope: ConnectionScope, id: string, properties: ObjectMetadata): Observable<ObjectMetadata> {
        if (isArchivePath(id)) { return readOnlyArchive(); }
        return this.s3.saveMetadata(scope, id, properties);
    }

    share(scope: ConnectionScope, id: string, duration: number): Observable<{ presignedLink: string }> {
        if (isArchivePath(id)) { return readOnlyArchive(); }
        return this.s3.generatePresignedLink(scope, id, duration);
    }

    shareBatch(scope: ConnectionScope, ids: string[], duration: number): Observable<BatchPresignResult> {
        if (ids.some(isArchivePath)) { return readOnlyArchive(); }
        return this.s3.generatePresignedLinksBatch(scope, ids, duration);
    }

    listUnfinishedUploads(scope: ConnectionScope): Observable<UnfinishedUpload[]> {
        return this.s3.listUnfinishedUploads(scope);
    }

    measureUnfinishedUpload(scope: ConnectionScope, key: string, uploadId: string): Observable<UnfinishedUploadParts> {
        return this.s3.measureUnfinishedUpload(scope, key, uploadId);
    }

    abortMultipartUpload(scope: ConnectionScope, key: string, uploadId: string): Observable<void> {
        return this.s3.abortMultipartUpload(scope, key, uploadId);
    }

    checkExposure(scope: ConnectionScope): Observable<BucketExposure> {
        return this.s3.checkExposure(scope);
    }

    measureBucketChunk(scope: ConnectionScope, resumeFrom?: string): Observable<BucketSizeChunk> {
        return this.s3.measureBucketChunk(scope, resumeFrom);
    }

    readBucketMetrics(scope: ConnectionScope): Observable<BucketMetrics> {
        return this.s3.readBucketMetrics(scope);
    }

    upload(scope: ConnectionScope, file: UploadingFile, onProgress?: UploadProgress): Observable<UploadOutcome> {
        if (isArchivePath(file.key)) { return readOnlyArchive(); }
        return this.types.typeOf(scope.connectionId).pipe(
            switchMap(type => type === ConnectionTypeEnum.local
                ? this.uploads.uploadViaLocalS3Client(file, onProgress)
                : this.uploads.uploadFileViaPresignedLink(file, onProgress)),
        );
    }

    /**
     * A copy from another connector, written in parts over the wire this connection already writes
     * with: the SDK in this page, with a device connection's own keys or STS credentials, or part
     * links the server signs for an account connection. One request at or below the multipart
     * threshold, as an upload. Nothing of the connection leaves the page: only `request.body`
     * reaches the source, for each part's bytes. Delivers in the caller's zone, except that an
     * account write brings each part in (`PresignedMultipartTransport.put`).
     */
    uploadParts(scope: ConnectionScope, request: Omit<MultipartTransferRequest, 'scope'>): Observable<S3Object> {
        if (isArchivePath(request.key)) { return readOnlyArchive(); }
        const scoped: MultipartTransferRequest = { ...request, scope };
        return this.types.typeOf(scope.connectionId).pipe(
            switchMap(type => type === ConnectionTypeEnum.local
                ? this.s3.uploadPartsOnDevice(scoped)
                : writeThroughPresigned(this.pipeline, this.presigned, scoped)),
        );
    }

    /** A large file already sends several parts at once, so it takes a queue of its own. */
    uploadConcurrency(_scope: ConnectionScope, file: UploadingFile): number {
        return goesUpInOneRequest(file.fileHandle.file.size) ? SMALL_FILE_UPLOAD_CONCURRENCY : 1;
    }

    /**
     * The packaged apps hold device connections alone, which never sign a link. On web a device
     * connection's keys are queued too and simply never asked for.
     */
    uploadsQueued(_scope: ConnectionScope, files: readonly UploadingFile[]): void {
        if (!localOnlyClient()) {
            this.uploads.uploadsQueued(files);
        }
    }

    /**
     * Only a web copy between two connections relays its objects, with links signed a hundred to a
     * request. One whose end is a device connection queues keys that are simply never asked for.
     */
    copiesQueued(scope: ConnectionScope, destination: ConnectionScope, batchId: string,
                 copies: readonly QueuedCopy[]): void {
        if (!localOnlyClient() && scope.connectionId !== destination.connectionId) {
            this.crossConnectionCopy.copiesQueued(scope, destination, batchId, copies);
        }
    }

    releaseBatch(batchId: string): void {
        this.uploads.releaseBatchClient(batchId);
        this.uploads.releaseUploadLinks(batchId);
        this.crossConnectionCopy.releaseBatch(batchId);
    }

    releaseAll(): void {
        this.uploads.releaseAllClients();
        this.uploads.releaseAllUploadLinks();
        this.uploads.clearMultipartBlocked();
        this.crossConnectionCopy.releaseAll();
    }

    /**
     * Runs work over the archive's bytes, unsubscribed from any zone: each public caller adds
     * `outsideZone` once, at the top, because reading and inflating an entry is a task per network
     * chunk. The reads themselves are made inside, since on an account connection each starts with
     * a backend call.
     *
     * Unsubscribing before the work settles — leaving a folder mid-listing — stops the reads it
     * started, which for a tar is a stream of the whole archive. A stream handed out after it
     * settles belongs to its reader, which cancels it on its own.
     */
    private withBytes<T>(scope: ConnectionScope, path: ArchivePath,
                         work: (bytes: ArchiveBytes, signal: AbortSignal) => T | Promise<T>): Observable<T> {
        return new Observable<T>(subscriber => {
            const abort = new AbortController();
            const bytes: ArchiveBytes = span => firstValueFrom(
                (span === 'whole'
                    ? this.s3.getObjectStream(scope, path.archiveKey) as Observable<ReadableStream<Uint8Array>>
                    : this.s3.getObjectRange(scope, path.archiveKey, span)
                ).pipe(callInsideZone(this.zone)))
                .then(stream => stream.pipeThrough(new TransformStream<Uint8Array, Uint8Array>(),
                    { signal: abort.signal }));
            let settled = false;
            Promise.resolve().then(() => work(bytes, abort.signal)).then(value => {
                settled = true;
                subscriber.next(value);
                subscriber.complete();
            }, error => {
                settled = true;
                subscriber.error(error);
            });
            return () => {
                if (!settled) { abort.abort(); }
            };
        });
    }

    /** Work over the archive's index, read once and cached by the reader. */
    private withArchive<T>(scope: ConnectionScope, path: ArchivePath,
                           work: (index: ArchiveIndex, bytes: ArchiveBytes) => T | Promise<T>): Observable<T> {
        const cacheKey = JSON.stringify([scope.connectionId, scope.rootId, path.archiveKey]);
        const kind = archiveKindOf(path.archiveKey)!;
        const name = getFileNameFromPath(path.archiveKey);
        return this.withBytes(scope, path, (bytes, signal) => this.archives
            .index(cacheKey, kind, bytes, name)
            // The index is shared: a build another caller started, and then abandoned, fails with
            // its abort. The failed build has left the cache, so this caller builds its own.
            .catch(error => isAbort(error) && !signal.aborted
                ? this.archives.index(cacheKey, kind, bytes, name)
                : Promise.reject(error))
            .then(index => work(index, bytes)));
    }

    /** One entry's uncompressed bytes. A .gz or .zst holds one file under its own name, so opening it
     *  needs no index: "View" on a .gz costs one read, not the listing's two first. */
    private archiveEntry(scope: ConnectionScope, path: ArchivePath): Observable<ReadableStream<Uint8Array>> {
        if (isLoneFileKind(archiveKindOf(path.archiveKey))) {
            if (!isLoneFileEntry(path)) {
                return throwError(() => new ArchiveError('This file is not in the archive any more.'));
            }
            return this.withBytes(scope, path, bytes => this.archives.openLoneFile(bytes));
        }
        return this.withArchive(scope, path, (index, bytes) => this.archives.open(index, archiveFile(index, path), bytes));
    }
}
