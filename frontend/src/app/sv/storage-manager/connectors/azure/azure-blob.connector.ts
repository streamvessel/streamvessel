import { Injectable, NgZone } from '@angular/core';
import mime from 'mime';
import { catchError, concatMap, defer, EMPTY, expand, from, map, merge, Observable, of, Subject, switchMap, tap, throwError } from 'rxjs';
import { Connector, FolderListing, FolderPage, ListOptions, PageOptions } from '../connector';
import { ConnectorCapabilities, ItemCapabilities } from '../capabilities';
import { ConnectionScope, toAbsoluteKey, toRelativeKey } from '../../common/connection-scope';
import { ExplorerItem, parentOf } from '../../common/explorer-item';
import { S3Object } from '../../service/dto/s3-object';
import { ListPage } from '../../service/dto/list-page';
import { ObjectMetadata } from '../../service/dto/ObjectMetadata';
import { BatchPresignResult } from '../../service/dto/BatchPresignResult';
import { SignedLink } from '../../service/dto/signed-link';
import { FileCopiedMoved } from '../../file-actions/file-copy-move/FileCopiedMoved';
import { UploadingFile, tallyParts } from '../../service/dto/uploading-file';
import { UploadProgressEvent } from '../../file-actions/file-upload/file-upload-processor/UploadProgressData';
import { relayUploadOutsideZone, UploadOutcome, UploadProgress } from '../upload-progress';
import { BytesMoved, countPartBytes } from '../../service/bytes-moved';
import { UnsupportedByConnector } from '../../service/dto/unsupported-by-connector';
import { UnfinishedUpload, UnfinishedUploadParts } from '../../service/dto/unfinished-upload';
import { BucketExposure } from '../../service/dto/bucket-exposure';
import { BucketSizeChunk, BucketMetrics } from '../../service/dto/bucket-size';
import { DeletedObjects, DeleteFailure, DeleteStoppedError, StopSignal } from '../../service/dto/delete-summary';
import { PartialDeleteError } from '../../service/dto/partial-delete-error';
import { StoredFile, strongEtag, writeConflictOn412, WrittenFile } from '../../service/dto/stored-file';
import { mapListing } from '../../component/file-explorer/explorer-mappers';
import { outsideZone, outsideZoneToSubscriber } from '../../../../utils/zone';
import { readOnlyProperties } from '../properties-pairs';
import { LocationAddresses } from '../location-addresses';
import { folderChain } from '../folder-chain';
import { asFolderKey } from '../../common/folder-key';
import { encodePathSegments } from '../../common/encode-path-segments';
import { goesUpInOneRequest, SMALL_FILE_UPLOAD_CONCURRENCY } from '../../service/multipart-plan';
import { deletedRowCapabilities, markDeletedFolders, stillArchived } from '../deleted-rows';
import { deletedListingPage, versionCursorOf } from '../../common/deleted-listing';
import {
    BucketVersioningFacts, BucketVersioningStatus, ExpectedCurrent, isArchivedClass, ObjectVersionPage, RestoredVersion, VersionCursor,
    VersionRef,
} from '../../service/dto/object-version';
import { archiveSegmentLabel, isArchivePath, splitArchivePath } from '../../common/archive/archive-path';
import { ARCHIVE_ENTRY_CAPABILITIES, readOnlyArchive } from '../archive/archive-entries';
import { archiveAsFolder, archiveCopyRefusal, ArchiveFolders } from '../archive/archive-folders';
import { ArchiveReaderService } from '../archive/archive-reader.service';
import { answersSpan, ByteSpan, lastBytes, ObjectChanged, RangeNotHonoured, rangeHeader } from '../../service/dto/byte-span';
import { ObjectRead } from '../../service/dto/object-read';
import { AzureBlobClientService, AzureRequest } from './azure-blob-client.service';
import { AzureBlobVersions } from './azure-blob-versions';
import { copyBlob } from './azure-copy';
import { headBlob } from './azure-head';
import { abortable, uploadInBlocks } from './azure-block-upload';
import { BlobListing, parseBlobListing, parseContainerListing } from './azure-xml';
import { AzureBlobError } from './azure-errors';
import { normaliseEndpoint } from './azure-endpoint';

/** List Blobs answers at most this many entries per request; so does a view's page. */
export const AZURE_PAGE_SIZE = 1000;
const MAX_CONTAINERS = 5000;
const DELETE_CONCURRENCY = 6;

const AZURE_CAPABILITIES: ConnectorCapabilities = Object.freeze({
    view: true, properties: true, download: true,
    editText: true, copy: true, move: true, delete: true,
    // No `rename` method: Azure renames nothing in place, so RenameService copies and deletes.
    rename: true,
    trash: false, export: false,
    // Restore is undelete, offered on a deleted row alone (`itemCapabilities`).
    restore: true,
    addRoot: false,
    history: true,
    share: 'presigned',
    search: 'client-walk',
    write: true,
    editProperties: false,
    // A virtual directory is only its blobs, like an S3 prefix; New folder leaves a marker. A real one is
    // removed once a move has emptied it (`removeEmptiedFolders`).
    emptyFoldersVanish: true,
    stopFolderDelete: true,
});

