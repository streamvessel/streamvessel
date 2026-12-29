import { Directive, ElementRef, EventEmitter, HostListener, Inject, Input, NgZone, OnDestroy, OnInit, Output, Renderer2 }
    from '@angular/core';
import { DroppedFiles, ExistingFileDrop, FileHandle } from "./dropped-files";
import { FileSystemDirectoryEntry, FileSystemDirectoryReader, FileSystemEntry, FileSystemFileEntry } from './dom.types';
import { ExplorerItem } from "../../../storage-manager/common/explorer-item";
import { dropDataAction } from './drop-data-action';
import { refuseTransfer } from '../../../storage-manager/common/transfer-guards';
import { ConnectionScope, sameStorage, StorageRef } from '../../../storage-manager/common/connection-scope';
import { canDelete, canWrite, denialReason, permissionAt, PlacePermission, weakestPermissionAt }
    from '../../../storage-manager/common/access-level';
import { AppMessagesService } from '../../../../service/app-messages.service';
import { EXPLORER_DRAG_TYPE, ExplorerDragPayload, parseExplorerDragPayload } from './explorer-drag-payload';
import { dropBadgeText, hideDropBadge, showDropBadge } from './drop-badge';
import { KEY_PLATFORM, KeyPlatform } from '../../../storage-manager/common/keyboard/key-platform';
import { connectorNeverWrites } from '../../../storage-manager/common/keyboard/action-refusal';
import { ConnectorRegistry } from '../../../storage-manager/connectors/connector-registry.service';

/**
 * Where the drag in progress started, when it started on this page. getData() is blank during
 * dragover, so this is the only way a target can tell a move that stays a move from one into
 * another connection, which lands as a copy.
 */
let dragSource: StorageRef | null = null;

// Cleared by the page, not only by the row that started the drag: a row the list re-renders or
// scrolls away mid-drag takes its own dragend listener with it, and a stale source would mislabel
// every drag after.
if (typeof window !== 'undefined') {
    const forget = () => {
        dragSource = null;
        hideDropBadge();
    };
    window.addEventListener('dragend', forget, true);
    window.addEventListener('drop', forget, true);
}

/** Whether the drag carries our own items rather than another program's or the OS's files. */
function isExplorerDrag(event: DragEvent): boolean {
    return !!event.dataTransfer && Array.from(event.dataTransfer.types).includes(EXPLORER_DRAG_TYPE);
}

// https://github.com/georgipeltekov/ngx-file-drop

/**
 * Marks a region inside a draggable row that must never start a row drag —
 * the selection-checkbox cell in both Explorer views.
 */
const NO_ROW_DRAG_SELECTOR = '[data-no-row-drag]';

/** What a drop target wears while something is dragged over it; its colour follows the scheme. */
export const DRAG_OVER_CLASS = 'drag-over';

/**
 * The rows this window last handed to the OS to drag, until the next press. A drop of them back
 * onto themselves arrives as plain OS files, so it is refused here, as the page's own drag is.
 */
let draggedOut: { source: StorageRef; items: readonly ExplorerItem[] } | undefined;

@Directive({
    selector: '[appFileDropArea]',
    standalone: false
})
export class FileDropAreaDirective implements OnInit, OnDestroy {

    @Output()
    uploadingFileDrop: EventEmitter<DroppedFiles> = new EventEmitter<DroppedFiles>();

    @Output()
    existingFileDrop: EventEmitter<ExistingFileDrop> = new EventEmitter<ExistingFileDrop>();

    /** The storage this surface belongs to: a drag's source, and a drop's destination. */
    @Input()
    storageDescriptor: ConnectionScope | null = null;

    /** The destination folder's chain. Empty on a surface that accepts OS files only. */
    @Input()
    dropTargetPath: readonly string[] = [];

    /** The item this element represents; the drag source. */
    @Input()
    item: ExplorerItem | null = null;

