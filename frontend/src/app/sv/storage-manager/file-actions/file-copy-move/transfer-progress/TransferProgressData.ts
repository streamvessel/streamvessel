import { Injectable } from '@angular/core';
import { ReplaySubject, Subject } from 'rxjs';
import { CopyMoveFileDescriptor } from '../../../../common/directives/file-drop-area/dropped-files';
import { GroupableFolder, GroupableItem } from '../../../common/progress-groups';
import { S3Object } from '../../../service/dto/s3-object';
import { destinationLabel } from '../../write-preflight/write-preflight.service';
import { absoluteDestinationPrefix } from '../destination-prefix';
import { plural } from '../../../common/plural';
import { HttpErrorResponse } from '@angular/common/http';
import { PartialDeleteError } from '../../../service/dto/partial-delete-error';
import { DeleteStoppedError } from '../../../service/dto/delete-summary';
import { permissionMessage } from '../../../../../service/app-messages.service';
import { TransferSpeed } from '../../../common/transfer-speed';
import { KEEP_SETTLED_MS, PanelRate, panelSpeed, RateMeter } from '../../../common/progress-panel/panel-rate';
import { writtenBytes } from '../../../common/progress-panel/panel-overall';
import { mapUploadError } from '../../file-upload/upload-error';
import { HostGrantDeniedError } from '../../../../../service/client-token';


/** "photos/", or nothing for a descriptor short of a destination. */
function destinationOf(d: CopyMoveFileDescriptor): string | undefined {
    return d.destinationStorageDescriptor
        ? `${destinationLabel(d.destinationStorageDescriptor, absoluteDestinationPrefix(d.destinationPrefix ?? ''))}/`
        : undefined;
}

/** A failure's own message, or `fallback` where it has none. */
function errorText(error: unknown, fallback = String(error)): string {
    const message = (error as { message?: unknown } | null)?.message;
    return typeof message === 'string' && message ? message : fallback;
}

/** HttpErrorResponse.message is Angular's own and names the request URL, so the server's answer is shown instead. */
export function deletionFailureText(error: unknown, deletedBefore: number | null): string {
    if (error instanceof PartialDeleteError) {
        return error.message;
    }
    const reason = permissionMessage(error) ?? (error instanceof HttpErrorResponse
        // Status 0 is no answer at all; a statusText over HTTP/2 is Angular's 'OK' filler.
        ? (error.status === 0 ? 'The server could not be reached.' : errorText(error.error, `The server answered ${error.status}.`))
        : errorText(error, 'The delete failed.'));
    const sentence = /[.!?]$/.test(reason) ? reason : `${reason}.`;
    if (!deletedBefore) {
        return sentence;
    }
    return `${sentence} ${plural(deletedBefore, 'object')} ${deletedBefore === 1 ? 'was' : 'were'} deleted before it stopped.`;
}

/** How the panel speaks of what its rows do. */
export interface TransferWords {
    /** "Copying", for the title while it runs. */
    doing: string;
    /** "Copied", for the title once settled, the count line and the Done group. */
    did: string;
    /** "copy", for "Could not copy …". */
    verb: string;
    /** The close button while anything runs. */
    stop: string;
    /** The overall bar's accessible name. */
    label: string;
    /** "Copy complete", in the bar's place once everything landed. */
    complete: string;
}

const COPY: TransferWords = { doing: 'Copying', did: 'Copied', verb: 'copy', stop: 'Stop copying', label: 'Copy progress', complete: 'Copy complete' };
const MOVE: TransferWords = { doing: 'Moving', did: 'Moved', verb: 'move', stop: 'Stop moving', label: 'Move progress', complete: 'Move complete' };
const RENAME: TransferWords = { doing: 'Renaming', did: 'Renamed', verb: 'rename', stop: 'Stop renaming', label: 'Rename progress', complete: 'Rename complete' };
const TRANSFER: TransferWords = {
    doing: 'Transferring', did: 'Transferred', verb: 'transfer', stop: 'Stop transferring', label: 'Transfer progress', complete: 'Transfer complete',
};