export function blobAddresses(endpoint: string, scope: ConnectionScope, folderId: string): LocationAddresses {
    return {
        full: {
            text: `${endpoint}/${encodeURIComponent(scope.rootId)}/${encodePathSegments(folderId ?? '')}`, label: 'Copy URL',
        },
        ...(folderId ? { key: { text: folderId, label: 'Copy folder path' } } : {}),
        root: { text: scope.rootId, label: 'Copy container name' },
    };
}

function isDirectory(head: Response): boolean {
    return head.headers.get('x-ms-meta-hdi_isfolder')?.toLowerCase() === 'true';
}

/** Levels of folders or directories, the deepest level first. */
export function foldersByDepth(names: readonly string[]): string[][] {
    const levels = new Map<number, string[]>();
    for (const name of names) {
        const depth = name.split('/').length;
        const level = levels.get(depth) ?? [];
        level.push(name);
        levels.set(depth, level);
    }
    return [...levels].sort(([a], [b]) => b - a).map(([, level]) => level);
}

function propertiesOf(response: Response): ObjectMetadata {
    return readOnlyProperties([
        ['Size', response.headers.get('content-length')],
        ['Last modified', response.headers.get('last-modified')],
        ['Content type', response.headers.get('content-type')],
        ['ETag', response.headers.get('etag')],
        ['Blob type', response.headers.get('x-ms-blob-type')],
        ['Access tier', response.headers.get('x-ms-access-tier')],
        ['Content MD5', response.headers.get('content-md5')],
        ['Version ID', response.headers.get('x-ms-version-id')],
    ]);
}

/** Azure on this device: roots are containers, ids blob names. See `docs/design-notes/azure-connector.md`. */
@Injectable({ providedIn: 'root' })
export class AzureBlobConnector implements Connector {

    private readonly versions: AzureBlobVersions;
    private readonly archiveFolders: ArchiveFolders;

    constructor(private client: AzureBlobClientService,
                private zone: NgZone,
                archives: ArchiveReaderService) {
        this.versions = new AzureBlobVersions(client);
        this.archiveFolders = new ArchiveFolders(archives, zone, (scope, key, span, ifMatch) =>
            // Not `abortable`: it would end the body with the request that opened it.
            defer(() => from(this.readRevision(scope, key, span, ifMatch))));
    }

    capabilities(): ConnectorCapabilities {
        return AZURE_CAPABILITIES;
    }

    itemCapabilities(item: ExplorerItem): ItemCapabilities {
        if (isArchivePath(item.id)) { return ARCHIVE_ENTRY_CAPABILITIES; }
        if (item.deleted) { return deletedRowCapabilities(item); }
        // A folder has no versions of its own.
        return item.isFolder ? { history: false, restore: false } : { restore: false };
    }

    openAsFolder(item: ExplorerItem): string | undefined {
        return archiveAsFolder(item);
    }

    listRoots(connectionId: string): Observable<string[]> {
        return defer(() => from(this.roots(connectionId))).pipe(outsideZone(this.zone));
    }

    private async roots(connectionId: string): Promise<string[]> {
        const connection = await this.client.connection(connectionId);
        if (connection.container) {
            return [connection.container];
        }
        const names: string[] = [];
        let marker: string | undefined;
        do {
            const response = await this.client.send(connectionId, {
                method: 'GET', query: { comp: 'list', marker, maxresults: String(AZURE_PAGE_SIZE) },
            });
            const page = parseContainerListing(await response.text());
            names.push(...page.names);
            marker = page.nextMarker;
        } while (marker && names.length < MAX_CONTAINERS);
        return names;
    }

    list(scope: ConnectionScope, parentId: string, opts?: ListOptions): Observable<S3Object[]> {
        const inArchive = splitArchivePath(parentId);
        if (inArchive) {
            return this.archiveFolders.list(scope, inArchive, opts?.foldersOnly);
        }
        return defer(() => from(this.wholeFolder(scope, asFolderKey(parentId), opts?.foldersOnly)))
            .pipe(outsideZone(this.zone));
    }

    private async wholeFolder(scope: ConnectionScope, prefix: string, foldersOnly?: boolean): Promise<S3Object[]> {
        const rows: S3Object[] = [this.marker(scope, prefix)];
        let marker: string | undefined;
        do {
            const page = await this.listBlobs(scope, prefix, { delimiter: '/', marker });
            const objects = this.folderRows(scope, prefix, page);
            rows.push(...(foldersOnly ? objects.filter(o => o.key.endsWith('/')) : objects));
            marker = page.nextMarker;
        } while (marker);
        return rows;
    }

    listItems(scope: ConnectionScope, parentId: string, opts?: ListOptions): Observable<FolderListing> {
        // mapListing wants the slash-free relative prefix (see S3Connector.listItems).
        const base = toRelativeKey(scope, parentId).replace(/\/$/, '');
        return this.list(scope, parentId, opts).pipe(map(rows => {
            const { rows: items, folderPermission } = mapListing(base, rows, scope);
            return { rows: items, folderPermission };
        }));
    }

