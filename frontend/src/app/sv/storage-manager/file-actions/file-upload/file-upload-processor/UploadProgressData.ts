import { getFirstSegmentOfPath } from "../../../common/key-path";
import { ReplaySubject, Subject } from "rxjs";
import { mapUploadError, UploadError } from "../upload-error";
import { UploadingFile } from '../../../service/dto/uploading-file';
import { ConnectorId } from '../../../connectors/connector-id';
import { KEEP_SETTLED_MS, PanelRate, panelSpeed, RateMeter } from '../../../common/progress-panel/panel-rate';
import { CountedOverall, writtenBytes } from '../../../common/progress-panel/panel-overall';
import { destinationLabel } from '../../write-preflight/write-preflight.service';
import { baseName } from '../../../common/file-types';
import { keepBothName } from '../../write-preflight/keep-both-name';

export interface UploadProgressEvent {
    loaded?: number;
    total?: number;
    /** 'replaced': a newer file for the same destination took its place, so it was not written. */
    status?: 'uploading' | 'completed' | 'error' | 'replaced';
    /** Raw transport error, kept for logging. */
    error?: any;
    /** Normalized error; the executor attaches it on every error event. */
    uploadError?: UploadError;
    uploadingFile: UploadingFile
}

/** One read for the dialog's header block. Uploads skip nothing and list nothing. */
export type OverallProgress = CountedOverall;

/** Row transitions since the batch last settled. */
export interface UnsettledBatch {
    batchId: string;
    newlyUploaded: number;
    newlyUploadedBytes: number;
    newlyFailed: number;
    /** True when this settle followed a user-triggered retry. */
    retried: boolean;
    /** The connector the batch was uploaded to; absent means 's3'. */
    connector?: ConnectorId;
}

/** `uploaded`/`failed` are cumulative; the inherited `newly*` are this settle's. */
export interface BatchSummary extends UnsettledBatch {
    total: number;
    uploaded: number;
    failed: number;
}

type SettleCounters = Pick<UnsettledBatch, 'newlyUploaded' | 'newlyUploadedBytes' | 'newlyFailed'>;

export class DirectoryUploadProgress {
    readonly name: string;
    readonly batchId: string;
    /** One row per file in this folder. Every counter below derives from it. */
    children: FileUploadProgress[] = [];

    constructor(name: string, batchId: string) {
        this.name = name;
        this.batchId = batchId;
    }

    get filesToUpload(): number {
        return this.children.length;
    }

    get completedChildren(): number {
        return this.children.filter(child => child.succeeded).length;
    }

    get failedFiles(): number {
        return this.children.filter(child => child.failed).length;
    }

    /** Still transferring: some files have neither completed nor failed. */
    get pending(): boolean {
        return this.children.some(child => child.pending);
    }

    get complete(): boolean {
        return this.children.length > 0 && !this.pending;
    }

    get hasFailures(): boolean {
        return this.failedFiles > 0;
    }

    /** add() merges same-named first segments per batch, so the name is unique here. */
    get identity(): string {
        return this.name;
    }

    get settledAt(): number {
        return this.children.reduce((latest, child) => Math.max(latest, child.settledAt), 0);
    }

    /** Its files all go under one folder, so the first says where. */
    get destination(): string | undefined {
        return this.children[0]?.destination;
    }
}

export class FileUploadProgress {
    /** Changes once, when the user picks "Upload as" after the name was taken. */
    name: string;
    /** The file's size, and how much of it this attempt has sent. */
    readonly total: number = 0;
    readonly batchId: string;
    readonly uploadingFile: UploadingFile;
    loaded: number = 0;
    /** Set on the first progress event, so a queued row is distinguishable from an active one. */
    started: boolean = false;
    complete: boolean = false;
    failed: boolean = false;
    /** Settled without being written: a newer file for the same destination replaced it. */
    skipped: boolean = false;
    errorMessage: string = '';
    /** False for a failure retrying cannot fix (a refusal, a missing bucket): Retry leaves it alone. */
    retryable: boolean = true;
    /** Sent again by Retry and not yet settled. */
    retrying: boolean = false;
    /** Set when the name was already there: the free name "Upload as" offers. */
    renameTo: string | null = null;
    /** When this row last settled, by UploadProgressData.now. */
    settledAt = 0;
    /** Null until the file starts, and again once it settles. */
    rate: RateMeter | null = null;
    /** A reading has counted bytes. Until then a started row spins rather than sit at 0 %: a
     *  single device PUT reports nothing before it lands. */
    measured = false;