export interface TransferOverallProgress extends TransferSpeed {
    /** Written: neither failed nor skipped. */
    completed: number;
    total: number;
    /** Objects that failed. A folder whose listing failed is not one of them. */
    failed: number;
    /** Objects left alone because the destination already held them and the user chose Skip. */
    skipped: number;
    /** Anything at all went wrong, a folder that could not be listed included. */
    anyFailure: boolean;
    /**
     * How far the panel has got. By bytes, as the upload panel measures, once an object reports
     * its bytes and every object's size is known; otherwise the share of objects that settled
     * either way, by count.
     */
    percentage: number;
    /** Bytes moved and bytes to move, both null unless `percentage` is by bytes. */
    loadedBytes: number | null;
    totalBytes: number | null;
    /** Bytes written so far whether or not every size is known: "152 MB copied". Never a failed
     *  or skipped object's, and never more than an object's size. */
    movedBytes: number;
    /** What there is to write: totalBytes less what was skipped. Null as totalBytes is. */
    writeBytes: number | null;
    /** The share of the bar that failed, inside `percentage`, painted red. */
    failedPercentage: number;
    /** A folder is still being listed: the total is not known, so the bar shows no percentage. */
    listing: boolean;
}

export class TransferFileProgress implements GroupableItem {
    readonly name: string;
    readonly batchId: string;
    /** Reference identity, used to match incoming events back to this row. */
    readonly descriptor: CopyMoveFileDescriptor;
    readonly identity: string;
    started: boolean = false;
    complete: boolean = false;
    /** Complete without being written: the destination held the name and the user chose Skip. */
    skipped: boolean = false;
    failed: boolean = false;
    errorMessage: string = '';
    /** The object this row was transferred with, so a retry can re-enqueue it. */
    s3Object: S3Object;
    /** False for a failure retrying cannot fix (a refusal, a missing object): Retry leaves it alone. */
    retryable: boolean = true;
    /** Sent again by Retry and not yet settled. */
    retrying: boolean = false;
    /** When this row last settled, by TransferProgressData.now. */
    settledAt = 0;
    /** True once this attempt reports its bytes. A copy the storage makes on its own never does. */
    measured: boolean = false;
    /** Bytes moved so far, and the object's size. A zero total means this path cannot say. */
    loaded: number = 0;
    total: number = 0;
    /** Null until the object starts, and again once it is done. */
    rate: RateMeter | null = null;

    constructor(name: string, batchId: string, descriptor: CopyMoveFileDescriptor, key: string) {
        this.name = name;
        this.batchId = batchId;
        this.descriptor = descriptor;
        this.identity = key;
    }

    get percentage(): number | null {
        if (this.total <= 0) {
            return null;
        }
        // The size came from the listing and the bytes from the transfer, so an object that
        // grew in between would otherwise overrun the bar.
        return Math.min(100, Math.round((this.loaded / this.total) * 100));
    }

    get pending(): boolean {
        return !this.complete && !this.failed;
    }

    get bytesPerSecond(): number | null {
        return this.rate?.rounded ?? null;
    }

    get destination(): string | undefined {
        return destinationOf(this.descriptor);
    }
}

export class TransferFolderProgress implements GroupableFolder<TransferFileProgress> {
    readonly name: string;
    readonly batchId: string;
    /** The folder's absolute key; matches listingDone/listingFailed events. */
    readonly identity: string;
    /** Reference identity, used to match a discovered child back to this folder. */
    readonly descriptor: CopyMoveFileDescriptor;
    children: TransferFileProgress[] = [];
    /** When the listing settled, by TransferProgressData.now. */
    listedAt = 0;
    /** The children's keys, so a listing that repeats one adds it once without a scan. */
    readonly childKeys = new Set<string>();
    listed: boolean = false;
    listingFailed: boolean = false;
    errorMessage: string = '';

    constructor(name: string, batchId: string, identity: string, descriptor: CopyMoveFileDescriptor) {
        this.name = name;
        this.batchId = batchId;
        this.identity = identity;
        this.descriptor = descriptor;
    }

    /** Not the upload derivation: a folder starts with no children at all. */
    get pending(): boolean {
        return !this.listed || this.children.some(child => child.pending);
    }

