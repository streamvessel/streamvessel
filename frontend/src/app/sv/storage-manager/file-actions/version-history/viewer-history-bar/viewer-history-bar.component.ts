import {
    ChangeDetectionStrategy, ChangeDetectorRef, Component, EventEmitter, Input, OnChanges, OnDestroy, Output, inject,
} from '@angular/core';
import { Subscription, take } from 'rxjs';
import { ConnectionScope } from '../../../common/connection-scope';
import { ExplorerItem } from '../../../common/explorer-item';
import { ConnectorRegistry } from '../../../connectors/connector-registry.service';
import { BucketVersioningStore, KnownVersioning } from '../../../service/bucket-versioning-store.service';
import { BucketVersioningStatus, ObjectVersion } from '../../../service/dto/object-version';
import { AppMessagesService, summarizeError } from '../../../../../service/app-messages.service';
import { isWriteConflict, WriteConflict } from '../../../service/dto/stored-file';
import { ComparePair, CompareSide } from '../../compare/compare-side';
import { VersionPager } from '../version-pager';
import { restoreConfirmation, VERSIONING_CHANGED, versionMoment, versionNames } from '../version-history-model';
import { restoreRefusal } from '../version-history-access';
import { VersionRestoreService } from '../version-restore.service';

/** What the viewer shows for an older version: the label its read-only chip and its scope carry. */
export const OLDER_VERSION_LABEL = 'Older version';

/** An older version to show in the viewer, or null for the file as it is now. */
export interface VersionToShow {
    version: ObjectVersion;
    scope: ConnectionScope;
    item: ExplorerItem;
}

export type HistoryBarMode = 'view' | 'compare';

/** Where the bar stands: which mode, and which versions it names. */
interface BarPosition {
    mode: HistoryBarMode;
    shown: number;
    left: number;
    right: number;
}

interface VersionOption {
    label: string;
    value: number;
}

/**
 * The viewer's History bar (D9 and UX 2 of the bucket versioning design): one version at a time,
 * stepped with the arrows or `[` and `]`, or any two compared. It lists the file's history only once
 * it is opened, a page at a time, and asks for the next page when a step reaches the last one
 * loaded. It shows nothing itself: the viewer shows what it emits.
 */
