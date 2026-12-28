import { Injectable, NgZone, OnDestroy } from "@angular/core";
import { DialogService, DynamicDialogRef } from "primeng/dynamicdialog";
import { progressDialogConfig } from '../../common/progress-panel/progress-dialog-config';
import { ConfirmationService, MessageService } from "primeng/api";
import { BatchSummary, UnsettledBatch, UploadProgressData, UploadProgressEvent } from "./file-upload-processor/UploadProgressData";

import { LayoutService } from "../../../../layout/service/app.layout.service";
import { FileHandle, FilesUploadDescriptor } from "../../../common/directives/file-drop-area/dropped-files";
import { catchError, defer, EMPTY, filter, finalize, groupBy, mergeMap, Observable, of, repeat, shareReplay, Subject, switchMap, take, takeUntil, tap, timeout } from 'rxjs';
import { S3Object } from "../../service/dto/s3-object";
import { FileUploadProgressComponent } from "./file-upload-progress/file-upload-progress.component";
import { ConnectorRegistry } from "../../connectors/connector-registry.service";
import { MAX_MULTIPART_BYTES } from "../../service/multipart-plan";
import { ConnectionScope, scopedStorageKey, storageRef, WithStorage } from '../../common/connection-scope';
import { map } from "rxjs/operators";
import { AnalyticsService } from '../../../../service/analytics.service';
import { ActionOverlayService } from "../action-overlay.service";
import { buildUploadError, mapUploadError, UploadError } from "./upload-error";
import { BucketSearchService } from "../../search/bucket-search.service";
import { UploadingFile } from '../../service/dto/uploading-file';
import { ConnectionTypeResolver } from '../../service/connection-type-resolver';
import { ConnectionType, ConnectionTypeEnum } from '../../service/dto/S3Connection';
import { ExplorerChange } from '../../common/explorer-change';
import { fileEntry, folderEntry } from '../../common/explorer-entry';
import { parentOf } from '../../common/explorer-item';
import { baseName } from '../../common/file-types';
import { destinationLabel, WritePreflightService } from '../write-preflight/write-preflight.service';
import { plannedKey, WritePlan } from '../write-preflight/write-plan';
import { UndoService } from '../undo/undo.service';
import { DynamicS3ConnectionService } from '../../service/dynamic-s3-connection.service';
import { providerOfConnection } from '../../common/connection-provider';
import { DEFAULT_CONNECTOR } from '../../connectors/connector-id';
import { ProviderId } from '@stream-vessel/s3-endpoint-kit';
import { FolderDeletions } from '../delete-object/folder-deletions.service';
import { PageFlush } from '../../common/page-flush';
import { desktopApp } from '../../../../service/target';

/** How long a file's report waits for its connection's provider before going without it. */
const PROVIDER_WAIT_MS = 3000;

/** Where a file lands: under the folder dropped, or by its own name. */
function uploadKey(keyPrefix: string, handle: FileHandle): string {
    return keyPrefix + (handle.relativePath ? handle.relativePath : handle.file.name);
}

/** What a host permission is granted for: a connection, whose files all go to its hosts. */
function grantKey(file: UploadingFile): string {
    return file.storageDescriptor.connectionId;
}

/** Where a file is written: two files with the same one cannot both land. Upload keys are absolute. */
function destinationOf(file: UploadingFile): string {
    return [file.storageDescriptor.connectionId, file.storageDescriptor.rootId, file.key].join('\u0000');
}

/** The limit `laneOf` wrote at the end of a lane's key. */
function laneLimit(lane: string): number {
    return Number(lane.slice(lane.lastIndexOf('|') + 1));
}

/**
 * The same bytes under the name "Keep both" chose. A File over the original is a Blob reference,
 * not a copy, and carries the new name so the panel shows what is written.
 */
function renamedHandle(handle: FileHandle, relativePath: string): FileHandle {
    const original = handle.file;
    const name = baseName(relativePath);
    const file = new File([original], name, { type: original.type, lastModified: original.lastModified });
    return new FileHandle(handle.relativePath ? relativePath : '', file);
}

