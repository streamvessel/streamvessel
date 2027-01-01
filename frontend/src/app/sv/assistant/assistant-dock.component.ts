import {
    afterNextRender, ChangeDetectionStrategy, ChangeDetectorRef, Component, ComponentRef, createNgModule, DestroyRef, DoCheck,
    ElementRef, EventEmitter, Injector, Input, NgModuleRef, NgZone, OnInit, Optional, Output, ViewChild, ViewContainerRef,
} from '@angular/core';
import { FocusTrap, FocusTrapFactory } from '@angular/cdk/a11y';
import { KeyValueStorage } from '../../service/runtime/key-value-storage';
import { AssistantSheet } from './assistant-sheet.service';
import type { AssistantPanelView } from './assistant-panel-entry';
import { loadAssistantPanel } from './load-assistant-panel';
import { ResizeEdgeDirective } from './resize-edge.directive';

/** The width the user dragged the dock to, in pixels; none means the default. */
export const ASSISTANT_DOCK_WIDTH_KEY = 'assistant_dock_width';

/** Small and eager: the panel and its chat come from `import()` the first time it opens. */
@Component({
    selector: 'app-assistant-dock',
    templateUrl: './assistant-dock.component.html',
    styleUrl: './assistant-dock.component.scss',
    host: { 'data-testid': 'assistant-dock' },
    changeDetection: ChangeDetectionStrategy.OnPush,
    standalone: false,
})
export class AssistantDockComponent implements OnInit, DoCheck {
    /** Closed, the dock stays (and keeps the conversation) but no longer follows the explorer. */
    @Input() open = true;
    /** The tree-table shows a bucket from its root: it has no folder on screen. */
    @Input() treeTable = false;
    @Output() closeRequested = new EventEmitter<void>();
    @ViewChild('panelHost', { read: ViewContainerRef, static: true }) panelHost: ViewContainerRef;
    @ViewChild(ResizeEdgeDirective, { static: true }) private edge: ResizeEdgeDirective;

    /** Room for the transcript and its input; most of the window, so the panes keep a strip. */
    readonly minWidth = 288;
    /** The stylesheet's `max-width: 70vw` holds it there as the window narrows; this stops a drag at it. */
    readonly maxWidth = () => window.innerWidth * 0.7;
    readonly host: HTMLElement;

    loading = true;
    failed = false;
    private destroyed = false;
    private panelRef: ComponentRef<AssistantPanelView> | null = null;
    private moduleRef: NgModuleRef<unknown> | null = null;
    /** Open on a phone: a sheet over the page, which holds the focus and follows the keyboard. */
    private asSheet = false;
    private trap: FocusTrap | null = null;
    private stopFitting: (() => void) | null = null;

    constructor(private injector: Injector,
                private cdr: ChangeDetectorRef,
                private storage: KeyValueStorage,
                private focusTraps: FocusTrapFactory,
                private zone: NgZone,
                // The explorer shell's; absent where the dock is made alone.
                @Optional() protected sheet: AssistantSheet | null,
                el: ElementRef<HTMLElement>,
                destroyRef: DestroyRef) {
        this.host = el.nativeElement;
        destroyRef.onDestroy(() => {
            this.destroyed = true;
            this.beSheet(false);
            // The panel first, so it can stop a run; then its module, whose DestroyRef callbacks run.
            this.panelRef?.destroy();
            this.moduleRef?.destroy();
        });
    }

    /** Checked with the explorer, so the panel's context line follows it. */
    ngDoCheck(): void {
        if (this.open) this.panelRef?.instance.sampleExplorer(this.treeTable);
        const asSheet = this.open && !!this.sheet?.narrow();
        if (asSheet !== this.asSheet) this.beSheet(asSheet);
    }

    /**
     * As a sheet the dock is a dialog that keeps the focus, and its height is the visual viewport's,
     * which the keyboard shrinks on iOS and Android alike; its top follows the viewport's offset,
     * as either browser may pan to show the focused input. Opening reads the heading, not the input,
     * whose keyboard would cover the transcript.
     */
    private beSheet(asSheet: boolean): void {
        this.asSheet = asSheet;
        const host = this.host;
        this.trap?.destroy();
        this.trap = null;
        this.stopFitting?.();
        this.stopFitting = null;
        if (!asSheet) {
            host.removeAttribute('role');
            host.removeAttribute('aria-label');
            host.style.removeProperty('--sv-sheet-height');
            host.style.removeProperty('--sv-sheet-top');
            return;
        }
        host.setAttribute('role', 'dialog');
        host.setAttribute('aria-label', 'Assistant');
        this.trap = this.focusTraps.create(host);
        const viewport = typeof window !== 'undefined' ? window.visualViewport : null;
        if (viewport) {
            const fit = () => {
                host.style.setProperty('--sv-sheet-height', `${viewport.height}px`);
                host.style.setProperty('--sv-sheet-top', `${viewport.offsetTop}px`);
            };
            fit();
            this.zone.runOutsideAngular(() => {
                viewport.addEventListener('resize', fit);
                viewport.addEventListener('scroll', fit);
            });
            this.stopFitting = () => {
                viewport.removeEventListener('resize', fit);
                viewport.removeEventListener('scroll', fit);
            };
        }
        afterNextRender(() => this.focusHeading(), { injector: this.injector });
    }

    private focusHeading(): void {
        if (!this.asSheet) return;
        (this.host.querySelector<HTMLElement>('[data-sheet-heading]:not([hidden])')
            ?? this.host.querySelector<HTMLElement>('[data-dock-heading]'))?.focus();
    }

    ngOnInit(): void {
        void this.load();
        void this.storage.get<number>(ASSISTANT_DOCK_WIDTH_KEY).then(width => {
            if (typeof width === 'number') this.edge.apply(width);
        });
    }

    keepWidth(width: number): void {
        void this.storage.set(ASSISTANT_DOCK_WIDTH_KEY, width);
    }

    resetWidth(): void {
        this.host.style.flexBasis = '';
        void this.storage.remove(ASSISTANT_DOCK_WIDTH_KEY);
    }

    async load(): Promise<void> {
        this.loading = true;
        this.failed = false;
        this.cdr.markForCheck();
        try {
            const entry = await loadAssistantPanel();
            if (this.destroyed || this.panelRef) return;
            this.moduleRef = createNgModule(entry.module, this.injector);
            this.panelRef = this.panelHost.createComponent(entry.panel, { ngModuleRef: this.moduleRef });
            // The panel's head replaces the dock's on a phone, with its own heading.
            if (this.asSheet) afterNextRender(() => this.focusHeading(), { injector: this.injector });
        } catch (error) {
            console.error('The assistant did not load', error);
            this.failed = true;
        }
        this.loading = false;
        this.cdr.markForCheck();
    }
}
