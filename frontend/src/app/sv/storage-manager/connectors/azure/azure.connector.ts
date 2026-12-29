import { Injectable, NgZone } from '@angular/core';
import { bufferCount, catchError, concatMap, defer, finalize, forkJoin, from, map, Observable, of, reduce, share, switchMap } from 'rxjs';
import { normaliseEndpoint } from './azure-endpoint';
import { blobAddresses, AzureBlobConnector, foldersByDepth } from './azure-blob.connector';
import { Connector, FolderListing, FolderPage, ListOptions, PageOptions, QueuedCopy } from '../connector';
import { ConnectorCapabilities, ItemCapabilities } from '../capabilities';
import { LocationAddresses } from '../location-addresses';
import { archiveCopyRefusal } from '../archive/archive-folders';
import { relayCopy } from '../relay-copy';
import { S3Connector } from '../s3/s3.connector';
import { AzureEmptiedFoldersService } from './azure-emptied-folders.service';
import { UploadOutcome, UploadProgress } from '../upload-progress';
import { ConnectionScope, onAccount } from '../../common/connection-scope';
import { AllowReadOutcome, BrowserReadDiagnosis } from '../../common/cors-remedy/read-diagnosis';
import { BrowserReadBlocked } from '../../common/cors-remedy/browser-read-blocked';
import { ExplorerItem } from '../../common/explorer-item';
import { FileCopiedMoved } from '../../file-actions/file-copy-move/FileCopiedMoved';
import { BytesMoved } from '../../service/bytes-moved';
import { ConnectionTypeResolver } from '../../service/connection-type-resolver';
import { DynamicS3ConnectionService } from '../../service/dynamic-s3-connection.service';
import { BatchPresignResult } from '../../service/dto/BatchPresignResult';
import { SignedLink } from '../../service/dto/signed-link';
import { BucketExposure } from '../../service/dto/bucket-exposure';
import { BucketMetrics, BucketSizeChunk } from '../../service/dto/bucket-size';
import { CorsOutcome } from '../../service/dto/CorsOutcome';
import { DeletedObjects, StopSignal } from '../../service/dto/delete-summary';
import { ListPage } from '../../service/dto/list-page';
import { ObjectMetadata } from '../../service/dto/ObjectMetadata';
import { ConnectionTypeEnum, S3Connection } from '../../service/dto/S3Connection';
import { S3Object } from '../../service/dto/s3-object';
import { StoredFile, WrittenFile } from '../../service/dto/stored-file';
import {
    BucketVersioningFacts, BucketVersioningStatus, ExpectedCurrent, ObjectVersionPage, RestoredVersion, VersionCursor,
    VersionRef,
} from '../../service/dto/object-version';
import { UnfinishedUpload, UnfinishedUploadParts } from '../../service/dto/unfinished-upload';
import { UploadingFile } from '../../service/dto/uploading-file';

/** Two calls to Azure for each, so one request stays short. */
const EMPTIED_FOLDERS_PER_REQUEST = 500;

/**
 * Serves a device connection through `AzureBlobConnector` and an account one through `S3Connector`. Asked per
 * call: a scope from a drag or a link does not say which.
 */
@Injectable({ providedIn: 'root' })
export class AzureConnector implements Connector {

    private readonly rowsAsked = new Map<string, Observable<S3Connection>>();

    constructor(private device: AzureBlobConnector,
                private account: S3Connector,
                private types: ConnectionTypeResolver,
                private connections: DynamicS3ConnectionService,
                private emptiedFolders: AzureEmptiedFoldersService,
                private zone: NgZone) {
    }

    capabilities(): ConnectorCapabilities {
        return this.device.capabilities();
    }

    itemCapabilities(item: ExplorerItem): ItemCapabilities {
        return this.device.itemCapabilities(item);
    }

    openAsFolder(item: ExplorerItem): string | undefined {
        return this.device.openAsFolder(item);
    }

    listRoots(connectionId: string): Observable<string[]> {
        return this.on(connectionId, connector => connector.listRoots(connectionId));
    }

    list(scope: ConnectionScope, parentId: string, opts?: ListOptions): Observable<S3Object[]> {
        return this.at(scope, connector => connector.list(scope, parentId, opts));
    }

    listItems(scope: ConnectionScope, parentId: string, opts?: ListOptions): Observable<FolderListing> {
        return this.at(scope, connector => connector.listItems(scope, parentId, opts));
    }