    get hasFailures(): boolean {
        return this.listingFailed || this.children.some(child => child.failed);
    }

    get completedChildren(): number {
        return this.children.filter(child => child.complete && !child.failed).length;
    }

    get destination(): string | undefined {
        return destinationOf(this.descriptor);
    }
}

export class DeletionProgress {
    status: 'pending' | 'done' | 'stopped' | 'failed' = 'pending';
    /** Objects deleted, where the storage says; null where it does not. */
    deleted: number | null = null;
    errorMessage = '';
    /** When the delete settled, by TransferProgressData.now. */
    settledAt = 0;
    /** Where the delete can stop between pages. */
    stop?: () => void;

    constructor(readonly name: string) {
    }

    get pendingLabel(): string {
        return this.deleted === null ? 'Deleting…' : `Deleting… ${plural(this.deleted, 'object')} deleted`;
    }

    /** "3 objects deleted", once the storage has said how many; "Stopped · 3 objects deleted". */
    get doneLabel(): string | null {
        const count = this.deleted === null ? null : `${plural(this.deleted, 'object')} deleted`;
        if (this.status === 'stopped') {
            return count ? `Stopped · ${count}` : 'Stopped';
        }
        return this.status === 'done' ? count : null;
    }
}

@Injectable()
export class TransferProgressData {

    filesProgress: TransferFileProgress[] = [];
    foldersProgress: TransferFolderProgress[] = [];
    deletions: DeletionProgress[] = [];
    /** What the user asked for last, which the title speaks of once nothing runs. */
    private latest: 'transfer' | 'deletion' = 'transfer';
    readonly deletionChange = new ReplaySubject<DeletionProgress[]>(1);

    fileProgressChange = new ReplaySubject<TransferFileProgress[]>(1);
    folderProgressChange = new ReplaySubject<TransferFolderProgress[]>(1);

    /** Clipboard items (files or folders) already reported on itemSucceeded$. */
    private succeeded = new Set<CopyMoveFileDescriptor>();
    private readonly itemSucceededSubject = new Subject<CopyMoveFileDescriptor>();
    readonly itemSucceeded$ = this.itemSucceededSubject.asObservable();

    private readonly retryRequestsSubject = new Subject<TransferFileProgress[]>();
    /** Objects the user asked to retry; FileCopyMoveService re-enqueues them. */
    readonly retryRequests$ = this.retryRequestsSubject.asObservable();

    // Angular constructs this class, so the clock cannot be a constructor argument:
    // a factory has nothing to supply for it and every injection fails.
    now = () => Date.now();

    /**
     * A reading changed a row's numbers and nothing else. The panel redraws itself on it, at its
     * own pace and outside the Angular zone; the row streams above are for a change of shape.
     */
    private readonly bytesSubject = new Subject<void>();
    readonly bytes$ = this.bytesSubject.asObservable();

    private panelRate: PanelRate | null = null;

    constructor() {
        // Both are primed, so a consumer combining them sees a value even for a batch
        // that is all files or all folders. Only the changed side emits thereafter.
        this.emitFileProgress();
        this.emitFolderProgress();
        this.deletionChange.next(this.deletions);
    }

    deletionStarted(name: string): DeletionProgress {
        const row = new DeletionProgress(name);
        this.latest = 'deletion';
        this.deletions = [...this.deletions, row];
        this.deletionChange.next(this.deletions);
        return row;
    }

    deletionProgressed(row: DeletionProgress, count: number): void {
        this.updatePendingDeletion(row, () => row.deleted = (row.deleted ?? 0) + count);
    }

    /** Settles a folder delete: `deleted` where the storage counted them, or the failure. A row
     *  settles once; a late call, or one for a row the panel no longer holds, is ignored. */
    deletionSettled(row: DeletionProgress, outcome: { deleted: number | null } | { error: unknown }): void {
        this.updatePendingDeletion(row, () => {
            row.stop = undefined;
            if ('error' in outcome && outcome.error instanceof DeleteStoppedError) {
                row.status = 'stopped';
                row.settledAt = this.now();
            } else if ('error' in outcome) {
                row.status = 'failed';
                row.errorMessage = deletionFailureText(outcome.error, row.deleted);
            } else {
                row.status = 'done';
                row.settledAt = this.now();
                row.deleted = outcome.deleted ?? row.deleted;
            }
        });
    }