    constructor(name: string, total: number, batchId: string, uploadingFile: UploadingFile) {
        this.name = name;
        this.total = total;
        this.batchId = batchId;
        this.uploadingFile = uploadingFile;
    }

    /** Still transferring: neither completed nor failed. */
    get pending(): boolean {
        return !this.complete && !this.failed;
    }

    get succeeded(): boolean {
        return this.complete && !this.failed && !this.skipped;
    }

    /** The S3 key, not the basename: files dragged from different folders can share a name. */
    get identity(): string {
        return this.uploadingFile.key;
    }

    get percentage(): number {
        return this.total ? Math.min(100, Math.floor(100 * this.loaded / this.total)) : 0;
    }


    get bytesPerSecond(): number | null {
        return this.rate?.rounded ?? null;
    }

    get destination(): string {
        return `${destinationLabel(this.uploadingFile.storageDescriptor, this.uploadingFile.parentId ?? '')}/`;
    }
}

export class UploadProgressData {

    directoriesProgress: DirectoryUploadProgress[] = [];
    filesProgress: FileUploadProgress[] = [];

    directoryProgressChange = new ReplaySubject<DirectoryUploadProgress[]>(1);
    fileProgressChange = new ReplaySubject<FileUploadProgress[]>(1);

    private readonly bytesSubject = new Subject<void>();
    /**
     * A byte reading changed a running row's numbers. Readings arrive outside the Angular zone,
     * and the row streams are not re-emitted for them: a subscriber redraws the panel alone.
     */
    readonly bytes$ = this.bytesSubject.asObservable();

    /** The clock rows are stamped and measured by; replaced in specs. */
    now = () => Date.now();
    private panelRate: PanelRate | null = null;

    private readonly batchSettledSubject = new Subject<BatchSummary>();
    /** Drives the executor's one-per-batch summary toast. */
    readonly batchSettled$ = this.batchSettledSubject.asObservable();

    private readonly retryRequestsSubject = new Subject<UploadingFile[]>();
    /** Files the user asked to retry; the executor re-queues them. */
    readonly retryRequests$ = this.retryRequestsSubject.asObservable();

    /** batchId -> retryable files that failed, so retry can re-queue them. */
    private retryableFailures = new Map<string, UploadingFile[]>();
    private retriedBatches = new Set<string>();
    /** batchId -> transitions since the batch last settled; seeded on add, dropped on settle. */
    private sinceSettle = new Map<string, SettleCounters>();
    /**
     * Every row, folder children included, by the file it shows. Events arrive once per file and
     * reading per file, so finding the row must not walk a list of thousands.
     */
    private readonly rows = new Map<UploadingFile, FileUploadProgress>();
    /** batchId -> rows still pending, so a batch knows it settled without scanning every row. */
    private readonly pendingInBatch = new Map<string, number>();

    add(uploadingFiles: UploadingFile[]) {
        // A batch that starts on an idle panel is measured afresh, and what the last one
        // finished drops away; its failures stay, or nothing would remind the user of them.
        if (!this.hasPendingUploads()) {
            this.panelRate = new PanelRate(this.now());
            this.dropSettledSuccesses();
        }
        const newFilesProgress: FileUploadProgress[] = [];
        const newDirectoriesProgress: DirectoryUploadProgress[] = [];
        uploadingFiles.forEach(uploadingFile => {
            const path = getFirstSegmentOfPath(uploadingFile.fileHandle.relativePath);
            if (!path) {
                newFilesProgress.push(
                    new FileUploadProgress(
                        uploadingFile.fileHandle.file.name,
                        uploadingFile.fileHandle.file.size,
                        uploadingFile.batchId,
                        uploadingFile,
                    )
                )
            } else {
                let directoryProgress = newDirectoriesProgress.find(d => d.name === path);
                if (!directoryProgress) {
                    directoryProgress = new DirectoryUploadProgress(path, uploadingFile.batchId);
                    newDirectoriesProgress.push(directoryProgress);
                }
                directoryProgress.children.push(
                    new FileUploadProgress(
                        // Relative to the folder root, so nested children stay
                        // distinguishable (`nested/c.txt`, not a bare `c.txt`).
                        uploadingFile.fileHandle.relativePath.slice(path.length + 1),
                        uploadingFile.fileHandle.file.size,
                        uploadingFile.batchId,
                        uploadingFile,
                    )
                );
            }
        });
        const newRows = [...newFilesProgress, ...newDirectoriesProgress.flatMap(directory => directory.children)];
        newRows.forEach(row => {
            this.rows.set(row.uploadingFile, row);
            this.countPending(row.batchId, 1);
        });
        this.filesProgress = [...newFilesProgress, ...this.filesProgress];
        this.directoriesProgress = [...newDirectoriesProgress, ...this.directoriesProgress];
        uploadingFiles.forEach(f => this.counters(f.batchId));
        this.emitFileProgress();
        this.emitDirectoryProgress();
    }