    listItemsPage(scope: ConnectionScope, parentId: string, opts?: PageOptions): Observable<FolderPage> {
        // An archive is indexed whole once read, so its listing is a single page.
        if (isArchivePath(parentId)) {
            return this.listItems(scope, parentId, opts);
        }
        if (opts?.includeDeleted) { return this.listHistoryPage(scope, parentId, opts); }
        const prefix = asFolderKey(parentId);
        const base = toRelativeKey(scope, parentId).replace(/\/$/, '');
        return defer(() => from(this.listBlobs(scope, prefix, { delimiter: '/', marker: opts?.token }))).pipe(
            map(page => {
                const objects = this.folderRows(scope, prefix, page);
                const listing = mapListing(base, opts?.token ? objects : [this.marker(scope, prefix), ...objects], scope);
                return {
                    rows: opts?.foldersOnly ? listing.rows.filter(r => r.isFolder) : listing.rows,
                    ...(opts?.token ? {} : { folderPermission: listing.folderPermission }),
                    ...(page.nextMarker ? { nextToken: page.nextMarker } : {}),
                };
            }),
            outsideZone(this.zone));
    }

    /** Show deleted: the folder from its history, with a folder that holds only deleted files marked too. */
    private listHistoryPage(scope: ConnectionScope, parentId: string, opts: PageOptions): Observable<FolderPage> {
        const prefix = asFolderKey(parentId);
        const base = toRelativeKey(scope, parentId).replace(/\/$/, '');
        return defer(() => from(this.versions.folderPage(scope, prefix, '/', versionCursorOf(opts.token)))).pipe(
            map(history => {
                const page = deletedListingPage(scope.rootId, history, opts.foldersOnly);
                const files = page.files.map(file => ({ ...file, permission: file.permission ?? scope.permission }));
                const listing = mapListing(base, opts.token ? files : [this.marker(scope, prefix), ...files], scope);
                return {
                    rows: opts.foldersOnly ? listing.rows.filter(row => row.isFolder) : listing.rows,
                    ...(opts.token ? {} : { folderPermission: listing.folderPermission }),
                    ...(page.nextContinuationToken ? { nextToken: page.nextContinuationToken } : {}),
                };
            }),
            switchMap(page => markDeletedFolders(page, token =>
                this.listItemsPage(scope, parentId, { foldersOnly: true, ...(token ? { token } : {}) }).pipe(
                    map(live => ({ ids: live.rows.map(row => row.id), next: live.nextToken }))))),
            outsideZone(this.zone));
    }

    /** The blob's properties, or a one-entry listing of `<name>/`, mapped as the parent's listing would. */
    item(scope: ConnectionScope, id: string): Observable<ExplorerItem | undefined> {
        const bare = (id ?? '').replace(/\/$/, '');
        if (!bare) { return of(undefined); }
        const base = toRelativeKey(scope, parentOf(bare)).replace(/\/$/, '');
        const asRow = (object: S3Object | undefined) => object ? mapListing(base, [object], scope).rows[0] : undefined;
        const inArchive = splitArchivePath(id);
        if (inArchive) {
            return this.archiveFolders.item(scope, inArchive).pipe(map(asRow));
        }
        return defer(() => from(this.describe(scope, bare, id.endsWith('/')))).pipe(map(asRow), outsideZone(this.zone));
    }

    private async describe(scope: ConnectionScope, bare: string, folderOnly: boolean): Promise<S3Object | undefined> {
        if (!folderOnly) {
            const head = await this.head(scope, bare);
            if (head) {
                return isDirectory(head)
                    ? this.row(scope, bare + '/', 0, '')
                    : this.row(scope, bare, Number(head.headers.get('content-length') ?? 0),
                        head.headers.get('last-modified') ?? '');
            }
        }
        const page = await this.listBlobs(scope, bare + '/', { delimiter: '/', max: 1 });
        return page.blobs.length || page.prefixes.length ? this.row(scope, bare + '/', 0, '') : undefined;
    }

    private head(scope: ConnectionScope, key: string): Promise<Response | undefined> {
        return headBlob(this.client, scope, key);
    }

    locationAddresses(scope: ConnectionScope, folderId: string): Observable<LocationAddresses | undefined> {
        return defer(() => from(this.client.connection(scope.connectionId))).pipe(
            map(connection => blobAddresses(normaliseEndpoint(connection.endpoint), scope, folderId)),
            catchError(() => of(undefined)));
    }

    ancestors(scope: ConnectionScope, folderId: string): Observable<ExplorerItem[]> {
        return folderChain(scope, folderId, archiveSegmentLabel);
    }