@Injectable()
export class FileUploadActionExecutorService implements OnDestroy {
    /**
     * Closing or reloading the tab mid-upload loses the files not yet sent, so the browser asks
     * first. It checks again when asked, so an upload stopped some other way never holds the page.
     */
    private readonly warnBeforeLeaving = (event: BeforeUnloadEvent) => {
        if (!this.uploadProgressData.hasPendingUploads()) {
            this.stopGuardingLeaving();
            return;
        }
        event.preventDefault();
        // Some browsers still need a returnValue before they ask.
        event.returnValue = '';
    };
    private guardingLeaving = false;

    // batchSettled$ carries only a batchId, so the scope that owned the batch is kept
    // here: two batches on different connections can settle out of order.
    private readonly batchScopes = new Map<string, ConnectionScope>();

    // The panel-close handler has no batch at all, so it releases through the last
    // scope seen. Correct while one connector is registered; revisit with the second.
    private lastScope: ConnectionScope | null = null;

    private progressDialogReference: DynamicDialogRef;
    private uploadProgressData: UploadProgressData = new UploadProgressData();
    private readonly cancelAll$ = new Subject<void>();

    private readonly uploadRequests$ = new Subject<FilesUploadDescriptor>();
    /**
     * Per-file work queue. Split out from uploadRequests$ so a retry can re-enter the
     * upload path directly, reusing the existing progress rows instead of adding a
     * second batch for the same files.
     */
    private readonly fileQueue$ = new Subject<UploadingFile>();
    private readonly resultSubject = new Subject<WithStorage<S3Object>>();
    readonly result$: Observable<WithStorage<S3Object>> = this.resultSubject.asObservable();

    /**
     * The newest file queued for each destination, until it settles. A file queued for a
     * destination that already has one replaces it: see queue().
     */
    private readonly newestFor = new Map<string, UploadingFile>();
    /** Files a newer one replaced before they were sent. Weak: one that never runs is never removed. */
    private readonly replaced = new WeakSet<UploadingFile>();
    /** The file being sent to each destination, until its upload ends. */
    private readonly sendingTo = new Map<string, UploadingFile>();
    /** A destination whose upload just ended, so a newer file waiting for it can go. */
    private readonly uploadEnded = new Subject<string>();

    /**
     * batchId -> the declined host grant of each connection in it, by `grantKey`. A user who
     * declines a host's permission prompt is not asked again for the rest of that batch: its
     * other files for the host fail as declined at once, as the first did. A new upload asks again.
     */
    private readonly declinedGrants = new Map<string, Map<string, unknown>>();

    /** See providerOf. Cleared when the panel closes, so an edited endpoint is read afresh. */
    private readonly providers = new Map<string, Observable<ProviderId | undefined>>();

    private readonly changesSubject = new Subject<ExplorerChange>();
    readonly changes$: Observable<ExplorerChange> = this.changesSubject.asObservable();

