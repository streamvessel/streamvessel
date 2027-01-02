import { Injectable } from '@angular/core';
import { S3Service } from "../../service/s3-service";
import { concat, defer, forkJoin, from, Observable, of, switchMap, throwError } from 'rxjs';
import { DeletedObjects, DeleteSummary, StopSignal } from '../../service/dto/delete-summary';
import { catchError, concatMap, ignoreElements, map, tap } from 'rxjs/operators';
import { BatchPresignResult } from '../../service/dto/BatchPresignResult';
import { SignedLink } from '../../service/dto/signed-link';
import { ConnectionScope } from '../../common/connection-scope';
import { FileCopiedMoved } from '../../file-actions/file-copy-move/FileCopiedMoved';
import { S3BackendService } from './backend/s3-backend.service';
import {
    BucketVersioningFacts, BucketVersioningStatus, ExpectedCurrent, ObjectVersionPage, RestoredVersion, UndeleteRequest, UndeleteResult,
    VersionCursor, VersionRef,
} from '../../service/dto/object-version';
import { FolderPageOptions, ListPage } from '../../service/dto/list-page';
import { ObjectMetadata } from '../../service/dto/ObjectMetadata';
import { S3Object } from '../../service/dto/s3-object';
import { S3LocalService } from "./extension/s3-local.service";
import { S3LocalConnectionService } from "./extension/s3-local-connection.service";
import { AnalyticsService } from '../../../../service/analytics.service';
import { HostAccessService } from '../../service/host-access.service';
import { CrossConnectionCopyService } from './backend/cross-connection-copy.service';
import { MixedConnectionCopyService } from './mixed-connection-copy.service';
import { BytesMoved } from '../../service/bytes-moved';
import { ConnectionType, ConnectionTypeEnum } from '../../service/dto/S3Connection';
import { ConnectionTypeResolver } from '../../service/connection-type-resolver';
import { UnfinishedUpload, UnfinishedUploadParts } from '../../service/dto/unfinished-upload';
import { BucketExposure } from '../../service/dto/bucket-exposure';
import { BucketSizeChunk, BucketMetrics } from '../../service/dto/bucket-size';
import { HistorySizeChunk } from '../../service/dto/history-size';
import { ByteSpan } from '../../service/dto/byte-span';
import { ObjectRead } from '../../service/dto/object-read';
import { MultipartTransferRequest } from '../../service/dto/multipart';
import { StoredFile, WrittenFile } from '../../service/dto/stored-file';

@Injectable({
    providedIn: 'root'
})
export class DynamicS3Service implements S3Service {

    constructor(
        private s3LocalService: S3LocalService,
        private s3BackendService: S3BackendService,
        private s3LocalConnectionService: S3LocalConnectionService,
        private analyticsService: AnalyticsService,
        private hostAccess: HostAccessService,
        private crossConnectionCopy: CrossConnectionCopyService,
        private mixedCopy: MixedConnectionCopyService,
        private types: ConnectionTypeResolver,
    ) {}

    listFilesWithCommonPrefixPaged(
        storageDescriptor: ConnectionScope,
        prefix: string,
        startToken?: string,
    ): Observable<ListPage> {
        return this.handleConnection<ListPage>(
            storageDescriptor.connectionId,
            () => this.s3BackendService.listFilesWithCommonPrefixPaged(storageDescriptor, prefix, startToken),
            () => this.s3LocalService.listFilesWithCommonPrefixPaged(storageDescriptor, prefix, startToken),
        );
    }

    getObjectStream(storageDescriptor: ConnectionScope, key: string): Observable<ReadableStream> {
        return this.handleConnection<ReadableStream>(
            storageDescriptor.connectionId,
            () => this.s3BackendService.getObjectStream(storageDescriptor, key),
            () => this.s3LocalService.getObjectStream(storageDescriptor, key),
        );
    }

    getObjectRange(storageDescriptor: ConnectionScope, key: string, span: ByteSpan): Observable<ReadableStream<Uint8Array>> {
        return this.handleConnection<ReadableStream<Uint8Array>>(
            storageDescriptor.connectionId,
            () => this.s3BackendService.getObjectRange(storageDescriptor, key, span),
            () => this.s3LocalService.getObjectRange(storageDescriptor, key, span),
        );
    }