    listPaged(scope: ConnectionScope, parentId: string, startToken?: string): Observable<ListPage> {
        const inArchive = splitArchivePath(parentId);
        if (inArchive) {
            return this.archiveFolders.filesUnder(scope, inArchive);
        }
        const prefix = asFolderKey(parentId);
        const page = (marker?: string) => abortable(signal => this.listBlobs(scope, prefix, { marker, signal }));
        return page(startToken).pipe(
            expand(({ nextMarker }) => nextMarker ? page(nextMarker) : EMPTY),
            map(({ blobs, nextMarker }) => ({
                files: blobs.filter(blob => !blob.directory)
                    .map(blob => this.row(scope, blob.name, blob.size, blob.lastModified)),
                ...(nextMarker ? { nextContinuationToken: nextMarker } : {}),
            })),
            outsideZone(this.zone));
    }

    createFolder(scope: ConnectionScope, parentId: string, name: string): Observable<S3Object> {
        if (isArchivePath(parentId)) { return readOnlyArchive(); }
        const key = asFolderKey(asFolderKey(parentId) + name);
        return this.request(scope, {
            method: 'PUT', blob: key, headers: { 'x-ms-blob-type': 'BlockBlob' }, body: new Blob([]),
        }).pipe(map(() => this.written(scope, key, 0)), outsideZone(this.zone));
    }

    /** Already gone counts as deleted. Snapshots go with the blob, which Azure otherwise refuses. */
    delete(scope: ConnectionScope, id: string): Observable<unknown> {
        if (isArchivePath(id)) { return readOnlyArchive(); }
        return defer(() => from(this.deleteBlob(scope, id))).pipe(outsideZone(this.zone));
    }

    private async deleteBlob(scope: ConnectionScope, key: string, signal?: AbortSignal): Promise<void> {
        try {
            await this.client.send(scope.connectionId, {
                method: 'DELETE', container: scope.rootId, blob: key,
                headers: { 'x-ms-delete-snapshots': 'include' }, signal,
            });
        } catch (error) {
            if ((error as AzureBlobError)?.status !== 404) {
                throw error;
            }
        }
    }

    /** Files first, a page at a time, then directory blobs, deepest first: Azure refuses to delete one
     *  that still holds something. `stop` ends it between pages. */
    deletePrefix(scope: ConnectionScope, id: string, onDeleted?: DeletedObjects, stop?: StopSignal): Observable<unknown> {
        if (isArchivePath(id)) { return readOnlyArchive(); }
        const prefix = asFolderKey(id);
        return defer(() => from(this.deleteAll(scope, prefix, onDeleted, stop))).pipe(outsideZone(this.zone));
    }

    private async deleteAll(scope: ConnectionScope, prefix: string, onDeleted?: DeletedObjects,
                            stop?: StopSignal): Promise<number> {
        const directories: string[] = [];
        const errors: DeleteFailure[] = [];
        let deleted = 0;
        let marker: string | undefined;
        const remove = async (keys: string[], fullIsFine = false) => {
            const { gone, refused, noAnswer } = await this.deleteEach(scope, keys);
            errors.push(...refused.filter(({ status }) => !(fullIsFine && status === 409))
                .map(({ key, status, code }) => ({ key, code: code ?? String(status) })));
            if (gone.length) {
                deleted += gone.length;
                onDeleted?.({ count: gone.length, keys: gone });
            }
            if (noAnswer) {
                throw noAnswer;
            }
        };
        do {
            if (stop?.requested) {
                throw errors.length ? new PartialDeleteError(deleted, errors, true) : new DeleteStoppedError();
            }
            const page = await this.listBlobs(scope, prefix, { marker });
            const files = page.blobs.filter(blob => !blob.directory).map(blob => blob.name);
            directories.push(...page.blobs.filter(blob => blob.directory).map(blob => blob.name));
            await remove(files);
            marker = page.nextMarker;
        } while (marker);
        const bare = prefix.replace(/\/$/, '');
        const own = bare ? await this.head(scope, bare).catch(error => {
            // A token may delete and not read, and the files are gone by now.
            if ((error as AzureBlobError)?.status === 403) {
                return undefined;
            }
            throw error;
        }) : undefined;
        if (own && isDirectory(own)) {
            directories.push(bare);
        }
        for (const level of foldersByDepth(directories)) {
            // One that still holds something keeps it: a file refused above, or written meanwhile.
            await remove(level, true);
        }
        if (errors.length) {
            throw new PartialDeleteError(deleted, errors);
        }
        return deleted;
    }

    removeEmptiedFolders(scope: ConnectionScope, folders: readonly string[]): Observable<readonly string[]> {
        return defer(() => from(this.removeEmptied(scope, folders))).pipe(outsideZone(this.zone));
    }

    private async removeEmptied(scope: ConnectionScope, folders: readonly string[]): Promise<string[]> {
        const levels = foldersByDepth(folders);
        const moved = levels.at(-1)?.[0];
        // One request settles it for an account without directories, or a folder already gone.
        if (!moved || !await this.directory(scope, moved)) {
            return [];
        }
        const kept: string[] = [];
        for (const level of levels) {
            await this.sideBySide(level, async folder => {
                if (!await this.isGoneOnceEmpty(scope, folder)) {
                    kept.push(folder);
                }
            });
        }
        return kept;
    }