    listItemsPage(scope: ConnectionScope, parentId: string, opts?: PageOptions): Observable<FolderPage> {
        return this.at(scope, connector => connector.listItemsPage(scope, parentId, opts));
    }

    item(scope: ConnectionScope, id: string): Observable<ExplorerItem | undefined> {
        return this.at(scope, connector => connector.item(scope, id));
    }

    locationAddresses(scope: ConnectionScope, folderId: string): Observable<LocationAddresses | undefined> {
        return this.either(scope.connectionId,
            () => this.device.locationAddresses(scope, folderId),
            () => this.accountRow(scope.connectionId).pipe(
                map(row => blobAddresses(normaliseEndpoint(row.serviceEndpoint), scope, folderId)),
                catchError(() => of(undefined))));
    }

    ancestors(scope: ConnectionScope, folderId: string): Observable<ExplorerItem[]> {
        return this.device.ancestors(scope, folderId);
    }

    listPaged(scope: ConnectionScope, parentId: string, startToken?: string): Observable<ListPage> {
        return this.at(scope, connector => connector.listPaged(scope, parentId, startToken));
    }

    createFolder(scope: ConnectionScope, parentId: string, name: string): Observable<S3Object> {
        return this.at(scope, connector => connector.createFolder(scope, parentId, name));
    }

    delete(scope: ConnectionScope, id: string): Observable<unknown> {
        return this.at(scope, connector => connector.delete(scope, id));
    }

    deletePrefix(scope: ConnectionScope, id: string, onDeleted?: DeletedObjects, stop?: StopSignal): Observable<unknown> {
        return this.at(scope, connector => connector.deletePrefix(scope, id, onDeleted, stop));
    }

    sameBucket(a: ConnectionScope, b: ConnectionScope): Observable<boolean> {
        return this.ends(a, b).pipe(switchMap(({ from, to }) => {
            if (from !== to) { return of(false); }
            return from === this.device ? this.device.sameBucket(a, b) : this.sameAccountContainer(a, b);
        }));
    }

    /** Within one place its connector copies; between the device and the account the bytes come through here. */
    copy(scope: ConnectionScope, sourceObject: S3Object, destinationRootId: string, destinationId: string,
         deleteAfterCopy: boolean, destinationScope?: ConnectionScope, onProgress?: BytesMoved): Observable<FileCopiedMoved> {
        const refusal = archiveCopyRefusal(sourceObject.key, destinationId);
        if (refusal) { return refusal; }
        const destination: ConnectionScope = { ...(destinationScope ?? scope), rootId: destinationRootId };
        return this.ends(scope, destination).pipe(switchMap(({ from, to }) => {
            if (from === to) {
                return from.copy(scope, sourceObject, destinationRootId, destinationId, deleteAfterCopy,
                                 destinationScope, onProgress);
            }
            // A batch of its own, so the links signed for it are let go with it.
            const batchId = crypto.randomUUID();
            const source: ConnectionScope = { ...scope, rootId: sourceObject.bucket || scope.rootId };
            return relayCopy({ from, source, object: sourceObject, to, destination, destinationKey: destinationId, batchId },
                             this.zone, onProgress).pipe(finalize(() => to.releaseBatch(batchId)));
        }));
    }

    upload(scope: ConnectionScope, file: UploadingFile, onProgress?: UploadProgress): Observable<UploadOutcome> {
        return this.at(scope, connector => connector.upload(scope, file, onProgress));
    }

    uploadConcurrency(scope: ConnectionScope, file: UploadingFile): number {
        return onAccount(scope) ? this.account.uploadConcurrency(scope, file) : this.device.uploadConcurrency(scope, file);
    }

    /** Only the account's uploads take links. Keys queued for a device connection are never asked for. */
    uploadsQueued(scope: ConnectionScope, files: readonly UploadingFile[]): void {
        this.account.uploadsQueued(scope, files);
    }

    copiesQueued(scope: ConnectionScope, destination: ConnectionScope, batchId: string,
                 copies: readonly QueuedCopy[]): void {
        this.account.copiesQueued(scope, destination, batchId, copies);
    }

    /** Deepest first across the requests too: a folder goes only once those in it have. */
    removeEmptiedFolders(scope: ConnectionScope, folders: readonly string[]): Observable<readonly string[]> {
        return this.either(scope.connectionId,
            () => this.device.removeEmptiedFolders(scope, folders),
            () => from(foldersByDepth(folders).flat()).pipe(
                bufferCount(EMPTIED_FOLDERS_PER_REQUEST),
                concatMap(request => this.emptiedFolders.remove(scope, request)),
                reduce((kept, more) => [...kept, ...more], [] as string[])));
    }

