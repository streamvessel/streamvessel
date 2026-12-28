import {
    ChangeDetectionStrategy,
    ChangeDetectorRef,
    Component,
    EventEmitter,
    HostListener,
    Inject,
    Input,
    OnChanges,
    OnDestroy,
    Output,
    SimpleChanges,
} from '@angular/core';
import { BehaviorSubject, Observable, Subject, combineLatest, of } from 'rxjs';
import { map, shareReplay, skip, switchMap, takeUntil } from 'rxjs/operators';
import { BucketSearchService } from './bucket-search.service';
import {
    LocateRequest,
    MAX_DISPLAYED_MATCHES,
    MatchOptions,
    ScanStatus,
    SearchCacheEntry,
    SearchScope,
} from './types';
import { S3Object } from '../service/dto/s3-object';
import { ConnectionScope, scopeRoot, toRelativeKey, sameStorage } from '../common/connection-scope';
import { ItemMenuEvent } from '../component/item-menu/ItemMenuEvent';
import { ExplorerItem, parentOf } from '../common/explorer-item';
import { ExplorerChange } from '../common/explorer-change';
import { getFileExtension } from '../common/key-path';
import { DeleteObjectService } from '../file-actions/delete-object/delete-object.service';
import { ActionOverlayService } from '../file-actions/action-overlay.service';

@Component({
    selector: 'app-bucket-search-dialog',
    templateUrl: './bucket-search-dialog.component.html',
    styleUrls: ['./bucket-search-dialog.component.scss'],
    changeDetection: ChangeDetectionStrategy.OnPush,
    standalone: false
})
export class BucketSearchDialogComponent implements OnChanges, OnDestroy {
    @Input() visible = false;
    @Input() scope: SearchScope | null = null;
    @Output() visibleChange = new EventEmitter<boolean>();
    @Output() locate = new EventEmitter<LocateRequest>();
    @Output() deletionsCommitted = new EventEmitter<void>();
    readonly itemMenuRequests = new Subject<ItemMenuEvent>();

    // Local input model — what the user is typing. NOT a stream; doesn't drive search.
    inputValue = '';

    // submittedQuery$ is what actually drives the search. `null` means the user has
    // not pressed Find yet, so the dialog stays in its empty prompt state and no
    // scan is started. A string (including '') means an active search.
    readonly submittedQuery$ = new BehaviorSubject<string | null>(null);

    readonly matchOptions$ = new BehaviorSubject<MatchOptions>({ matchFullPath: false, wildcards: false });
    readonly currentScope$ = new BehaviorSubject<SearchScope | null>(null);
    readonly displayedCount$: BehaviorSubject<number>;

    readonly hasSearched$: Observable<boolean>;
    readonly entry$: Observable<SearchCacheEntry | null>;
    readonly allMatches$: Observable<S3Object[] | null>;
    readonly results$: Observable<S3Object[]>;
    readonly deletedKeys$ = new BehaviorSubject<Set<string>>(new Set<string>());
    private sessionDeleted = false;

    hiddenForAction = false;
    private overlayBaseline = 0;
    isMobile = false;
    itemSize = 34;
    private readonly DESKTOP_ITEM_SIZE = 34;
    private readonly MOBILE_ITEM_SIZE = 64;
    private readonly MOBILE_BREAKPOINT_PX = 768;
    private resizeRaf: number | null = null;

    private readonly destroy$ = new Subject<void>();

    constructor(
        private readonly service: BucketSearchService,
        @Inject(MAX_DISPLAYED_MATCHES) readonly maxDisplayedMatches: number,
        private readonly cd: ChangeDetectorRef,
        private readonly deleteService: DeleteObjectService,
        private readonly actionOverlay: ActionOverlayService,
    ) {
        this.displayedCount$ = new BehaviorSubject<number>(this.maxDisplayedMatches);

        this.hasSearched$ = this.submittedQuery$.pipe(map(q => q !== null));

        // Only fetch when the user has actually pressed Find at least once for this scope.
        // shareReplay multicasts to every template consumer (entry$, allMatches$,
        // results$ all subscribe), so the number of | async pipes can't drive extra
        // fetch()/scan calls. refCount:true tears the source down when the dialog
        // closes (all subscribers gone) and re-subscribes on reopen, so no stale
        // entry leaks across opens. Refresh still re-scans: invalidateScope() +
        // currentScope$.next() re-emit through the live combineLatest/switchMap
        // *above* this operator, switching to a fresh fetch().
        this.entry$ = combineLatest([this.currentScope$, this.hasSearched$]).pipe(
            switchMap(([scope, has]) =>
                scope && has ? this.service.fetch(scope) : of(null),
            ),
            shareReplay({ bufferSize: 1, refCount: true }),
        );

        this.allMatches$ = combineLatest([this.entry$, this.submittedQuery$, this.matchOptions$, this.deletedKeys$]).pipe(
            map(([entry, q, opts, deleted]) => {
                if (!(entry && q !== null)) return null;
                const matches = this.service.filter(entry, q, opts);
                return deleted.size ? matches.filter(o => !deleted.has(o.key)) : matches;
            }),
        );

        this.results$ = combineLatest([this.allMatches$, this.displayedCount$]).pipe(
            map(([all, n]) => all === null ? [] : all.slice(0, n)),
        );

        // Reset displayed-slice when match options change (a re-Find is required
        // for query changes to take effect, so query changes don't need a reset).
        this.matchOptions$
            .pipe(skip(1), takeUntil(this.destroy$))
            .subscribe(() => this.displayedCount$.next(this.maxDisplayedMatches));

        // The delete's own changes$: a move or rename also arrives somewhere, which only a re-scan shows.
        this.deleteService.changes$
            .pipe(takeUntil(this.destroy$))
            .subscribe(change => this.onDeleteChange(change));

        // Hide only for overlays opened AFTER this dialog opened — i.e. ones
        // launched from a search-result action. Overlays already open when the
        // dialog opens (e.g. a non-modal viewer launched from the explorer) are
        // below the baseline and must not suppress the search dialog.
        this.actionOverlay.openCount$
            .pipe(takeUntil(this.destroy$))
            .subscribe(count => {
                this.hiddenForAction = count > this.overlayBaseline;
                this.cd.markForCheck();
            });

        this.updateLayout();
    }