    /**
     * Azure refuses to delete a directory that holds anything, so nothing is listed first. `If-Match` keeps
     * a file written under the directory's name since.
     */
    private async isGoneOnceEmpty(scope: ConnectionScope, folder: string): Promise<boolean> {
        try {
            const directory = await this.directory(scope, folder);
            if (!directory) {
                return true;
            }
            const etag = directory.headers.get('etag');
            if (!etag) {
                return false;
            }
            await this.client.send(scope.connectionId, {
                method: 'DELETE', container: scope.rootId, blob: folder.replace(/\/$/, ''),
                headers: { 'if-match': etag },
            });
            return true;
        } catch (error) {
            if (error instanceof AzureBlobError && error.status < 500) {
                return error.status === 404;
            }
            throw error;
        }
    }

    /** Azure names a resource type only on an account with directories, where the refusal above holds. */
    private async directory(scope: ConnectionScope, folder: string): Promise<Response | undefined> {
        const head = await this.head(scope, folder.replace(/\/$/, ''));
        return head?.headers.get('x-ms-resource-type')?.toLowerCase() === 'directory' ? head : undefined;
    }

    private async deleteEach(scope: ConnectionScope, keys: string[]): Promise<{
        gone: string[]; refused: { key: string; status: number; code?: string }[]; noAnswer?: unknown;
    }> {
        const gone: string[] = [];
        const refused: { key: string; status: number; code?: string }[] = [];
        let noAnswer: unknown;
        await this.sideBySide(keys, async key => {
            if (noAnswer) {
                return;
            }
            try {
                await this.deleteBlob(scope, key);
                gone.push(key);
            } catch (error) {
                if (error instanceof AzureBlobError) {
                    refused.push({ key, status: error.status, code: error.code });
                } else {
                    noAnswer ??= error;
                }
            }
        });
        return { gone, refused, noAnswer };
    }

    private async sideBySide<T>(names: readonly T[], work: (name: T) => Promise<void>): Promise<void> {
        let next = 0;
        const worker = async () => {
            while (next < names.length) {
                await work(names[next++]);
            }
        };
        await Promise.all(Array.from({ length: Math.min(DELETE_CONCURRENCY, names.length) }, worker));
    }

    sameBucket(a: ConnectionScope, b: ConnectionScope): Observable<boolean> {
        return of(a.connectionId === b.connectionId && a.rootId === b.rootId);
    }

    copy(scope: ConnectionScope, sourceObject: S3Object, destinationRootId: string, destinationId: string,
         deleteAfterCopy: boolean, destinationScope?: ConnectionScope, onProgress?: BytesMoved): Observable<FileCopiedMoved> {
        const refusal = archiveCopyRefusal(sourceObject.key, destinationId);
        if (refusal) { return refusal; }
        const destination: ConnectionScope = { ...(destinationScope ?? scope), rootId: destinationRootId };
        const source: ConnectionScope = { ...scope, rootId: sourceObject.bucket || scope.rootId };
        if (destination.connectionId !== source.connectionId) {
            // clampCrossConnectionMove has already made a move between connections a copy.
            return this.relay(source, sourceObject, destination, destinationId, onProgress)
                .pipe(outsideZoneToSubscriber(this.zone));
        }
        if (destination.rootId === source.rootId && destinationId === sourceObject.key) {
            return of({ sourceObject, destinationObject: sourceObject, moved: false, skipped: true } as FileCopiedMoved);
        }
        return defer(() => from(copyBlob(this.client, source, sourceObject.key, destination, destinationId))).pipe(
            switchMap(() => deleteAfterCopy ? from(this.deleteBlob(source, sourceObject.key)) : of(undefined)),
            map(() => {
                onProgress?.(sourceObject.size);
                return {
                    sourceObject,
                    destinationObject: this.written(destination, destinationId, sourceObject.size),
                    moved: deleteAfterCopy,
                };
            }),
            outsideZoneToSubscriber(this.zone));
    }

    private relay(source: ConnectionScope, sourceObject: S3Object, destination: ConnectionScope,
                  destinationId: string, onProgress?: BytesMoved): Observable<FileCopiedMoved> {
        return this.request(source, { method: 'GET', blob: sourceObject.key }).pipe(
            switchMap(response => from(response.blob())),
            switchMap(blob => this.writeBlob(destination, destinationId, blob, blob.type || undefined,
                onProgress && countPartBytes(onProgress))),
            map(written => ({ sourceObject, destinationObject: written, moved: false })));
    }