    releaseBatch(batchId: string): void {
        this.device.releaseBatch(batchId);
        this.account.releaseBatch(batchId);
    }

    releaseAll(): void {
        this.device.releaseAll();
        this.account.releaseAll();
    }

    downloadStream(scope: ConnectionScope, id: string): Observable<ReadableStream> {
        return this.at(scope, connector => connector.downloadStream(scope, id));
    }

    mediaUrl(scope: ConnectionScope, id: string): Observable<any> {
        return this.at(scope, connector => connector.mediaUrl(scope, id));
    }

    /** The backend signs links for its own connections; a device one reads the file here instead. */
    signsLinks(scope: ConnectionScope): boolean {
        return onAccount(scope);
    }

    streamingUrl(scope: ConnectionScope, id: string): Observable<string | undefined> {
        return this.link(scope, () => this.account.streamingUrl(scope, id));
    }

    tabUrl(scope: ConnectionScope, id: string): Observable<string | undefined> {
        return this.link(scope, () => this.account.tabUrl(scope, id));
    }

    saveUrl(scope: ConnectionScope, id: string): Observable<string | undefined> {
        return this.link(scope, () => this.account.saveUrl(scope, id));
    }

    readHead(scope: ConnectionScope, id: string, maxBytes: number): Observable<Blob> {
        return this.at(scope, connector => connector.readHead(scope, id, maxBytes));
    }

    /** Only a read from a link the backend signed can be refused this way, so these are the account's. */
    diagnoseBrowserRead(failure: BrowserReadBlocked): Observable<BrowserReadDiagnosis> {
        return this.account.diagnoseBrowserRead(failure);
    }

    allowBrowserRead(failure: BrowserReadBlocked): Observable<AllowReadOutcome> {
        return this.account.allowBrowserRead(failure);
    }

    applyCorsRule(scope: ConnectionScope): Observable<CorsOutcome> {
        return this.account.applyCorsRule(scope);
    }

    relativeRoot(scope: ConnectionScope): string {
        return this.device.relativeRoot(scope);
    }

    readFile(scope: ConnectionScope, id: string): Observable<StoredFile> {
        return this.at(scope, connector => connector.readFile(scope, id));
    }

    writeFile(scope: ConnectionScope, id: string, body: Blob, ext: string, ifMatch?: string): Observable<WrittenFile> {
        return this.at(scope, connector => connector.writeFile(scope, id, body, ext, ifMatch));
    }

    getProperties(scope: ConnectionScope, id: string): Observable<ObjectMetadata> {
        return this.at(scope, connector => connector.getProperties(scope, id));
    }

    share(scope: ConnectionScope, id: string, duration: number): Observable<SignedLink> {
        return this.at(scope, connector => connector.share(scope, id, duration));
    }

    shareBatch(scope: ConnectionScope, ids: string[], duration: number): Observable<BatchPresignResult> {
        return this.at(scope, connector => connector.shareBatch(scope, ids, duration));
    }

    readVersioning(scope: ConnectionScope): Observable<BucketVersioningStatus> {
        return this.at(scope, connector => connector.readVersioning(scope));
    }

    readVersioningFacts(scope: ConnectionScope): Observable<BucketVersioningFacts> {
        return this.at(scope, connector => connector.readVersioningFacts(scope));
    }

    listVersions(scope: ConnectionScope, id: string, cursor?: VersionCursor): Observable<ObjectVersionPage> {
        return this.at(scope, connector => connector.listVersions(scope, id, cursor));
    }

    readVersion(scope: ConnectionScope, ref: VersionRef): Observable<StoredFile> {
        return this.at(scope, connector => connector.readVersion(scope, ref));
    }

    versionStream(scope: ConnectionScope, ref: VersionRef): Observable<ReadableStream> {
        return this.at(scope, connector => connector.versionStream(scope, ref));
    }

    versionLink(scope: ConnectionScope, ref: VersionRef, use: 'media' | 'tab' | 'download'): Observable<string | undefined> {
        return this.at(scope, connector => connector.versionLink(scope, ref, use));
    }

    versionHead(scope: ConnectionScope, ref: VersionRef, maxBytes: number): Observable<Blob> {
        return this.at(scope, connector => connector.versionHead(scope, ref, maxBytes));
    }