    /** Reads of one revision, for an archive on an account's Azure connection. */
    readRevision(storageDescriptor: ConnectionScope, key: string, span: ByteSpan | 'whole',
                 ifMatch?: string): Observable<ObjectRead> {
        return this.s3BackendService.readRevision(storageDescriptor, key, span, ifMatch);
    }

    /**
     * A device connection's write in parts, signed in this page with its own keys or STS
     * credentials, in the caller's zone. Behind grant recovery, as every device call is.
     */
    uploadPartsOnDevice(request: MultipartTransferRequest): Observable<S3Object> {
        return this.handleConnection<S3Object>(
            request.scope.connectionId,
            () => throwError(() => new Error('This connection is not on this device.')),
            () => this.s3LocalService.uploadPartsToCaller(request),
        );
    }

    listFilesAndSubfolders(storageDescriptor: ConnectionScope, prefix: string): Observable<S3Object[]> {
        return this.handleConnection<S3Object[]>(
            storageDescriptor.connectionId,
            () => this.s3BackendService.listFilesAndSubfolders(storageDescriptor, prefix),
            () => this.s3LocalService.listFilesAndSubfolders(storageDescriptor, prefix)
        );
    }

    listFolderPage(storageDescriptor: ConnectionScope, path: string,
                   options?: FolderPageOptions): Observable<ListPage> {
        return this.handleConnection<ListPage>(
            storageDescriptor.connectionId,
            () => this.s3BackendService.listFolderPage(storageDescriptor, path, options),
            () => this.s3LocalService.listFolderPage(storageDescriptor, path, options),
        );
    }

    listSubfolders(storageDescriptor: ConnectionScope, path: string): Observable<S3Object[]> {
        return this.handleConnection<S3Object[]>(
            storageDescriptor.connectionId,
            () => this.s3BackendService.listSubfolders(storageDescriptor, path),
            () => this.s3LocalService.listSubfolders(storageDescriptor, path)
        );
    }

    generatePresignedLink(storageDescriptor: ConnectionScope, key: string, duration: number): Observable<{ presignedLink: string }> {
        return this.handleConnection<{ presignedLink: string }>(
            storageDescriptor.connectionId,
            () => this.s3BackendService.generatePresignedLink(storageDescriptor, key, duration),
            () => this.s3LocalService.generatePresignedLink(storageDescriptor, key, duration),
        ).pipe(
            switchMap(result =>
                this.types.typeOf(storageDescriptor.connectionId).pipe(
                    tap(connectionType => this.analyticsService.trackPresignedLinkGenerated(connectionType)),
                    map(() => result),
                ),
            ),
        );
    }

    /** The analytics batch event fires once, after the last key. */
    generatePresignedLinksBatch(storageDescriptor: ConnectionScope, keys: string[], duration: number): Observable<BatchPresignResult> {
        const each$ = from(keys).pipe(
            concatMap(key => this.handleConnection<SignedLink>(
                storageDescriptor.connectionId,
                () => this.s3BackendService.generatePresignedLink(storageDescriptor, key, duration),
                () => this.s3LocalService.generatePresignedLink(storageDescriptor, key, duration),
            ).pipe(
                map(signed => ({ ...signed, key }) as BatchPresignResult),
                catchError(err => of({ key, error: err?.message ?? String(err) } as BatchPresignResult)),
            )),
        );
        const report$ = defer(() => this.types.typeOf(storageDescriptor.connectionId)).pipe(
            tap((connectionType: ConnectionType) => this.analyticsService.trackPresignedLinkBatchGenerated(keys.length, connectionType)),
            ignoreElements(),
        );
        return concat(each$, report$);
    }

    getInternalPresignedLink(storageDescriptor: ConnectionScope, key: string): Observable<any> {
        return this.handleConnection<S3Object[]>(
            storageDescriptor.connectionId,
            () => this.s3BackendService.getInternalPresignedLink(storageDescriptor, key),
            () => this.s3LocalService.getInternalPresignedLink(storageDescriptor, key),
        );
    }