    /**
     * Whether a drop may land here. False makes this element a drag SOURCE only: the drag
     * passes through untouched to whatever surface is behind it, which must therefore
     * exist and resolve the same destination. The Explorer's file rows use it; the
     * tree-table's cannot, having no surface behind them.
     */
    @Input()
    acceptsDrop = true;

    /** Current selection — dragging a selected item drags the whole selection. */
    @Input()
    draggedItems: ExplorerItem[] = [];

    /**
     * The level held at the folder a drop here LANDS IN, which is not always this row's own: a
     * file row is not a destination, so a drop on one goes to the folder it sits in.
     */
    @Input()
    destinationPermission?: PlacePermission | null;

    /** The connection maximum, used wherever a place carries no answer of its own. */
    @Input()
    connectionPermission?: PlacePermission;

    private enterTarget: any;

    private files: FileHandle[] = [];
    private numOfActiveReadEntries: number = 0;
    /** Set while a drop's items are collected, so they go up as one batch. */
    private collecting = false;
    /** Settles the drop already handed over; a drop made while it is pending joins it. */
    private delivering: ((files: FileHandle[]) => void) | null = null;
    private readonly unlisten: (() => void)[] = [];

    constructor(private el: ElementRef,
                private messages: AppMessagesService,
                @Inject(KEY_PLATFORM) private platform: KeyPlatform,
                private zone: NgZone,
                private renderer: Renderer2,
                private connectors: ConnectorRegistry) {
    }

    // Outside the zone: the directive sits on every row, and dragover repeats many times a second
    // for as long as a drag lasts, so each would cost a whole-app change-detection pass. These
    // three only write the DOM (the event, the row's class, the page's drop badge) and read inputs
    // and page state, none of which a template reads. drop stays inside: it emits.
    ngOnInit(): void {
        this.zone.runOutsideAngular(() => {
            const host = this.el.nativeElement;
            this.unlisten.push(
                this.renderer.listen(host, 'dragenter', (e: DragEvent) => this.onNodeDragEnter(e)),
                this.renderer.listen(host, 'dragover', (e: DragEvent) => this.onNodeDragOver(e)),
                this.renderer.listen(host, 'dragleave', (e: DragEvent) => this.onNodeDragLeave(e)),
            );
        });
    }

    // Chromium picks the drag source by walking UP from the mousedown target to
    // the first draggable=true ancestor. A checkbox is a plain <div> in PrimeNG,
    // so a gesture starting on one — trackpad jitter is enough — drags the whole
    // row and can drop it on another folder. Measured in Chromium:
    // draggable="false" on the cell does NOT stop this, and neither does a real
    // <input type=checkbox>; only clearing draggable on the row itself does.
    // Re-evaluated on every mousedown, so there is no state to restore.
    @HostListener('mousedown', ['$event'])
    onRowMouseDown(event: MouseEvent): void {
        // Rows that are drop targets but not drag sources (the two-pane
        // empty-message row) carry no item and must not be made draggable here.
        if (!this.item) {
            return;
        }
        const target = event.target as Element | null;
        // A deleted row (Show deleted) is there to be restored, not copied anywhere.
        this.el.nativeElement.draggable = !this.item.deleted && !target?.closest?.(NO_ROW_DRAG_SELECTOR);
    }

