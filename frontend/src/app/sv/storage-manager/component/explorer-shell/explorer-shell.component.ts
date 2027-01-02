import { Location } from '@angular/common';
import { Component, DestroyRef, ElementRef, NgZone, OnDestroy, OnInit, TemplateRef, ViewChild, ChangeDetectionStrategy } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import { from, switchMap } from 'rxjs';
import { S3StateService } from '../../service/s3-state.service';
import { ExplorerView } from '../file-explorer/file-explorer-types';
import { ConnectionScope } from '../../common/connection-scope';
import { AnalyticsService } from '../../../../service/analytics.service';
import { ServerFeatures } from '../../../../service/server-config/server-features.service';
import { LayoutService } from '../../../../layout/service/app.layout.service';
import { ExplorerToolbarSlotRegistry } from '../../service/explorer-toolbar-slot-registry.service';
import { ExplorerPane, ExplorerPanesService, MIN_PANE_WIDTH, NewPaneRoom } from '../../service/explorer-panes.service';
import { dragWeights, toShares, widthsWithNewPane } from './pane-weights';
import { NewBucketOffers } from '../../service/new-bucket-offers';
import { AssistantSheet } from '../../../assistant/assistant-sheet.service';

const PANE_NUDGE = 32;

// Home and End are a drag past either stop, which dragWeights clamps to the stop.
const GUTTER_STEPS: Record<string, number> = {
    ArrowLeft: -PANE_NUDGE,
    ArrowRight: PANE_NUDGE,
    Home: -Infinity,
    End: Infinity,
};

// Must match `.pane-gutter { flex-basis }` in explorer-shell.component.scss: the
// gutter sits outside both panes' border boxes, so the cap has to count it.
const PANE_GUTTER = 7;

@Component({
    selector: 'app-explorer-shell',
    templateUrl: './explorer-shell.component.html',
    styleUrls: ['./explorer-shell.component.scss'],
    standalone: false,
    changeDetection: ChangeDetectionStrategy.Eager,
    providers: [NewBucketOffers, AssistantSheet],
})
export class ExplorerShellComponent implements OnInit, OnDestroy {

    // tooltip text is deliberately distinct from label: label also drives
    // p-selectButton's built-in aria-label, and the icon-only buttons need a
    // shorter on-hover hint than that value reads naturally as.
    //
    // No `icon` field: the template picks the glyph off `value`, because only one
    // of the two is a PrimeIcon. See the comment there.
    viewOptions = [
        { label: 'Tree table', value: 'tree-table' as ExplorerView, tooltip: 'Tree view' },
        { label: 'Explorer', value: 'explorer' as ExplorerView, tooltip: 'Explorer view' },
    ];

    activeView: ExplorerView = 'tree-table';

    isNarrow = false;

    toolbarTemplate: TemplateRef<void> | null = null;

    selectionCount = 0;

    paneRowReady = false;

    private observer?: ResizeObserver;

    private rowWidth: number | null = null;

    private rowElement: HTMLElement | null = null;

    private destroyed = false;

    private openedNarrow: boolean | null = null;

    @ViewChild('paneRow') set paneRow(row: ElementRef<HTMLElement> | undefined) {
        this.observer?.disconnect();
        this.rowElement = row?.nativeElement ?? null;
        if (!row) {
            return;
        }
        // ResizeObserver is not zone-patched here (bare zone.js, no
        // zone-patch-resize-observer), so the callback lands outside Angular.
        this.observer = new ResizeObserver(entries => {
            this.rowWidth = entries[0].contentRect.width;
            this.zone.run(() => this.applyCap());
        });
        this.observer.observe(row.nativeElement);
    }

    constructor(private state: S3StateService,
                private analytics: AnalyticsService,
                private layout: LayoutService,
                private route: ActivatedRoute,
                private router: Router,
                private location: Location,
                // Public: read directly by the template.
                public panes: ExplorerPanesService,
                private registry: ExplorerToolbarSlotRegistry,
                private host: ElementRef<HTMLElement>,
                private zone: NgZone,
                private destroyRef: DestroyRef,
                private serverFeatures: ServerFeatures,
                // Public: read directly by the template.
                public sheet: AssistantSheet) {
        // Held by the service, since a pane is also added from outside the shell (`showAt`).
        this.panes.roomForNewPane = () => this.roomForNewPane();
        // Closed on a phone, by its arrow or by Back, the focus goes back to the button that opens it, once it is drawn.
        this.sheet.closedNarrow = () => setTimeout(() => this.host.nativeElement
            .querySelector<HTMLElement>('[data-testid="assistant-strip-toggle"]')?.focus());
    }

