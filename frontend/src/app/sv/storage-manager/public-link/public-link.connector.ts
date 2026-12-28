import { Injectable } from '@angular/core';
import { from, map, Observable, switchMap, throwError } from 'rxjs';
import { Connector, FolderListing, FolderPage, ListOptions, PageOptions } from '../connectors/connector';
import { ConnectorCapabilities, ItemCapabilities, NO_CAPABILITIES } from '../connectors/capabilities';
import { ConnectionScope } from '../common/connection-scope';
import { ExplorerItem, parentOf } from '../common/explorer-item';
import { baseName } from '../common/file-types';
import { getFileExtension } from '../common/key-path';
import { S3Object } from '../service/dto/s3-object';
import { StoredFile, WrittenFile } from '../service/dto/stored-file';
import { ListPage } from '../service/dto/list-page';
import { ObjectMetadata } from '../service/dto/ObjectMetadata';
import { BatchPresignResult } from '../service/dto/BatchPresignResult';
import { FileCopiedMoved } from '../file-actions/file-copy-move/FileCopiedMoved';
import { UploadingFile } from '../service/dto/uploading-file';
import { UploadOutcome } from '../connectors/upload-progress';
import { UnsupportedByConnector } from '../service/dto/unsupported-by-connector';
import { UnfinishedUpload, UnfinishedUploadParts } from '../service/dto/unfinished-upload';
import { BucketExposure } from '../service/dto/bucket-exposure';
import { BucketMetrics, BucketSizeChunk } from '../service/dto/bucket-size';
import { PublicItem, PublicLinkApiService } from './public-link-api.service';

/** View and download, nothing else: a visitor holding a link may read and may not change. */
const PUBLIC_CAPABILITIES: ConnectorCapabilities = Object.freeze({
    ...NO_CAPABILITIES,
    view: true,
    download: true,
    addRoot: false,
    write: false,
    editProperties: false,
    emptyFoldersVanish: false,
    stopFolderDelete: false,
});

/** The scope a visitor's page and viewer work in: the link's token stands in for a connection. */
export function publicLinkScope(token: string): ConnectionScope {
    return { connectionId: token, rootId: '', connector: 'public', permission: 'READ' };
}

/** A shared folder's row as the viewer and the page read it; ids are paths relative to the link. */
export function publicItemRow(item: PublicItem): ExplorerItem {
    const name = baseName(item.path);
    return {
        id: item.path, parentId: parentOf(item.path), name, displayPath: item.path.replace(/\/$/, ''), isFolder: item.folder,
        extension: item.folder ? '' : getFileExtension(name),
        size: item.size ?? undefined, lastModified: item.lastModified ?? undefined, permission: 'READ',
    };
}

/**
 * Reads a public link through the backend's visitor endpoints, so the viewer window opens a shared
 * file as it opens any other. `scope.connectionId` is the link's token. A shared file's row has
 * the empty path, which is what the backend calls the file a file link holds.
 *
 * Bytes come from the presigned link, fetched by the page: on web that reaches the bucket under
 * its CORS rules, as every other in-page read on web does.
 */
@Injectable({ providedIn: 'root' })
export class PublicLinkConnector implements Connector {

    readonly readOnlyPlace = 'Shared with you to view and download';

    constructor(private api: PublicLinkApiService) {
    }

    capabilities(): ConnectorCapabilities {
        return PUBLIC_CAPABILITIES;
    }

    itemCapabilities(_item: ExplorerItem): ItemCapabilities {
        return { share: false, write: false };
    }

    listRoots(_connectionId: string): Observable<string[]> {
        return this.refuse('listRoots');
    }

    list(_scope: ConnectionScope, _parentId: string, _opts?: ListOptions): Observable<S3Object[]> {
        return this.refuse('list');
    }

    listItems(scope: ConnectionScope, parentId: string, opts?: ListOptions): Observable<FolderListing> {
        return this.listItemsPage(scope, parentId, opts);
    }