    getViewLink(storageDescriptor: ConnectionScope, key: string): Observable<string | undefined> {
        return this.handleConnection<string | undefined>(
            storageDescriptor.connectionId,
            () => this.s3BackendService.getViewLink(storageDescriptor, key),
            () => this.s3LocalService.getViewLink(storageDescriptor, key),
        );
    }

    getTabLink(storageDescriptor: ConnectionScope, key: string): Observable<string> {
        return this.handleConnection<string>(
            storageDescriptor.connectionId,
            () => this.s3BackendService.getTabLink(storageDescriptor, key),
            () => this.s3LocalService.getTabLink(storageDescriptor, key),
        );
    }

    getSaveLink(storageDescriptor: ConnectionScope, key: string): Observable<string | undefined> {
        return this.handleConnection<string | undefined>(
            storageDescriptor.connectionId,
            () => this.s3BackendService.getSaveLink(storageDescriptor, key),
            () => this.s3LocalService.getSaveLink(storageDescriptor, key),
        );
    }

    getInternalUploadPresignedLink(storageDescriptor: ConnectionScope, key: string): Observable<any> {
        return this.handleConnection<S3Object[]>(
            storageDescriptor.connectionId,
            () => this.s3BackendService.getInternalUploadPresignedLink(storageDescriptor, key),
            () => this.s3LocalService.getInternalUploadPresignedLink(storageDescriptor, key),
        );
    }

    getObjectContent(storageDescriptor: ConnectionScope, key: string): Observable<string> {
        return this.handleConnection<string>(
            storageDescriptor.connectionId,
            () => this.s3BackendService.getObjectContent(storageDescriptor, key),
            () => this.s3LocalService.getObjectContent(storageDescriptor, key),
        );
    }

    // ── a file's history ─────────────────────────────────────────────────────────────────────

    getBucketVersioning(storageDescriptor: ConnectionScope): Observable<BucketVersioningStatus> {
        return this.handleConnection<BucketVersioningStatus>(
            storageDescriptor.connectionId,
            () => this.s3BackendService.getBucketVersioning(storageDescriptor),
            () => this.s3LocalService.getBucketVersioning(storageDescriptor),
        );
    }

    listObjectVersions(storageDescriptor: ConnectionScope, key: string, cursor?: VersionCursor): Observable<ObjectVersionPage> {
        return this.handleConnection<ObjectVersionPage>(
            storageDescriptor.connectionId,
            () => this.s3BackendService.listObjectVersions(storageDescriptor, key, cursor),
            () => this.s3LocalService.listObjectVersions(storageDescriptor, key, cursor),
        );
    }

    getVersionFile(storageDescriptor: ConnectionScope, ref: VersionRef): Observable<StoredFile> {
        return this.handleConnection<StoredFile>(
            storageDescriptor.connectionId,
            () => this.s3BackendService.getVersionFile(storageDescriptor, ref),
            () => this.s3LocalService.getVersionFile(storageDescriptor, ref),
        );
    }

    getVersionStream(storageDescriptor: ConnectionScope, ref: VersionRef): Observable<ReadableStream> {
        return this.handleConnection<ReadableStream>(
            storageDescriptor.connectionId,
            () => this.s3BackendService.getVersionStream(storageDescriptor, ref),
            () => this.s3LocalService.getVersionStream(storageDescriptor, ref),
        );
    }

    getVersionLink(storageDescriptor: ConnectionScope, ref: VersionRef, inline: boolean): Observable<string | undefined> {
        return this.handleConnection<string | undefined>(
            storageDescriptor.connectionId,
            () => this.s3BackendService.getVersionLink(storageDescriptor, ref, inline),
            () => this.s3LocalService.getVersionLink(storageDescriptor, ref, inline),
        );
    }

    getVersionMetadata(storageDescriptor: ConnectionScope, ref: VersionRef): Observable<ObjectMetadata> {
        return this.handleConnection<ObjectMetadata>(
            storageDescriptor.connectionId,
            () => this.s3BackendService.getVersionMetadata(storageDescriptor, ref),
            () => this.s3LocalService.getVersionMetadata(storageDescriptor, ref),
        );
    }

