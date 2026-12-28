import { ChangeDetectorRef, Directive, ElementRef, HostListener, NgZone, OnDestroy, OnInit } from '@angular/core';
import { DynamicDialogConfig } from 'primeng/dynamicdialog';
import { ZIndexUtils } from 'primeng/utils';
import { merge, Observable, skip, Subject, takeUntil } from 'rxjs';
import { ProgressGroup } from '../progress-groups';
import { attachPanelSlot } from '../background-panel-slot';
import { BackgroundPanelSlotsService } from '../background-panel-slots.service';
import { PanelRedraw } from './panel-redraw';
import { PanelFile, PanelFolder, PanelOverall } from './progress-panel.component';

/** What a host works out on each redraw, beyond the fields it sets itself. */
export interface PanelState {
    title: string;
    running: boolean;
}

/**
 * The dialog side of a progress panel, shared by uploads and transfers: it redraws through a
 * PanelRedraw, so a byte reading is drawn outside the Angular zone and checks this view alone;
 * it retitles the dialog, inside the zone and only when the title changes; it reads the outcome
 * out once; and it owns Esc and the background slot.
 */
@Directive()
export abstract class ProgressPanelHost implements OnInit, OnDestroy {
    frame = 0;
    overall: PanelOverall | null = null;
    groups: ProgressGroup<PanelFile, PanelFolder>[] = [];
    showList = true;
    closeLabel = 'Close';
    retryableCount = 0;
    announcement = '';
    showBytes = true;
    showDestinations = false;
    readonly collapsible: boolean;

    /** How many places the rows go to, worked out when they change and handed to the title. */
    protected places = 1;
    protected readonly destroyed$ = new Subject<void>();
    private readonly closeRequestHandler: () => void;
    private readonly redraw: PanelRedraw;
    /** Rows changed shape since the last redraw, so the groups are worked out again. */
    private regroup = true;
    private wasRunning = false;

    protected constructor(protected readonly dynamicDialogConfig: DynamicDialogConfig,
                          private readonly hostElement: ElementRef,
                          private readonly slots: BackgroundPanelSlotsService,
                          private readonly changes: ChangeDetectorRef,
                          protected readonly zone: NgZone,
                          private readonly slotLabel: string) {
        this.closeRequestHandler = dynamicDialogConfig.data.onCloseRequest;
        this.collapsible = !!dynamicDialogConfig.data.collapsible;
        this.redraw = new PanelRedraw(zone, () => this.draw(), dynamicDialogConfig.data.redrawClock);
    }

    /** Streams that replay their rows and emit when a row comes, goes or settles. */
    protected abstract rowChanges(): Observable<unknown>[];

    /** Byte readings: they change numbers, never which group a row is in. */
    protected abstract byteReadings(): Observable<unknown>;

    /** Sets the bindings; `regroup` says the groups need working out again. */
    protected abstract refresh(regroup: boolean): PanelState;

    protected abstract retryFailed(): void;

    ngOnInit() {
        // skip(1): the streams replay their current rows, which the draw below already shows.
        merge(...this.rowChanges().map(changes => changes.pipe(skip(1))))
            .pipe(takeUntil(this.destroyed$))
            .subscribe(() => {
                this.regroup = true;
                this.redraw.request();
            });
        this.byteReadings().pipe(takeUntil(this.destroyed$)).subscribe(() => this.redraw.request());
        // The first frame is drawn now, not on the next animation frame: a panel that opens
        // empty and fills a frame later flickers.
        this.draw(true);
        attachPanelSlot(this.hostElement, this.slots, this.destroyed$, this.slotLabel);
    }

    ngOnDestroy() {
        this.redraw.stop();
        this.destroyed$.next();
        this.destroyed$.complete();
    }

    /**
     * Works out everything the panel shows, then checks this view and nothing above it.
     * `first` is the draw made while the dialog itself is first checked: a title written then is
     * one the dialog has already drawn, so it waits for the next frame instead.
     */
    draw(first = false): void {
        const regroup = this.regroup;
        this.regroup = false;
        const { title, running } = this.refresh(regroup);
        // Emptied when work starts, so a finish worded like the last one is still a change
        // and is read out again.
        if (running && !this.wasRunning) {
            this.announcement = '';
        } else if (this.wasRunning && !running) {
            this.announcement = title;
        }
        this.wasRunning = running;
        this.frame++;
        this.changes.detectChanges();
        // PrimeNG draws the header outside this view, so it changes inside the zone, and only
        // when it says something new. The opener passes the title it opens with, so this is
        // normally nothing on the first draw.
        if (this.dynamicDialogConfig.header !== title) {
            if (first) {
                this.redraw.request();
            } else {
                this.zone.run(() => this.dynamicDialogConfig.header = title);
            }
        }
    }

    // A control the panel drew from an out-of-zone redraw listens outside the zone, and what
    // Retry or Stop sets off (a backend call, a confirmation dialog) needs to run inside it.
    retry(): void {
        this.zone.run(() => this.retryFailed());
    }

    onCloseButtonClick(): void {
        this.zone.run(() => this.closeRequestHandler());
    }

    /**
     * Document-scoped because the dialog container is an ancestor of this host, so
     * keydowns delivered to it never reach a host-scoped listener. Two bindings because
     * Angular matches key modifiers exactly: `keydown.escape` alone never fires for Shift+Esc.
     */
    @HostListener('document:keydown.escape')
    @HostListener('document:keydown.shift.escape')
    onEscape(): void {
        if (!this.isTopmostOverlay()) {
            return;
        }
        this.closeRequestHandler();
    }

    /**
     * Act only when this panel is the topmost overlay, as PrimeNG's own dialog Esc does, so
     * Esc aimed at a prompt stacked above it does not also dismiss the panel behind. Fails
     * open with no `.p-dialog` ancestor: there is nothing to compare against.
     */
    private isTopmostOverlay(): boolean {
        const container: HTMLElement | null = this.hostElement.nativeElement.closest('.p-dialog');
        if (!container) {
            return true;
        }
        return parseInt(container.style.zIndex, 10) === ZIndexUtils.getCurrent();
    }
}
