import { Component, EventEmitter, HostBinding, HostListener, Input, OnChanges, Output, SimpleChanges, forwardRef, ChangeDetectionStrategy } from '@angular/core';
import { ExplorerNavStateService } from '../../service/explorer-nav-state.service';
import { ExplorerToolbarSlotRegistry } from '../../service/explorer-toolbar-slot-registry.service';
import { ExplorerToolbarSlotService } from '../../service/explorer-toolbar-slot.service';
import { ExplorerPane, PANE_ID } from '../../service/explorer-panes.service';
import { ExplorerView } from '../file-explorer/file-explorer-types';
import { ConnectionScope, sameScopedStorage } from '../../common/connection-scope';
import { NewBucketOffers } from '../../service/new-bucket-offers';

@Component({
    selector: 'app-explorer-pane',
    templateUrl: './explorer-pane.component.html',
    styleUrls: ['./explorer-pane.component.scss'],
    standalone: false,
    changeDetection: ChangeDetectionStrategy.Eager,
    providers: [
        ExplorerNavStateService,
        NewBucketOffers,
        {
            provide: ExplorerToolbarSlotService,
            // Runs when a child first asks, by which time `pane` is bound — so the
            // pane itself must never inject the slot service.
            useFactory: (registry: ExplorerToolbarSlotRegistry, self: ExplorerPaneComponent) =>
                new ExplorerToolbarSlotService(registry, self.pane.id),
            deps: [ExplorerToolbarSlotRegistry, forwardRef(() => ExplorerPaneComponent)],
        },
        {
            provide: PANE_ID,
            useFactory: (self: ExplorerPaneComponent) => self.pane.id,
            deps: [forwardRef(() => ExplorerPaneComponent)],
        },
    ],
})
export class ExplorerPaneComponent implements OnChanges {

    @Input() pane!: ExplorerPane;

    @Input() view: ExplorerView = 'tree-table';

    @Input() focused = false;

    // True only while more than one pane is rendered. Gates every piece of per-pane
    // chrome, so a lone pane looks exactly as it did before panes existed.
    @Input() multiPane = false;

    // True below the toolbar breakpoint, where no toolbar row exists to host the
    // selector; the template narrows it to the tree-table.
    @Input() showHeader = true;

    // Set on the last pane while the row has room for another. The button sits beside
    // that pane's file list, where the room it would fill is.
    @Input() addable = false;

    @Output() focusRequested = new EventEmitter<void>();

    @Output() closeRequested = new EventEmitter<void>();

    @Output() addRequested = new EventEmitter<void>();

    @Output() descriptorChange = new EventEmitter<ConnectionScope>();

    constructor(private nav: ExplorerNavStateService) {
    }

    @HostBinding('attr.data-pane-id') get paneId(): string | undefined {
        return this.pane?.id;
    }

    @HostBinding('class.focused-pane') get focusedClass(): boolean {
        return this.multiPane && this.focused;
    }

    @HostBinding('class.multi-pane') get multiPaneClass(): boolean {
        return this.multiPane;
    }

    @HostBinding('attr.aria-current') get ariaCurrent(): string | null {
        return this.multiPane && this.focused ? 'true' : null;
    }

    // The pane record is the source of truth: a selection applies only once it comes
    // back through this input. Naming the same storage is not a change — the selector
    // is rebuilt whenever it moves between the toolbar and a pane header, and its
    // re-emission would otherwise reload the listing and lose the scroll position.
    ngOnChanges(changes: SimpleChanges): void {
        if (!changes['pane']) {
            return;
        }
        const sd = this.pane?.storageDescriptor ?? null;
        // sameScopedStorage compares storage identity only; a scope that differs just in access
        // level must still propagate, or the views keep gating on the level they first saw.
        const current = this.nav.storageDescriptor;
        if (sd === current || (sameScopedStorage(sd, current)
            && sd?.permission === current?.permission
            && sd?.canManageAccess === current?.canManageAccess
            && sd?.accountConnection === current?.accountConnection
            && sd?.editableConnection === current?.editableConnection
            && sd?.editableScope === current?.editableScope
            && sd?.ownsConnection === current?.ownsConnection
            && sd?.history === current?.history)) {
            return;
        }
        this.nav.setStorageDescriptor(sd);
    }

    @HostListener('mousedown')
    @HostListener('focusin')
    onInteract(): void {
        if (!this.focused) {
            this.focusRequested.emit();
        }
    }
}