    private updatePendingDeletion(row: DeletionProgress, change: () => void): void {
        if (!this.deletions.includes(row) || row.status !== 'pending') {
            return;
        }
        change();
        this.deletions = [...this.deletions];
        this.deletionChange.next(this.deletions);
    }


    addItem(descriptor: CopyMoveFileDescriptor): void {
        const item = descriptor.copyMoveItemsHandle.sourceItem;
        const batchId = descriptor.batchId;
        const name = descriptor.targetName ?? item.name;
        // A transfer that starts on an idle panel is measured afresh, and what the last one
        // finished drops away; its failures stay, or nothing would remind the user of them.
        if (!this.hasPendingTransfers()) {
            this.panelRate = null;
            this.dropSettledSuccesses();
        }
        this.latest = 'transfer';
        if (item.isFolder) {
            this.foldersProgress = [
                ...this.foldersProgress,
                new TransferFolderProgress(name, batchId, item.id, descriptor),
            ];
            this.emitFolderProgress();
            return;
        }
        const row = new TransferFileProgress(name, batchId, descriptor, item.id);
        // Known before the object starts, so the overall bar can count bytes from the first
        // file on rather than switching from count to bytes, and back down, as files start.
        row.total = item.size ?? 0;
        this.filesProgress = [...this.filesProgress, row];
        this.emitFileProgress();
    }

    objectListed(descriptor: CopyMoveFileDescriptor, key: string, size = 0): void {
        const folder = this.foldersProgress.find(row => row.descriptor === descriptor);
        if (!folder || folder.childKeys.has(key)) {
            return;
        }
        folder.childKeys.add(key);
        const child = new TransferFileProgress(
            // The folder's own marker object has no name relative to itself.
            key.slice(folder.identity.length) || folder.name + '/',
            folder.batchId,
            descriptor,
            key,
        );
        child.total = size;
        // In place: a folder of twenty thousand objects copied its array once per object.
        folder.children.push(child);
        this.emitFolderProgress();
    }

    objectStarted(descriptor: CopyMoveFileDescriptor, key: string, s3Object: S3Object): void {
        this.updateRow(descriptor, key, row => {
            row.started = true;
            row.s3Object = s3Object;
            row.total = s3Object?.size ?? 0;
            this.restartMeasurement(row);
            this.panelRate ??= new PanelRate(this.now());
        });
    }

    /**
     * Raised for every reading, often outside the Angular zone, so it changes numbers and emits
     * nothing a subscriber would redraw the whole panel for: see bytes$.
     */
    objectProgress(descriptor: CopyMoveFileDescriptor, key: string, loaded: number): void {
        const at = this.now();
        const found = this.updateRow(descriptor, key, row => {
            // A retried part re-reports bytes already counted, and a bar that slides backwards
            // reads as damage rather than a retry.
            const before = row.loaded;
            row.measured = true;
            row.loaded = Math.max(row.loaded, loaded);
            row.rate?.sample(row.loaded, at);
            this.countPanel(row.loaded - before, 0);
        }, false);
        if (found) {
            this.bytesSubject.next();
        }
    }

    private countPanel(bytes: number, objects: number): void {
        this.panelRate?.count(bytes, objects, this.now());
    }

    /** A retried object starts its bytes again: keeping the old count leaves the bar stuck
     *  at the height the failed attempt reached, and the first reading after it reads as a
     *  whole transfer in one interval. */
    private restartMeasurement(row: TransferFileProgress): void {
        row.measured = false;
        row.loaded = 0;
        row.rate = new RateMeter(this.now());
    }