    restoreVersion(storageDescriptor: ConnectionScope, ref: VersionRef, expected?: ExpectedCurrent): Observable<RestoredVersion> {
        return this.handleConnection<RestoredVersion>(
            storageDescriptor.connectionId,
            () => this.s3BackendService.restoreVersion(storageDescriptor, ref, expected),
            () => this.s3LocalService.restoreVersion(storageDescriptor, ref, expected),
        );
    }

    getBucketVersioningFacts(storageDescriptor: ConnectionScope): Observable<BucketVersioningFacts> {
        return this.handleConnection<BucketVersioningFacts>(
            storageDescriptor.connectionId,
            () => this.s3BackendService.getBucketVersioningFacts(storageDescriptor),
            () => this.s3LocalService.getBucketVersioningFacts(storageDescriptor),
        );
    }

    undelete(storageDescriptor: ConnectionScope,
             request: UndeleteRequest): Observable<UndeleteResult> {
        return this.handleConnection<UndeleteResult>(
            storageDescriptor.connectionId,
            () => this.s3BackendService.undelete(storageDescriptor, request),
            () => this.s3LocalService.undelete(storageDescriptor, request),
        );
    }

    deleteObjectVersion(storageDescriptor: ConnectionScope, ref: VersionRef): Observable<void> {
        return this.handleConnection<void>(
            storageDescriptor.connectionId,
            () => this.s3BackendService.deleteObjectVersion(storageDescriptor, ref),
            () => this.s3LocalService.deleteObjectVersion(storageDescriptor, ref),
        );
    }

    getObjectFile(storageDescriptor: ConnectionScope, key: string): Observable<StoredFile> {
        return this.handleConnection<StoredFile>(
            storageDescriptor.connectionId,
            () => this.s3BackendService.getObjectFile(storageDescriptor, key),
            () => this.s3LocalService.getObjectFile(storageDescriptor, key),
        );
    }

    saveObject(storageDescriptor: ConnectionScope, key: string, content: string | Blob, ext: string,
               ifMatch?: string): Observable<WrittenFile> {
        return this.handleConnection<WrittenFile>(
            storageDescriptor.connectionId,
            () => this.s3BackendService.saveObject(storageDescriptor, key, content, ext, ifMatch),
            () => this.s3LocalService.saveObject(storageDescriptor, key, content, ext, ifMatch),
        );
    }

    deleteObject(storageDescriptor: ConnectionScope, key: string) {
        return this.handleConnection<Object>(
            storageDescriptor.connectionId,
            () => this.s3BackendService.deleteObject(storageDescriptor, key),
            () => this.s3LocalService.deleteObject(storageDescriptor, key),
        );
    }

    deleteObjectsWithPrefix(storageDescriptor: ConnectionScope, keyPrefix: string, onDeleted?: DeletedObjects,
                            stop?: StopSignal) {
        return this.handleConnection<DeleteSummary>(
            storageDescriptor.connectionId,
            () => this.s3BackendService.deleteObjectsWithPrefix(storageDescriptor, keyPrefix, onDeleted, stop),
            () => this.s3LocalService.deleteObjectsWithPrefix(storageDescriptor, keyPrefix, onDeleted, stop),
        );
    }

    listUnfinishedUploads(storageDescriptor: ConnectionScope): Observable<UnfinishedUpload[]> {
        return this.handleConnection<UnfinishedUpload[]>(
            storageDescriptor.connectionId,
            () => this.s3BackendService.listUnfinishedUploads(storageDescriptor),
            () => this.s3LocalService.listUnfinishedUploads(storageDescriptor),
        );
    }

    measureUnfinishedUpload(storageDescriptor: ConnectionScope, key: string, uploadId: string): Observable<UnfinishedUploadParts> {
        return this.handleConnection<UnfinishedUploadParts>(
            storageDescriptor.connectionId,
            () => this.s3BackendService.measureUnfinishedUpload(storageDescriptor, key, uploadId),
            () => this.s3LocalService.measureUnfinishedUpload(storageDescriptor, key, uploadId),
        );
    }