    listItemsPage(scope: ConnectionScope, parentId: string, opts?: PageOptions): Observable<FolderPage> {
        return this.api.listFolder(scope.connectionId, parentId, opts?.token).pipe(map(page => ({
            rows: page.items.map(publicItemRow).filter(row => !opts?.foldersOnly || row.isFolder),
            folderPermission: 'READ',
            ...(page.nextContinuationToken ? { nextToken: page.nextContinuationToken } : {}),
        })));
    }

    ancestors(_scope: ConnectionScope, _folderId: string): Observable<ExplorerItem[]> {
        return this.refuse('ancestors');
    }

    listPaged(_scope: ConnectionScope, _parentId: string, _startToken?: string): Observable<ListPage> {
        return this.refuse('listPaged');
    }

    createFolder(_scope: ConnectionScope, _parentId: string, _name: string): Observable<S3Object> {
        return this.refuse('createFolder');
    }

    delete(_scope: ConnectionScope, _id: string): Observable<unknown> {
        return this.refuse('delete');
    }

    deletePrefix(_scope: ConnectionScope, _id: string): Observable<unknown> {
        return this.refuse('deletePrefix');
    }

    copy(_scope: ConnectionScope, _sourceObject: S3Object, _destinationRootId: string, _destinationId: string,
         _deleteAfterCopy: boolean, _destinationScope?: ConnectionScope): Observable<FileCopiedMoved> {
        return this.refuse('copy');
    }

    upload(_scope: ConnectionScope, _file: UploadingFile): Observable<UploadOutcome> {
        return this.refuse('upload');
    }

    releaseBatch(_batchId: string): void {
    }

    releaseAll(): void {
    }

    downloadStream(scope: ConnectionScope, id: string): Observable<ReadableStream> {
        return this.fetched(scope, id).pipe(map(response => response.body as ReadableStream));
    }

    /** Ids are paths inside the shared folder, which a visitor cannot leave. */
    relativeRoot(): string {
        return '';
    }

    readFile(scope: ConnectionScope, id: string): Observable<StoredFile> {
        return this.fetched(scope, id).pipe(
            switchMap(response => from(response.arrayBuffer())),
            map(buffer => ({ bytes: new Uint8Array(buffer) })));
    }

    streamingUrl(scope: ConnectionScope, id: string): Observable<string | undefined> {
        return this.api.fileUrl(scope.connectionId, id);
    }

    tabUrl(scope: ConnectionScope, id: string): Observable<string | undefined> {
        return this.api.fileUrl(scope.connectionId, id, true);
    }

    mediaUrl(scope: ConnectionScope, id: string): Observable<{ presignedLink: string }> {
        return this.api.fileUrl(scope.connectionId, id).pipe(map(presignedLink => ({ presignedLink })));
    }

    writeFile(_scope: ConnectionScope, _id: string, _body: Blob, _ext: string): Observable<WrittenFile> {
        return this.refuse('writeFile');
    }

    getProperties(_scope: ConnectionScope, _id: string): Observable<ObjectMetadata> {
        return this.refuse('getProperties');
    }

    setProperties(_scope: ConnectionScope, _id: string, _properties: ObjectMetadata): Observable<ObjectMetadata> {
        return this.refuse('setProperties');
    }

    share(_scope: ConnectionScope, _id: string, _duration: number): Observable<{ presignedLink: string }> {
        return this.refuse('share');
    }

    shareBatch(_scope: ConnectionScope, _ids: string[], _duration: number): Observable<BatchPresignResult> {
        return this.refuse('shareBatch');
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

    private fetched(scope: ConnectionScope, id: string): Observable<Response> {
        return this.api.fileUrl(scope.connectionId, id).pipe(
            // No cookies: the link is presigned, and the bucket is not ours to send them to.
            switchMap(url => from(fetch(url, { credentials: 'omit' }))),
            map(response => {
                if (!response.ok) {
                    throw new Error(`The file could not be read (HTTP ${response.status})`);
                }
                return response;
            }));
    }

    private refuse<T>(operation: string): Observable<T> {
        return throwError(() => new UnsupportedByConnector(operation, 'public'));
    }
}