    ngOnChanges(changes: SimpleChanges): void {
        if (changes['visible']) {
            const v = changes['visible'].currentValue;
            const prev = changes['visible'].previousValue;
            if (v && !prev) {
                this.inputValue = '';
                this.submittedQuery$.next(null);
                this.matchOptions$.next({ matchFullPath: false, wildcards: false });
                this.displayedCount$.next(this.maxDisplayedMatches);
                this.currentScope$.next(this.scope);
                this.deletedKeys$.next(new Set<string>());
                this.sessionDeleted = false;
                // Baseline the overlay count at open time so only overlays
                // launched afterwards (from search-result actions) hide us.
                this.overlayBaseline = this.actionOverlay.count;
                this.hiddenForAction = false;
            }
            if (!v && prev && this.sessionDeleted) {
                this.deletionsCommitted.emit();
            }
        } else if (changes['scope'] && this.visible) {
            // Only when `visible` didn't also change this cycle — the open
            // handler above already emits currentScope$, so an unguarded second
            // emission here would trigger a redundant entry$ re-subscription.
            this.currentScope$.next(this.scope);
        }
    }

    ngOnDestroy(): void {
        if (this.resizeRaf !== null) {
            cancelAnimationFrame(this.resizeRaf);
            this.resizeRaf = null;
        }
        this.destroy$.next();
        this.destroy$.complete();
    }

    @HostListener('window:resize')
    onWindowResize(): void {
        if (this.resizeRaf !== null) return;
        this.resizeRaf = requestAnimationFrame(() => {
            this.resizeRaf = null;
            this.updateLayout();
        });
    }

    private updateLayout(): void {
        const width = typeof window !== 'undefined' ? window.innerWidth : 1024;
        const mobile = width < this.MOBILE_BREAKPOINT_PX;
        if (mobile !== this.isMobile) {
            this.isMobile = mobile;
            this.itemSize = mobile ? this.MOBILE_ITEM_SIZE : this.DESKTOP_ITEM_SIZE;
            this.cd.markForCheck();
        }
    }

    onInputChange(value: string): void {
        this.inputValue = value ?? '';
    }

    onFind(): void {
        this.displayedCount$.next(this.maxDisplayedMatches);
        this.submittedQuery$.next(this.inputValue);
    }

    onMatchFullPathChange(value: boolean): void {
        this.matchOptions$.next({ ...this.matchOptions$.value, matchFullPath: value });
    }

    onWildcardsChange(value: boolean): void {
        this.matchOptions$.next({ ...this.matchOptions$.value, wildcards: value });
    }

    /** The folder-scope chip's text: relative, because it is shown to a user. */
    get scopeLabel(): string {
        const sd = this.currentScope$.value?.storageDescriptor;
        return sd && this.scope ? toRelativeKey(sd, this.scope.prefix) : '';
    }

    /** The scope root in id-space, which is what "everything in scope" means. */
    get scopeRootId(): string {
        const sd = this.currentScope$.value?.storageDescriptor;
        return sd ? scopeRoot(sd) : '';
    }

    onScopeChange(toEntireBucket: boolean): void {
        const cur = this.currentScope$.value;
        if (!cur) return;
        this.currentScope$.next({
            ...cur,
            // Not a bare '': on a scoped connection that would scan the whole
            // bucket, outside the connection's scope.
            prefix: toEntireBucket ? this.scopeRootId : (this.scope?.prefix ?? ''),
        });
        // Scope change without a prior Find shouldn't start a fetch; if there was
        // an active search, re-fire the SUBMITTED query against the new scope —
        // not whatever is currently typed but not yet submitted.
        if (this.submittedQuery$.value !== null) {
            this.submittedQuery$.next(this.submittedQuery$.value);
        }
    }