    objectCompleted(descriptor: CopyMoveFileDescriptor, key: string, skipped = false): void {
        this.updateRow(descriptor, key, row => {
            row.rate = null;
            row.complete = true;
            row.settledAt = this.now();
            row.retrying = false;
            row.skipped = skipped;
            row.failed = false;
            row.errorMessage = '';
            // Credits what no reading counted, as an upload does: a copy the storage makes
            // itself reports no bytes, and the pace would rest on the few objects that did. A
            // rename moves no bytes, and its pace is objects alone.
            const unread = skipped || row.descriptor.rename ? 0 : Math.max(0, row.total - row.loaded);
            this.countPanel(unread, skipped ? 0 : 1);
        });
    }

    /** Returns false when the row is gone, so the caller can surface the failure itself. */
    objectFailed(descriptor: CopyMoveFileDescriptor, key: string, error: any): boolean {
        return this.updateRow(descriptor, key, row => {
            row.failed = true;
            row.settledAt = this.now();
            row.retrying = false;
            // The uploads' reading of a failure: a refusal or a missing bucket answers the same
            // however often it is asked, so Retry leaves it alone and the row says what to
            // check instead. A declined host is the exception here: retrying a transfer asks
            // for the host again (FileCopyMoveService.retry), where an upload would not.
            const mapped = mapUploadError(error);
            row.retryable = mapped.retryable || error instanceof HostGrantDeniedError;
            // The failure's own words, except a refusal, which says what to check. The uploads'
            // other sentences speak of uploads and of an account session a copy may not have.
            row.errorMessage = mapped.code === 'ACCESS_DENIED' ? mapped.message : errorText(error);
        });
    }

    listingDone(batchId: string, folderKey: string): void {
        this.settleListing(batchId, folderKey, null);
    }

    listingFailed(batchId: string, folderKey: string, error: any): void {
        this.settleListing(batchId, folderKey, error);
    }

    overallProgress(): TransferOverallProgress {
        const rows = [
            ...this.filesProgress,
            ...this.foldersProgress.flatMap(folder => folder.children),
        ];
        const bytes = this.byteProgress(rows);
        const percentage = bytes
            ? Math.min(100, Math.floor(100 * bytes.loaded / bytes.total))
            : this.settledPercentage(rows);
        const failedRows = rows.filter(row => row.failed);
        const failed = failedRows.length;
        const failedPercentage = !rows.length ? 0 : bytes
            ? Math.floor(100 * failedRows.reduce((sum, row) => sum + row.total, 0) / bytes.total)
            : Math.floor(100 * failedRows.length / rows.length);
        const whole = !this.hasIncompleteListing();
        return {
            // Skipped is its own count: it settled without being written.
            completed: rows.filter(row => row.complete && !row.failed && !row.skipped).length,
            total: rows.length,
            failed,
            skipped: rows.filter(row => row.skipped).length,
            anyFailure: failed > 0 || this.foldersProgress.some(folder => folder.listingFailed),
            // An unfinished or failed listing leaves the total a floor rather than a
            // count, so the bar must not read full however its objects settled.
            percentage: whole ? percentage : Math.min(percentage, 99),
            loadedBytes: bytes?.loaded ?? null,
            totalBytes: bytes?.total ?? null,
            movedBytes: rows.reduce((sum, row) => sum + writtenBytes(row), 0),
            writeBytes: bytes ? bytes.total - rows.reduce((sum, row) => sum + (row.skipped ? row.total : 0), 0) : null,
            failedPercentage: Math.min(failedPercentage, percentage),
            listing: this.foldersProgress.some(folder => !folder.listed),
            ...panelSpeed(this.hasPendingTransfers() ? this.panelRate : null, rows, whole, this.now()),
        };
    }