    constructor(private dialogService: DialogService,
                private layoutService: LayoutService,
                private storage: ConnectorRegistry,
                private analyticsService: AnalyticsService,
                private messageService: MessageService,
                private confirmationService: ConfirmationService,
                private overlay: ActionOverlayService,
                private bucketSearch: BucketSearchService,
                private types: ConnectionTypeResolver,
                private writePreflight: WritePreflightService,
                private undo: UndoService,
                private connections: DynamicS3ConnectionService,
                private zone: NgZone,
                private deletions: FolderDeletions,
                private page: PageFlush) {
        this.uploadRequests$.pipe(
            map((filesDescriptor: FilesUploadDescriptor) => this.prepareBatch(filesDescriptor))
        ).subscribe(uploadingFiles => this.queueAll(uploadingFiles));

        this.uploadProgressData.retryRequests$.subscribe(files => {
            // Its first run's settling forgot the batch; this one must release what the retry makes.
            files.forEach(file => this.batchScopes.set(file.batchId, file.storageDescriptor));
            this.queueAll(files);
        });

        this.uploadProgressData.batchSettled$
            .subscribe(summary => {
                if (!this.uploadProgressData.hasPendingUploads()) this.stopGuardingLeaving();
                this.declinedGrants.delete(summary.batchId);
                this.page.later(() => this.announceBatchOutcome(summary));
                // Whatever the batch held is dead weight once it settles.
                const scope = this.batchScopes.get(summary.batchId);
                if (scope) {
                    this.storage.for(scope).releaseBatch(summary.batchId);
                    this.batchScopes.delete(summary.batchId);
                }
                this.reportBatch(summary);
                // A settled batch is drawn at once, with every file it finished.
                this.page.now();
            });

        this.fileQueue$.pipe(
            filter(uploadingFile => !!uploadingFile),
            // One lane per connection and limit: a connection that uploads one file at a time
            // must not hold up another's batch, and a file its connector runs alone must not
            // take the slots of the ones it runs several of.
            groupBy((uploadingFile: UploadingFile) => this.laneOf(uploadingFile)),
            mergeMap(lane => lane.pipe(
                mergeMap((uploadingFile: UploadingFile) => this.uploadOne(uploadingFile), laneLimit(lane.key)))),
            // Queued before the row settles, so the file that settles its batch is drawn with it.
            tap((event: UploadProgressEvent) => {
                if (event.status === 'completed') {
                    // The search cache draws nothing, and a search started before the flush must not reuse it.
                    const storage = event.uploadingFile.storageDescriptor;
                    this.bucketSearch.invalidate(storage.connectionId, storage.rootId);
                    this.page.later(() => this.showUploaded(event.uploadingFile));
                }
            }),
            tap((event: UploadProgressEvent) => this.uploadProgressData.processProgressEvent(event)),
            // Cancelling completes the chain, which unsubscribes every upload in flight,
            // in every lane, and runs their teardown (XHR abort, multipart abort); repeat()
            // then re-arms with fresh lanes. No retry() needed alongside — uploadOne()
            // turns every failure into a status:'error' event, so this never errors.
            takeUntil(this.cancelAll$),
            repeat(),
        ).subscribe({
            // This does NOT keep the pipeline alive - by the time RxJS delivers an
            // error notification here, fileQueue$'s subscription is already torn down,
            // so every later upload() call goes back to silently doing nothing (the
            // original bug). uploadOne() is defer()-wrapped and catches everything, so
            // nothing upstream should reach this in practice; it exists only to make
            // that failure visible in the console instead of silent, should something
            // ever throw past that guard.
            error: (err) => console.error('Upload pipeline terminated unexpectedly - uploads will silently no-op until the page is reloaded', err),
        })
    }

    /** A finished file's row on the page: the explorer shows it. */
    private showUploaded(file: UploadingFile): void {
        const s3Object: S3Object = {
            key: file.key,
            size: file.fileHandle.file.size,
            lastModified: new Date().toString(),
            bucket: file.storageDescriptor.rootId
        }
        const storage = file.storageDescriptor;
        const ref = storageRef(storage);
        const relativePath = file.fileHandle.relativePath ?? '';
        // A relativePath with a slash means the drop expanded into a subfolder, so the
        // entry that appeared in parentId is that folder.
        const droppedFolder = relativePath.includes('/');
        this.resultSubject.next({ ...s3Object, storage: ref });
        this.changesSubject.next({
            storage: ref,
            parentId: file.parentId,
            entryIsFolder: droppedFolder,
            entry: {
                row: droppedFolder
                    ? folderEntry(storage, file.parentId, relativePath.split('/')[0], undefined)
                    : fileEntry(storage, file.parentId, s3Object),
            },
        });
        if (droppedFolder) {
            const folder = parentOf(s3Object.key);
            this.changesSubject.next({
                storage: ref,
                parentId: folder,
                entryIsFolder: false,
                entry: { row: fileEntry(storage, folder, s3Object) },
            });
        }
    }

    /**
     * Asks first about any name the folder already holds, then queues what the answer
     * keeps. Cancelled at that prompt, nothing is uploaded and no panel opens.
     */
    upload(filesDescriptor: FilesUploadDescriptor): void {
        const refusal = this.deletions.refusalInto(storageRef(filesDescriptor.storageDescriptor),
            ...filesDescriptor.fileHandles.map(handle => uploadKey(filesDescriptor.keyPrefix, handle)));
        if (refusal) {
            this.messageService.add({ severity: 'info', summary: refusal, life: 4000 });
            return;
        }
        // A delete still waiting out its Undo goes first: one of these files may land where it is.
        const pending = this.undo.flush();
        if (pending !== null) {
            void pending.then(() => this.plan(filesDescriptor));
            return;
        }
        this.plan(filesDescriptor);
    }