    /** Whether the toolbar offers the assistant: read at each check, as the server's answer can change. */
    get assistantShown(): boolean {
        return this.serverFeatures.shown('assistant');
    }

    /** The assistant's panel is kept once opened (`AssistantSheet.opened`), so closing and reopening it keeps the conversation. */
    get assistantOpen(): boolean {
        return this.sheet.mode() === 'open';
    }

    /** On a phone the sheet covers the explorer, which takes no focus or touch under it. */
    get sheetCovers(): boolean {
        return this.isNarrow && this.assistantShown && this.assistantOpen;
    }

    /** On a phone the status strip opens the assistant, or returns to it from a peek. */
    get stripOffersAssistant(): boolean {
        return this.isNarrow && this.assistantShown;
    }

    toggleAssistant(): void {
        this.sheet.toggle();
    }

    // Decided once, at mount: a shell opened narrow starts on the tree-table and no
    // later resize replaces it. Only onViewChange clears the forcing.
    get renderedView(): ExplorerView {
        return this.openedNarrow ? 'tree-table' : this.activeView;
    }

    // Below 768px there is no toolbar row at all.
    get shellHostsSelector(): boolean {
        return this.renderedView === 'tree-table' && !this.isNarrow;
    }

    get focusedDescriptor(): ConnectionScope | null {
        return this.panes.panes.find(pane => pane.id === this.panes.focusedId)?.storageDescriptor ?? null;
    }

    onFocusedBucketSelect(sd: ConnectionScope): void {
        this.panes.setDescriptor(this.panes.focusedId, sd);
    }

    paneId(_index: number, pane: ExplorerPane): string {
        return pane.id;
    }

    ngOnInit(): void {
        // The one way a connection is opened here: the connections list navigates with
        // ?open=, and openConnectionRedirectGuard rewrites older path links into it.
        const openedConnectionId = this.route.snapshot.queryParamMap.get('open');

        this.destroyRef.onDestroy(() => this.destroyed = true);

        void this.panes.whenHydrated.then(() => {
            // On a dead shell this would replace the saved workspace with one pane and
            // rewrite the URL of whatever page the user moved on to.
            if (this.destroyed) {
                return;
            }
            if (openedConnectionId) {
                this.panes.replaceWith(openedConnectionId);
                // Query-only and on this route entry, so the shell is not rebuilt and
                // its guard does not run a second time.
                void this.router.navigate([], {
                    relativeTo: this.route,
                    queryParams: { open: null },
                    queryParamsHandling: 'merge',
                    replaceUrl: true,
                })
                    .catch(() => false)
                    .then(() => {
                        if (!this.destroyed) {
                            this.openPaneRow();
                        }
                    });
                return;
            }
            this.openPaneRow();
        });

        // S3StateService serves reads from an in-memory snapshot that is hydrated
        // asynchronously from the KeyValueStorage seam, so getActiveView() only
        // returns the persisted choice after whenReady() settles — reading it
        // synchronously here would pin every reload to the default view.
        // Gated the same way BucketSelectorComponent gates its state reads, and torn
        // down on destroy so a late resolve cannot assign a view after this shell is gone.
        from(this.state.whenReady())
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe(() => {
                this.readActiveView();
                this.applyCap();
            });

        // A view saved elsewhere while this shell is up: `FolderOpener` turns to the Explorer view to show a folder.
        this.state.activeView$
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe(view => {
                if (view === this.renderedView) return;
                this.openedNarrow = false;
                this.activeView = view;
                this.applyCap();
            });

        this.layout.isNarrow$
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe(isNarrow => {
                this.isNarrow = isNarrow;
                this.sheet.setNarrow(isNarrow);
                // Null-until-sampled on purpose: `??=` here would re-arm the forcing
                // on every resize after a manual toggle, re-introducing the swap.
                if (this.openedNarrow === null) {
                    this.openedNarrow = isNarrow;
                }
                this.applyCap();
            });
        // After the width is known: a reload onto a peek entry peeks only on a phone.
        this.sheet.attach();

        // Held in a field rather than piped into the outlet with `async`: that
        // form re-creates the embedded view on change detection, and the churn
        // tore down the bucket dropdown's overlay mid-interaction.
        this.panes.focusedId$
            .pipe(switchMap(id => this.registry.templateFor(id)), takeUntilDestroyed(this.destroyRef))
            .subscribe(template => this.toolbarTemplate = template);

        // Selection belongs to a pane just like its toolbar actions. The bottom
        // status strip follows focus so a multi-pane workspace never reports a
        // count for a pane whose actions are not currently in the toolbar.
        this.panes.focusedId$
            .pipe(switchMap(id => this.registry.selectionCountFor(id)), takeUntilDestroyed(this.destroyRef))
            .subscribe(count => this.selectionCount = count);
    }