    @HostListener('dragstart', ['$event'])
    onNodeDragStart(event: DragEvent) {
        // Returning does not cancel the drag — Chromium starts one carrying no data,
        // the destination highlights as for OS files, and the drop silently does nothing.
        if (!this.item || !this.storageDescriptor) {
            return;
        }
        const inSelection = this.draggedItems.some(i => i.id === this.item.id);
        const itemsToDrag = inSelection ? this.draggedItems : [this.item];
        if (itemsToDrag.some(i => i.deleted)) {
            event.preventDefault();
            return;
        }
        // This PC: the OS drags the files, so other programs can take them. A drop back in arrives
        // as the OS's files, a copy; moving stays with Cut and Paste.
        if (this.connectors.for(this.storageDescriptor).dragOut?.(this.storageDescriptor, itemsToDrag)) {
            event.preventDefault();
            event.stopPropagation();
            draggedOut = { source: this.storageDescriptor, items: itemsToDrag };
            document.addEventListener('pointerdown', () => draggedOut = undefined, { once: true, capture: true });
            return;
        }

        // Keys only — serialising live TreeNodes put cycles and stale identity
        // through the JSON round-trip.
        const { connectionId, rootId, rootPrefix, connector } = this.storageDescriptor;
        // Listed by hand, not storageRef(): any page the user drags onto can read this,
        // so widening StorageRef must never widen what gets published here. The connector
        // only where the parse keeps it (`parseExplorerDragPayload`).
        const payload: ExplorerDragPayload = {
            source: { connectionId, rootId, rootPrefix, ...(connector === 'disk' ? { connector } : {}) },
            items: itemsToDrag,
        };
        event.dataTransfer.setData(EXPLORER_DRAG_TYPE, JSON.stringify(payload));
        event.dataTransfer.effectAllowed = 'copyMove';
        dragSource = payload.source;
        // PrimeNG's tree node, an ancestor of every folder-tree row, cancels any dragstart that
        // reaches it while its own node dragging is off, and Chromium then abandons the drag.
        event.stopPropagation();
    }

    /**
     * Whether the gesture this event describes is allowed here.
     *
     * A move needs two different rights: the destination must accept a write, and the SOURCE must
     * allow a delete, because that is the side the objects leave. Reading both from the destination
     * row — the one this directive is mounted on — allows moves out of read-only folders and
     * refuses them out of writable ones, once levels differ per row.
     */
    private permits(event: DragEvent): boolean {
        return this.destinationPermits() && this.sourceRefusal(event) === null;
    }

    /**
     * The destination half: the folder the drop lands in, which the view supplies rather than
     * this row reading its own level — a file row is not a destination. A connector that never
     * writes refuses whatever the level says (`connectorNeverWrites`).
     */
    private destinationPermits(): boolean {
        const scope = this.storageDescriptor;
        return canWrite(permissionAt(this.destinationPermission, this.connectionPermission))
            && !(scope && connectorNeverWrites(this.connectors.for(scope)));
    }

    /**
     * Why the source half refuses this move, or null when it does not.
     *
     * The weakest level across the dragged rows, because that is the side the objects leave from.
     * staysAMove has already established that both sides are one connection, so the connection
     * maximum weakestPermissionAt resolves against is the right one.
     *
     * This half only ever decides a drop: every browser blanks getData() during dragover, so the
     * cursor shown there is the destination's write right alone — which is exactly why onNodeDrop
     * says the refusal out loud instead of returning in silence.
     */
    private sourceRefusal(event: DragEvent): string | null {
        const payload = dropDataAction(event) === 'move' ? this.inAppPayload(event) : null;
        // A move out of another connection lands as a copy, which takes nothing from the source.
        if (!payload || !this.staysAMove(payload.source)) {
            return null;
        }
        const level = weakestPermissionAt(payload.items as ExplorerItem[], this.connectionPermission);
        return canDelete(level) ? null : denialReason(level,
            { name: 'the items you dragged', unchangeable: 'anything', needs: ['delete'] });
    }

    /** Our own drag's payload, or null when the drag is another program's or unreadable. */
    private inAppPayload(event: DragEvent): ExplorerDragPayload | null {
        return isExplorerDrag(event)
            ? parseExplorerDragPayload(event.dataTransfer.getData(EXPLORER_DRAG_TYPE))
            : null;
    }

    /**
     * A move out of another connection — or into an unknown destination — would delete from a pane
     * nothing here re-verifies, so it lands as a copy instead.
     */
    private staysAMove(source: StorageRef | null): boolean {
        const destination = this.storageDescriptor;
        return !!source && !!destination && source.connectionId === destination.connectionId;
    }