    private plan(filesDescriptor: FilesUploadDescriptor): void {
        const keys = filesDescriptor.fileHandles.map(handle => uploadKey(filesDescriptor.keyPrefix, handle));
        this.writePreflight.planUpload(filesDescriptor.storageDescriptor, filesDescriptor.keyPrefix, keys).subscribe({
            next: plan => {
                if (plan) {
                    this.queuePlanned(filesDescriptor, keys, plan);
                }
            },
            // The preflight swallows a failed listing itself; anything else must not lose the files.
            error: () => this.uploadRequests$.next(filesDescriptor),
        });
    }

    private queuePlanned(filesDescriptor: FilesUploadDescriptor, keys: readonly string[], plan: WritePlan): void {
        const kept: FileHandle[] = [];
        filesDescriptor.fileHandles.forEach((handle, i) => {
            const key = plannedKey(plan, keys[i]);
            if (key !== null) {
                kept.push(key === keys[i] ? handle : renamedHandle(handle, key.slice(filesDescriptor.keyPrefix.length)));
            }
        });
        const skipped = keys.length - kept.length;
        if (skipped > 0) {
            const folder = destinationLabel(filesDescriptor.storageDescriptor, filesDescriptor.keyPrefix);
            this.messageService.add({
                severity: 'info',
                summary: `Skipped ${skipped === 1 ? '1 file' : `${skipped} files`} already in ${folder}`,
                life: 4000,
            });
        }
        if (kept.length === 0) {
            return;
        }
        filesDescriptor.fileHandles = kept;
        this.uploadRequests$.next(filesDescriptor);
    }

    /**
     * Cancel the in-flight upload and drop the queue. Unsubscribing is what
     * aborts the transfer — RxJS teardown runs Upload.abort().
     *
     * Cancelled rows are left pending, not marked failed: cancelled isn't
     * failed. Callers are expected to close the panel, which resets them.
     */
    cancelUploads(): void {
        this.cancelAll$.next();
        // What already landed is shown now, not after the panel has gone.
        this.page.now();
        this.newestFor.clear();
        this.sendingTo.clear();
        this.declinedGrants.clear();
    }

    /**
     * Dismiss the progress panel, prompting first if uploads are still running.
     *
     * No re-entrancy guard on purpose: once the prompt is up its z-index makes
     * the panel non-topmost (so Esc stops reaching us) and its mask covers the
     * close button. A latch would only add a way to get stuck, since PrimeNG
     * drops the accept/reject callbacks if its routed host is destroyed.
     */
    requestClose(): void {
        if (!this.uploadProgressData.hasPendingUploads()) {
            this.closeProgressDialog();
            return;
        }
        this.overlay.markOpen();
        this.confirmationService.confirm({
            header: 'Stop uploading?',
            message: 'Uploads are still in progress. Stopping cancels the remaining files. '
                + 'Files already uploaded stay in the bucket.',
            icon: 'pi pi-exclamation-triangle',
            acceptLabel: 'Stop uploading',
            rejectLabel: 'Keep uploading',
            acceptIcon: 'none',
            rejectIcon: 'none',
            rejectButtonStyleClass: 'p-button-text',
            defaultFocus: 'reject',
            accept: () => {
                this.overlay.markClosed();
                this.stopAndClose();
            },
            reject: () => {
                this.overlay.markClosed();
            },
        });
    }

    private stopAndClose(): void {
        // The queue keeps running while the prompt is open, so it may already have
        // drained or failed. Don't blame the user's "stop" for that.
        const stoppedSomething = this.uploadProgressData.hasPendingUploads();
        // Read the counts before closing: onClose resets the progress data.
        const { completed, total } = this.uploadProgressData.overallProgress();
        this.cancelUploads();
        this.closeProgressDialog();
        this.messageService.add({
            severity: 'info',
            summary: stoppedSomething
                ? `Upload stopped — ${completed} of ${total} files uploaded`
                : `Upload finished — ${completed} of ${total} files uploaded`,
        });
    }