    onDialogVisibleChange(v: boolean): void {
        // p-dialog's [visible] is bound truthfully to `visible`, so this fires
        // on (a) real user closes (X button, Escape on the search dialog itself)
        // and (b) Escape keydowns that PrimeNG also routes through THIS dialog's
        // bindDocumentEscapeListener while a foreground overlay is up. The
        // listener is bound once at open (bindGlobalListeners, primeng-dialog
        // 17.18 line 658) without a topmost guard, so Escape pressed inside a
        // confirm or non-modal viewer fires close() here too — emitting
        // visibleChange(false) for a dialog the user wanted to keep open.
        //
        // Suppress while hiddenForAction is true; the foreground overlay owns
        // Escape during action-hide. The guard is safe because in natural
        // usage the search dialog's escape listener is registered before any
        // foreground overlay's, so it fires first while hiddenForAction is
        // still true (the foreground overlay's reject callback clears the
        // flag a moment later).
        if (this.hiddenForAction) return;
        this.visibleChange.emit(v);
    }

    onRowClick(row: S3Object): void {
        this.locate.emit({ bucket: row.bucket, key: row.key });
    }

    onRowKebab(event: MouseEvent, row: S3Object): void {
        event.stopPropagation();   // do not trigger the row-body locate
        const sd = this.currentScope$.value?.storageDescriptor;
        if (!sd) return;
        this.itemMenuRequests.next({
            storageDescriptor: sd,
            browserEvent: event,
            item: this.toItem(sd, row),
            excludeActions: ['createFolder', 'upload', 'rename'],
        });
    }

    /** A result's key is already absolute, so it is the id; displayPath is derived. */
    private toItem(sd: ConnectionScope, row: S3Object): ExplorerItem {
        const name = row.key.split('/').pop() || row.key;
        const key = toRelativeKey(sd, row.key);
        return {
            id: row.key,
            parentId: parentOf(row.key),
            displayPath: key,
            name,
            isFolder: false,
            extension: getFileExtension(name).toLowerCase(),
            size: row.size,
            lastModified: row.lastModified,
            permission: row.permission,
        };
    }

    /** Only a delete that reached the server asks for a re-list on close: one in its Undo window would show the file again. */
    private onDeleteChange({ storage, entry, staged }: ExplorerChange): void {
        if (!entry || !sameStorage(this.currentScope$.value?.storageDescriptor, storage)) return;
        if (entry.gone && !staged) {
            this.sessionDeleted = true;
        }
        const id = entry.row.id;
        if (!!entry.gone === this.deletedKeys$.value.has(id)) return;
        const next = new Set(this.deletedKeys$.value);
        if (entry.gone) {
            next.add(id);
        } else {
            next.delete(id);
        }
        this.deletedKeys$.next(next);
    }

    onLoadMore(): void {
        this.displayedCount$.next(this.displayedCount$.value + this.maxDisplayedMatches);
    }

    onRefresh(): void {
        const cur = this.currentScope$.value;
        if (!cur) return;
        this.service.invalidateScope(cur);
        // Force re-fetch by re-emitting the scope; only does work if hasSearched.
        this.currentScope$.next({ ...cur });
    }

    onContinueScan(remember: boolean): void {
        const cur = this.currentScope$.value;
        if (cur) this.service.continueScan(cur, remember);
    }

    onStopScan(): void {
        const cur = this.currentScope$.value;
        if (cur) this.service.stopScan(cur);
    }

    isAlwaysContinue(): boolean {
        const cur = this.currentScope$.value;
        return cur ? this.service.isAlwaysContinue(cur.storageDescriptor.connectionId) : false;
    }

    onResetAlwaysContinue(): void {
        const cur = this.currentScope$.value;
        if (cur) this.service.resetAlwaysContinue(cur.storageDescriptor.connectionId);
    }

    isScanning(s: ScanStatus): boolean { return s === 'scanning'; }
    isPaused(s: ScanStatus): boolean { return s === 'paused-cost'; }
    isCancelled(s: ScanStatus): boolean { return s === 'cancelled'; }
    isError(s: ScanStatus): boolean { return s === 'error'; }
    isComplete(s: ScanStatus): boolean { return s === 'complete'; }

    fileName(key: string): string {
        return key.split('/').pop() ?? key;
    }

    parentPath(key: string): string {
        const parts = key.split('/');
        parts.pop();
        return parts.length ? parts.join('/') + '/' : '';
    }

    encodeKey(s: string): string {
        return encodeURIComponent(s);
    }

    trackByKey(_index: number, row: S3Object): string {
        return row.key;
    }
}