    abortMultipartUpload(storageDescriptor: ConnectionScope, key: string, uploadId: string): Observable<void> {
        return this.handleConnection<void>(
            storageDescriptor.connectionId,
            () => this.s3BackendService.abortMultipartUpload(storageDescriptor, key, uploadId),
            () => this.s3LocalService.abortMultipartUpload(storageDescriptor, key, uploadId),
        );
    }

    checkExposure(storageDescriptor: ConnectionScope): Observable<BucketExposure> {
        return this.handleConnection<BucketExposure>(
            storageDescriptor.connectionId,
            () => this.s3BackendService.checkExposure(storageDescriptor),
            () => this.s3LocalService.checkExposure(storageDescriptor),
        );
    }

    measureBucketChunk(storageDescriptor: ConnectionScope, resumeFrom?: string): Observable<BucketSizeChunk> {
        return this.handleConnection<BucketSizeChunk>(
            storageDescriptor.connectionId,
            () => this.s3BackendService.measureBucketChunk(storageDescriptor, resumeFrom),
            () => this.s3LocalService.measureBucketChunk(storageDescriptor, resumeFrom),
        );
    }

    measureHistoryChunk(storageDescriptor: ConnectionScope, start?: VersionCursor): Observable<HistorySizeChunk> {
        return this.handleConnection<HistorySizeChunk>(
            storageDescriptor.connectionId,
            () => this.s3BackendService.measureHistoryChunk(storageDescriptor, start),
            () => this.s3LocalService.measureHistoryChunk(storageDescriptor, start),
        );
    }

    readBucketMetrics(storageDescriptor: ConnectionScope): Observable<BucketMetrics> {
        return this.handleConnection<BucketMetrics>(
            storageDescriptor.connectionId,
            () => this.s3BackendService.readBucketMetrics(storageDescriptor),
            () => this.s3LocalService.readBucketMetrics(storageDescriptor),
        );
    }

    createFolder(storageDescriptor: ConnectionScope, keyPrefix: string): Observable<S3Object> {
        return this.handleConnection<S3Object>(
            storageDescriptor.connectionId,
            () => this.s3BackendService.createFolder(storageDescriptor, keyPrefix),
            () => this.s3LocalService.createFolder(storageDescriptor, keyPrefix),
        );
    }

    describeObject(storageDescriptor: ConnectionScope, key: string): Observable<S3Object | undefined> {
        return this.handleConnection<S3Object | undefined>(
            storageDescriptor.connectionId,
            () => this.s3BackendService.describeObject(storageDescriptor, key),
            () => this.s3LocalService.describeObject(storageDescriptor, key),
        );
    }

    getMetadata(storageDescriptor: ConnectionScope, key: string): Observable<ObjectMetadata> {
        return this.handleConnection<ObjectMetadata>(
            storageDescriptor.connectionId,
            () => this.s3BackendService.getMetadata(storageDescriptor, key),
            () => this.s3LocalService.getMetadata(storageDescriptor, key),
        );
    }

    saveMetadata(storageDescriptor: ConnectionScope, key: string, objectMetadata: ObjectMetadata): Observable<ObjectMetadata> {
        return this.handleConnection<ObjectMetadata>(
            storageDescriptor.connectionId,
            () => this.s3BackendService.saveMetadata(storageDescriptor, key, objectMetadata),
            () => this.s3LocalService.saveMetadata(storageDescriptor, key, objectMetadata),
        );
    }