    private closeProgressDialog(): void {
        this.progressDialogReference?.close();
    }

    /**
     * Which queue a file waits in: its connection, and how many uploads like it the connector
     * runs at once. Never throws: a limit that cannot be read is 1, because a throw here would
     * end the upload queue for the rest of the session.
     */
    private laneOf(file: UploadingFile): string {
        let connectionId = '';
        let limit = 1;
        try {
            const scope = file.storageDescriptor;
            connectionId = scope.connectionId;
            limit = Math.max(1, this.storage.for(scope).uploadConcurrency?.(scope, file) ?? 1);
        } catch (error) {
            console.error('Could not tell how many files this connection uploads at once', error);
        }
        return `${connectionId}|${limit}`;
    }

    /** Its readings go straight to the panel's model, often from outside the Angular zone. */
    uploadThroughConnector(file: UploadingFile) {
        return this.storage.for(file.storageDescriptor).upload(file.storageDescriptor, file,
            loaded => this.uploadProgressData.reading(file, loaded));
    }

    private queueAll(files: readonly UploadingFile[]): void {
        this.guardLeaving();
        this.announceQueued(files);
        files.forEach(file => this.queue(file));
    }

    private guardLeaving(): void {
        // Electron cancels an unload held this way without a word: the window would refuse to close.
        if (this.guardingLeaving || desktopApp()) return;
        window.addEventListener('beforeunload', this.warnBeforeLeaving);
        this.guardingLeaving = true;
    }

    ngOnDestroy(): void {
        this.stopGuardingLeaving();
    }

    private stopGuardingLeaving(): void {
        window.removeEventListener('beforeunload', this.warnBeforeLeaving);
        this.guardingLeaving = false;
    }

    /** Never throws, for the same reason as laneOf. */
    private announceQueued(files: readonly UploadingFile[]): void {
        const byStorage = new Map<string, UploadingFile[]>();
        for (const file of files) {
            const scope = file.storageDescriptor;
            const storage = (scope.connector ?? DEFAULT_CONNECTOR) + scopedStorageKey(scope);
            let group = byStorage.get(storage);
            if (!group) {
                group = [];
                byStorage.set(storage, group);
            }
            group.push(file);
        }
        byStorage.forEach(group => {
            try {
                const scope = group[0].storageDescriptor;
                this.storage.for(scope).uploadsQueued?.(scope, group);
            } catch (error) {
                console.error('Could not prepare the connection for the queued uploads', error);
            }
        });
    }

    /**
     * Queues a file. Files go up several at a time, so two for the same destination could land
     * in either order, and the older could overwrite the newer: the write preflight sees only
     * what the bucket holds, not what is still uploading. So the newest file dropped is what
     * lands, as when uploads went one at a time. An older one still waiting is replaced and never
     * sent. One already sending is left to finish, because stopping the browser's side does not
     * stop a PUT or a multipart completion the server already has, and the newer one waits for it.
     */
    private queue(file: UploadingFile): void {
        const destination = destinationOf(file);
        const older = this.newestFor.get(destination);
        this.newestFor.set(destination, file);
        if (older && older !== file && this.sendingTo.get(destination) !== older) {
            this.replaced.add(older);
            this.uploadProgressData.processProgressEvent({ status: 'replaced', uploadingFile: older });
        }
        // The queue runs outside the zone; the page is drawn through PageFlush.
        this.zone.runOutsideAngular(() => this.fileQueue$.next(file));
    }

    /** Never throws: every failure becomes a status:'error' event, so the queue survives it. */
    private uploadOne(file: UploadingFile): Observable<UploadProgressEvent> {
        const destination = destinationOf(file);
        return defer(() => {
            const turn$ = this.sendingTo.has(destination)
                ? this.uploadEnded.pipe(filter(ended => ended === destination), take(1))
                : of(destination);
            return turn$.pipe(switchMap(() => {
                // A newer file may have replaced this one while it waited.
                if (this.replaced.has(file)) {
                    return EMPTY;
                }
                this.sendingTo.set(destination, file);
                return this.sendOne(file).pipe(finalize(() => {
                    if (this.sendingTo.get(destination) === file) {
                        this.sendingTo.delete(destination);
                    }
                    this.uploadEnded.next(destination);
                }));
            }));
        }).pipe(finalize(() => {
            if (this.newestFor.get(destination) === file) {
                this.newestFor.delete(destination);
            }
        }));
    }