@Component({
    selector: 'app-viewer-history-bar',
    templateUrl: './viewer-history-bar.component.html',
    styleUrls: ['./viewer-history-bar.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false,
})
export class ViewerHistoryBarComponent implements OnChanges, OnDestroy {
    private readonly connectors = inject(ConnectorRegistry);
    private readonly restorer = inject(VersionRestoreService);
    private readonly store = inject(BucketVersioningStore);
    private readonly messages = inject(AppMessagesService);
    private readonly cdr = inject(ChangeDetectorRef);

    /** The file as it is now: its own scope, never one carrying a version. */
    @Input() scope!: ConnectionScope;
    @Input() item!: ExplorerItem;
    /** Whether the file is text: only text is compared here, as in Version history. */
    @Input() comparable = true;

    @Output() readonly view = new EventEmitter<VersionToShow | null>();
    @Output() readonly compare = new EventEmitter<ComparePair>();
    /** The same pair the other way round: the viewer turns the diff it shows rather than read both again. */
    @Output() readonly swapped = new EventEmitter<ComparePair>();

    /** The versions that can be shown, newest first: a deletion has no content. */
    versions: ObjectVersion[] = [];
    options: VersionOption[] = [];
    modes: Array<{ label: string; value: HistoryBarMode; disabled: boolean }> = this.modesNow();
    loading = false;
    problem: string | null = null;
    mode: HistoryBarMode = 'view';
    /** The version shown in View: 0 is the file as it is now. */
    shown = 0;
    left = 1;
    right = 0;
    confirming: string | null = null;
    restoring = false;

    /** What the viewer last showed: a change it refused, to keep unsaved edits, goes back to it. */
    private shownByViewer: BarPosition = { mode: 'view', shown: 0, left: 1, right: 0 };
    /** The status the restore's confirmation spoke of. */
    private confirmedFor: BucketVersioningStatus | undefined;
    private pager: VersionPager | null = null;
    private loadingSub: Subscription | null = null;
    private restoreSub: Subscription | null = null;

    get complete(): boolean { return !this.pager || this.pager.complete; }
    get hasOlder(): boolean { return this.shown < this.versions.length - 1 || !this.complete; }
    get hasNewer(): boolean { return this.shown > 0; }
    get canCompare(): boolean { return this.comparable && (this.versions.length > 1 || !this.complete); }
    get onOlder(): boolean { return this.mode === 'view' && this.shown > 0; }
    /** Why this caller cannot restore here, or '': a share can grant history without write. */
    get restoreRefused(): string { return this.scope && this.item ? restoreRefusal(this.scope, this.item) : ''; }
    /** Said where the history holds nothing but the file itself. */
    get onlyVersion(): boolean { return !this.loading && !this.problem && this.versions.length === 1 && this.complete; }

    ngOnChanges(): void {
        this.loadingSub?.unsubscribe();
        this.restoreSub?.unsubscribe();
        this.mode = 'view';
        this.shown = 0;
        this.left = 1;
        this.right = 0;
        this.confirming = null;
        this.restoring = false;
        this.shownByViewer = { mode: 'view', shown: 0, left: 1, right: 0 };
        this.versions = [];
        this.options = [];
        this.problem = null;
        this.modes = this.modesNow();
        this.pager = this.scope && this.item ? new VersionPager(this.connectors.for(this.scope), this.scope, this.item.id) : null;
        this.loadFirst();
    }

    ngOnDestroy(): void {
        this.loadingSub?.unsubscribe();
        this.restoreSub?.unsubscribe();
    }

    /** `delta` 1 is older, -1 newer. In Compare both sides move, so each step shows the next change. */
    step(delta: 1 | -1): void {
        if (this.loading || this.restoring) { return; }
        if (this.mode === 'view') {
            this.choose(this.shown + delta);
            return;
        }
        this.pick(this.left + delta, this.right + delta);
    }

    /** Shows version `index` in View: 0 is the file as it is now. */
    choose(index: number): void {
        if (index < 0) { return; }
        if (index >= this.versions.length) {
            this.loadOlder(() => this.choose(index));
            return;
        }
        this.confirming = null;
        this.shown = index;
        if (index === this.versions.length - 1) { this.loadOlder(); }
        this.emitView();
    }

    setMode(mode: HistoryBarMode): void {
        if (mode === this.mode || (mode === 'compare' && !this.canCompare)) { return; }
        this.mode = mode;
        this.confirming = null;
        if (mode === 'view') {
            this.emitView();
            return;
        }
        // Previous → this: what the version shown changed.
        const right = Math.min(this.shown, Math.max(0, this.versions.length - 2));
        this.pick(right + 1, right);
    }

    /** Compares version `left` with version `right`, loading older versions first where one is past the list. */
    pick(left: number, right: number): void {
        if (left < 0 || right < 0) { return; }
        if (Math.max(left, right) >= this.versions.length) {
            this.loadOlder(() => {
                if (Math.max(left, right) < this.versions.length) { this.pick(left, right); }
            });
            return;
        }
        this.left = left;
        this.right = right;
        if (Math.max(left, right) === this.versions.length - 1) { this.loadOlder(); }
        this.compare.emit({ left: this.side(left), right: this.side(right) });
    }

    swap(): void {
        [this.left, this.right] = [this.right, this.left];
        this.swapped.emit({ left: this.side(this.left), right: this.side(this.right) });
    }

    /** The viewer showed what the bar last emitted. */
    accepted(): void {
        this.shownByViewer = { mode: this.mode, shown: this.shown, left: this.left, right: this.right };
    }

    /** The viewer kept what it showed (unsaved edits): the bar goes back to naming that. */
    refused(): void {
        ({ mode: this.mode, shown: this.shown, left: this.left, right: this.right } = this.shownByViewer);
        this.confirming = null;
        this.cdr.markForCheck();
    }

    askRestore(status: KnownVersioning | undefined = this.store.peek(this.scope)): void {
        const version = this.versions[this.shown];
        if (!version || this.shown === 0 || this.restoreRefused) { return; }
        this.confirmedFor = status === 'UNKNOWN' ? undefined : status;
        this.confirming = restoreConfirmation(version, this.versions[0], this.confirmedFor, this.item.name, this.versions);
    }

    /**
     * Reads the bucket's versioning again before restoring, as Version history does: suspended since
     * the confirmation, the file as it is now would be overwritten rather than kept, so the
     * confirmation is asked again with what holds now. A read that fails keeps the state it had.
     */
    restore(): void {
        const version = this.versions[this.shown];
        if (!version || this.restoring) { return; }
        this.restoring = true;
        this.problem = null;
        this.restoreSub = this.store.refresh(this.scope).pipe(take(1)).subscribe(fresh => {
            const status = fresh === 'UNKNOWN' ? this.confirmedFor : fresh;
            if (status !== this.confirmedFor) {
                this.restoring = false;
                this.askRestore(status);
                this.confirming = `${VERSIONING_CHANGED} ${this.confirming}`;
                this.cdr.markForCheck();
                return;
            }
            this.restoreNow(version);
        });
    }

    /** Restores `version`, pinned to the current one the bar listed, then shows the file as it now is. */
    private restoreNow(version: ObjectVersion): void {
        const name = this.options[this.shown].label;
        this.restoreSub = this.restorer.restore(this.scope, this.item, version, this.versions[0]).subscribe({
            next: () => {
                this.restoring = false;
                this.confirming = null;
                this.messages.showSuccess(`Restored the ${name} version.`);
                this.shown = 0;
                this.view.emit(null);
                this.loadFirst();
            },
            error: error => {
                this.restoring = false;
                this.confirming = null;
                const conflict = error instanceof WriteConflict || isWriteConflict(error);
                this.problem = conflict
                    ? 'The file was saved since this list was read. The list is read again: choose the version again.'
                    : summarizeError(error, 'The version could not be restored');
                if (conflict) {
                    this.shown = 0;
                    this.view.emit(null);
                    this.loadFirst(true);
                }
                this.cdr.markForCheck();
            },
        });
    }

    backToCurrent(): void {
        if (this.mode === 'compare') { this.mode = 'view'; }
        this.choose(0);
    }

    private emitView(): void {
        const version = this.versions[this.shown];
        if (!version || this.shown === 0) {
            this.view.emit(null);
            return;
        }
        this.view.emit({ version, scope: this.versionScope(version), item: this.itemAt(this.shown) });
    }

    private side(index: number): CompareSide {
        const label = this.options[index].label;
        if (index === 0) { return { scope: this.scope, item: this.itemAt(0), label }; }
        const version = this.versions[index];
        return { scope: this.versionScope(version), item: this.itemAt(index), versionId: version.versionId, label };
    }

    private versionScope(version: ObjectVersion): ConnectionScope {
        return { ...this.scope, version: { key: this.item.id, versionId: version.versionId, label: OLDER_VERSION_LABEL } };
    }

    /** The row as it was at version `index`, so the viewer and the compare card say its size and date. */
    private itemAt(index: number): ExplorerItem {
        const version = this.versions[index];
        if (!version) { return this.item; }
        const at = { ...this.item, size: version.size, lastModified: version.lastModified };
        return index === 0 ? at : { ...at, permission: 'READ' };
    }

    /** View, and Compare once there are two versions to compare. A field, so a pass draws the same array. */
    private modesNow(): Array<{ label: string; value: HistoryBarMode; disabled: boolean }> {
        return [
            { label: 'View', value: 'view', disabled: false },
            { label: 'Compare', value: 'compare', disabled: !this.canCompare },
        ];
    }

    private loadFirst(keepProblem = false): void {
        const pager = this.pager;
        if (!pager) { return; }
        this.loading = true;
        if (!keepProblem) { this.problem = null; }
        this.loadingSub?.unsubscribe();
        this.loadingSub = pager.first().subscribe({
            next: versions => this.listed(versions),
            error: error => this.failed(error),
        });
    }

    private loadOlder(then?: () => void): void {
        const pager = this.pager;
        if (!pager || pager.complete || this.loading) { return; }
        this.loading = true;
        this.loadingSub = pager.older().subscribe({
            next: versions => {
                this.listed(versions);
                then?.();
            },
            error: error => this.failed(error),
        });
    }

    private listed(versions: ObjectVersion[]): void {
        this.loading = false;
        // The current file first: a file deleted and written again lists its deletion below it.
        this.versions = versions.filter(version => !version.deleteMarker);
        const names = versionNames(this.versions);
        this.options = this.versions.map((version, index) => ({
            label: index === 0 ? `${versionMoment(version)} · current` : names[index],
            value: index,
        }));
        this.modes = this.modesNow();
        this.cdr.markForCheck();
    }

    private failed(error: unknown): void {
        this.loading = false;
        this.problem = summarizeError(error, 'The history could not be listed');
        this.cdr.markForCheck();
    }
}