    onNodeDragEnter(event: DragEvent) {
        if (!this.acceptsDrop) {
            return;
        }
        this.preventAndStop(event);
        if (!this.permits(event)) {
            return;
        }
        this.enterTarget = event.target;
        this.el.nativeElement.classList.add(DRAG_OVER_CLASS);
    }

    onNodeDragOver(event: DragEvent) {
        if (!this.acceptsDrop) {
            return;
        }
        this.preventAndStop(event);
        if (!this.permits(event)) {
            event.dataTransfer.dropEffect = 'none';
            hideDropBadge();
            return;
        }
        // The cursor and the badge say the same thing: what the drop will do.
        const effect = this.landingAction(event);
        event.dataTransfer.dropEffect = effect;
        // Dragged text or a link drops nothing, so it is promised nothing.
        const kind = isExplorerDrag(event) ? effect
            : Array.from(event.dataTransfer.types).includes('Files') ? 'upload' : null;
        if (kind) {
            showDropBadge(dropBadgeText(kind, this.platform === 'mac'), event.clientX, event.clientY);
        } else {
            hideDropBadge();
        }
    }

    /** A move, or a copy with the modifier, and always a copy across connections, where a move
     *  lands as one. A drag from another window has no dragSource; the drop still clamps it. */
    private landingAction(event: DragEvent): 'move' | 'copy' {
        return dragSource && !this.staysAMove(dragSource) ? 'copy' : dropDataAction(event);
    }

    onNodeDragLeave(event: DragEvent) {
        if (!this.acceptsDrop) {
            return;
        }
        this.preventAndStop(event);
        if (this.enterTarget === event.target) {
            this.el.nativeElement.classList.remove(DRAG_OVER_CLASS)
        }
    }

    @HostListener('drop', ['$event'])
    onNodeDrop(event: DragEvent) {
        if (!this.acceptsDrop) {
            return;
        }
        this.preventAndStop(event);
        hideDropBadge();
        this.el.nativeElement.classList.remove(DRAG_OVER_CLASS)
        if (!this.destinationPermits() || !event.dataTransfer) {
            return;
        }
        // The destination half already showed a 'none' cursor, so only this one arrives
        // as a surprise: the cursor promised a move the source turns out to refuse.
        const refusal = this.sourceRefusal(event);
        if (refusal) {
            this.messages.showWarn(`${refusal} — nothing was moved.`);
            return;
        }
        const raw = event.dataTransfer.getData(EXPLORER_DRAG_TYPE);
        if (raw) {
            this.processDroppedDataTransferData(parseExplorerDragPayload(raw), dropDataAction(event));
            return;
        }
        // Only an OS file drag carries files; a text drag would hand over an empty drop.
        if (Array.from(event.dataTransfer.types).includes('Files') && !this.ownDragOutOntoItself(event.dataTransfer.items)) {
            this.processDroppedDataTransferItems(event.dataTransfer.items as DataTransferItemList);
        }
    }

    ngOnDestroy(): void {
        this.unlisten.forEach(stop => stop());
    }

    /**
     * Emits the drop at once and settles it when its last read ends, even if the row is gone by then.
     * The listener's `then` runs in the listener's zone, so a File System callback outside the zone
     * needs nothing more.
     */
    processDroppedDataTransferItems(items: DataTransferItemList) {
        this.collecting = true;
        try {
            for (let i = 0; i < items.length; i++) {
                this.processDroppedDataTransferItem(items[i]);
            }
        } finally {
            this.collecting = false;
        }
        if (!this.delivering && (this.files.length || this.numOfActiveReadEntries > 0)) {
            this.uploadingFileDrop.emit(new Promise<FileHandle[]>(resolve => this.delivering = resolve));
        }
        this.handOverIfRead();
    }

    private handOverIfRead(): void {
        if (this.collecting || this.numOfActiveReadEntries > 0 || !this.delivering) {
            return;
        }
        const files = this.files;
        const deliver = this.delivering;
        this.files = [];
        this.delivering = null;
        deliver(files);
    }