    /** Unwrapped: callers draw the zone boundary. */
    private writeBlob(scope: ConnectionScope, key: string, body: Blob, contentType: string | undefined,
                      onProgress?: (partNumber: number, loaded: number) => void,
                      tally?: ReturnType<typeof tallyParts>): Observable<S3Object> {
        if (goesUpInOneRequest(body.size)) {
            return abortable(signal => this.client.send(scope.connectionId, {
                method: 'PUT', container: scope.rootId, blob: key,
                headers: { 'x-ms-blob-type': 'BlockBlob', 'content-type': contentType || 'application/octet-stream' },
                body, signal,
            })).pipe(map(() => {
                tally?.onPlanned?.(1);
                tally?.onPartSucceeded?.();
                onProgress?.(1, body.size);
                return this.written(scope, key, body.size);
            }));
        }
        return uploadInBlocks(this.client, scope, key, body, contentType, { onProgress, ...(tally ?? {}) }).pipe(
            map(() => this.written(scope, key, body.size)));
    }

    /** Readings as blocks land (fetch reports none within one), the outcome in the caller's zone. */
    upload(scope: ConnectionScope, file: UploadingFile, onProgress?: UploadProgress): Observable<UploadOutcome> {
        if (isArchivePath(file.key)) { return readOnlyArchive(); }
        const body = file.fileHandle.file;
        const readings = new Subject<number>();
        const transfer = this.writeBlob(scope, file.key, body, body.type || undefined,
            countPartBytes(loaded => readings.next(loaded)), tallyParts(file)).pipe(
            tap({ next: () => readings.complete(), error: () => readings.complete() }),
            map(() => ({ status: 'completed', loaded: body.size, total: body.size, uploadingFile: file } as UploadProgressEvent)));
        const reported = readings.pipe(map(loaded => ({
            status: 'uploading', loaded, total: body.size, uploadingFile: file,
        } as UploadProgressEvent)));
        return merge(of({ status: 'uploading', loaded: 0, total: body.size, uploadingFile: file } as UploadProgressEvent),
                     reported, transfer)
            .pipe(relayUploadOutsideZone(this.zone, onProgress));
    }

    uploadConcurrency(_scope: ConnectionScope, file: UploadingFile): number {
        return goesUpInOneRequest(file.fileHandle.file.size) ? SMALL_FILE_UPLOAD_CONCURRENCY : 1;
    }

    releaseBatch(_batchId: string): void {
    }

    releaseAll(): void {
    }

    downloadStream(scope: ConnectionScope, id: string): Observable<ReadableStream> {
        const inArchive = splitArchivePath(id);
        if (inArchive) {
            return this.archiveFolders.stream(scope, inArchive);
        }
        return this.request(scope, { method: 'GET', blob: id }).pipe(map(response => response.body!));
    }

    /** An object URL of the whole file: under SharedKey no plain URL opens a blob. */
    mediaUrl(scope: ConnectionScope, id: string): Observable<{ presignedLink: string }> {
        const inArchive = splitArchivePath(id);
        if (inArchive) {
            return this.archiveFolders.mediaUrl(scope, inArchive);
        }
        return this.request(scope, { method: 'GET', blob: id }).pipe(
            switchMap(response => from(response.blob())),
            map(blob => ({ presignedLink: URL.createObjectURL(blob) })),
            outsideZone(this.zone));
    }

    readHead(scope: ConnectionScope, id: string, maxBytes: number): Observable<Blob> {
        const inArchive = splitArchivePath(id);
        if (inArchive) {
            return this.archiveFolders.head(scope, inArchive, maxBytes);
        }
        return this.request(scope, {
            method: 'GET', blob: id, headers: { 'x-ms-range': `bytes=0-${Math.max(0, maxBytes - 1)}` },
        }).pipe(
            switchMap(response => from(response.blob())),
            catchError(error => (error as AzureBlobError)?.status === 416 ? of(new Blob([])) : throwError(() => error)),
            outsideZone(this.zone));
    }

    relativeRoot(scope: ConnectionScope): string {
        return toAbsoluteKey(scope, '');
    }

    readFile(scope: ConnectionScope, id: string): Observable<StoredFile> {
        const inArchive = splitArchivePath(id);
        if (inArchive) {
            return this.archiveFolders.file(scope, inArchive);
        }
        return this.request(scope, { method: 'GET', blob: id }).pipe(
            switchMap(response => from(response.arrayBuffer()).pipe(map(buffer => ({
                bytes: new Uint8Array(buffer),
                etag: strongEtag(response.headers.get('etag')),
            })))),
            outsideZone(this.zone));
    }

    writeFile(scope: ConnectionScope, id: string, body: Blob, ext: string, ifMatch?: string): Observable<WrittenFile> {
        if (isArchivePath(id)) { return readOnlyArchive(); }
        const contentType = mime.getType(ext) ?? 'text/plain';
        return this.request(scope, {
            method: 'PUT', blob: id,
            headers: {
                'x-ms-blob-type': 'BlockBlob', 'content-type': contentType,
                ...(ifMatch ? { 'if-match': ifMatch } : {}),
            },
            body,
        }).pipe(
            map(response => ({
                ...this.written(scope, id, body.size),
                etag: strongEtag(response.headers.get('etag')),
            })),
            writeConflictOn412(ifMatch),
            outsideZone(this.zone));
    }