    closePane(id: string): void {
        this.panes.remove(id);
        this.applyCap();
    }

    addPane(): void {
        const before = this.panes.panes.length;
        this.panes.add();
        // A ?path left from single-pane browsing is nobody's now, and a cold start
        // would restore it over the folder the surviving pane actually ended on.
        if (before === 1 && this.panes.panes.length > 1) {
            this.location.replaceState('/s3-explorer');
        }
        this.applyCap();
    }

    /**
     * A file list fills its pane, so the last pane may hold more room than its columns need. A new
     * pane takes that and the others stay as they are. A list that needs its whole pane spares none.
     */
    private roomForNewPane(): NewPaneRoom | null {
        const elements = Array.from(this.rowElement?.querySelectorAll<HTMLElement>('app-explorer-pane') ?? []);
        const last = elements[elements.length - 1];
        const list = last?.querySelector<HTMLElement>('app-file-list');
        if (!list || elements.length !== this.panes.panes.length) {
            return null;
        }
        const widths = elements.map(element => element.getBoundingClientRect().width);
        const at = widths.length - 1;
        // A pixel over: the shares round, and a list given less than its columns need cuts them.
        const box = list.getBoundingClientRect();
        const needed = Math.min(Number(list.dataset['neededWidth']) || box.width, box.width);
        const used = Math.ceil(box.left - last.getBoundingClientRect().left + needed) + 1;
        const next = widthsWithNewPane(widths, used, MIN_PANE_WIDTH, PANE_GUTTER);
        return next && { weights: toShares(next), narrowed: widths[at] / next[at] };
    }

    /**
     * A pane's share as its flex-grow. Scaled up because flex hands out only part of the row while
     * the grow factors sum to less than 1, which one pane left with a share of 0.86 does.
     */
    growOf(pane: ExplorerPane): number {
        return (pane.weight ?? 1) * 100;
    }

    /** The gutter's siblings are the two panes it divides, so no ViewChildren query
     *  is needed to find them. */
    startPaneDrag(event: PointerEvent, index: number): void {
        // A right-click's pointerup is swallowed by the context menu, which would leave
        // the move listener live and bare mouse movement still resizing.
        if (event.button !== 0 || !event.isPrimary) {
            return;
        }
        const gutter = event.currentTarget as HTMLElement;
        const leftEl = gutter.previousElementSibling as HTMLElement | null;
        const rightEl = gutter.nextElementSibling as HTMLElement | null;
        const rendered = this.panes.renderedPanes;
        const left = rendered[index - 1];
        const right = rendered[index];
        if (!leftEl || !rightEl || !left || !right) {
            return;
        }

        const startX = event.clientX;
        const leftSide = { width: leftEl.getBoundingClientRect().width, weight: left.weight ?? 1 };
        const rightSide = { width: rightEl.getBoundingClientRect().width, weight: right.weight ?? 1 };

        gutter.setPointerCapture(event.pointerId);
        gutter.classList.add('dragging');
        event.preventDefault();

        const move = (e: PointerEvent) => {
            const next = dragWeights(leftSide, rightSide, e.clientX - startX, MIN_PANE_WIDTH);
            this.panes.setWeights(
                [{ id: left.id, weight: next.left }, { id: right.id, weight: next.right }], false);
        };
        const end = (e: PointerEvent) => {
            gutter.classList.remove('dragging');
            gutter.releasePointerCapture(e.pointerId);
            gutter.removeEventListener('pointermove', move);
            gutter.removeEventListener('pointerup', end);
            gutter.removeEventListener('pointercancel', end);
            // Read the live panes, not the objects captured above: setWeights replaces
            // list entries rather than mutating them, so those still hold old shares.
            const now = this.panes.panes;
            this.panes.setWeights([
                { id: left.id, weight: now.find(p => p.id === left.id)?.weight ?? 1 },
                { id: right.id, weight: now.find(p => p.id === right.id)?.weight ?? 1 },
            ], true);
        };
        gutter.addEventListener('pointermove', move);
        gutter.addEventListener('pointerup', end);
        gutter.addEventListener('pointercancel', end);
    }

