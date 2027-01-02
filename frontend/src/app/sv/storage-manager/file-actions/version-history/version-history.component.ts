import {
    ChangeDetectionStrategy, ChangeDetectorRef, Component, ElementRef, HostListener, Injector, NgZone, OnDestroy, OnInit, inject,
} from '@angular/core';
import { DynamicDialogConfig, DynamicDialogRef } from 'primeng/dynamicdialog';
import { MessageService } from 'primeng/api';
import { lastValueFrom, Subscription, take } from 'rxjs';
import { ConnectionScope, ShownVersion, toRelativeKey } from '../../common/connection-scope';
import { ExplorerItem } from '../../common/explorer-item';
import { Connector } from '../../connectors/connector';
import { ConnectorRegistry } from '../../connectors/connector-registry.service';
import { versionMediaUrl } from '../../connectors/version-views';
import { BucketVersioningStatus, currentOf, NULL_VERSION_ID, ObjectVersion, RestoredVersion, VersionRef } from '../../service/dto/object-version';
import { BucketVersioningStore } from '../../service/bucket-versioning-store.service';
import { isWriteConflict, WriteConflict } from '../../service/dto/stored-file';
import { summarizeError } from '../../../../service/app-messages.service';
import { decodeText } from '../../common/text-encoding';
import { opensInTextEditor, viewerFor } from '../file-viewer/viewer-routing';
import { TEXT_GUARD_BYTES } from '../text-editor/text-guard';
import { formatBytes } from '../../common/format-bytes';
import { fullDate } from '../../common/compact-date';
import { FileViewService } from '../file-viewer/FileViewService';
import { FileDownloaderService } from '../file-downloader/file-downloader.service';
import { FileCompareService } from '../compare/file-compare.service';
import { FileDiffComponent, FileDiffData } from '../compare/file-diff/file-diff.component';
import { ComparePair } from '../compare/compare-side';
import { isTopmostWindow } from '../file-viewer/viewer-dialogs';
import {
    actionsFor, historyRows, HistoryRow, historySize, LARGE_RESTORE_BYTES, openingRow, purgeConfirmation, restoreConfirmation, RowActions,
    statusTag, undoable, unversionedNotice, versionMoment, versionName, VERSIONING_CHANGED,
} from './version-history-model';
import { deleteVersionOffered, purgeRefusal, restoreRefusal, undeleteOffered } from './version-history-access';
import { DELETE_DELAY_MS, UndoService } from '../undo/undo.service';
import { VersionPager } from './version-pager';
import { VersionRestoreService } from './version-restore.service';

export interface VersionHistoryData {
    scope: ConnectionScope;
    item: ExplorerItem;
}

/** At most this much of a version is shown as text; the rest says to open it. */
const PREVIEW_LINES = 400;

/** What the detail shows of a text version: what changed since it, or the version itself. */
export type DetailView = 'changes' | 'preview';

/** Said where Changes is withdrawn: the diff reads both files whole, as the editor would. */
export const CHANGES_TOO_LARGE = `Changes are shown for files up to ${formatBytes(TEXT_GUARD_BYTES)}, the most the editor reads. `
    + 'Preview shows the start of this version; download both to compare them.';

type Preview =
    | { kind: 'loading' }
    | { kind: 'text'; lines: string[]; more: boolean }
    | { kind: 'image'; url: string }
    | { kind: 'card'; reason: string }
    | { kind: 'failed'; reason: string };

/**
 * What a version's HEAD and preview said. A version never changes, so this is read once, keyed by
 * version id and ETag: the "null" version of a suspended bucket is rewritten by each save.
 */
interface KnownVersion {
    /** Set once the HEAD has answered; null when it named no type or failed. */
    contentType?: string | null;
    /** Text and card previews only: an image's link expires. */
    preview?: Preview;
}

/**
 * A file's Version history: its versions newest first, grouped by day, the
 * selected one shown beside them with what can be done with it. Owner actions only: view,
 * download, restore with Undo, and compare with the current file.
 */