    /**
     * What the panel is doing, and where to, as its title says it:
     * "Moving 3 items to photos", "Copied report.pdf to archive", "Renamed docs to papers".
     * Several destinations or kinds at once read "Transferring 5 items". `overall` is the
     * reading the caller already holds, so a progress tick works out the totals once.
     */
    title(overall = this.overallProgress(), places = this.placeCount()): string {
        const rows = this.transferRows();
        const transferring = this.hasPendingTransfers();
        // With no transfer running, a folder delete still running is what the panel is doing, and
        // once everything has settled the title speaks of what was asked for last.
        const deleting = this.deletions.some(row => row.status === 'pending');
        if (rows.length === 0 || (!transferring && this.deletions.length && (deleting || this.latest === 'deletion'))) {
            return this.deletionTitle();
        }
        const items = rows.map(row => row.descriptor);
        const [first] = items;
        // A folder carries its slash, as it does wherever a path is shown.
        const slash = (d: CopyMoveFileDescriptor) => d.copyMoveItemsHandle.sourceItem.isFolder ? '/' : '';
        const name = (d: CopyMoveFileDescriptor) => d.copyMoveItemsHandle.sourceItem.name + slash(d);
        const words = this.words();
        let what = items.length === 1 ? name(first) : `${items.length} items`;
        let where = '';
        if (this.onlyRenames()) {
            what = items.length === 1 ? `${name(first)} to ${first.targetName}${slash(first)}` : what;
        } else {
            // The title is decoration: a descriptor short of a destination costs it the "to", never the panel.
            const destination = destinationOf(first);
            where = places > 1 ? ` to ${places} places` : destination ? ` to ${destination}` : '';
        }
        if (transferring) {
            return `${words.doing} ${what}${where}`;
        }
        // Nothing written because the destination held it all: "Copied" would claim otherwise.
        if (!overall.anyFailure && overall.completed === 0 && overall.skipped > 0) {
            return `Skipped ${what}: already at the destination`;
        }
        if (!overall.anyFailure) {
            return `${words.did} ${what}${where}`;
        }
        // Say what did happen: "Could not copy 6 items" reads as though nothing was copied.
        const succeeded = items.filter(d => this.succeeded.has(d)).length;
        return succeeded > 0 && items.length > 1
            ? `${words.did} ${succeeded} of ${items.length} items${where}`
            : `Could not ${words.verb} ${what}${where}`;
    }

    /**
     * The words for what the rows do: copying, moving, renaming, or "transferring" when they do
     * different things.
     */
    words(): TransferWords {
        if (this.onlyRenames()) {
            return RENAME;
        }
        const items = this.transferRows().map(row => row.descriptor);
        if (!items.length) {
            return TRANSFER;
        }
        const action = items[0].copyMoveItemsHandle.action;
        if (!items.every(d => !d.rename && d.copyMoveItemsHandle.action === action)) {
            return TRANSFER;
        }
        return action === 'move' ? MOVE : COPY;
    }

    /** One object and nothing else: the header says all there is, so the panel shows no list. */
    singleObject(): boolean {
        return this.filesProgress.length === 1 && this.foldersProgress.length === 0
            && this.deletions.length === 0 && !this.filesProgress[0].failed && !this.filesProgress[0].skipped;
    }

    private deletionTitle(): string {
        if (this.deletions.length === 0) {
            return '';
        }
        const what = this.deletions.length === 1 ? `${this.deletions[0].name}/` : `${this.deletions.length} folders`;
        return this.deletions.some(row => row.status === 'pending') ? `Deleting ${what}`
            : this.deletions.some(row => row.status === 'failed') ? `Could not delete ${what}`
            : this.deletions.some(row => row.status === 'stopped') ? `Stopped deleting ${what}`
            : `Deleted ${what}`;
    }

    /** A panel holding only folder deletes has no objects to count, so it shows no bar. */
    holdsTransfers(): boolean {
        return this.transferRows().length > 0;
    }

    /** How many places the rows go to: one place is one connection, one bucket and one folder. */
    placeCount(): number {
        const place = ({ destinationStorageDescriptor: scope, destinationPrefix }: CopyMoveFileDescriptor) =>
            `${scope?.connectionId}\u0000${scope?.rootId}\u0000${absoluteDestinationPrefix(destinationPrefix ?? '')}`;
        return new Set(this.transferRows().map(row => place(row.descriptor))).size;
    }

    onlyRenames(): boolean {
        const rows = this.transferRows();
        return rows.length > 0 && rows.every(row => !!row.descriptor.rename);
    }

    private transferRows(): (TransferFileProgress | TransferFolderProgress)[] {
        return [...this.filesProgress, ...this.foldersProgress];
    }