    processProgressEvent(event: UploadProgressEvent): void {
        switch (event.status) {
            case "uploading":
                this.reading(event.uploadingFile, event.loaded ?? 0); break;
            case "completed":
                this.processUploadCompleted(event.uploadingFile); break;
            case "error":
                this.processUploadFailed(event); break;
            case 'replaced':
                this.processUploadReplaced(event.uploadingFile); break;
            default:
                console.log(`File "${event.uploadingFile.fileHandle.file.name}" surprising upload event: ${JSON.stringify(event)}.`);
        }
    }

    /** Retryable failures across every batch, for the dialog's Retry button. */
    retryableCount(): number {
        return this.collectRetryable().length;
    }

    retryAllFailed(): void {
        const files = this.collectRetryable();
        if (!files.length) return;
        files.forEach(file => this.resetForRetry(file));
        this.retryableFailures.clear();
        this.panelRate = new PanelRate(this.now());
        this.emitFileProgress();
        this.emitDirectoryProgress();
        this.retryRequestsSubject.next(files);
    }

    /**
     * Sends a file again under the name its row offers, after the first was already there. The
     * row keeps its place and shows the new name.
     */
    uploadAs(row: FileUploadProgress): void {
        const newName = row.renameTo;
        if (!newName || this.rowOf(row.uploadingFile) !== row) return;
        const file = row.uploadingFile;
        const slash = file.key.lastIndexOf('/');
        file.key = file.key.slice(0, slash + 1) + newName;
        const nameSlash = row.name.lastIndexOf('/');
        row.name = row.name.slice(0, nameSlash + 1) + newName;
        row.renameTo = null;
        this.resetForRetry(file);
        this.panelRate = new PanelRate(this.now());
        this.emitFileProgress();
        this.emitDirectoryProgress();
        this.retryRequestsSubject.next([file]);
    }

    reset() {
        this.filesProgress = [];
        this.directoriesProgress = [];
        this.retryableFailures.clear();
        this.retriedBatches.clear();
        this.sinceSettle.clear();
        this.rows.clear();
        this.pendingInBatch.clear();
        this.panelRate = null;
        // Must emit, not just reassign: these are ReplaySubject(1) on an instance that
        // outlives the dialog, so without this the previous batch's rows -- and through
        // them every UploadingFile and File handle -- stay pinned in the replay buffer
        // until the next upload.
        this.emitFileProgress();
        this.emitDirectoryProgress();
    }

    /** True while any file or directory row is still transferring. */
    hasPendingUploads(): boolean {
        return this.pendingInBatch.size > 0;
    }

    /**
     * Applies `update` to the row this event belongs to, then emits the stream that owns
     * it. Since directory children became real FileUploadProgress rows, both branches
     * mutate the same type with the same fields -- only the choice of subject differs.
     *
     * The progress dialog is non-modal and its onClose handler calls reset()
     * unconditionally, with nothing cancelling an in-flight upload. So a late
     * 'uploading'/'completed' event can arrive for a row that reset() already dropped
     * from filesProgress/directoriesProgress -- hence the missing-row guard. A throw
     * here would propagate out of the executor's tap() and kill its subscription to the
     * whole upload queue. The emit fires either way, matching the previous behaviour.
     *
     * Ordering is load-bearing: the row is mutated BEFORE the emit, because
     * hasPendingUploads() reads it during that synchronous notification. See the
     * invariant comment in processUploadFailed().
     */
    private updateRow(uploadingFile: UploadingFile, update: (row: FileUploadProgress) => void): void {
        const row = this.rowOf(uploadingFile);
        if (row) {
            this.keepingPendingCount(row, () => update(row));
        }
        this.emitFor(uploadingFile);
    }