    getProperties(scope: ConnectionScope, id: string): Observable<ObjectMetadata> {
        if (isArchivePath(id)) { return readOnlyArchive(); }
        return this.request(scope, { method: 'HEAD', blob: id }).pipe(
            map(propertiesOf),
            outsideZone(this.zone));
    }

    setProperties(_scope: ConnectionScope, _id: string, _properties: ObjectMetadata): Observable<ObjectMetadata> {
        return this.refuse('setProperties');
    }

    share(scope: ConnectionScope, id: string, duration: number): Observable<SignedLink> {
        if (isArchivePath(id)) { return readOnlyArchive(); }
        return defer(() => this.client.shareUrl(scope.connectionId, scope.rootId, id, duration)).pipe(
            map(presignedLink => ({ presignedLink })));
    }

    shareBatch(scope: ConnectionScope, ids: string[], duration: number): Observable<BatchPresignResult> {
        if (ids.some(isArchivePath)) { return readOnlyArchive(); }
        return from(ids).pipe(concatMap(key => this.share(scope, key, duration).pipe(
            map(({ presignedLink }) => ({ key, presignedLink })),
            catchError(error => of({ key, error: (error as Error)?.message ?? String(error) })))));
    }

    readVersioning(scope: ConnectionScope): Observable<BucketVersioningStatus> {
        return defer(() => from(this.versions.status(scope))).pipe(outsideZone(this.zone));
    }

    readVersioningFacts(scope: ConnectionScope): Observable<BucketVersioningFacts> {
        return this.readVersioning(scope).pipe(
            map(status => ({ status, canChange: false, deletedFiles: status !== 'NOT_SUPPORTED' })));
    }

    listVersions(scope: ConnectionScope, id: string, cursor?: VersionCursor): Observable<ObjectVersionPage> {
        return defer(() => from(this.versions.keyPage(scope, id, cursor))).pipe(outsideZone(this.zone));
    }

    readVersion(scope: ConnectionScope, ref: VersionRef): Observable<StoredFile> {
        return defer(() => from(this.versions.read(scope, ref))).pipe(
            switchMap(response => from(response.arrayBuffer())),
            map(buffer => ({ bytes: new Uint8Array(buffer) })),
            outsideZone(this.zone));
    }

    versionStream(scope: ConnectionScope, ref: VersionRef): Observable<ReadableStream> {
        return defer(() => from(this.versions.read(scope, ref))).pipe(map(response => response.body!));
    }

    /** None, as for the current file: the version is read here instead. */
    versionLink(_scope: ConnectionScope, _ref: VersionRef, _use: 'media' | 'tab' | 'download'): Observable<string | undefined> {
        return of(undefined);
    }

    versionHead(scope: ConnectionScope, ref: VersionRef, maxBytes: number): Observable<Blob> {
        const range = { 'x-ms-range': `bytes=0-${Math.max(0, maxBytes - 1)}` };
        return defer(() => from(this.versions.read(scope, ref, range))).pipe(
            switchMap(response => from(response.blob())),
            catchError(error => (error as AzureBlobError)?.status === 416 ? of(new Blob([])) : throwError(() => error)),
            outsideZone(this.zone));
    }

    versionProperties(scope: ConnectionScope, ref: VersionRef): Observable<ObjectMetadata> {
        return defer(() => from(this.versions.head(scope, ref))).pipe(map(propertiesOf), outsideZone(this.zone));
    }

    restoreVersion(scope: ConnectionScope, ref: VersionRef, expected?: ExpectedCurrent): Observable<RestoredVersion> {
        return defer(() => from(this.versions.restore(scope, ref, expected))).pipe(outsideZone(this.zone));
    }

    deleteVersion(scope: ConnectionScope, ref: VersionRef): Observable<void> {
        return defer(() => from(this.versions.purge(scope, ref))).pipe(outsideZone(this.zone));
    }

    /** Undelete: one file, or every deleted file under a folder, page after page. */
    restore(scope: ConnectionScope, id: string): Observable<unknown> {
        if (isArchivePath(id)) { return readOnlyArchive(); }
        return defer(() => from(id.endsWith('/') ? this.undeleteFolder(scope, id) : this.versions.undelete(scope, id)))
            .pipe(outsideZone(this.zone));
    }

    private async undeleteFolder(scope: ConnectionScope, prefix: string): Promise<void> {
        let archived = 0;
        let next: VersionCursor | undefined;
        do {
            const page = await this.versions.folderPage(scope, prefix, undefined, next);
            // A deletion comes with the version it hid right after it.
            const hidden = page.entries.filter((_, index) => page.entries[index - 1]?.deleteMarker);
            const copyable = hidden.filter(version => !isArchivedClass(version.storageClass));
            archived += hidden.length - copyable.length;
            await this.sideBySide(copyable, version => this.versions.bringBack(scope, version));
            next = page.next;
        } while (next);
        if (archived) { throw stillArchived(archived, true); }
    }

    listUnfinishedUploads(_scope: ConnectionScope): Observable<UnfinishedUpload[]> {
        return this.refuse('listUnfinishedUploads');
    }