    copyObject(storageDescriptor: ConnectionScope, sourceObject: S3Object, destinationBucket: string, destinationKey: string, deleteAfterCopy: boolean, destinationStorageDescriptor?: ConnectionScope, onProgress?: BytesMoved): Observable<FileCopiedMoved> {
        const crossConnection = !!destinationStorageDescriptor
            && destinationStorageDescriptor.connectionId !== storageDescriptor.connectionId;
        if (!crossConnection) {
            return this.copyWithinOneWorld(storageDescriptor, sourceObject, destinationBucket,
                destinationKey, deleteAfterCopy, destinationStorageDescriptor, false, onProgress);
        }
        // Which side owns each end, before a branch is picked for the source: neither service can
        // see the other's connections, so a crossing has to be recognised first.
        return forkJoin([
            this.types.typeOf(storageDescriptor.connectionId),
            this.types.typeOf(destinationStorageDescriptor!.connectionId),
        ]).pipe(switchMap(([sourceType, destinationType]) => sourceType === destinationType
            ? this.copyWithinOneWorld(storageDescriptor, sourceObject, destinationBucket,
                destinationKey, deleteAfterCopy, destinationStorageDescriptor, true, onProgress)
            : this.relayAcross(storageDescriptor, sourceType, sourceObject,
                destinationStorageDescriptor!, destinationType, destinationKey, deleteAfterCopy,
                onProgress)));
    }

    /** The device end still needs its host grant, and handleConnection — which is the only
     *  thing that asks for one — is no longer on this path. */
    private relayAcross(source: ConnectionScope, sourceType: ConnectionType, sourceObject: S3Object,
                        destination: ConnectionScope, destinationType: ConnectionType,
                        destinationKey: string, deleteAfterCopy: boolean,
                        onProgress?: BytesMoved): Observable<FileCopiedMoved> {
        const deviceEnd = sourceType === ConnectionTypeEnum.local ? source : destination;
        const relay = () => this.mixedCopy.copy(
            source, sourceType, sourceObject, destination, destinationType, destinationKey,
            deleteAfterCopy, onProgress);
        return this.s3LocalConnectionService.getConnection(deviceEnd.connectionId).pipe(
            switchMap(connection => connection
                ? this.hostAccess.recoverMissingGrant(connection, relay)
                : relay()));
    }

    private copyWithinOneWorld(storageDescriptor: ConnectionScope, sourceObject: S3Object, destinationBucket: string, destinationKey: string, deleteAfterCopy: boolean, destinationStorageDescriptor: ConnectionScope | undefined, crossConnection: boolean, onProgress?: BytesMoved): Observable<FileCopiedMoved> {
        return this.handleConnection<FileCopiedMoved>(
            storageDescriptor.connectionId,
            () => crossConnection
                // the server's DTO has no destinationConnectionId, so a cloud-to-cloud copy is
                // relayed through the browser instead of served by /object/copy.
                ? this.crossConnectionCopy.copy(storageDescriptor, sourceObject,
                    destinationStorageDescriptor!, destinationKey, deleteAfterCopy, onProgress)
                : this.s3BackendService.copyObject(storageDescriptor, sourceObject, destinationBucket, destinationKey, deleteAfterCopy, destinationStorageDescriptor),
            () => this.s3LocalService.copyObject(storageDescriptor, sourceObject, destinationBucket, destinationKey, deleteAfterCopy, destinationStorageDescriptor, onProgress),
        );
    }

    /**
     * Dispatch to the backend (web/cloud) or local AWS SDK service (extension)
     * based on whether the connection has a local record.
     *
     * INVARIANT: `invokeIfTrue` / `invokeIfFalse` MUST be fresh factories that
     * build the operation on each call — NOT captured live Observables. The
     * recovery path (`recoverMissingGrant`) re-invokes `invokeIfFalse()` to
     * retry on grant; passing a pre-built `from(promise)` would silently break
     * retry because promises are eager. Every existing call site already passes
     * an arrow that re-calls the service method, so keep that shape.
     * Also INVARIANT: `getConnection()` must emit once and complete — a second
     * emission would make the `switchMap` cancel and restart a paged drain from page 1.
     */
    private handleConnection<T>(
        connectionId: string,
        invokeIfTrue: () => Observable<T>,
        invokeIfFalse: () => Observable<T>,
    ) {
        return this.s3LocalConnectionService.getConnection(connectionId).pipe(
            switchMap(connection => !connection
                ? invokeIfTrue()
                : this.hostAccess.recoverMissingGrant(connection, invokeIfFalse),
            ),
        );
    }
}