@Component({
    selector: 'app-version-history',
    templateUrl: './version-history.component.html',
    styleUrls: ['./version-history.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false,
})
export class VersionHistoryComponent implements OnInit, OnDestroy {
    private readonly ref = inject(DynamicDialogRef);
    private readonly connectors = inject(ConnectorRegistry);
    private readonly store = inject(BucketVersioningStore);
    private readonly restorer = inject(VersionRestoreService);
    private readonly viewer = inject(FileViewService);
    private readonly downloader = inject(FileDownloaderService);
    private readonly compare = inject(FileCompareService);
    private readonly zone = inject(NgZone);
    private readonly changeDetector = inject(ChangeDetectorRef);
    private readonly messages = inject(MessageService);
    private readonly undo = inject(UndoService);
    private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
    private readonly injector = inject(Injector);

    readonly scope: ConnectionScope;
    readonly item: ExplorerItem;
    readonly path: string[];
    readonly azure: boolean;
    private readonly connector: Connector;
    private readonly pager: VersionPager;

    status: BucketVersioningStatus | undefined;
    rows: HistoryRow[] = [];
    selected: HistoryRow | undefined;
    actions: RowActions = { restore: false, read: false };
    preview: Preview = { kind: 'loading' };
    /** A text version opens on Changes: older (this version) on the left, the file as it is now on the right. */
    detailView: DetailView = 'preview';
    readonly detailViews = [
        { label: 'Changes', value: 'changes' as DetailView },
        { label: 'Preview', value: 'preview' as DetailView },
    ];
    readonly diffComponent = FileDiffComponent;
    /** The injector the Changes diff is made with: a new one per version, so the diff is made again. */
    changesInjector: Injector | null = null;
    /** Why Changes is not offered on a text version: it is past the editor's size guard. */
    changesWithdrawn: string | null = null;
    contentType: string | undefined;
    loading = true;
    loadingOlder = false;
    loadProblem: string | null = null;
    /** The restore or Delete version waiting on its inline confirmation, and what it says. */
    confirming: string | null = null;
    /** The bucket's state the confirmation was worded for: a restore re-reads it and re-asks if it moved. */
    private confirmedFor: BucketVersioningStatus | undefined;
    /** Which action `confirming` asks about: Delete version confirms in red. */
    confirmKind: 'restore' | 'purge' = 'restore';
    /** Whether this storage path deletes versions and brings deleted files back (the bucket's facts). */
    private purgeOffered = false;
    private undeleteOffered = false;
    /**
     * A Delete version held for its Undo: off the list now, sent when the time runs out. Closing the
     * dialog hands what is left of its time to the app's Undo bar.
     */
    private heldPurge: { version: ObjectVersion; timer: ReturnType<typeof setTimeout>; sendAt: number } | null = null;
    /** Deletes sent and not yet answered: a restore or undelete waits for them. Each settles true when it worked. */
    private readonly purgesInFlight = new Set<Promise<boolean>>();
    /** Versions whose delete was sent: kept out of the list, also from pages loaded later, unless it failed. */
    private readonly purged = new Set<string>();
    restoring = false;
    /** Said in place of the confirmation while a large version is copied. */
    restoreProgress: string | null = null;
    /** Said in the action bar after a restore lost its pin, or failed. */
    barNotice: { tone: 'info' | 'error'; text: string } | null = null;
    /** The toast after a restore, with Undo where the replaced version is still there; or after Delete version. */
    toast: { text: string; restored?: RestoredVersion; undo: boolean; purge?: true } | null = null;
    /** Narrow screens show the list or the selected version, not both. */
    showingDetail = false;

    /** By the version a restore made, the version it copied: "Restored from …". */
    private readonly restoredFrom = new Map<string, string>();
    private readonly knownVersions = new Map<string, KnownVersion>();
    private readonly subscriptions = new Subscription();
    /** The list read in flight: a reload drops it, so an older page never lands on a newer first one. */
    private listing: Subscription | null = null;
    private previewSubscription: Subscription | null = null;
    /** Restores run on after the dialog closes, so the folder still hears of them; the dialog does not. */
    private destroyed = false;
    private clock: ReturnType<typeof setInterval> | null = null;
    /** Takes the Delete version toast away when its Undo runs out. A restore's toast has none: it stays. */
    private toastTimer: ReturnType<typeof setTimeout> | null = null;
    // pagehide, as UndoService does: it also fires when the page goes into the back/forward cache,
    // from which a restored page would otherwise resume the timer and send the delete.
    private readonly onPageHide = () => this.abandonHeldPurge();
    private readonly onPageShow = (event: PageTransitionEvent) => {
        if (event.persisted) { this.zone.run(() => this.loadFirst()); }
    };

    constructor(config: DynamicDialogConfig<VersionHistoryData>) {
        this.scope = config.data.scope;
        this.item = config.data.item;
        this.azure = this.scope.connector === 'azure';
        this.status = this.azure ? 'NOT_REPORTED' : undefined;
        this.connector = this.connectors.for(this.scope);
        this.pager = new VersionPager(this.connector, this.scope, this.item.id);
        const relative = toRelativeKey(this.scope, this.item.id).split('/').filter(Boolean);
        this.path = [this.scope.rootName ?? this.scope.rootId, ...relative];
    }

    get tag() { return statusTag(this.status); }
    get complete(): boolean { return this.pager.complete; }
    get count(): string {
        const n = this.rows.length;
        return `${n}${this.complete ? '' : '+'} ${n === 1 && this.complete ? 'version' : 'versions'}`;
    }
    get extensionMark(): string { return (this.item.extension || 'file').slice(0, 4).toUpperCase(); }
    get selectedName(): string { return this.selected ? this.nameOf(this.selected.version) : ''; }
    /** The selected row's heading. Azure does not date a deletion. */
    get selectedTitle(): string {
        if (!this.selected?.version.deleteMarker) { return this.selectedName; }
        return this.selected.version.lastModified ? `Deleted ${this.selectedName}` : 'Deleted, date not known';
    }
    /** That this file has no history because its Azure account was not keeping one. */
    get unversioned(): string | null {
        return this.azure && !this.loading
            ? unversionedNotice(this.versions(), this.complete, !!this.scope.ownsConnection) : null;
    }
    /** A file Azure saved with versioning off has no id to show. */
    get showsVersionId(): boolean { return !this.azure || this.selected?.version.versionId !== NULL_VERSION_ID; }
    get storageClass(): string { return this.selected?.version.storageClass || (this.azure ? '' : 'STANDARD'); }
    get selectedFullDate(): string { return this.selected ? fullDate(this.selected.version.lastModified) : ''; }
    get selectedAge(): string { return this.selected?.age ?? ''; }
    /** The bytes the loaded old versions take up, for the list head. */
    get keptInHistory(): string {
        const versions = this.rows.map(row => row.version);
        return `${formatBytes(historySize(versions))} kept in history${this.complete ? '' : ` in the ${versions.length} loaded`}`;
    }
    get selectedSize(): string {
        const version = this.selected?.version;
        // A deletion has no content, so no size either.
        return version?.size === undefined || version.deleteMarker ? '' : formatBytes(version.size);
    }

    ngOnInit(): void {
        // Read afresh, not from the session's answer: versioning may have changed in the console.
        this.subscriptions.add(this.store.refresh(this.scope).subscribe(status => {
            this.status = status === 'UNKNOWN' ? this.status : status;
            this.changeDetector.markForCheck();
        }));
        this.subscriptions.add(this.store.facts(this.scope).subscribe(facts => {
            this.purgeOffered = deleteVersionOffered(facts) && !!this.connector.deleteVersion;
            this.undeleteOffered = undeleteOffered(facts) && !!this.connector.restore;
            if (this.selected) { this.actions = this.actionsOf(this.selected); }
            this.changeDetector.markForCheck();
        }));
        this.loadFirst();
        window.addEventListener('pagehide', this.onPageHide);
        window.addEventListener('pageshow', this.onPageShow);
    }

    ngOnDestroy(): void {
        window.removeEventListener('pagehide', this.onPageHide);
        window.removeEventListener('pageshow', this.onPageShow);
        this.destroyed = true;
        // The Undo outlives the dialog: the app's Undo bar keeps it for the rest of its time.
        this.handHeldPurgeToUndoBar();
        this.subscriptions.unsubscribe();
        this.listing?.unsubscribe();
        this.previewSubscription?.unsubscribe();
        this.stopClock();
        if (this.toastTimer) { clearTimeout(this.toastTimer); }
        this.revokePreview();
    }

    /** Also Try again, and what a restore or a lost pin reloads. Selects `select` when it is listed. */
    loadFirst(select?: string): void {
        this.listing?.unsubscribe();
        this.loading = true;
        this.loadingOlder = false;
        this.loadProblem = null;
        this.listing = this.pager.first().subscribe({
            next: versions => {
                this.loading = false;
                this.setRows(versions);
                const wanted = select && this.rows.find(row => row.version.versionId === select);
                // A reload keeps the notice that caused it: "Someone saved a newer version", "Undone".
                const notice = this.barNotice;
                this.choose(wanted || this.selectedStill() || openingRow(this.rows));
                this.barNotice = notice;
            },
            error: error => {
                this.loading = false;
                this.loadProblem = summarizeError(error, 'Couldn\'t read this file\'s history');
                this.changeDetector.markForCheck();
            },
        });
    }

    loadOlder(): void {
        if (this.loading || this.loadingOlder || this.complete) { return; }
        this.loadingOlder = true;
        this.listing = this.pager.older().subscribe({
            next: versions => {
                this.loadingOlder = false;
                this.setRows(versions);
                // The rows are new objects: keep the same version selected.
                this.selected = this.selectedStill() ?? this.selected;
                this.changeDetector.markForCheck();
            },
            error: error => {
                this.loadingOlder = false;
                this.barNotice = { tone: 'error', text: summarizeError(error, 'Couldn\'t read older versions') };
                this.changeDetector.markForCheck();
            },
        });
    }

    /** `show` is a person picking the row: on a narrow screen it then fills the dialog. */
    choose(row: HistoryRow | undefined, show = false): void {
        this.selected = row;
        this.confirming = null;
        this.barNotice = null;
        this.actions = row ? this.actionsOf(row) : { restore: false, read: false };
        if (show) { this.showingDetail = true; }
        this.chooseDetailView(row);
        this.loadPreview();
        this.changeDetector.markForCheck();
    }

    /** Changes, or the version itself; Preview reads the version only once asked for. */
    setDetailView(view: DetailView): void {
        if (view === this.detailView) { return; }
        if (view === 'changes' && !this.changesInjector) { return; }
        this.detailView = view;
        if (view === 'preview') { this.loadPreview(); }
        this.changeDetector.markForCheck();
    }

    backToList(): void {
        this.showingDetail = false;
    }

    trackRow(_: number, row: HistoryRow): string {
        return row.version.versionId;
    }

    // ── actions ──────────────────────────────────────────────────────────────────────────────────

    askRestore(): void {
        if (!this.selected || !this.actions.restore || this.actions.restoreRefused || this.restoring) { return; }
        this.confirming = restoreConfirmation(this.selected.version, this.current(), this.status, this.item.name, this.versions());
        this.confirmedFor = this.status;
        this.confirmKind = 'restore';
        this.barNotice = null;
    }

    askPurge(): void {
        if (!this.selected || !this.actions.purge || this.actions.purgeRefused || this.restoring) { return; }
        this.confirming = purgeConfirmation(this.selected.version, this.item.name, this.versions(), undefined, this.status);
        this.confirmKind = 'purge';
        this.barNotice = null;
    }

    /**
     * Delete version, once confirmed: the row leaves the list and the next one down is selected, and
     * the delete waits DELETE_DELAY_MS for Undo before it is sent (one held at a time).
     */
    confirmPurge(): void {
        const row = this.selected;
        if (!row || !this.actions.purge) { return; }
        this.sendHeldPurge();
        this.confirming = null;
        const index = this.rows.indexOf(row);
        this.rows = this.rows.filter(other => other !== row);
        this.heldPurge = {
            version: row.version,
            timer: setTimeout(() => this.zone.run(() => this.sendHeldPurge()), DELETE_DELAY_MS),
            sendAt: Date.now() + DELETE_DELAY_MS,
        };
        this.choose(this.rows[Math.min(index, this.rows.length - 1)]);
        this.dismissToast();
        this.toast = { text: `Deleted the ${this.nameOf(row.version)} version.`, undo: true, purge: true };
        this.toastTimer = setTimeout(() => this.zone.run(() => {
            if (this.toast?.purge) { this.toast = null; this.changeDetector.markForCheck(); }
        }), DELETE_DELAY_MS);
    }

    /** Undo on a held Delete version: nothing was sent, so the version comes back to the list as it was. */
    undoPurge(): void {
        const held = this.takeHeldPurge();
        if (!held) { return; }
        this.dismissToast();
        this.loadFirst(held.version.versionId);
    }

    undoToast(): void {
        if (this.toast?.purge) { this.undoPurge(); } else { this.undoRestore(); }
    }

    /** Undo deletion: the file comes back as its newest version, which is then selected. */
    undelete(): void {
        if (!this.actions.undelete || this.actions.restoreRefused || this.restoring) { return; }
        this.restoring = true;
        this.afterHeldPurge(() => this.restorer.undelete(this.scope, this.item).subscribe({
            next: () => {
                if (this.destroyed) { return; }
                this.restoring = false;
                this.barNotice = { tone: 'info', text: 'The file is back.' };
                this.loadFirst();
            },
            error: error => this.restoreFailed(error, 'Couldn\'t bring the file back'),
        }));
    }

    cancelRestore(): void {
        this.confirming = null;
    }

    /**
     * Reads the bucket's versioning once more first. If it changed since the confirmation was
     * worded (suspended or turned on in the console), the dialog says so and asks again rather than
     * restore on a promise that no longer holds. A read that fails keeps the state it had.
     */
    confirmRestore(): void {
        const row = this.selected;
        if (!row || this.restoring) { return; }
        this.restoring = true;
        this.subscriptions.add(this.store.refresh(this.scope).pipe(take(1)).subscribe(fresh => {
            if (this.destroyed) { return; }
            const status = fresh === 'UNKNOWN' ? this.status : fresh;
            if (status !== this.confirmedFor) {
                this.status = status;
                this.restoring = false;
                this.askRestore();
                this.confirming = `${VERSIONING_CHANGED} ${this.confirming}`;
                this.changeDetector.markForCheck();
                return;
            }
            this.restoreNow(row);
        }));
    }

    private restoreNow(row: HistoryRow): void {
        const name = this.nameOf(row.version);
        this.afterHeldPurge(() => {
            // Once the copy is sent: a held delete that fails restores nothing.
            if ((row.version.size ?? 0) >= LARGE_RESTORE_BYTES) { this.startClock(row.version.size); }
            this.sendRestore(row, name);
        });
    }

    private sendRestore(row: HistoryRow, name: string): void {
        this.restorer.restore(this.scope, this.item, row.version, this.latest()).subscribe({
            next: restored => {
                if (this.destroyed) { return; }
                this.restoring = false;
                this.stopClock();
                this.confirming = null;
                if (restored.versionId) { this.restoredFrom.set(restored.versionId, name); }
                this.showToast(`Restored the ${name} version.`, restored);
                this.loadFirst(restored.versionId);
            },
            error: error => this.restoreFailed(error),
        });
    }

    /** Puts back what the last restore replaced, by restoring it in turn. */
    undoRestore(): void {
        const toast = this.toast;
        if (!toast?.undo || !toast.restored || this.restoring) { return; }
        this.restoring = true;
        this.dismissToast();
        const replaced = this.versions().find(version => version.versionId === toast.restored.replacedVersionId);
        const name = replaced ? this.nameOf(replaced) : undefined;
        this.restorer.undo(this.scope, this.item, toast.restored).subscribe({
            next: restored => {
                if (this.destroyed) { return; }
                this.restoring = false;
                // Undo is a restore of the version it replaced, and is labelled like one.
                if (restored.versionId && name) { this.restoredFrom.set(restored.versionId, name); }
                this.barNotice = { tone: 'info', text: 'Undone: the file is back as it was before the restore.' };
                this.loadFirst(restored.versionId);
            },
            error: error => this.restoreFailed(error),
        });
    }

    open(): void {
        const shown = this.shownVersion();
        if (!shown) { return; }
        if (this.selected.current) {
            this.viewer.open({ storageDescriptor: this.scope, items: [this.item], index: 0 });
            return;
        }
        this.viewer.open({ storageDescriptor: { ...this.scope, version: shown }, items: [this.itemAt(this.selected.version)], index: 0 });
    }

    download(): void {
        const shown = this.shownVersion();
        if (!shown) { return; }
        const scope = this.selected.current ? this.scope : { ...this.scope, version: shown };
        this.downloader.download({ storageDescriptor: scope, key: this.item.id, name: this.item.name });
    }

    /** The selected version on the left, the file as it is now on the right: what changed since. */
    compareWithCurrent(): void {
        const shown = this.shownVersion();
        if (!shown || this.selected.current || !this.current()) { return; }
        this.compare.open(this.pairWithCurrent(shown));
    }

    copyVersionId(): void {
        const id = this.selected?.version.versionId;
        if (id) { void navigator.clipboard?.writeText(id); }
    }

    showsCompare(): boolean {
        return !!this.selected && this.actions.read && !this.selected.current && !!this.current() && this.isText();
    }

    dismissToast(): void {
        this.toast = null;
        if (this.toastTimer) { clearTimeout(this.toastTimer); this.toastTimer = null; }
    }

    close(): void {
        this.ref.close();
    }

    // ── keyboard: ↑/↓ move, Enter opens, R restores, Esc cancels first and closes second ─────────

    @HostListener('document:keydown', ['$event'])
    onKey(event: KeyboardEvent): void {
        if (!isTopmostWindow(this.host.nativeElement) || event.defaultPrevented) { return; }
        const typing = (event.target as HTMLElement)?.closest?.('input, textarea, [contenteditable="true"]');
        if (event.key === 'Escape') {
            event.preventDefault();
            if (this.confirming) { this.cancelRestore(); } else { this.close(); }
            return;
        }
        if (typing || event.altKey || event.ctrlKey || event.metaKey) { return; }
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            this.step(event.key === 'ArrowDown' ? 1 : -1);
        } else if (event.key === 'Enter' && !this.confirming && this.actions.read
            && !(event.target as HTMLElement)?.closest?.('button')) {
            event.preventDefault();
            this.open();
        } else if ((event.key === 'r' || event.key === 'R') && !this.confirming) {
            event.preventDefault();
            this.askRestore();
        }
    }

    private step(by: number): void {
        const index = this.selected ? this.rows.indexOf(this.selected) : -1;
        const next = this.rows[Math.max(0, Math.min(this.rows.length - 1, index + by))];
        if (next && next !== this.selected) {
            this.choose(next);
            this.zone.onStable.pipe(take(1)).subscribe(() => this.host.nativeElement
                .querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' }));
        }
    }

    // ── internals ────────────────────────────────────────────────────────────────────────────────

    /** The selected version on the left, the file as it is now on the right. */
    private pairWithCurrent(shown: ShownVersion): ComparePair {
        const current = this.current();
        return {
            left: { scope: { ...this.scope, version: shown }, item: this.itemAt(this.selected.version), versionId: shown.versionId,
                label: this.nameOf(this.selected.version) },
            right: { scope: this.scope, item: this.currentItem(), label: current ? `${versionMoment(current)} · current` : 'current' },
        };
    }

    /** Changes where a text version can be compared and both files are within the editor's guard; else Preview. */
    private chooseDetailView(row: HistoryRow | undefined): void {
        this.changesInjector = null;
        this.changesWithdrawn = null;
        this.detailView = 'preview';
        const shown = this.shownVersion();
        // Changes opens on its own, so only for a file known to be text: an unknown kind is compared when asked.
        if (!row || !shown || !this.showsCompare() || !opensInTextEditor(this.item.extension, this.item.name)) { return; }
        const current = this.current();
        if ((row.version.size ?? 0) > TEXT_GUARD_BYTES || (current?.size ?? 0) > TEXT_GUARD_BYTES) {
            this.changesWithdrawn = CHANGES_TOO_LARGE;
            return;
        }
        const data: FileDiffData = { pair: this.pairWithCurrent(shown), embedded: true, layout: 'unified' };
        this.changesInjector = Injector.create({
            parent: this.injector,
            providers: [{ provide: DynamicDialogConfig, useValue: Object.assign(new DynamicDialogConfig(), { data }) }],
        });
        this.detailView = 'changes';
    }

    private current(): ObjectVersion | undefined {
        return currentOf(this.rows.map(row => row.version));
    }

    /** The entry on top of the history: the current version, or the delete marker of a deleted file. */
    private latest(): ObjectVersion | undefined {
        return this.rows.find(row => row.version.latest)?.version;
    }

    private selectedStill(): HistoryRow | undefined {
        const id = this.selected?.version.versionId;
        return id ? this.rows.find(row => row.version.versionId === id) : undefined;
    }

    private shownVersion(): ShownVersion | undefined {
        const version = this.selected?.version;
        if (!version || !this.actions.read) { return undefined; }
        return { key: this.item.id, versionId: version.versionId, label: `Version from ${this.nameOf(version)}` };
    }

    /** The row as it was at `version`: its size and date, so the viewer and the compare card say them. */
    private itemAt(version: ObjectVersion): ExplorerItem {
        return { ...this.item, size: version.size, lastModified: version.lastModified, permission: 'READ' };
    }

    private currentItem(): ExplorerItem {
        const current = this.current();
        return current ? { ...this.item, size: current.size, lastModified: current.lastModified } : this.item;
    }

    private isText(): boolean {
        const kind = viewerFor(this.item.extension, this.item.name);
        return kind === 'text' || kind === 'unknown';
    }

    private restoreFailed(error: unknown, fallback = 'Couldn\'t restore this version'): void {
        if (this.destroyed) { return; }
        this.restoring = false;
        this.stopClock();
        this.confirming = null;
        if (error instanceof WriteConflict || isWriteConflict(error)) {
            this.barNotice = { tone: 'info', text: 'Someone saved a newer version. The list has been refreshed.' };
            this.loadFirst();
        } else {
            this.barNotice = { tone: 'error', text: summarizeError(error, fallback) };
        }
        this.changeDetector.markForCheck();
    }

    /**
     * The row's actions, less what this storage path cannot do, and greyed with the reason where
     * the caller's share refuses them: a grant could change that.
     */
    private actionsOf(row: HistoryRow): RowActions {
        const actions = actionsFor(row);
        const restoreRefused = restoreRefusal(this.scope, this.item);
        const purgeRefused = purgeRefusal(this.scope, this.item);
        return {
            ...actions,
            purge: !!actions.purge && this.purgeOffered,
            undelete: !!actions.undelete && this.undeleteOffered,
            ...(actions.undelete && !this.undeleteOffered
                ? { explanation: 'The file is deleted. Restore an older version from the list to bring it back.' } : {}),
            ...(restoreRefused && (actions.restore || actions.undelete) ? { restoreRefused } : {}),
            ...(purgeRefused && actions.purge ? { purgeRefused } : {}),
        };
    }

    /** Sends the held Delete version, if there is one. */
    private sendHeldPurge(): void {
        const held = this.takeHeldPurge();
        if (held) { void this.sendPurge(held.version); }
    }

    /** Sends one Delete version and tracks it until it is answered. A failure is said, and the version listed again. */
    private sendPurge(version: ObjectVersion): Promise<boolean> {
        this.purged.add(version.versionId);
        const sent = lastValueFrom(this.restorer.purge(this.scope, this.item, version), { defaultValue: undefined }).then(
            () => true,
            error => {
                this.purged.delete(version.versionId);
                this.purgeFailed(error, version);
                return false;
            });
        this.purgesInFlight.add(sent);
        void sent.finally(() => this.purgesInFlight.delete(sent));
        return sent;
    }

    /**
     * Runs a restore or an undelete once a held Delete version is sent, so the delete cannot land
     * on what the restore just made current. A failed delete stops it: the list is read again.
     */
    private afterHeldPurge(then: () => void): void {
        const held = this.takeHeldPurge();
        if (held) { void this.sendPurge(held.version); }
        if (!this.purgesInFlight.size) { then(); return; }
        if (this.toast?.purge) { this.dismissToast(); }
        void Promise.all([...this.purgesInFlight]).then(worked => {
            if (worked.every(Boolean)) {
                then();
            } else {
                this.restoring = false;
                this.changeDetector.markForCheck();
            }
        });
    }

    /**
     * The dialog is closing with a Delete version still held: the app's Undo bar offers its Undo for
     * the time left, as the explorer's delete does, and sends it only once that runs out. The bar
     * drops it when the page goes, as it drops a delete.
     */
    private handHeldPurgeToUndoBar(): void {
        const held = this.takeHeldPurge();
        if (!held) { return; }
        const send = () => this.sendPurge(held.version);
        const left = held.sendAt - Date.now();
        if (left <= 0) { void send(); return; }
        this.undo.offer({
            message: `Deleted the ${this.nameOf(held.version)} version of ${this.item.name}.`,
            // Nothing was sent, so dropping it is the whole Undo.
            undo: () => undefined,
            commit: send,
            lifeMs: left,
        });
    }

    private purgeFailed(error: unknown, version: ObjectVersion): void {
        const text = summarizeError(error, 'Couldn\'t delete this version');
        // Closed by now: the dialog's bar is gone, so the app's own toast says it.
        if (this.destroyed) {
            this.messages.add({ severity: 'error', summary: 'Version not deleted',
                detail: `The ${this.nameOf(version)} version of ${this.item.name} was not deleted. ${text}` });
            return;
        }
        this.barNotice = { tone: 'error', text };
        this.loadFirst(version.versionId);
    }

    /** The page is going: the held Delete version is dropped, never sent, as an Undo's delete is. */
    private abandonHeldPurge(): void {
        this.takeHeldPurge();
    }

    /** The held Delete version, if any, with its timer stopped and nothing held any more. */
    private takeHeldPurge(): { version: ObjectVersion; sendAt: number } | null {
        const held = this.heldPurge;
        if (!held) { return null; }
        clearTimeout(held.timer);
        this.heldPurge = null;
        return held;
    }

    /**
     * Stays until dismissed, the next restore or the dialog closing: undoing a restore is a decision
     * people come back to after looking at the result, not a reflex like undoing a delete.
     */
    private showToast(text: string, restored: RestoredVersion): void {
        this.dismissToast();
        this.toast = { text, restored, undo: undoable(restored.replacedVersionId) && !!restored.versionId };
    }

    /** All the loaded entries, for naming a version apart from others saved in the same second. */
    private versions(): ObjectVersion[] {
        return this.rows.map(row => row.version);
    }

    private nameOf(version: ObjectVersion): string {
        return versionName(version, this.versions());
    }

    /**
     * A large version is copied part by part inside the bucket, in one request the storage answers
     * only at the end: there is no part count to show, so the bar says the size and the time taken.
     */
    private startClock(size: number | undefined): void {
        const started = Date.now();
        const tick = () => {
            const seconds = Math.floor((Date.now() - started) / 1000);
            this.restoreProgress = `Copying ${formatBytes(size ?? 0)} inside the ${this.azure ? 'storage account' : 'bucket'}… ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
        };
        tick();
        this.zone.runOutsideAngular(() => {
            this.clock = setInterval(() => this.zone.run(() => { tick(); this.changeDetector.markForCheck(); }), 1000);
        });
    }

    private stopClock(): void {
        if (this.clock) { clearInterval(this.clock); this.clock = null; }
        this.restoreProgress = null;
    }

    private setRows(versions: ObjectVersion[]): void {
        // A version held for its Undo, or whose delete was sent, is already gone from the list.
        const held = this.heldPurge?.version.versionId;
        const gone = (version: ObjectVersion) => version.versionId === held || this.purged.has(version.versionId);
        this.rows = historyRows(versions.filter(version => !gone(version)), new Date(), this.restoredFrom,
            undefined, this.status);
    }

    private loadPreview(): void {
        this.previewSubscription?.unsubscribe();
        this.previewSubscription = null;
        this.revokePreview();
        this.contentType = undefined;
        const row = this.selected;
        if (!row || !this.actions.read) {
            this.preview = { kind: 'card', reason: row?.version.deleteMarker
                ? this.azure ? 'A deletion has no content, and Azure does not say when it happened.' : 'A deletion has no content.' : 'This version can\'t be shown.' };
            return;
        }
        const memoKey = JSON.stringify([row.version.versionId, row.version.etag ?? null]);
        const known = this.knownVersions.get(memoKey) ?? {};
        this.knownVersions.set(memoKey, known);
        const ref = { key: this.item.id, versionId: row.version.versionId };
        const subscription = new Subscription();
        this.previewSubscription = subscription;
        this.loadContentType(known, ref, subscription);
        // Changes reads the version itself; Preview reads it when asked for.
        if (this.detailView === 'changes') {
            this.preview = known.preview ?? { kind: 'loading' };
            return;
        }
        this.choosePreview(row.version, known, ref, subscription);
    }

    private loadContentType(known: KnownVersion, ref: VersionRef, subscription: Subscription): void {
        if (known.contentType !== undefined) {
            this.contentType = known.contentType ?? undefined;
            return;
        }
        if (!this.connector.versionProperties) { return; }
        subscription.add(this.connector.versionProperties(this.scope, ref).subscribe({
            next: metadata => {
                const type = metadata.metadata?.find(entry => /^content-?type$/i.test(entry.key));
                known.contentType = type ? String(type.value) : null;
                this.contentType = known.contentType ?? undefined;
                this.changeDetector.markForCheck();
            },
            error: () => { known.contentType = null; },
        }));
    }

    private choosePreview(version: ObjectVersion, known: KnownVersion, ref: VersionRef, subscription: Subscription): void {
        if (known.preview) {
            this.preview = known.preview;
            return;
        }
        const kind = viewerFor(this.item.extension, this.item.name);
        if (kind === 'image' && this.connector.versionLink) {
            this.preview = { kind: 'loading' };
            subscription.add(versionMediaUrl(this.connector, this.scope, ref).subscribe({
                next: url => { this.preview = { kind: 'image', url }; this.changeDetector.markForCheck(); },
                error: error => this.previewFailed(error),
            }));
            return;
        }
        if (!this.isText() || !this.connector.readVersion) {
            this.preview = known.preview = { kind: 'card', reason: 'Open it to see this version.' };
            return;
        }
        if ((version.size ?? 0) > TEXT_GUARD_BYTES) {
            this.preview = known.preview = { kind: 'card', reason: 'This version is too large to preview here. Download it to read it.' };
            return;
        }
        this.preview = { kind: 'loading' };
        subscription.add(this.connector.readVersion(this.scope, ref).subscribe({
            next: file => {
                const lines = decodeText(file.bytes).text.split(/\r?\n/);
                this.preview = known.preview = { kind: 'text', lines: lines.slice(0, PREVIEW_LINES), more: lines.length > PREVIEW_LINES };
                this.changeDetector.markForCheck();
            },
            error: error => this.previewFailed(error),
        }));
    }

    private previewFailed(error: unknown): void {
        this.preview = { kind: 'failed', reason: summarizeError(error, 'Couldn\'t read this version') };
        this.changeDetector.markForCheck();
    }

    private revokePreview(): void {
        if (this.preview.kind === 'image' && this.preview.url.startsWith('blob:')) { URL.revokeObjectURL(this.preview.url); }
    }
}
