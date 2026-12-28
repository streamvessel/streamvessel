import { Injectable, NgZone } from '@angular/core';
import { HttpClient, HttpErrorResponse, HttpEvent, HttpEventType } from '@angular/common/http';
import { catchError, filter, firstValueFrom, map, Observable, switchMap, throwError } from 'rxjs';
import { Connector, FolderListing, ListOptions } from '../connector';
import { ConnectorCapabilities, ItemCapabilities, NO_CAPABILITIES } from '../capabilities';
import { ConnectionScope } from '../../common/connection-scope';
import { ExplorerItem } from '../../common/explorer-item';
import { S3Object } from '../../service/dto/s3-object';
import { StoredFile, WrittenFile } from '../../service/dto/stored-file';
import { ListPage } from '../../service/dto/list-page';
import { ObjectMetadata } from '../../service/dto/ObjectMetadata';
import { BatchPresignResult } from '../../service/dto/BatchPresignResult';
import { FileCopiedMoved } from '../../file-actions/file-copy-move/FileCopiedMoved';
import { UploadingFile } from '../../service/dto/uploading-file';
import { UploadProgressEvent } from '../../file-actions/file-upload/file-upload-processor/UploadProgressData';
import { UnsupportedByConnector } from '../../service/dto/unsupported-by-connector';
import { UnfinishedUpload, UnfinishedUploadParts } from '../../service/dto/unfinished-upload';
import { BucketExposure } from '../../service/dto/bucket-exposure';
import { BucketSizeChunk, BucketMetrics } from '../../service/dto/bucket-size';
import { DriveAuthService } from './drive-auth.service';
import { noRetry } from '../../../../interceptors/http-context-tokens';
import { relayUploadOutsideZone, UploadOutcome, UploadProgress } from '../upload-progress';
import { callInsideZone, inSubscribersZone } from '../../../../utils/zone';

const UPLOAD_URL =
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true';

const FILES_URL = 'https://www.googleapis.com/drive/v3/files';

/** Nothing browses Drive, so the connector offers no action a view could render. */
const DRIVE_CAPABILITIES: ConnectorCapabilities = Object.freeze({
    ...NO_CAPABILITIES,
    addRoot: false,
    // Upload-only: the app creates files here, so the ceiling is not NONE.
    write: true,
    editProperties: false,
    emptyFoldersVanish: false,
    stopFolderDelete: false,
});

/**
 * A write-only destination. Under drive.file the app can create files in a folder the
 * user picked but cannot read what is already there, so every reading operation is
 * refused rather than faked.
 */
@Injectable({ providedIn: 'root' })
export class DriveConnector implements Connector {

    constructor(private http: HttpClient,
                private auth: DriveAuthService,
                private zone: NgZone) {
    }

    capabilities(): ConnectorCapabilities {
        return DRIVE_CAPABILITIES;
    }

    itemCapabilities(_item: ExplorerItem): ItemCapabilities {
        return {};
    }

    upload(scope: ConnectionScope, file: UploadingFile, onProgress?: UploadProgress): Observable<UploadOutcome> {
        const blob = file.fileHandle.file;
        return this.signedIn().pipe(
            switchMap(token => this.openSession(token, scope, file, blob).pipe(
                switchMap(session => this.http.put(session, blob, {
                    headers: { Authorization: `Bearer ${token}` },
                    reportProgress: true,
                    observe: 'events',
                    ...noRetry(),
                }).pipe(
                    map(event => DriveConnector.toProgress(event, file)),
                    filter((event): event is UploadProgressEvent => event !== null),
                    // The PUT reports progress many times a second, and Zone.js would
                    // answer each report with a change detection pass.
                    relayUploadOutsideZone(this.zone, onProgress),
                )))),
            catchError((error: HttpErrorResponse) => {
                // Drive answered 401: the token died before its stated expiry, and every
                // queued upload would otherwise reuse it until it lapsed.
                if (error.status === 401) {
                    this.auth.invalidate();
                }
                return throwError(() => error);
            }),
            // Whichever zone the token and the session answered in.
            inSubscribersZone(this.zone),
        );
    }