    private readEnded(): void {
        this.numOfActiveReadEntries--;
        this.handOverIfRead();
    }

    processDroppedDataTransferItem(item: DataTransferItem) {
        if (!item) {
            return;
        }
        const entry = item.webkitGetAsEntry();
        if (entry) {
            if (entry.isFile) {
                const fileHandle = new FileHandle('', item.getAsFile());
                this.files.push(fileHandle);
            }
            if (entry.isDirectory) {
                this.getAllFilesOfDirectoryRecursive(entry, entry.name);
            }
            return;
        }
    }

    getAllFilesOfDirectoryRecursive(entry: FileSystemEntry, path: string) {
        if (entry.isFile) {
            this.numOfActiveReadEntries++;
            const fileEntry = entry as FileSystemFileEntry;
            fileEntry.file(file => {
                this.files.push(new FileHandle(path, file));
                this.readEnded();
            }, () => this.readEnded());
            return;
        }
        if (entry.isDirectory) {
            path = path + '/';
            const directory = entry as FileSystemDirectoryEntry;
            const reader = directory.createReader();
            this.readAllFilesOfDirectoryRecursive(reader, path);
        }
    }

    private readAllFilesOfDirectoryRecursive(reader: FileSystemDirectoryReader, path: string) {
        this.readAllEntries(reader, path);
    }

    /** Counted while it reads, like a file: the drop is handed over once nothing is being read. */
    private readAllEntries(reader: FileSystemDirectoryReader, path: string) {
        this.numOfActiveReadEntries++;
        reader.readEntries(entries => {
            if (entries.length > 0) {
                entries.forEach(entry => {
                    this.getAllFilesOfDirectoryRecursive(entry, path + entry.name);
                });
                // Call readAllEntries recursively to continue reading entries
                this.readAllEntries(reader, path);
            }
            // After the reads it started are counted, so the count never touches 0 mid-folder.
            this.readEnded();
        }, () => this.readEnded());
    }

    /** This window's own drag out, dropped onto a dragged folder or the folder it came from: refused silently. */
    private ownDragOutOntoItself(items: DataTransferItemList): boolean {
        const own = draggedOut;
        draggedOut = undefined;
        if (!own || !sameStorage(own.source, this.storageDescriptor) || this.dropTargetPath.length === 0) { return false; }
        const dropped = Array.from(items).map(item => item.webkitGetAsEntry?.()?.name).sort();
        const dragged = own.items.map(item => item.name).sort();
        return dropped.length === dragged.length && dropped.every((name, i) => name === dragged[i])
            && own.items.some(item => refuseTransfer(item, this.dropTargetPath) !== null);
    }

    private preventAndStop(event: Event): void {
        event.stopPropagation();
        event.preventDefault();
    }


    private processDroppedDataTransferData(payload: ExplorerDragPayload | null, action: 'move' | 'copy') {
        if (!payload || this.dropTargetPath.length === 0) { return; }
        const source = payload.source;
        // Unknown on either side reads as one storage, which is what every guard
        // assumed before a second pane existed.
        const inSameStorage = !source || !this.storageDescriptor
            || sameStorage(source, this.storageDescriptor);
        const effect = this.staysAMove(source) ? action : 'copy';
        for (const dragged of payload.items) {
            const item = dragged as ExplorerItem;
            // Items cross windows as JSON. Rule 2 now reads parentId, and
            // undefined === '' is false, so both fields must be present.
            if (typeof item?.id !== 'string' || typeof item?.parentId !== 'string') {
                continue;
            }
            // Refusals stay silent: a 50-item drag onto its own folder would
            // otherwise raise 50 toasts.
            if (refuseTransfer(item, this.dropTargetPath, inSameStorage) !== null) {
                continue;
            }
            this.existingFileDrop.emit({ handle: { sourceItem: item, action: effect }, source });
        }
    }
}