    private rowOf(uploadingFile: UploadingFile): FileUploadProgress | undefined {
        return this.rows.get(uploadingFile);
    }

    /** Runs `change` on a row and moves the batch's pending count if the row starts or stops pending. */
    private keepingPendingCount(row: FileUploadProgress, change: () => void): void {
        const wasPending = row.pending;
        change();
        if (wasPending !== row.pending) {
            this.countPending(row.batchId, row.pending ? 1 : -1);
        }
    }

    private countPending(batchId: string, delta: number): void {
        const count = (this.pendingInBatch.get(batchId) ?? 0) + delta;
        if (count > 0) {
            this.pendingInBatch.set(batchId, count);
        } else {
            this.pendingInBatch.delete(batchId);
        }
    }

    private emitFor(uploadingFile: UploadingFile): void {
        if (getFirstSegmentOfPath(uploadingFile.fileHandle.relativePath)) {
            this.emitDirectoryProgress();
        } else {
            this.emitFileProgress();
        }
    }

    /**
     * A connector's reading (its `UploadProgress`), often raised outside the Angular zone. Only
     * a row's first reading changes which group it is in, so only that one re-emits its stream;
     * the rest change numbers and say so on bytes$.
     */
    reading(file: UploadingFile, loaded: number): void {
        const row = this.rowOf(file);
        if (!row || !row.pending) {
            return;
        }
        const first = !row.started;
        const before = row.loaded;
        const at = this.now();
        if (first) {
            row.started = true;
            row.rate = new RateMeter(at);
        }
        // Taken as reported: the multipart service already keeps a re-sent part from counting
        // twice, and a lower reading is a real restart (a multipart upload that falls back to
        // one PUT), whose bytes start again. The panel's pace counts only what moved forward.
        row.loaded = loaded;
        row.measured ||= loaded > 0;
        if (row.loaded < before) {
            row.rate = new RateMeter(at);
        }
        row.rate?.sample(row.loaded, at);
        this.panelRate?.count(Math.max(0, row.loaded - before), 0, at);
        if (first) {
            this.emitFor(file);
        } else {
            this.bytesSubject.next();
        }
    }

    /**
     * One read for the dialog's header block. The bar fills by bytes, whichever way a file
     * settled, with the failed share inside it painted red; the bytes count only what landed.
     * Files with no bytes at all fill it by count.
     */
    overallProgress(): OverallProgress {
        const rows = this.allRows();
        const totalBytes = rows.reduce((sum, row) => sum + row.total, 0);
        const failed = rows.filter(row => row.failed);
        let percentage = 0;
        let failedPercentage = 0;
        if (totalBytes > 0) {
            const settled = rows.reduce((sum, row) =>
                sum + (row.pending ? Math.min(row.loaded, row.total) : row.total), 0);
            percentage = Math.floor(100 * settled / totalBytes);
            failedPercentage = Math.floor(100 * failed.reduce((sum, row) => sum + row.total, 0) / totalBytes);
        } else if (rows.length) {
            percentage = Math.floor(100 * rows.filter(row => !row.pending).length / rows.length);
            failedPercentage = Math.floor(100 * failed.length / rows.length);
        }
        return {
            completed: rows.filter(row => row.succeeded).length,
            total: rows.length,
            failed: failed.length,
            skipped: rows.filter(row => row.skipped).length,
            percentage,
            failedPercentage: Math.min(failedPercentage, percentage),
            movedBytes: rows.reduce((sum, row) => sum + writtenBytes(row), 0),
            // A replaced file is never written, as the copy panel leaves out what it skips.
            writeBytes: totalBytes
                ? totalBytes - rows.filter(row => row.skipped).reduce((sum, row) => sum + row.total, 0)
                : null,
            listing: false,
            ...panelSpeed(this.hasPendingUploads() ? this.panelRate : null, rows, true, this.now()),
        };
    }