    /** The token, asked for inside the zone, whoever asks: it may need a sign-in drawn there. */
    private signedIn(): Observable<string> {
        return this.auth.token().pipe(callInsideZone(this.zone));
    }

    // Resumable uploads are two exchanges: a metadata POST that answers with a session
    // URI in Location, then the bytes. Reading Location cross-origin works in the
    // extension through its host permission, and on web because Google exposes it.
    private openSession(token: string, scope: ConnectionScope,
                        file: UploadingFile, blob: File): Observable<string> {
        return this.http.post(UPLOAD_URL, {
            name: blob.name,
            parents: [file.parentId || scope.rootId],
        }, {
            headers: {
                Authorization: `Bearer ${token}`,
                'X-Upload-Content-Length': String(blob.size),
            },
            observe: 'response',
            ...noRetry(),
        }).pipe(
            switchMap(response => {
                const session = response.headers.get('Location');
                return session
                    ? [session]
                    : throwError(() => new Error('Google did not open an upload session'));
            }),
        );
    }

    private static toProgress(event: HttpEvent<unknown>,
                              file: UploadingFile): UploadProgressEvent | null {
        if (event.type === HttpEventType.UploadProgress) {
            return { status: 'uploading', loaded: event.loaded, total: event.total, uploadingFile: file };
        }
        if (event.type === HttpEventType.Response) {
            return { status: 'completed', uploadingFile: file };
        }
        return null;
    }

    /** Nothing to release: an upload holds no per-batch resource here. */
    releaseBatch(_batchId: string): void {
    }

    releaseAll(): void {
    }

    private refuse<T>(operation: string): Observable<T> {
        return throwError(() => new UnsupportedByConnector(operation, 'drive'));
    }

    listRoots(_connectionId: string): Observable<string[]> {
        return this.refuse('listRoots');
    }

    list(_scope: ConnectionScope, _parentId: string, _opts?: ListOptions): Observable<S3Object[]> {
        return this.refuse('list');
    }

    listItems(_scope: ConnectionScope, _parentId: string, _opts?: ListOptions): Observable<FolderListing> {
        return this.refuse('listItems');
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

    copy(_scope: ConnectionScope, _sourceObject: S3Object, _destinationRootId: string,
         _destinationId: string, _deleteAfterCopy: boolean,
         _destinationScope?: ConnectionScope): Observable<FileCopiedMoved> {
        return this.refuse('copy');
    }

    // fetch, not HttpClient: HttpClient cannot return a ReadableStream at all.
    downloadStream(_scope: ConnectionScope, id: string): Observable<ReadableStream> {
        return new Observable<ReadableStream>(subscriber => {
            const controller = new AbortController();
            let delivered = false;
            void (async () => {
                try {
                    const token = await firstValueFrom(this.signedIn());
                    const response = await fetch(
                        `${FILES_URL}/${encodeURIComponent(id)}?alt=media&supportsAllDrives=true`,
                        { headers: { Authorization: `Bearer ${token}` }, signal: controller.signal });
                    if (response.status === 401) {
                        this.auth.invalidate();
                    }
                    if (!response.ok || !response.body) {
                        // Nothing will read it, and an unread body holds the connection open.
                        void response.body?.cancel();
                        throw new Error(`Google Drive refused the download (${response.status})`);
                    }
                    delivered = true;
                    subscriber.next(response.body);
                    subscriber.complete();
                } catch (error) {
                    subscriber.error(error);
                }
            })();
            // Teardown also runs on complete(); aborting then would destroy the body the
            // relay is still reading.
            return () => {
                if (!delivered) {
                    controller.abort();
                }
            };
        }).pipe(inSubscribersZone(this.zone));
    }

    mediaUrl(_scope: ConnectionScope, _id: string): Observable<any> {
        return this.refuse('mediaUrl');
    }

    readFile(_scope: ConnectionScope, _id: string): Observable<StoredFile> {
        return this.refuse('readFile');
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
}