    private sendOne(file: UploadingFile): Observable<UploadProgressEvent> {
        return defer(() => {
            const started = Date.now();
            let type: ConnectionType | undefined;
            // A retry's tally starts over: what the last attempt sent is not this one's.
            file.parts = undefined;
            return this.types.typeOf(file.storageDescriptor.connectionId).pipe(
                switchMap(resolved => {
                    type = resolved;
                    const declined = this.declinedGrants.get(file.batchId)?.get(grantKey(file));
                    if (declined) {
                        return of({ status: 'error', uploadingFile: file, error: declined,
                                    uploadError: mapUploadError(declined) } as UploadProgressEvent);
                    }
                    const rejection = this.preflight(file, type);
                    if (rejection) {
                        return of({ status: 'error', uploadingFile: file, uploadError: rejection } as UploadProgressEvent);
                    }
                    // In progress from the moment it is sent, not from its first reading, which a
                    // single device PUT never gives: it would sit under Queued until it landed.
                    this.uploadProgressData.reading(file, 0);
                    return this.uploadThroughConnector(file);
                }),
                catchError(error => of({
                    status: 'error',
                    uploadingFile: file,
                    error,
                    uploadError: mapUploadError(error),
                } as UploadProgressEvent)),
                tap(event => this.rememberDeclinedGrant(event)),
                tap(event => this.reportOutcome(event, type, Date.now() - started)),
            );
        });
    }

    private rememberDeclinedGrant(event: UploadProgressEvent): void {
        if (event.uploadError?.code !== 'HOST_NOT_GRANTED' || !event.error) {
            return;
        }
        const file = event.uploadingFile;
        let declined = this.declinedGrants.get(file.batchId);
        if (!declined) {
            declined = new Map<string, unknown>();
            this.declinedGrants.set(file.batchId, declined);
        }
        declined.set(grantKey(file), event.error);
    }

    /**
     * Once per file, when it completes or fails. The provider was asked for when the batch was
     * queued, so it is normally there already; a lookup still running after PROVIDER_WAIT_MS is
     * not waited for, or a failure on a dead network would be held back until the page closed.
     */
    private reportOutcome(event: UploadProgressEvent, connectionType: ConnectionType | undefined,
                          elapsedMs: number): void {
        if (event.status !== 'completed' && event.status !== 'error') {
            return;
        }
        // Only plain values outlive the lookup: not the event, which holds the File.
        const file = event.uploadingFile;
        const parts = file.parts;
        const shape = { sizeBytes: file.fileHandle.file.size, multipart: !!parts, connectionType };
        const uploadError = event.status === 'error' ? event.uploadError : null;
        this.providerOf(file.storageDescriptor).pipe(
            timeout({ first: PROVIDER_WAIT_MS, with: () => of(undefined) }),
        ).subscribe(provider => {
            // A throw here would end the upload queue when the provider is already known, so it is logged.
            try {
                if (uploadError === null) {
                    this.analyticsService.trackUploadCompleted({ ...shape, provider });
                    return;
                }
                this.analyticsService.trackFileUploadFailed(uploadError, {
                    ...shape,
                    provider,
                    partsDone: parts?.done ?? 0,
                    partsTotal: parts?.total ?? 1,
                    elapsedMs,
                });
            } catch (err) {
                console.error('Upload analytics failed', err);
            }
        });
    }