    measureUnfinishedUpload(_scope: ConnectionScope, _key: string, _uploadId: string): Observable<UnfinishedUploadParts> {
        return this.refuse('measureUnfinishedUpload');
    }

    abortMultipartUpload(_scope: ConnectionScope, _key: string, _uploadId: string): Observable<void> {
        return this.refuse('abortMultipartUpload');
    }

    checkExposure(_scope: ConnectionScope): Observable<BucketExposure> {
        return this.refuse('checkExposure');
    }

    measureBucketChunk(_scope: ConnectionScope, _resumeFrom?: string): Observable<BucketSizeChunk> {
        return this.refuse('measureBucketChunk');
    }

    readBucketMetrics(_scope: ConnectionScope): Observable<BucketMetrics> {
        return this.refuse('readBucketMetrics');
    }


    /** Azure answers no suffix range, so the end of a blob is asked for by its size, on the ETag that came with it. */
    private async readRevision(scope: ConnectionScope, key: string, span: ByteSpan | 'whole',
                               ifMatch?: string): Promise<ObjectRead> {
        const send = async (method: string, revision?: string, asked: ByteSpan | 'whole' = 'whole') => {
            try {
                return await this.client.send(scope.connectionId, {
                    method, container: scope.rootId, blob: key,
                    headers: {
                        ...(asked === 'whole' ? {} : { 'x-ms-range': rangeHeader(asked) }),
                        ...(revision ? { 'if-match': revision } : {}),
                    },
                });
            } catch (error) {
                const status = (error as AzureBlobError)?.status;
                // Past the end of a blob whose size was just told: it has shrunk since.
                const shrunk = status === 416 && span !== 'whole' && 'suffix' in span;
                throw status === 412 || shrunk ? new ObjectChanged() : error;
            }
        };
        let revision = ifMatch;
        let asked = span;
        if (span !== 'whole' && 'suffix' in span) {
            const head = await send('HEAD', ifMatch);
            const size = Number(head.headers.get('content-length') ?? NaN);
            if (Number.isNaN(size)) {
                throw new Error('Azure did not say how large that file is.');
            }
            revision ??= strongEtag(head.headers.get('etag'));
            if (!size) {
                return { stream: new Response('').body!, etag: revision };
            }
            asked = lastBytes(size, span.suffix);
        }
        const response = await send('GET', revision, asked);
        const length = response.headers.get('content-length');
        if (asked !== 'whole' && !answersSpan(asked, response.status, length === null ? undefined : Number(length))) {
            void response.body?.cancel();
            throw new RangeNotHonoured();
        }
        return { stream: response.body!, etag: strongEtag(response.headers.get('etag')) };
    }

    private request(scope: ConnectionScope, request: Omit<AzureRequest, 'container'>): Observable<Response> {
        return defer(() => from(this.client.send(scope.connectionId, { ...request, container: scope.rootId })));
    }

    private async listBlobs(scope: ConnectionScope, prefix: string,
                            options: { delimiter?: string; marker?: string; max?: number; signal?: AbortSignal }): Promise<BlobListing> {
        const response = await this.client.send(scope.connectionId, {
            method: 'GET', container: scope.rootId,
            query: {
                restype: 'container', comp: 'list', include: 'metadata',
                prefix: prefix || undefined,
                delimiter: options.delimiter,
                marker: options.marker,
                maxresults: String(options.max ?? AZURE_PAGE_SIZE),
            },
            signal: options.signal,
        });
        return parseBlobListing(await response.text());
    }

    /** The folder's own marker is left out, since `marker` answers for it. A directory blob is the
     *  folder it names, unless the page already lists that prefix. */
    private folderRows(scope: ConnectionScope, prefix: string, page: BlobListing): S3Object[] {
        const folders = new Set(page.prefixes);
        const rows = page.prefixes.map(name => this.row(scope, name, 0, ''));
        for (const blob of page.blobs) {
            if (blob.name === prefix || blob.name.endsWith('/')) {
                continue;
            }
            if (blob.directory) {
                const folder = blob.name + '/';
                if (!folders.has(folder)) {
                    folders.add(folder);
                    rows.push(this.row(scope, folder, 0, blob.lastModified));
                }
                continue;
            }
            rows.push(this.row(scope, blob.name, blob.size, blob.lastModified));
        }
        return rows;
    }

    private marker(scope: ConnectionScope, prefix: string): S3Object {
        return this.row(scope, prefix, 0, '');
    }

    /** Every row carries the scope's ceiling, undefined for a device connection: unrestricted. */
    private row(scope: ConnectionScope, key: string, size: number, lastModified: string): S3Object {
        return { bucket: scope.rootId, key, size: Number.isFinite(size) ? size : 0, lastModified,
                 permission: scope.permission };
    }

    private written(scope: ConnectionScope, key: string, size: number): S3Object {
        return this.row(scope, key, size, new Date().toUTCString());
    }

    private refuse<T>(operation: string): Observable<T> {
        return throwError(() => new UnsupportedByConnector(operation, 'azure'));
    }
}