    /** Non-zero only once nothing is in flight, so Retry cannot fire mid-transfer. */
    retryableCount(): number {
        return this.collectRetryable().length;
    }

    /** True while any row can still change state; gates the stop confirmation. */
    hasPendingTransfers(): boolean {
        return this.filesProgress.some(row => row.pending)
            || this.foldersProgress.some(folder => folder.pending);
    }

    hasStoppableDeletions(): boolean {
        return this.deletions.some(row => row.status === 'pending' && !!row.stop);
    }

    /** Asks each running folder delete to stop after its current page. */
    stopDeletions(): void {
        this.deletions.forEach(row => row.status === 'pending' && row.stop?.());
    }

    /** Rows whose delete was asked to stop: it can be asked only once. */
    deletionsStopping(rows: readonly DeletionProgress[]): void {
        rows.forEach(row => row.stop = undefined);
        this.deletions = [...this.deletions];
        this.deletionChange.next(this.deletions);
    }

    /**
     * True while a folder's listing is unfinished or failed, so overallProgress().total
     * is a floor. A failed listing sets `listed`, so it needs naming separately.
     */
    hasIncompleteListing(): boolean {
        return this.foldersProgress.some(folder => !folder.listed || folder.listingFailed);
    }

    /** Drops every row, pending ones included. */
    clearAll(): void {
        this.filesProgress = [];
        this.foldersProgress = [];
        this.deletions = [];
        this.deletionChange.next(this.deletions);
        this.succeeded.clear();
        this.panelRate = null;
        // Must emit, not just reassign: ReplaySubject(1) otherwise pins the previous
        // batch's rows -- and the descriptors they hold -- until the next transfer.
        this.emitFileProgress();
        this.emitFolderProgress();
    }

    /** Drops every transfer row and every settled delete; a folder delete still running stays. */
    clearTransfers(): void {
        const running = this.deletions.filter(row => row.status === 'pending');
        this.clearAll();
        if (running.length) {
            this.deletions = running;
            this.deletionChange.next(this.deletions);
        }
    }

    /** Drops delete rows their own dialog already showed to the end. */
    deletionsForgotten(rows: readonly DeletionProgress[]): void {
        const kept = this.deletions.filter(row => !rows.includes(row));
        if (kept.length !== this.deletions.length) {
            this.deletions = kept;
            this.deletionChange.next(this.deletions);
        }
    }

    retryAllFailed(): void {
        const rows = this.collectRetryable();
        if (!rows.length) return;
        this.panelRate = null;
        rows.forEach(row => {
            row.failed = false;
            row.retrying = true;
            row.errorMessage = '';
            row.started = false;
            this.restartMeasurement(row);
        });
        this.emitFileProgress();
        this.emitFolderProgress();
        this.retryRequestsSubject.next(rows);
    }

    reset(): void {
        this.clearAll();
    }

    /**
     * Bytes moved out of bytes to move, as the upload panel counts them, or null where bytes
     * cannot say: no object reports any, or one has no known size to count against. A settled
     * object counts whole whichever way it settled, as it does by count.
     */
    private byteProgress(rows: TransferFileProgress[]): { loaded: number; total: number } | null {
        if (!rows.some(row => row.measured) || rows.some(row => row.total <= 0)) {
            return null;
        }
        const total = rows.reduce((sum, row) => sum + row.total, 0);
        const loaded = rows.reduce((sum, row) =>
            sum + (row.pending ? Math.min(row.loaded, row.total) : row.total), 0);
        return { loaded, total };
    }

    /** A batch with nothing to count reads full once nothing is left pending. */
    private settledPercentage(rows: TransferFileProgress[]): number {
        if (!rows.length) {
            return this.hasPendingTransfers() ? 0 : 100;
        }
        const settled = rows.filter(row => !row.pending).length;
        return Math.floor(100 * settled / rows.length);
    }