    /**
     * What the panel is doing, and where to: "Uploading 3 files to photos/", "Uploaded
     * report.pdf to photos/", "Uploaded 2 of 3 files to photos/". `overall` and `places` are
     * what the caller already holds.
     */
    title(overall = this.overallProgress(), places = this.placeCount()): string {
        // A replaced file was not uploaded, so the title does not count it.
        const items: (FileUploadProgress | DirectoryUploadProgress)[] =
            [...this.filesProgress.filter(row => !row.skipped), ...this.directoriesProgress];
        if (!items.length) {
            return '';
        }
        const onlyFiles = this.directoriesProgress.length === 0;
        const noun = onlyFiles ? 'files' : 'items';
        const [first] = items;
        const what = items.length > 1 ? `${items.length} ${noun}`
            : first instanceof DirectoryUploadProgress ? `${first.name}/` : first.name;
        const where = places > 1 ? ` to ${places} places` : first.destination ? ` to ${first.destination}` : '';
        if (this.hasPendingUploads()) {
            return `Uploading ${what}${where}`;
        }
        if (!overall.failed) {
            return `Uploaded ${what}${where}`;
        }
        // Say what did happen, in files: "Could not upload 2 items" reads as though nothing
        // landed when each of two folders lost one file of fifty.
        return overall.completed > 0
            ? `Uploaded ${overall.completed} of ${overall.total} files${where}`
            : `Could not upload ${what}${where}`;
    }

    /** How many folders the rows go to: one place is one connection, one bucket and one folder. */
    placeCount(): number {
        const place = ({ uploadingFile: { storageDescriptor: scope, parentId } }: FileUploadProgress) =>
            `${scope?.connectionId}\u0000${scope?.rootId}\u0000${parentId ?? ''}`;
        return new Set(this.allRows().map(place)).size;
    }

    /** One file and nothing else: the header says all there is, so the panel shows no list. */
    singleFile(): boolean {
        return this.filesProgress.length === 1 && this.directoriesProgress.length === 0
            && !this.filesProgress[0].failed;
    }

    private processUploadCompleted(uploadingFile: UploadingFile) {
        this.updateRow(uploadingFile, row => {
            if (!row.complete) {
                const counters = this.counters(uploadingFile.batchId);
                counters.newlyUploaded++;
                counters.newlyUploadedBytes += row.total;
                this.panelRate?.count(Math.max(0, row.total - row.loaded), 1, this.now());
            }
            row.complete = true;
            row.failed = false;
            row.errorMessage = '';
            row.retrying = false;
            row.rate = null;
            row.settledAt = this.now();
            // Credit the whole file. event.loaded may never arrive for a small web-mode
            // upload (Sent -> Response with no progress event), which would otherwise
            // leave a *successful* row reading 0 bytes forever.
            row.loaded = row.total;
        });
        this.checkBatchSettled(uploadingFile.batchId);
    }

    private processUploadReplaced(uploadingFile: UploadingFile) {
        this.updateRow(uploadingFile, row => {
            if (!row.pending) {
                return;
            }
            row.complete = true;
            row.skipped = true;
            row.retrying = false;
            row.rate = null;
            row.settledAt = this.now();
        });
        this.checkBatchSettled(uploadingFile.batchId);
    }

    private processUploadFailed(event: UploadProgressEvent) {
        const uploadingFile = event.uploadingFile;
        const uploadError = event.uploadError ?? mapUploadError(event.error);
        // Invariant: every piece of state a subscriber can observe must be current
        // BEFORE any emission fires. emitFileProgress()/emitDirectoryProgress() below
        // notify fileProgressChange/directoryProgressChange synchronously, and a live
        // subscriber (e.g. the progress dialog's retryableCount$, already subscribed
        // before the upload even started) recomputes during that very call. If this
        // failure is the one that settles its batch (the common case: a single-file
        // batch, or the last file in one), nothing emits again afterward to correct a
        // stale read - so retryableFailures must be recorded first, or the Retry
        // button can permanently fail to appear for a genuinely retryable failure. Do
        // not move this below the emit calls again.
        if (uploadError.retryable) {
            const existing = this.retryableFailures.get(uploadingFile.batchId) ?? [];
            this.retryableFailures.set(uploadingFile.batchId, [...existing, uploadingFile]);
        }
        this.updateRow(uploadingFile, row => {
            if (!row.failed) {
                this.counters(uploadingFile.batchId).newlyFailed++;
            }
            row.failed = true;
            row.errorMessage = uploadError.message;
            row.retryable = uploadError.retryable;
            row.renameTo = uploadError.code === 'NAME_TAKEN' ? freeName(row.name) : null;
            row.retrying = false;
            row.rate = null;
            row.settledAt = this.now();
        });
        this.checkBatchSettled(uploadingFile.batchId);
    }