    /**
     * An S3 connection's provider, read once per connection while the panel is open: a folder
     * failing file after file must not ask the backend for the same record each time, nor ask
     * again after it could not be read, which is likely the reason they fail.
     * Undefined for other connectors, and when the record cannot be read.
     */
    private providerOf(scope: ConnectionScope): Observable<ProviderId | undefined> {
        if ((scope.connector ?? DEFAULT_CONNECTOR) !== 's3') {
            return of(undefined);
        }
        let provider$ = this.providers.get(scope.connectionId);
        if (!provider$) {
            provider$ = this.connections.getConnection(scope.connectionId).pipe(
                map(connection => providerOfConnection(connection)),
                catchError(() => of(undefined)),
                shareReplay(1),
            );
            this.providers.set(scope.connectionId, provider$);
        }
        return provider$;
    }

    /**
     * Never throws. A throw here would kill uploadRequests$ itself - the original
     * failure mode, reached through the batch-intake stage rather than the per-file
     * upload stage. showProgress()/DialogService.open() is a UI nicety: if it fails,
     * the files must still be returned and queued for upload rather than dropped,
     * and uploadRequests$ must still be alive to accept the next upload() call.
     */
    private prepareBatch(filesDescriptor: FilesUploadDescriptor): UploadingFile[] {
        this.batchScopes.set(filesDescriptor.batchId, filesDescriptor.storageDescriptor);
        // Asked now, so a file's report rarely has to wait for it.
        this.providerOf(filesDescriptor.storageDescriptor).subscribe();
        this.lastScope = filesDescriptor.storageDescriptor;
        const uploadingFiles: UploadingFile[] = filesDescriptor.fileHandles.map(fileHandle => {
            const key = uploadKey(filesDescriptor.keyPrefix, fileHandle);
            return {
                batchId: filesDescriptor.batchId,
                storageDescriptor: filesDescriptor.storageDescriptor,
                key: key,
                parentId: filesDescriptor.keyPrefix,
                fileHandle: fileHandle
            }
        })
        this.uploadProgressData.add(uploadingFiles);
        try {
            this.showProgress();
        } catch (err) {
            console.error('Failed to open the upload progress dialog', err);
        }
        return uploadingFiles;
    }

    /** Only a cloud connection gets the 5 TiB check: it always lands on S3 proper. A device
     *  connection may point at any S3-compatible provider, whose ceiling is its own to enforce. */
    private preflight(file: UploadingFile, type: ConnectionType): UploadError | null {
        if (type === ConnectionTypeEnum.cloud && file.fileHandle.file.size > MAX_MULTIPART_BYTES) {
            return buildUploadError('TOO_LARGE');
        }
        return null;
    }

    // A throw here would surface as an unhandled RxJS error; log it instead.
    private reportBatch(batch: UnsettledBatch): void {
        try {
            this.analyticsService.trackUploadBatch({
                fileCount: batch.newlyUploaded,
                failedCount: batch.newlyFailed,
                totalBytes: batch.newlyUploadedBytes,
                retried: batch.retried,
            }, batch.connector);
        } catch (err) {
            console.error('Upload analytics failed', err);
        }
    }

    private announceBatchOutcome(summary: BatchSummary): void {
        if (summary.failed > 0) {
            this.messageService.add({
                severity: 'error',
                summary: `${summary.failed} of ${summary.total} files failed to upload`,
            });
            return;
        }
        // Only after a retry: a batch that succeeds first time stays quiet, as before.
        if (summary.retried) {
            this.messageService.add({
                severity: 'success',
                summary: `All ${summary.total} files uploaded`,
                life: 3000,
            });
        }
    }

    private showProgress() {
        if (!this.progressDialogReference) {
            const config = progressDialogConfig(
                { uploadProgressData: this.uploadProgressData, onCloseRequest: () => this.requestClose() },
                this.uploadProgressData.title(),
                this.layoutService.isMobile(),
            );
            this.progressDialogReference = this.dialogService.open(FileUploadProgressComponent, config);
            this.progressDialogReference.onClose.subscribe((result) => {
                // A stopped batch never settles (cancelled rows stay pending): report it before
                // reset() drops the rows, and release its client, which would otherwise outlive the panel.
                this.uploadProgressData.drainUnsettled().forEach(batch => this.reportBatch(batch));
                this.uploadProgressData.reset()
                this.providers.clear();
                this.declinedGrants.clear();
                if (this.lastScope) {
                    this.storage.for(this.lastScope).releaseAll();
                }
                this.progressDialogReference = null;
            });
        }
    }
}