    /** Keeps what failed, and what settled too recently to belong to an earlier batch. */
    private dropSettledSuccesses(): void {
        const recent = this.now() - KEEP_SETTLED_MS;
        const folderSettledAt = (folder: TransferFolderProgress) =>
            folder.children.reduce((latest, child) => Math.max(latest, child.settledAt), folder.listedAt);
        const files = this.filesProgress.filter(row => row.failed || row.settledAt > recent);
        const folders = this.foldersProgress.filter(folder => folder.hasFailures || folderSettledAt(folder) > recent);
        const deletions = this.deletions.filter(row => row.status === 'pending' || row.status === 'failed' || row.settledAt > recent);
        if (files.length === this.filesProgress.length && folders.length === this.foldersProgress.length
            && deletions.length === this.deletions.length) {
            return;
        }
        this.filesProgress = files;
        this.foldersProgress = folders;
        const kept = new Set([...files, ...folders].map(row => row.descriptor));
        this.succeeded.forEach(descriptor => {
            if (!kept.has(descriptor)) {
                this.succeeded.delete(descriptor);
            }
        });
        if (deletions.length !== this.deletions.length) {
            this.deletions = deletions;
            this.deletionChange.next(this.deletions);
        }
        this.emitFileProgress();
        this.emitFolderProgress();
    }

    /** Fires on the transition into success, so a later event cannot re-report an item. */
    private reportIfSucceeded(descriptor: CopyMoveFileDescriptor): void {
        if (this.succeeded.has(descriptor) || !this.itemIsComplete(descriptor)) {
            return;
        }
        this.succeeded.add(descriptor);
        this.itemSucceededSubject.next(descriptor);
    }

    private itemIsComplete(descriptor: CopyMoveFileDescriptor): boolean {
        const file = this.filesProgress.find(row => row.descriptor === descriptor);
        // A skipped object stayed where it was: a cut of it is not done, and stays on the clipboard.
        if (file) {
            return file.complete && !file.failed && !file.skipped;
        }
        const folder = this.foldersProgress.find(row => row.descriptor === descriptor);
        // The panel's own Done condition, so this stream cannot disagree with it.
        return !!folder && !folder.pending && !folder.hasFailures
            && !folder.children.some(child => child.skipped);
    }

    /** Rows genuinely done failing -- excludes anything still pending, per row.pending/folder.pending. */
    private collectRetryable(): TransferFileProgress[] {
        if (this.hasPendingTransfers()) return [];
        return [
            ...this.filesProgress,
            ...this.foldersProgress.flatMap(folder => folder.children),
        ].filter(row => row.failed && !row.complete && row.retryable);
    }

    /**
     * False when no row matched: reset() drops rows while their jobs keep running, and a
     * late call is ignored, never thrown -- a throw would kill the queue subscription.
     */
    private updateRow(descriptor: CopyMoveFileDescriptor, key: string,
                      update: (row: TransferFileProgress) => void, redraw = true): boolean {
        const fileRow = this.filesProgress.find(
            row => row.descriptor === descriptor && row.identity === key);
        if (fileRow) {
            update(fileRow);
            // A reading changes no row's state, so it can neither redraw the rows nor
            // finish an item.
            if (redraw) {
                this.emitFileProgress();
                this.reportIfSucceeded(descriptor);
            }
            return true;
        }
        const child = this.foldersProgress.find(row => row.descriptor === descriptor)
            ?.children.find(c => c.identity === key);
        if (!child) {
            return false;
        }
        update(child);
        if (redraw) {
            this.emitFolderProgress();
            this.reportIfSucceeded(descriptor);
        }
        return true;
    }

    private settleListing(batchId: string, folderKey: string, error: any): void {
        const folder = this.foldersProgress.find(
            row => row.batchId === batchId && row.identity === folderKey);
        if (!folder) {
            return;
        }
        folder.listed = true;
        folder.listedAt = this.now();
        if (error != null) {
            folder.listingFailed = true;
            folder.errorMessage = error?.message ?? String(error);
        }
        this.emitFolderProgress();
        this.reportIfSucceeded(folder.descriptor);
    }

    private emitFileProgress(): void {
        this.fileProgressChange.next(this.filesProgress);
    }

    private emitFolderProgress(): void {
        this.folderProgressChange.next(this.foldersProgress);
    }
}