    private checkBatchSettled(batchId: string) {
        // No entry: already settled, and this event moved no row — a duplicate terminal event.
        if (!this.sinceSettle.has(batchId) || this.pendingInBatch.has(batchId)) return;
        // Once per batch, when it settles: the walk is no longer per file.
        const rows = this.allRows().filter(row => row.batchId === batchId);
        if (rows.length === 0) return;
        this.batchSettledSubject.next({
            ...this.delta(batchId),
            // What the batch set out to write: a replaced file is not one of them.
            total: rows.filter(row => !row.skipped).length,
            uploaded: rows.filter(row => row.succeeded).length,
            failed: rows.filter(row => row.failed).length,
        });
        this.sinceSettle.delete(batchId);
    }

    /** Batches that never settled, handed over once and forgotten. */
    drainUnsettled(): UnsettledBatch[] {
        const unsettled = [...this.sinceSettle.keys()].map(batchId => this.delta(batchId));
        this.sinceSettle.clear();
        return unsettled;
    }

    private delta(batchId: string): UnsettledBatch {
        const connector = this.allRows().find(row => row.batchId === batchId)?.uploadingFile.storageDescriptor.connector;
        const batch: UnsettledBatch = { batchId, ...this.counters(batchId), retried: this.retriedBatches.has(batchId) };
        if (connector) batch.connector = connector;
        return batch;
    }

    private counters(batchId: string): SettleCounters {
        let counters = this.sinceSettle.get(batchId);
        if (!counters) {
            counters = { newlyUploaded: 0, newlyUploadedBytes: 0, newlyFailed: 0 };
            this.sinceSettle.set(batchId, counters);
        }
        return counters;
    }

    private allRows(): FileUploadProgress[] {
        return [
            ...this.filesProgress,
            ...this.directoriesProgress.flatMap(directory => directory.children),
        ];
    }

    private collectRetryable(): UploadingFile[] {
        return [...this.retryableFailures.values()].reduce((all, files) => [...all, ...files], []);
    }

    private resetForRetry(file: UploadingFile) {
        this.retriedBatches.add(file.batchId);
        const row = this.rowOf(file);
        if (!row) return;
        this.keepingPendingCount(row, () => row.failed = false);
        row.retrying = true;
        row.errorMessage = '';
        // `started` decides which group the row lands in, and stale bytes would run the bar
        // backwards until the next reading.
        row.started = false;
        row.measured = false;
        row.loaded = 0;
    }

    /** Keeps what failed, and what settled too recently to belong to an earlier batch. */
    private dropSettledSuccesses(): void {
        const recent = this.now() - KEEP_SETTLED_MS;
        // A batch with a failure stays whole: a retry settles it again over its rows, and the
        // summary it then gives ("All 3 files uploaded") counts what the batch held.
        const failedBatches = new Set(this.allRows().filter(row => row.failed).map(row => row.batchId));
        const kept = (batchId: string, settledAt: number) => failedBatches.has(batchId) || settledAt > recent;
        const files = this.filesProgress.filter(row => kept(row.batchId, row.settledAt));
        const directories = this.directoriesProgress.filter(dir => kept(dir.batchId, dir.settledAt));
        if (files.length === this.filesProgress.length && directories.length === this.directoriesProgress.length) {
            return;
        }
        const remaining = new Set([...files, ...directories.flatMap(directory => directory.children)]);
        this.allRows().filter(row => !remaining.has(row)).forEach(row => this.rows.delete(row.uploadingFile));
        this.filesProgress = files;
        this.directoriesProgress = directories;
        const batches = new Set(this.allRows().map(row => row.batchId));
        [...this.retriedBatches].filter(batchId => !batches.has(batchId)).forEach(batchId => this.retriedBatches.delete(batchId));
    }

    private emitFileProgress() {
        this.fileProgressChange.next(this.filesProgress);
    }

    private emitDirectoryProgress() {
        this.directoryProgressChange.next(this.directoriesProgress);
    }
}

/** The name "Upload as" offers for a file whose name was taken: `report (1).pdf`. */
function freeName(rowName: string): string {
    const name = baseName(rowName);
    return keepBothName(name, new Set([name]));
}