    versionProperties(scope: ConnectionScope, ref: VersionRef): Observable<ObjectMetadata> {
        return this.at(scope, connector => connector.versionProperties(scope, ref));
    }

    restoreVersion(scope: ConnectionScope, ref: VersionRef, expected?: ExpectedCurrent): Observable<RestoredVersion> {
        return this.at(scope, connector => connector.restoreVersion(scope, ref, expected));
    }

    deleteVersion(scope: ConnectionScope, ref: VersionRef): Observable<void> {
        return this.at(scope, connector => connector.deleteVersion(scope, ref));
    }

    restore(scope: ConnectionScope, id: string): Observable<unknown> {
        return this.at(scope, connector => connector.restore(scope, id));
    }

    // Refused wherever the connection is kept, as `capabilities()` says: the device connector does the refusing.

    setProperties(scope: ConnectionScope, id: string, properties: ObjectMetadata): Observable<ObjectMetadata> {
        return this.device.setProperties(scope, id, properties);
    }

    listUnfinishedUploads(scope: ConnectionScope): Observable<UnfinishedUpload[]> {
        return this.device.listUnfinishedUploads(scope);
    }

    measureUnfinishedUpload(scope: ConnectionScope, key: string, uploadId: string): Observable<UnfinishedUploadParts> {
        return this.device.measureUnfinishedUpload(scope, key, uploadId);
    }

    abortMultipartUpload(scope: ConnectionScope, key: string, uploadId: string): Observable<void> {
        return this.device.abortMultipartUpload(scope, key, uploadId);
    }

    checkExposure(scope: ConnectionScope): Observable<BucketExposure> {
        return this.device.checkExposure(scope);
    }

    measureBucketChunk(scope: ConnectionScope, resumeFrom?: string): Observable<BucketSizeChunk> {
        return this.device.measureBucketChunk(scope, resumeFrom);
    }

    readBucketMetrics(scope: ConnectionScope): Observable<BucketMetrics> {
        return this.device.readBucketMetrics(scope);
    }

    /** One request for all the breadcrumb's folders. Not kept once answered: an edit can move the endpoint. */
    private accountRow(connectionId: string): Observable<S3Connection> {
        let row = this.rowsAsked.get(connectionId);
        if (!row) {
            row = this.connections.getConnection(connectionId).pipe(
                finalize(() => this.rowsAsked.delete(connectionId)), share());
            this.rowsAsked.set(connectionId, row);
        }
        return row;
    }

    /** Not S3's rule, where two blank endpoints are both AWS: here a blank one is a shared connection's, withheld. */
    private sameAccountContainer(a: ConnectionScope, b: ConnectionScope): Observable<boolean> {
        if (a.rootId !== b.rootId) { return of(false); }
        if (a.connectionId === b.connectionId) { return of(true); }
        return forkJoin([this.accountRow(a.connectionId), this.accountRow(b.connectionId)]).pipe(
            map(([one, other]) => {
                const endpoint = normaliseEndpoint(one.serviceEndpoint);
                return !!endpoint && endpoint === normaliseEndpoint(other.serviceEndpoint);
            }),
            catchError(() => of(false)));
    }

    private at<T>(scope: ConnectionScope, call: (connector: AzureBlobConnector | S3Connector) => Observable<T>): Observable<T> {
        return this.on(scope.connectionId, call);
    }

    private on<T>(connectionId: string, call: (connector: AzureBlobConnector | S3Connector) => Observable<T>): Observable<T> {
        return this.either(connectionId, () => call(this.device), () => call(this.account));
    }

    private either<T>(connectionId: string, device: () => Observable<T>, account: () => Observable<T>): Observable<T> {
        return this.types.typeOf(connectionId).pipe(
            switchMap(type => type === ConnectionTypeEnum.local ? device() : account()));
    }

    private link(scope: ConnectionScope, signed: () => Observable<string | undefined>): Observable<string | undefined> {
        return this.either(scope.connectionId, () => of(undefined), signed);
    }

    private ends(a: ConnectionScope, b: ConnectionScope): Observable<Record<'from' | 'to', AzureBlobConnector | S3Connector>> {
        const connectorOf = (scope: ConnectionScope) => this.at(scope, connector => of(connector));
        return defer(() => forkJoin({ from: connectorOf(a), to: connectorOf(b) }));
    }
}