    /** The separator's value: the left pane's share of the two it divides, in percent. */
    gutterValue(index: number): number {
        const rendered = this.panes.renderedPanes;
        const left = rendered[index - 1]?.weight ?? 1;
        const right = rendered[index]?.weight ?? 1;
        return Math.round(100 * left / (left + right));
    }

    /** Keyboard has no drag distance, so it nudges by a fixed step through the same
     *  arithmetic — the clamp must not be written twice. Home and End go to the stops. */
    onGutterKey(event: KeyboardEvent, index: number): void {
        const step = GUTTER_STEPS[event.key] ?? 0;
        if (!step) {
            return;
        }
        const gutter = event.currentTarget as HTMLElement;
        const leftEl = gutter.previousElementSibling as HTMLElement | null;
        const rightEl = gutter.nextElementSibling as HTMLElement | null;
        const rendered = this.panes.renderedPanes;
        const left = rendered[index - 1];
        const right = rendered[index];
        if (!leftEl || !rightEl || !left || !right) {
            return;
        }
        event.preventDefault();
        const next = dragWeights(
            { width: leftEl.getBoundingClientRect().width, weight: left.weight ?? 1 },
            { width: rightEl.getBoundingClientRect().width, weight: right.weight ?? 1 },
            step, MIN_PANE_WIDTH);
        this.panes.setWeights(
            [{ id: left.id, weight: next.left }, { id: right.id, weight: next.right }], true);
    }

    // The observer only lands a frame after the row renders, and a first render capped
    // to one pane creates and destroys the shell's bucket selector.
    private openPaneRow(): void {
        this.seedRowWidth();
        // On a re-mount this runs ahead of the whenReady subscription, and capping on the
        // default view would move focus off the restored pane for good.
        this.readActiveView();
        this.paneRowReady = true;
        this.applyCap();
    }

    private readActiveView(): void {
        this.activeView = this.state.getActiveView() ?? this.defaultView();
    }

    // The screen decides what a first-time user gets; the window width decides what is
    // rendered. A phone fails both, a narrow window on a desktop only the second.
    private defaultView(): ExplorerView {
        return this.layout.isPhone ? 'tree-table' : 'explorer';
    }

    // A zero here is a host that is not laid out yet, not a measurement; the
    // observer is the authority once the row exists.
    private seedRowWidth(): void {
        const width = this.host.nativeElement.getBoundingClientRect().width;
        if (width > 0) {
            this.rowWidth = width;
        }
    }

    // Tree-table is single-pane until a later stage. In the Explorer the width
    // can stop another pane being added, but never culls one the user has open.
    private applyCap(): void {
        if (this.rowWidth === null) {
            return;
        }
        this.panes.setMaxPanes(this.renderedView === 'tree-table'
            ? 1
            : Math.max(this.panes.panes.length,
                Math.floor((this.rowWidth + PANE_GUTTER) / (MIN_PANE_WIDTH + PANE_GUTTER))));
    }

    ngOnDestroy(): void {
        this.observer?.disconnect();
        this.panes.roomForNewPane = () => null;
    }

    onViewChange(view: ExplorerView): void {
        if (!view) { return; }
        this.openedNarrow = false;
        this.activeView = view;
        this.applyCap();
        this.state.saveActiveView(view);
        this.analytics.trackExplorerViewSelected(view);
    }
}
