import { SentFile } from '../listing-status/listing-status.component';
import { CompareOffer } from '../../file-actions/compare/compare-selection.service';
import { folderItemAt } from '../../share/ai-place';
import { scopeRootLabel } from '../file-explorer/explorer-mappers';
import {
  AfterViewChecked,
  AfterViewInit,
  ChangeDetectorRef,
  Component,
  ElementRef,
  DestroyRef,
  OnDestroy,
  OnInit,
  TemplateRef,
  ViewChild,
  Inject,
  Optional,
  ChangeDetectionStrategy,
} from '@angular/core';
import { TreeNode, MessageService } from "primeng/api";
import { TreeTable } from "primeng/treetable";
import { S3Object } from "../../service/dto/s3-object";
import { TreeTableNodeCollapseEvent, TreeTableNodeExpandEvent, TreeTableSortEvent } from "primeng/treetable";
import { insidePermission, isBranch, listingId, S3ObjectNode } from "./s3-object-node";
import { S3StateService } from "../../service/s3-state.service";
import { LayoutService } from "../../../../layout/service/app.layout.service";
import {
    DroppedFiles,
    ExistingFileDrop,
    FileHandle,
    FilesUploadDescriptor
} from "../../../common/directives/file-drop-area/dropped-files";
import { ItemMenuEvent } from "../item-menu/ItemMenuEvent";
import { ExplorerService } from "./explorer.service";
import { ExplorerPanesService, PANE_ID } from "../../service/explorer-panes.service";
import { ConnectionScope, scopeRoot, toRelativeKey, sameScopedStorage, sameStorage, StorageRef, storageRef } from "../../common/connection-scope";
import { toPlaceName } from '../file-explorer/folder-id';
import { combineLatest, filter, map, Observable, Subject, switchMap, takeUntil } from "rxjs";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { nodeDisplayPath } from "./node-key";
import { FileTransferResult } from "../../file-actions/file-copy-move/FileTransferResult";
import { RenameResult } from "../../file-actions/rename/rename.service";
import { ActionsService } from "../../file-actions/actions.service";
import { AnalyticsService } from '../../../../service/analytics.service';
import { ExplorerNavStateService } from '../../service/explorer-nav-state.service';
import { LocateRequest, SearchScope } from "../../search/types";
import { findDeepestActiveFolderPrefix } from "./find-deepest-active-folder-prefix";
import { ExplorerItem, containingPrefix, parentOf } from '../../common/explorer-item';
import { FoldersLeft } from '../../common/explorer-change';
import { CutPaths } from '../../common/cut-paths';
import { toExplorerItem } from './explorer-item-adapter';
import { ExplorerToolbarSlotService } from '../../service/explorer-toolbar-slot.service';
import { renameRefusal } from '../../common/rename-refusal';
import { canWrite as writeAllowed, canDelete as deleteAllowed, denialReason, permissionAt,
    weakestPermissionAt, PlacePermission, writeOnly, readRefusal } from '../../common/access-level';
import { EffectiveCapabilities, NO_CAPABILITIES, effectiveCapabilities } from '../../connectors/capabilities';
import { addFilesLabelOf, trashNameFor } from '../../connectors/connection-types';
import { HiddenItemsSetting } from '../../connectors/disk/hidden-items.service';
import { ConnectorRegistry } from '../../connectors/connector-registry.service';
import { FeaturesService } from '../../../../service/features.service';
import { driveEnabled } from '../../../../service/drive-enabled';
import { ImportFromDriveService } from '../../file-actions/import-from-drive/import-from-drive.service';
import { CurrentRowDirective } from '../../common/keyboard/current-row/current-row.directive';
import { CurrentRowHost } from '../../common/keyboard/current-row/current-row-host';
import { ARCHIVE_READ_ONLY } from '../../common/archive/archive-path';
import { Connector, ListOptions } from '../../connectors/connector';
import { BucketVersioningStore } from '../../service/bucket-versioning-store.service';
import { watchShowDeletedOffered } from '../../file-actions/version-history/version-history-access';
import { actionRefusal, changeDenial, PlaceCaps, placeCapsMemo, rowCaps, writeControlsShown,
    connectorNeverWrites, readOnlyReasonAt }
    from '../../common/keyboard/action-refusal';
import { ActionRow, ActionSource, ActionTarget, Destination } from '../../common/keyboard/action-target';
import { CommandAction } from '../../common/keyboard/shortcuts';
import { exactBytes, sizeAndDate, sizeLabel } from '../../common/format-bytes';
import { compactDate } from '../../common/compact-date';
import { describeLoadError, editingFixes, LoadProblem, loadProblemToast } from '../../common/load-problem';
import { ConnectionEditor } from '../s3-connections/connection-editor';
import { NewBucketOffers, RootListingFailure } from '../../service/new-bucket-offers';
import { FolderDeletions } from '../../file-actions/delete-object/folder-deletions.service';

interface Column {
    field: string;
    header: string;
    size?: string;
    notSortable?: boolean;
    resizable?: boolean;
    tooltip?: string;
}

// Shared width of the checkbox and row-actions columns; the name column's calc()
// subtracts one of them for the checkbox.
const UTILITY_COLUMN_REM = 3;

/** Widths that fit "1023.99 kB" and "2026-10-20 18:09:05" with the cell's padding. */
const SIZE_PX = 90;
const DATE_PX = 176;
const TYPE_PX = 84;

/** Whether a selected-by-id folder above `node` already stands for it. */
function hasAncestorIn(node: TreeNode<S3ObjectNode>, ids: ReadonlySet<string>): boolean {
    for (let parent = node.parent; parent; parent = parent.parent) {
        if (ids.has(parent.data.id)) {
            return true;
        }
    }
    return false;
}

/**
 * A click range, less the rows a folder also in it covers: a folder is one unit, so
 * its loaded children are not selected beside it, exactly as ticking the folder drops them.
 */
function outermost(nodes: readonly TreeNode<S3ObjectNode>[]): TreeNode<S3ObjectNode>[] {
    const ids = new Set(nodes.map(n => n.data.id));
    return nodes.filter(node => !hasAncestorIn(node, ids));
}

@Component({
    selector: 'app-s3-explorer',
    templateUrl: './s3-explorer.component.html',
    styleUrls: ['../../common/place-chip.scss', './s3-explorer.component.scss', '../../common/entry-row.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class S3ExplorerComponent implements OnInit, AfterViewChecked, AfterViewInit, OnDestroy {

    s3ObjectsTreeNodes: TreeNode<S3ObjectNode>[];
    isMobileLayout: boolean = false;
    showSpinner: any;

    /** Fires when the tree stops showing a storage, ending its listings in flight. */
    private readonly storageLeft$ = new Subject<void>();
    /** Whether the toolbar offers Show deleted here (`showDeletedOffered`). */
    showDeletedOffered = false;

    /** The root listing's failure, shown in place of the empty state; null otherwise. */
    loadError: LoadProblem | null = null;
    selectedNodes: TreeNode<S3ObjectNode>[] = [];

    columns: Column[];
    readonly utilityColumnWidth = `${UTILITY_COLUMN_REM}rem`;
    readonly isBranch = isBranch;
    /** The Read-only chip's tooltip on an opened archive row. */
    readonly archiveReadOnly = ARCHIVE_READ_ONLY;
    readonly itemMenuRequests = new Subject<ItemMenuEvent>();

    storageDescriptor: ConnectionScope;
    caps: EffectiveCapabilities = NO_CAPABILITIES;
    /** The connection the pane has open, with or without a bucket. */
    private openConnectionId: string | null = null;

    treeRoot: TreeNode;

    private readonly dropPaths = new Map<string, readonly string[]>();
    private dropPathRoot: string | null = null;

    virtualScrollItemSize: number;

    isVirtualScrollItemSizeSet = false;
    uploadDialogVisible: boolean = false;
    /** Absolute id of the folder the upload dialog targets; null = the scope root. */
    uploadTargetPrefix: string | null = null;

    searchDialogVisible = false;
    searchScope: SearchScope | null = null;
    pasteAvailable = false;
    cutPaths = CutPaths.EMPTY;
    /** Folders whose delete is running, greyed out and out of reach until it ends. */
    deletingPaths = CutPaths.EMPTY;
    @ViewChild(TreeTable) private treeTable?: TreeTable;
    @ViewChild(CurrentRowDirective, { static: true }) cursor?: CurrentRowDirective<TreeNode<S3ObjectNode>>;
    @ViewChild('toolbarActions') private toolbarActionsTemplate!: TemplateRef<void>;

    private readonly locateRequests$ = new Subject<LocateRequest & { expand?: boolean }>();

    constructor(private s3ExplorerStateService: S3StateService,
                private layoutService: LayoutService,
                private explorerService: ExplorerService,
                private fileActionService: ActionsService,
                private cd: ChangeDetectorRef,
                private hostElement: ElementRef,
                private analyticsService: AnalyticsService,
                private messageService: MessageService,
                private nav: ExplorerNavStateService,
                private toolbarSlot: ExplorerToolbarSlotService,
                private destroyRef: DestroyRef,
                private storage: ConnectorRegistry,
                private features: FeaturesService,
                private importer: ImportFromDriveService,
                private connectionEditor: ConnectionEditor,
                private deletions: FolderDeletions,
                @Optional() @Inject(PANE_ID) private paneId?: string,
                // Optional so a spec that builds the view by hand needs none: Show deleted is then never offered.
                @Optional() private versioning?: BucketVersioningStore,
                @Optional() private panes?: ExplorerPanesService,
                @Optional() private newBucketOffers?: NewBucketOffers,
                // Optional so a spec that builds the view by hand needs none: Show hidden items is then never offered.
                @Optional() private hiddenItems?: HiddenItemsSetting) {
    }

    readonly driveAvailable = driveEnabled(this.features);

    private readonly openConnectionEditor = (): void => this.connectionEditor.edit(this.storageDescriptor.connectionId);

    /** Edit connection where editing can fix the failure; a failed bucket list brings its own. */
    get editConnection(): (() => void) | undefined {
        if (!this.loadError) {
            return this.rootFailure?.edit;
        }
        return editingFixes(this.loadError, this.storageDescriptor) ? this.openConnectionEditor : undefined;
    }

    /** How to create the first bucket of the connection open here, where it has none. */
    get createFirstBucket(): (() => void) | undefined {
        return this.newBucketOffers?.opener(this.openConnectionId);
    }

    /** Why nothing is open, where the connection's bucket list failed. */
    get rootFailure(): RootListingFailure | undefined {
        return this.storageDescriptor?.rootId ? undefined : this.newBucketOffers?.failure(this.openConnectionId);
    }

    onRetry(): void {
        const failure = this.rootFailure;
        if (failure) {
            failure.retry();
        } else {
            this.loadFiles();
        }
    }

    onImportFromDrive(): void {
        if (!this.storageDescriptor) { return; }
        const first = this.selectedNodes[0];
        void this.importer.import(this.storageDescriptor,
            first ? this.containingPrefixOf(first) : this.scopeRootId);
    }

    private capsFor(sd: ConnectionScope | null): EffectiveCapabilities {
        if (!sd) { return NO_CAPABILITIES; }
        const connector = this.storage.for(sd);
        return effectiveCapabilities(connector.capabilities(), {});
    }

    ngOnInit(): void {
        this.toolbarSlot.setActionTarget(this.actionTarget);
        this.untilDestroyed(this.layoutService.isNarrow$).subscribe(isNarrow => {
            this.isMobileLayout = isNarrow;
            this.columns = this.getColumns();
            // Row height depends on the column set; only refreshNodes() otherwise
            // resets this, so a resize-driven change would leave a stale item size.
            this.isVirtualScrollItemSizeSet = false;
        });
        // Undo, or a failed delete, brings a row back. From the delete's own changes$: on the merged
        // one an entry not gone is also an upload or copy.
        this.untilDestroyed(this.fileActionService.delete.changes$.pipe(
            filter(c => !!c.entry && !c.entry.gone && this.holds(c.storage, c.entry.row.id)),
        )).subscribe(({ storage, entry: { row } }) => this.onFileUploaded({ key: row.id, bucket: storage.rootId,
            size: row.size, lastModified: row.lastModified, permission: row.permission }));
        this.untilDestroyed(this.fileActionService.filesUpload.result$)
            .subscribe(event => { if (this.showingScope(event.storage)) { this.onFileUploaded(event); } });
        // The arriving side of a copy or move. What leaves comes on changes$ alone, below.
        this.untilDestroyed(this.fileActionService.copyMove.result$).subscribe(event => this.onFileCopiedMoved(event));
        // What left, as every view hears it: each file of a move as it goes, a moved folder once
        // its last object has (never on its marker, so it stays while files sit in it), and what
        // a delete (staged for Undo or sent) or rename took away.
        this.untilDestroyed(this.fileActionService.changes$.pipe(
            filter(c => !!c.entry?.gone && this.holds(c.storage, c.entry.row.id)),
        )).subscribe(c => this.removeMoved(c.entry!.row.id));
        // Show deleted: a change that names only a folder (an Undo deletion, the files of a restored
        // folder) lists that folder again where it is loaded, so its rows lose the Deleted tag.
        this.untilDestroyed(this.fileActionService.changes$.pipe(
            filter(c => !c.entry && this.nav.showDeleted && this.holds(c.storage, c.parentId)),
        )).subscribe(c => this.relistLoaded(c.parentId));
        // The removals have ended: the folders they left may have emptied away.
        this.untilDestroyed(this.fileActionService.foldersLeft$.pipe(filter(left => this.showingScope(left.storage))))
            .subscribe(left => this.pruneEmptied(left));
        // A folder's later pages land outside any loadFiles call.
        this.untilDestroyed(this.explorerService.pageAdded$).subscribe(event => {
            if (event.root !== this.treeRoot) { return; }
            if (event.error) {
                this.messageService.add(loadProblemToast(describeLoadError(event.error, this.storageDescriptor)));
            }
            this.s3ObjectsTreeNodes = [...(this.treeRoot.children ?? [])];
        });
        this.destroyRef.onDestroy(() => this.explorerService.release(this.treeRoot));
        this.untilDestroyed(this.fileActionService.rename.result$).subscribe(result => this.onRenamed(result));
        this.untilDestroyed(this.fileActionService.createFolder.result$)
            .subscribe(event => { if (this.showingScope(event.storage)) { this.onFolderCreated(event); } });

        this.untilDestroyed(this.fileActionService.searchFolder$)
            .subscribe(event => {
                if (!this.showing(event.storageDescriptor)) { return; }
                this.searchScope = {
                    storageDescriptor: event.storageDescriptor,
                    prefix: event.prefix,
                };
                this.searchDialogVisible = true;
            });

        this.untilDestroyed(this.fileActionService.uploadRequest$)
            .subscribe(event => {
                if (!this.showing(event.storageDescriptor)) { return; }
                this.showUploadDialog(event.prefix);
            });

        this.untilDestroyed(combineLatest([this.fileActionService.clipboard.contents$, this.nav.storageDescriptor$]))
            .subscribe(([contents, sd]) => {
                this.pasteAvailable = !!contents;
                this.cutPaths = CutPaths.from(contents, sd);
            });
        this.untilDestroyed(combineLatest([this.deletions.changed$, this.nav.storageDescriptor$]))
            .subscribe(([, sd]) => this.deletingPaths = this.deletions.pathsIn(sd));

        this.untilDestroyed(this.fileActionService.openFolder$)
            .subscribe(req => {
                if (this.showing(req.storageDescriptor) && this.actingPane()) {
                    this.locateRequests$.next({ bucket: req.storageDescriptor.rootId, key: req.folderId, expand: true });
                }
            });

        this.untilDestroyed(this.locateRequests$.pipe(
            switchMap(req => this.explorerService.locateKey(this.storageDescriptor, this.treeRoot, req.key).pipe(
                map(node => ({ node, expand: req.expand }))),
            ),
        )).subscribe(({ node, expand }) => {
                if (!node) return;
                // Re-array first so PrimeNG processes the new tree structure;
                // selection comes after so it isn't wiped by the re-render.
                this.s3ObjectsTreeNodes = [...this.s3ObjectsTreeNodes];
                if (expand) {
                    this.setNodeExpanded(node, true);
                }
                this.onSelectionChange([node]);
                this.cd.detectChanges();
                // Two frames for the virtual scroller to settle on the new
                // value before we scroll the target row into view.
                requestAnimationFrame(() =>
                    requestAnimationFrame(() => this.scrollRowIntoView(node)),
                );
            });

        // Show hidden items is one setting for every view of This PC: the tree lists again.
        if (this.hiddenItems) {
            this.untilDestroyed(this.hiddenItems.changes$.pipe(filter(() => this.showHiddenOffered)))
                .subscribe(() => this.loadFiles());
        }

        // Show deleted is offered once the bucket's facts say so; it goes off, and the tree is
        // listed again, where they do not.
        this.untilDestroyed(watchShowDeletedOffered(this.nav.storageDescriptor$, this.versioning)).subscribe((offered: boolean) => {
            this.showDeletedOffered = offered;
            if (!offered && this.nav.showDeleted) { this.setShowDeleted(false); }
        });

        this.untilDestroyed(this.nav.storageDescriptor$).subscribe(sd => {
            this.openConnectionId = sd?.connectionId ?? null;
            const emptied = !sd?.rootId && !!this.storageDescriptor;
            if ((emptied || sd?.rootId) && !sameScopedStorage(this.storageDescriptor, sd)) {
                this.storageLeft$.next();
                this.cursor?.reset();
            }
            // A connection opened with no bucket, or the pane emptied because its connection is
            // gone: the previous storage's tree is not its contents.
            if (emptied) {
                // Its pages still on their way belong to the tree being emptied, not to the
                // listing storageLeft$ ended, and would paint its rows back.
                this.explorerService.release(this.treeRoot);
                this.onSelectionChange([]);
                this.storageDescriptor = undefined;
                this.caps = NO_CAPABILITIES;
                this.s3ObjectsTreeNodes = [];
                this.loadError = null;
                this.showSpinner = false;
            }
            if (sd?.rootId) {
                this.storageDescriptor = sd;
                this.caps = this.capsFor(sd);
                // loadFiles() rebuilds the tree, so a stored target node would be
                // stale. Deliberately not in loadFiles() itself — the toolbar
                // refresh button calls that too, and refreshing shouldn't close
                // a dialog the user just opened.
                this.uploadDialogVisible = false;
                this.uploadTargetPrefix = null;
                this.loadFiles();
            }
        });
    }

    ngAfterViewChecked() {
        if (!this.isVirtualScrollItemSizeSet) {
            this.setVirtualScrollItemSize();
        }
    }

    // Deferred: publishing synchronously here mutates a value the shell's
    // toolbar row (earlier in its template than <app-s3-explorer>) already
    // checked in this same change-detection pass, which trips
    // ExpressionChangedAfterItHasBeenCheckedError in dev builds. Queuing a
    // microtask runs it after Angular's checkNoChanges pass instead.
    ngAfterViewInit(): void {
        queueMicrotask(() => {
            this.toolbarSlot.setTemplate(this.toolbarActionsTemplate);
            this.toolbarSlot.setSelectionCount(this.selectedNodes.length);
        });
    }

    ngOnDestroy(): void {
        this.toolbarSlot.clearActionTarget(this.actionTarget);
        this.toolbarSlot.setTemplate(null);
        this.toolbarSlot.setSelectionCount(0);
    }

    onOpenSearch(): void {
        this.searchScope = {
            storageDescriptor: this.storageDescriptor,
            prefix: findDeepestActiveFolderPrefix(
                this.treeRoot, this.selectedNodes, this.storageDescriptor),
        };
        this.searchDialogVisible = true;
    }

    onSearchLocate(req: LocateRequest): void {
        this.searchDialogVisible = false;
        this.locateRequests$.next(req);
    }

    private scrollRowIntoView(node: TreeNode<S3ObjectNode>): void {
        const id = node.data?.id;
        if (!id) return;
        const flatIndex = this.computeFlatIndex(node);
        const host = this.hostElement.nativeElement as HTMLElement;

        // PrimeNG's scrollToVirtualIndex doesn't reliably jump to far-off rows
        // (it tends to settle near its current position), so the target row
        // never renders into the virtual window. Drive the scroller's viewport
        // scrollTop directly instead: that fires the scroller's onScroll, which
        // renders the window around the target so the row materialises.
        const viewport = this.virtualScrollViewport();
        const targetTop = flatIndex >= 0 && this.virtualScrollItemSize > 0
            ? flatIndex * this.virtualScrollItemSize
            : -1;
        if (viewport && targetTop >= 0) {
            viewport.scrollTop = targetTop;
        }

        // Poll across a handful of frames: re-assert the scroll position (the
        // scroller's content height can settle a frame or two after the tree
        // expands) until the row renders, then centre it precisely.
        let attempts = 0;
        const tryScroll = () => {
            const row = host.querySelector(`[data-row-id=${CSS.escape(id)}]`) as HTMLElement | null;
            if (row) {
                row.scrollIntoView({ behavior: 'auto', block: 'center' });
                return;
            }
            if (viewport && targetTop >= 0) {
                viewport.scrollTop = targetTop;
            }
            if (++attempts < 20) requestAnimationFrame(tryScroll);
        };
        requestAnimationFrame(tryScroll);
    }

    private virtualScrollViewport(): HTMLElement | undefined {
        // PrimeNG's virtual scroller renders an overflow:auto `.p-virtualscroller`
        // element as its scroll viewport (the TreeTable's `scroller` instance
        // isn't exposed on the public type, so query the DOM).
        const host = this.hostElement.nativeElement as HTMLElement;
        return (host.querySelector('.p-virtualscroller') as HTMLElement | null) ?? undefined;
    }

    private computeFlatIndex(target: TreeNode<S3ObjectNode>): number {
        let counter = 0;
        let found = -1;
        const walk = (nodes: TreeNode<S3ObjectNode>[] | undefined) => {
            if (!nodes || found >= 0) return;
            for (const n of nodes) {
                if (found >= 0) return;
                if (n === target) { found = counter; return; }
                counter++;
                if (n.expanded) walk(n.children);
            }
        };
        walk(this.s3ObjectsTreeNodes);
        return found;
    }

    // Measure a data row only: the empty-bucket message is a <tr> in the same tbody and is
    // ~300px tall, and PrimeNG 21 can still show it for a tick after the nodes arrive, because
    // its scroller lays the rows out on a timer. Measuring it sized every row about four times
    // too tall, so a located row was scrolled far past.
    setVirtualScrollItemSize() {
        if (!this.s3ObjectsTreeNodes?.length) {
            return;
        }
        const host = this.hostElement.nativeElement as HTMLElement;
        const element = host.querySelector('.explorer tbody tr[data-row-id]');
        if (element) {
            const rect: DOMRect = element.getBoundingClientRect();
            // Round up: an under-estimate leaves the last rows past the scroller's clip box.
            this.virtualScrollItemSize = Math.ceil(rect.height);
            this.isVirtualScrollItemSizeSet = true;
            this.cd.detectChanges();
        }
    }

    rowTrackBy(index, item) {
        return item.node.data.id;
    }

    displayPathOf(node: TreeNode<S3ObjectNode>): string {
        return nodeDisplayPath(node);
    }

    // Template adapters for the drop directive, which speaks ExplorerItem while
    // these rows are TreeNodes. Per-CD-cycle like the rest of this template.
    toItem(node: TreeNode<S3ObjectNode>): ExplorerItem {
        return toExplorerItem(node, this.storageDescriptor);
    }

    /** CutPaths keys a folder by its address without the trailing slash. */
    cutPathOf(node: TreeNode<S3ObjectNode>): string {
        return (node.data?.id ?? '').replace(/\/$/, '');
    }

    /** The scope root in id-space: '' unscoped, the normalised rootPrefix when scoped. */
    get scopeRootId(): string {
        return scopeRoot(this.storageDescriptor);
    }

    containingPrefixOf(node: TreeNode<S3ObjectNode>): string {
        return containingPrefix(toExplorerItem(node, this.storageDescriptor));
    }

    /**
     * The level where a drop on this row lands (see containingPrefix): a folder row's own,
     * a file row's folder's — treeRoot's for a row directly under the scope root.
     */
    containingPermissionOf(node: TreeNode<S3ObjectNode>): PlacePermission | undefined {
        return node.data?.folder ? node.data.permission : this.parentPermissionOf(node);
    }

    parentPermissionOf(node: TreeNode<S3ObjectNode>): PlacePermission | undefined {
        if (!node.parent) {
            return this.rootPermission;
        }
        return node.parent.data ? insidePermission(node.parent.data) : undefined;
    }

    /** The level stamped on the scope root itself, which is where the location actions act. */
    get rootPermission(): PlacePermission | undefined {
        return this.treeRoot?.data?.permission;
    }

    // Bound per row, so the walk below would otherwise run for every row on every
    // change-detection cycle. Keyed by the containing prefix rather than the node,
    // which is the whole of what the chain derives from besides the scope root: a
    // file row and the folder holding it share one entry.
    dropTargetPathOf(node: TreeNode<S3ObjectNode>): readonly string[] {
        const root = this.scopeRootId;
        if (this.dropPathRoot !== root) {
            this.dropPaths.clear();
            this.dropPathRoot = root;
        }
        const prefix = this.containingPrefixOf(node);
        let path = this.dropPaths.get(prefix);
        if (!path) {
            path = this.buildDropTargetPath(root, prefix);
            this.dropPaths.set(prefix, path);
        }
        return path;
    }

    // S3-only path math, as everywhere else in this view. Anchored at scopeRootId so
    // it matches S3Connector.ancestors element for element.
    private buildDropTargetPath(root: string, containingPrefix: string): readonly string[] {
        const rest = toRelativeKey(this.storageDescriptor, containingPrefix)
            .replace(/\/$/, '');
        const chain = [root];
        let acc = root;
        for (const name of rest === '' ? [] : rest.split('/')) {
            acc = `${acc}${name}/`;
            chain.push(acc);
        }
        return chain;
    }

    // Bound per row, so a getter would walk the tree once per row PER selected
    // node on every change-detection cycle.
    selectedItems: ExplorerItem[] = [];

    // Derived from selectedNodes purely so the template can ask "is this row
    // selected?" in O(1). The body template reads this on every rendered row
    // per CD cycle (row highlight, aria-selected, and — via isRowSelected /
    // isCoveredByAncestor — the checkbox model), so the Set matters.
    selectedIds = new Set<string>();

    readonly keyboardHost: CurrentRowHost<TreeNode<S3ObjectNode>> = {
        rows: () => this.keyboardRows(),
        idOf: node => node.data.id,
        nameOf: node => node.data.name,
        frozenCount: () => 0,
        isTicked: node => this.isRowSelected(node),
        tickRefusal: node => node.data.more ? 'Not an item'
            : this.isCoveredByAncestor(node) ? 'Already selected with its folder' : null,
        setTicked: (node, ticked) => { if (!node.data.more) { this.toggleNode(node, ticked); } },
        replaceTicks: nodes => {
            const next = outermost(nodes.filter(n => !n.data.more));
            if (next.length !== this.selectedNodes.length || !next.every(n => this.isSelected(n))) {
                this.onSelectionChange(next);
            }
        },
        hasTicks: () => this.selectedNodes.length > 0,
        clearTicks: () => this.onSelectionChange([]),
        open: node => node.data.more ? this.loadMore(node) : this.openNodeFile(node),
        tree: {
            isFolder: node => isBranch(node.data),
            isExpanded: node => !!node.expanded,
            setExpanded: (node, expanded) => this.setNodeExpanded(node, expanded),
            parentId: node => node.parent?.data?.id ?? null,
        },
        scrollToIndex: index => this.treeTable?.scrollToVirtualIndex(index),
    };

    readonly actionTarget: ActionTarget = {
        rows: () => this.actionRows(),
        ticked: () => this.selectedNodes.map(node => ({
            item: toExplorerItem(node, this.storageDescriptor),
            parentPermission: this.parentPermissionOf(node),
        })),
        refusal: (action, rows, from = 'keys') => this.rebuilding(action) ? '' : actionRefusal(action, rows, {
            scope: this.storageDescriptor ?? null,
            caps: this.storageDescriptor?.rootId
                ? rowCaps(this.storage.for(this.storageDescriptor), rows.map(row => row.item))
                : NO_CAPABILITIES,
            connectorCaps: this.caps,
            deletesForGood: !!this.writeConnector?.deleteForGood,
            held: this.fileActionService.clipboard.contents,
            destination: this.writeDestination(from),
        }),
        run: (action, rows, from = 'keys') => this.runAction(action, rows, from),
        destination: () => null,
    };

    private keyboardList: TreeNode<S3ObjectNode>[] = [];
    private keyboardListOf: unknown = null;

    onSelectionChange(nodes: TreeNode<S3ObjectNode>[]): void {
        this.selectedNodes = nodes ?? [];
        this.selectedItems = this.selectedNodes.map(n => toExplorerItem(n, this.storageDescriptor));
        this.selectedIds = new Set(this.selectedNodes.map(n => n.data.id));
        this.toolbarSlot.setSelectionCount(this.selectedNodes.length);
    }

    isSelected(node: TreeNode<S3ObjectNode>): boolean {
        return this.selectedIds.has(node.data.id);
    }

    // True when a row is inside a folder that is itself selected. Purely a
    // display concern: such rows are NOT in selectedNodes — the folder is the
    // atom, and delete/copy-move recurse server-side from its key. Rendering
    // them as untouched was misleading, since the folder's actions include them.
    isCoveredByAncestor(node: TreeNode<S3ObjectNode>): boolean {
        return this.selectedIds.size > 0 && hasAncestorIn(node, this.selectedIds);
    }

    // What the row renders as selected: either checked in its own right, or
    // covered by a selected ancestor.
    isRowSelected(node: TreeNode<S3ObjectNode>): boolean {
        return this.isSelected(node) || this.isCoveredByAncestor(node);
    }

    // A folder is an atom: this deliberately does NOT walk into children to ADD
    // them. PrimeNG's TreeTable hard-codes propagation in both directions, which
    // is why this component owns selection instead of the table — a
    // parent auto-selected from a partly-loaded subtree would let a delete
    // remove objects the user never saw.
    //
    // Checking a node does drop any already-selected descendants, which only
    // ever shrinks the selection. It walks the parent links of the few nodes
    // already selected, never the tree, and it keeps delete from acting twice
    // on objects the newly-checked folder already covers.
    toggleNode(node: TreeNode<S3ObjectNode>, checked: boolean): void {
        if (checked === this.isSelected(node)) {
            return;
        }
        if (!checked) {
            // Remove by id, not by object identity, so membership and removal
            // use the same key the guard above tested.
            this.onSelectionChange(this.selectedNodes.filter(n => n.data.id !== node.data.id));
            return;
        }
        const folder = new Set([node.data.id]);
        this.onSelectionChange([
            ...this.selectedNodes.filter(n => !hasAncestorIn(n, folder)),
            node,
        ]);
    }

    /**
     * The folder Upload, New folder and Paste act in: the one the first selected row sits in,
     * which is the target all three resolve through containingPrefixOf, and the scope root
     * when nothing is selected.
     */
    private get locationLevel(): PlacePermission | undefined {
        return this.levelAround(this.selectedNodes[0]);
    }

    private folderAround(node: TreeNode<S3ObjectNode> | null | undefined): string {
        return node ? this.containingPrefixOf(node) : this.scopeRootId;
    }

    private levelAround(node: TreeNode<S3ObjectNode> | null | undefined): PlacePermission | undefined {
        return permissionAt(node ? this.containingPermissionOf(node) : this.rootPermission,
                            this.storageDescriptor?.permission);
    }

    /** The weakest level across the selection, so one read-only row gates the batch. */
    private get selectionLevel(): PlacePermission | undefined {
        return this.selectedItems.length
            ? weakestPermissionAt(this.selectedItems, this.storageDescriptor?.permission)
            : this.locationLevel;
    }

    /** Search reads the whole bucket, which a connection shared only as Upload only cannot. */
    get searchRefusal(): string { return readRefusal(this.storageDescriptor?.permission, 'this connection'); }

    get canWriteHere(): boolean { return writeAllowed(this.locationLevel) && !this.deletingHere; }

    /** Shared as Upload only: the empty state offers a place to drop files, not an empty folder. */
    get writeOnlyHere(): boolean { return writeOnly(this.locationLevel); }

    /** What this visit added to an Upload only root: its only rows, since nothing else lists. */
    get sentHere(): readonly SentFile[] {
        const nodes = this.writeOnlyHere ? this.s3ObjectsTreeNodes ?? [] : [];
        if (nodes !== this.sentFrom || nodes.length !== this.sent.length) {
            this.sentFrom = nodes;
            this.sent = nodes.map(node => ({ name: node.data?.name, size: node.data?.size, lastModified: node.data?.lastModified }));
        }
        return this.sent;
    }

    private sentFrom: readonly TreeNode<S3ObjectNode>[] = [];
    private sent: readonly SentFile[] = [];

    /** The scope's root by its own name, for the Upload only title. */
    get rootPlaceName(): string {
        const sd = this.storageDescriptor;
        return (sd ? scopeRootLabel(sd) : '') || '';
    }

    private get deletingHere(): string | null {
        const sd = this.storageDescriptor;
        return sd ? this.deletions.refusalInto(storageRef(sd), this.folderAround(this.selectedNodes[0])) : null;
    }

    private readonly placeAt = placeCapsMemo();

    /** The toolbar's capabilities in the folder the location actions target (see locationLevel). */
    private get placeHere(): PlaceCaps {
        const sd = this.storageDescriptor;
        return this.placeAt(sd?.rootId ? this.storage.for(sd) : undefined, this.caps,
                            this.folderAround(this.selectedNodes[0]));
    }

    get toolbarCaps(): EffectiveCapabilities { return this.placeHere.caps; }

    /** Upload, or Add files where the files are already on this computer (This PC). */
    get uploadLabel(): string {
        return addFilesLabelOf(this.storageDescriptor?.connector);
    }

    /** Whether the toolbar offers Show hidden items: a connector that hides some (This PC). */
    get showHiddenOffered(): boolean {
        return !!this.hiddenItems && !!this.storageDescriptor?.rootId
            && !!this.storage.for(this.storageDescriptor).capabilities().hiddenItems;
    }

    get showHidden(): boolean { return !!this.hiddenItems?.showing; }

    /** The toolbar's Show hidden items: kept, and every view of This PC lists again. */
    setShowHidden(on: boolean): void { void this.hiddenItems?.set(on); }

    get trashName(): string {
        return this.storageDescriptor ? trashNameFor(this.storage.for(this.storageDescriptor), this.storageDescriptor.connector) : 'the trash';
    }

    /** False with a row inside an archive selected: the write controls are left out, not greyed. */
    private get writeConnector(): Connector | undefined {
        return this.storageDescriptor?.rootId ? this.storage.for(this.storageDescriptor) : undefined;
    }

    get writableHere(): boolean {
        return writeControlsShown(this.placeHere, this.writeConnector, this.canWriteHere);
    }

    get neverWrittenHere(): boolean {
        return connectorNeverWrites(this.writeConnector);
    }

    /** True with nothing selected too, so the toolbar's Share stays where a file could be picked. */
    get selectionHasFile(): boolean { return !this.selectedItems.length || this.selectedItems.some(i => !i.isFolder); }

    get canDeleteSelection(): boolean { return deleteAllowed(this.selectionLevel); }

    /** One reason per scope; ExplorerActionsComponent's inputs say why there are two. */
    /** Why writes into the location are refused: the place's own reason first (GitHub, an
     *  archive), since no grant changes it; otherwise the level's. */
    get locationDenyReason(): string {
        return this.deletingHere || readOnlyReasonAt(this.writeConnector, this.storageDescriptor, this.folderAround(this.selectedNodes[0]))
            || this.levelDenyReason;
    }

    private get levelDenyReason(): string {
        return denialReason(this.locationLevel, { name: this.placeName });
    }

    get selectionDenyReason(): string {
        return this.selectedItems.length
            ? changeDenial(this.selectedItems, this.storageDescriptor)
            : this.levelDenyReason;
    }

    get renameDenyReason(): string {
        const [node] = this.selectedNodes;
        return node
            ? renameRefusal(this.storageDescriptor, toExplorerItem(node, this.storageDescriptor),
                            this.parentPermissionOf(node), { name: 'the selected item' })
            : '';
    }

    rename(items: readonly ExplorerItem[]): void {
        if (items.length !== 1) { return; }
        this.fileActionService.rename.openDialog({ storageDescriptor: this.storageDescriptor, item: items[0] });
    }

    /** A folder as the user sees it, not its absolute key. */
    private folderName(prefix: string): string {
        const sd = this.storageDescriptor;
        return (sd ? toPlaceName(sd, prefix) : '') || 'this connection';
    }

    /** The folder the location actions target. */
    private get placeName(): string {
        return this.folderName(this.folderAround(this.selectedNodes[0]));
    }

    // Bound once in the header cell, not per row, so O(roots) per CD cycle.
    get allRootSelected(): boolean {
        const roots = this.s3ObjectsTreeNodes?.filter(n => !n.data.more);
        return !!roots?.length && roots.every(n => this.selectedIds.has(n.data.id));
    }

    // Root level only. Because a folder is an atom, the roots already cover every
    // object for the actions that recurse (delete, copy/move); adding descendants
    // would make a delete act twice on the same objects.
    toggleSelectAll(checked: boolean): void {
        this.onSelectionChange(checked ? (this.s3ObjectsTreeNodes ?? []).filter(n => !n.data.more) : []);
    }

    private keyboardRows(): readonly TreeNode<S3ObjectNode>[] {
        const serialized = this.treeTable?.serializedValue ?? null;
        if (serialized !== this.keyboardListOf) {
            this.keyboardList = (serialized ?? []).map(row => row.node);
            this.keyboardListOf = serialized;
        }
        return this.keyboardList;
    }

    /** Through open(), which downloads instead where the connector withdraws viewing. */
    private openNodeFile(node: TreeNode<S3ObjectNode>): void {
        this.fileActionService.open(this.storageDescriptor, toExplorerItem(node, this.storageDescriptor),
            this.siblingFilesOf(node));
    }

    /**
     * The rows of the node's own level, in the order on screen (the rows Enter walks), so the
     * viewer's Next follows what is shown, whether it was opened by double-click, Enter or the
     * menu's View. Which of them are files to view is `viewableSiblings`'s call, not this view's.
     */
    private siblingFilesOf(node: TreeNode<S3ObjectNode>): ExplorerItem[] {
        return this.keyboardRows().filter(row => row.parent === node.parent && !row.data.more)
            .map(row => toExplorerItem(row, this.storageDescriptor));
    }

    /** A double-click opens a file and opens or closes a folder, as the Explorer's list does. */
    onRowDblClick(event: MouseEvent, node: TreeNode<S3ObjectNode>): void {
        if ((event.target as HTMLElement)?.closest?.('[data-no-row-action], .p-treetable-toggler')) {
            return;
        }
        if (isBranch(node.data)) {
            this.setNodeExpanded(node, !node.expanded);
            return;
        }
        this.openNodeFile(node);
    }

    private setNodeExpanded(node: TreeNode<S3ObjectNode>, expanded: boolean): void {
        if (!!node.expanded === expanded) {
            return;
        }
        node.expanded = expanded;
        if (this.treeTable) {
            this.treeTable.updateSerializedValue();
            this.treeTable.tableService.onUIUpdate(this.treeTable.value);
        }
        const event = { originalEvent: new Event('keydown'), node };
        if (expanded) {
            this.onNodeExpand(event);
        } else {
            this.onNodeCollapse(event);
        }
    }

    /** Undefined for Name on a wide screen, which takes the room the others leave. */
    getColumnWidth(name: string): string | undefined {
        return this.columns.find(col => col.field === name).size;
    }

    getColumns(): Column[] {
        if (this.isMobileLayout) {
            return [
                { field: 'name', header: 'Name', size: `calc(90% - ${UTILITY_COLUMN_REM}rem)` },
                {
                    field: 'actions',
                    header: '',
                    size: `${UTILITY_COLUMN_REM}rem`,
                    notSortable: true,
                    resizable: false,
                }
            ];
        }
        // IANA zone — DST-stable identifier of the user's current zone (e.g.
        // "Europe/Berlin"), surfaced in the header tooltip so the (local) label
        // is precise on hover without enlarging the column.
        const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
        // Type, Size and the date hold bounded text ("jpeg", "1023.99 kB", "2026-10-20 18:09:05"),
        // so they are fixed px and Name takes whatever is left (no width: in a fixed-layout table
        // that is the remainder). Not max(px, %): Chrome's fixed table layout reads a max() over a
        // percentage as auto, and the four columns came out equal.
        return [
            { field: 'name', header: 'Name' },
            { field: 'extension', header: 'Type', size: `${TYPE_PX}px` },
            { field: 'size', header: 'Size', size: `${SIZE_PX}px` },
            {
                field: 'lastModified',
                header: 'Modified (local)',
                size: `${DATE_PX}px`,
                tooltip: `Times shown in your local timezone (${timeZone})`,
            },
            // Absolute, not proportional: the cell holds a fixed-size glyph and
            // PrimeNG clips it rather than letting it spill.
            {
                field: 'actions',
                header: '',
                size: `${UTILITY_COLUMN_REM}rem`,
                notSortable: true,
                resizable: false,
            }
        ];
    }

    /** The exact bytes behind the Size cell's rounded figure. */
    sizeTitle(data: { folder?: boolean; size?: number }): string | null {
        return data.folder ? null : exactBytes(data.size);
    }

    /** Blank for a folder and for a file with no size (a decoded `.gz`), which `filesize` throws on. */
    sizeText(data: { folder?: boolean; size?: number }): string {
        return data.folder ? '' : sizeLabel(data.size);
    }

    /** A file's phone line, under the name: "328.75 kB · Oct 20, 18:09", dated as the Explorer's list is. */
    metaLine(data: { size?: number; lastModified?: string | Date }): string {
        return sizeAndDate(data.size, compactDate(data.lastModified));
    }

    onSortClick(col: any) {
        if (!col.notSortable) {
            this.analyticsService.trackSort(col.field);
        }
    }

    // Sorts the array in the event, not the tree: PrimeNG emits sortFunction once
    // per level as sortNodes() recurses. Neither a re-entrancy guard nor an
    // s3ObjectsTreeNodes copy belongs here — sortSingle() already reallocates the
    // serializedValue the rows bind (and the sort-integration tests).
    onSort(event: TreeTableSortEvent) {
        this.explorerService.onSort(event);
    }

    onNodeExpand(event: TreeTableNodeExpandEvent<S3ObjectNode>) {
        this.analyticsService.trackFolderExpand(this.storageDescriptor?.connector);
        this.s3ExplorerStateService.saveExpandedPath(this.storageDescriptor, listingId(event.node.data));
        this.refreshNodes(this.explorerService.loadFiles(this.storageDescriptor, this.treeRoot, event.node, this.listOptions));
    }

    /** A Load more row: shows the page its folder holds in reserve and fetches the next. */
    loadMore(node: TreeNode<S3ObjectNode>): void {
        this.explorerService.loadMore(this.treeRoot, node);
    }

    onNodeCollapse(event: TreeTableNodeCollapseEvent<S3ObjectNode>) {
        this.analyticsService.trackFolderCollapse(this.storageDescriptor?.connector);
        this.s3ExplorerStateService.removeExpandedPath(this.storageDescriptor, listingId(event.node.data))
    }

    // The empty-bucket message row passes no node, which uploadFilesTo reads as the scope root.
    uploadFiles(fileHandles: FileHandle[], node: TreeNode<S3ObjectNode>) {
        this.uploadFilesTo(fileHandles, node ? this.containingPrefixOf(node) : null);
    }

    /**
     * An OS drop: where it lands is settled now, while the row it landed on is still there and
     * the view still shows the storage it was dropped on.
     */
    uploadDropped(dropped: DroppedFiles, node: TreeNode<S3ObjectNode>) {
        const prefix = this.folderAround(node);
        const sd = this.storageDescriptor;
        void dropped.then(fileHandles => {
            if (fileHandles.length) {
                this.uploadFilesTo(fileHandles, prefix, sd);
            }
        });
    }

    uploadFilesTo(fileHandles: FileHandle[], prefix: string | null, sd = this.storageDescriptor) {
        const keyPrefix = prefix ?? this.scopeRootId;
        this.fileActionService.filesUpload.upload(new FilesUploadDescriptor(sd, keyPrefix, fileHandles));
        // Close the upload dialog, whichever entry point opened it (empty-bucket
        // link, row-menu action, or drag-and-drop onto a row).
        this.uploadDialogVisible = false;
    }

    async copyMoveFiles(drop: ExistingFileDrop, destinationNode: TreeNode<S3ObjectNode> | null): Promise<void> {
        const batchId = crypto.randomUUID();
        // Held across the await: the pane can be pointed elsewhere while the transfer
        // runs, and the batch belongs to the storage that was written to.
        const sd = this.storageDescriptor;
        await this.fileActionService.copyMove.copyMoveChecked([{
            sourceStorageDescriptor: drop.source,
            copyMoveItemsHandle: drop.handle,
            destinationStorageDescriptor: sd,
            destinationPrefix: destinationNode ? this.containingPrefixOf(destinationNode) : this.scopeRootId,
            batchId,
        }]);
        this.storage.for(sd).releaseBatch(batchId);
    }

    onFileCreated(s3Object: S3Object) {
        this.insert(s3Object, true);
    }

    private onFolderCreated(s3Object: S3Object): void {
        if (this.actingPane()) {
            this.cursor?.prefer(s3Object.key);
        }
        this.onFileUploaded(s3Object);
    }

    onFileUploaded(s3Object: S3Object) {
        this.insert(s3Object, false);
    }

    private insert(s3Object: S3Object, expanded: boolean): void {
        this.s3ObjectsTreeNodes = [...this.explorerService.buildTree(
            this.storageDescriptor, this.treeRoot, [s3Object], expanded)];
        // A row's address is its selection key, and this can change one: an object named
        // after an existing folder turns that row into a file. The nodes are the same
        // objects, so re-reading them keeps the selection on what the user ticked.
        this.onSelectionChange(this.selectedNodes);
    }

    /** Shows what a copy or move put here. Its source side arrives on changes$, as removals. */
    onFileCopiedMoved(file: FileTransferResult): void {
        if (this.holds(file.destination, file.destinationObject.key)) {
            this.onFileUploaded(file.destinationObject);
        }
    }

    /**
     * Something moved out of the storage on screen: its row goes (one not loaded yet is kept off
     * the page that would show it). The folder it left is checked in pruneEmptied.
     */
    private removeMoved(id: string): void {
        if (!this.treeRoot) { return; }
        // findNode falls back to a same-named row of the other kind, which stays.
        this.removeRow(id, node => node.data.id === id);
    }

    /** Re-lists, quietly and in place, above each folder the removals left with no rows. */
    private pruneEmptied({ folderIds }: FoldersLeft): void {
        const root = this.treeRoot;
        const sd = this.storageDescriptor;
        // One listing per parent: siblings emptied together share it.
        const parents = new Set<string>();
        for (const id of folderIds) {
            const folder = id === '' ? undefined : this.explorerService.findNode(id, root, sd);
            if (!folder || folder.data.id !== id || (folder.children ?? []).length > 0
                    || parents.has(parentOf(id))) { continue; }
            parents.add(parentOf(id));
            this.untilDestroyed(this.explorerService.pruneEmptied(sd, root, folder, this.listOptions).pipe(takeUntil(this.storageLeft$)))
                .subscribe({
                    next: nodes => {
                        if (root !== this.treeRoot) { return; }
                        this.s3ObjectsTreeNodes = [...nodes];
                        this.pruneSelectionToTree();
                    },
                    // A failed check changes nothing on screen; the next listing settles it.
                    error: () => {},
                });
        }
    }

    onRenamed(result: RenameResult): void {
        if (!this.holds(result.storage, result.item.id)) {
            return;
        }
        if (result.complete) {
            const old = this.explorerService.findNode(result.item.id, this.treeRoot, this.storageDescriptor);
            // findNode falls back to a same-named row of the other kind.
            if (old && old.data.id === result.item.id) {
                this.removeItem(toExplorerItem(old, this.storageDescriptor));
            }
        }
        if (this.actingPane()) {
            this.cursor?.prefer(result.newId);
        }
        const parent = this.explorerService.findNode(result.item.parentId, this.treeRoot, this.storageDescriptor);
        const listed$ = this.explorerService.loadFiles(this.storageDescriptor, this.treeRoot, parent ?? this.treeRoot, this.listOptions);
        // Quietly: the rename has already changed the rows in place.
        this.refreshNodes(result.complete && result.item.isFolder
            ? listed$.pipe(switchMap(() =>
                this.explorerService.loadExpandedNodeFiles(this.storageDescriptor, this.treeRoot, result.newId, this.listOptions)))
            : listed$, true);
    }

    /**
     * Whether the tree on screen is where this object belongs. The key decides it, not the
     * scope the transfer was issued under — the pane can widen while one is in flight. A
     * key from outside would have to be readdressed to be shown, and the address it got
     * would name whatever really sits there.
     */
    private holds(ref: StorageRef, key: string): boolean {
        return sameStorage(this.storageDescriptor, ref)
            && key.startsWith(scopeRoot(this.storageDescriptor));
    }

    private currentNode(): TreeNode<S3ObjectNode> | null {
        const current = this.cursor?.currentRow() ?? null;
        return current && this.isInTree(current) ? current : null;
    }

    private actionRows(): ActionRow[] {
        const current = this.currentNode();
        // The cursor on a Load more row names no object for Delete, Rename or Copy to act on.
        const nodes = this.selectedNodes.length ? this.selectedNodes
            : current && !current.data.more ? [current] : [];
        return nodes.map(node => ({
            item: toExplorerItem(node, this.storageDescriptor),
            parentPermission: this.parentPermissionOf(node),
        }));
    }

    /** Keys write around the current row; the menu, as the toolbar, around the first ticked row. */
    private writeDestination(from: ActionSource): Destination {
        const around = from === 'keys' ? this.currentNode() : this.selectedNodes[0];
        const id = this.folderAround(around);
        return { id, level: this.levelAround(around), name: this.folderName(id),
            readOnlyReason: readOnlyReasonAt(this.writeConnector, this.storageDescriptor, id) };
    }

    private rebuilding(action: CommandAction): boolean {
        return (action === 'paste' || action === 'newFolder' || action === 'upload') && this.s3ObjectsTreeNodes == null;
    }

    private runAction(action: CommandAction, rows: readonly ActionRow[], from: ActionSource): void {
        const items = rows.map(row => row.item);
        switch (action) {
            case 'rename': this.rename(items); break;
            case 'delete': this.deleteItems(items); break;
            case 'deleteForGood': this.deleteItems(items, true); break;
            case 'copy': this.copyItems(items); break;
            case 'cut': this.cutItems(items); break;
            case 'paste':
                if (!this.rebuilding(action)) { this.pasteInto(this.writeDestination(from).id); }
                break;
            case 'newFolder':
                if (!this.rebuilding(action)) { this.createFolderIn(this.writeDestination(from).id); }
                break;
            case 'properties':
                this.fileActionService.handleItemMenuClick({
                    action: 'properties', storageDescriptor: this.storageDescriptor, item: items[0],
                });
                break;
            case 'selectAll':
                if (this.s3ObjectsTreeNodes?.length) { this.toggleSelectAll(true); }
                break;
            case 'search': this.onOpenSearch(); break;
            case 'refresh': this.loadFiles(); break;
            case 'download':
                this.fileActionService.downloadFiles.download(this.storageDescriptor, items);
                break;
            // The dialog rather than the system's file picker: a menu pick is no user gesture,
            // and Chromium opens a file picker only on one.
            case 'upload':
                if (!this.rebuilding(action)) { this.showUploadDialog(this.writeDestination(from).id); }
                break;
        }
    }

    private actingPane(): boolean {
        return !this.paneId || this.paneId === this.panes?.focusedId;
    }

    private showing(ref: StorageRef): boolean {
        return sameStorage(this.storageDescriptor, ref);
    }

    private showingScope(ref: StorageRef): boolean {
        return sameScopedStorage(this.storageDescriptor, ref);
    }

    removeItem(item: ExplorerItem) {
        this.removeRow(item.id);
    }

    /** Takes the row `id` off the tree; one not loaded is kept off the page that would show it. */
    private removeRow(id: string, isIt: (node: TreeNode<S3ObjectNode>) => boolean = () => true): void {
        // A target inside a folder that left would upload at the wrong depth, and bring it back.
        if (id.endsWith('/') && this.uploadTargetPrefix?.startsWith(id)) {
            this.uploadDialogVisible = false;
            this.uploadTargetPrefix = null;
        }
        const node = this.explorerService.findNode(id, this.treeRoot, this.storageDescriptor);
        if (!node || !isIt(node)) {
            this.markGone(id);
            return;
        }
        this.s3ObjectsTreeNodes = [...this.explorerService.removeNode(this.treeRoot, node)];
        this.pruneSelectionToTree();
    }

    /** Tells the pager of the folder `id` sat in that it left, where that folder is in the tree. */
    private markGone(id: string): void {
        if (!this.treeRoot) { return; }
        const parentId = parentOf(id);
        const folder = parentId === this.scopeRootId ? this.treeRoot
            : this.explorerService.findNode(parentId, this.treeRoot, this.storageDescriptor);
        if (folder && folder.data.id === parentId) {
            this.explorerService.markRemoved(folder, id);
        }
    }

    // Against the tree, not the removed node: a checked descendant of a removed folder is a
    // different object, and an identity filter left it selected with no row on screen.
    private pruneSelectionToTree(): void {
        const roots = new Set(this.treeRoot?.children);
        this.onSelectionChange(this.selectedNodes.filter(selectedNode => this.isInTree(selectedNode, roots)));
    }

    // Relies on removeNode detaching whatever it removes; explorer.service.spec.ts locks that invariant.
    private isInTree(node: TreeNode<S3ObjectNode>,
                     roots: ReadonlySet<TreeNode<S3ObjectNode>> = new Set(this.treeRoot?.children)): boolean {
        let top = node;
        while (top.parent) {
            top = top.parent;
        }
        // PrimeNG's TreeTable sets every top-level node's parent to null when it renders.
        return top === this.treeRoot || roots.has(top);
    }

    loadFiles() {
        // The rebuild below mints new node objects, so anything still in the
        // selection points at discarded nodes — a stale drag and delete payload.
        this.onSelectionChange([]);
        this.explorerService.release(this.treeRoot);
        // Every row id below is grown from the root's, so the root must carry one.
        this.treeRoot = { data: { id: this.scopeRootId, name: '' }, children: [] };
        this.s3ObjectsTreeNodes = null;
        this.loadError = null;
        this.refreshNodes(
            this.explorerService.loadExpandedNodeFiles(this.storageDescriptor, this.treeRoot, '', this.listOptions).pipe(
                switchMap(() => this.explorerService.loadFiles(this.storageDescriptor, this.treeRoot, this.treeRoot, this.listOptions)),
            ),
        );
    }

    /** Lists `folderId` again, quietly, if it is the tree's root or a folder already open in it. */
    private relistLoaded(folderId: string): void {
        if (!this.treeRoot) { return; }
        const folder = folderId === this.scopeRootId ? this.treeRoot
            : this.explorerService.findNode(folderId, this.treeRoot, this.storageDescriptor);
        if (!folder || folder.data.id !== folderId || (folder !== this.treeRoot && !folder.expanded)) { return; }
        this.refreshNodes(this.explorerService.loadFiles(this.storageDescriptor, this.treeRoot, folder, this.listOptions), true);
    }

    /** Show deleted lists every folder from its history; the pane's own, kept in the nav state. */
    private get listOptions(): ListOptions {
        return this.nav.showDeleted ? { includeDeleted: true } : {};
    }

    /** The toolbar's Show deleted: the tree is listed again, from its history or without it. */
    get showDeleted(): boolean { return this.nav.showDeleted; }

    setShowDeleted(on: boolean): void {
        if (on === this.nav.showDeleted) { return; }
        this.nav.setShowDeleted(on);
        this.loadFiles();
    }

    /** `quiet`: a re-list behind rows already on screen, which keeps them up without the mask. */
    private refreshNodes(source$: Observable<TreeNode<S3ObjectNode>[]>, quiet = false): void {
        if (!quiet) {
            this.showSpinner = true;
        }
        // A listing of the storage just left must not land, its error least of all.
        this.untilDestroyed(source$.pipe(takeUntil(this.storageLeft$))).subscribe({
            next: nodes => {
                this.showSpinner = false;
                this.loadError = null;
                this.s3ObjectsTreeNodes = [...nodes];
                this.isVirtualScrollItemSizeSet = false;
            },
            error: err => {
                this.showSpinner = false;
                const problem = describeLoadError(err, this.storageDescriptor);
                // A tree with no rows has the empty state to say so, with Try again; one
                // with rows (an expand, a re-list after a transfer) keeps them and toasts.
                if (this.s3ObjectsTreeNodes?.length) {
                    this.messageService.add(loadProblemToast(problem));
                } else {
                    this.loadError = problem;
                }
            },
        });
    }

    deleteItems(items: readonly ExplorerItem[], forGood = false): void {
        if (items.length === 0) {
            this.messageService.add({ severity: 'warn', summary: 'Select at least one item to delete.', life: 4000 });
            return;
        }
        this.fileActionService.delete.delete({ storageDescriptor: this.storageDescriptor, items: [...items], forGood });
    }

    copyItems(items: readonly ExplorerItem[]): void {
        this.putOnClipboard(items, 'copy', 'copy');
    }

    cutItems(items: readonly ExplorerItem[]): void {
        this.putOnClipboard(items, 'move', 'cut');
    }

    private putOnClipboard(items: readonly ExplorerItem[], mode: 'copy' | 'move', verb: 'copy' | 'cut'): void {
        if (items.length === 0) {
            this.messageService.add({ severity: 'warn', summary: `Select at least one item to ${verb}.`, life: 4000 });
            return;
        }
        this.fileActionService.clipboard.set(this.storageDescriptor, [...items], mode);
    }

    onPasteSelected(): void {
        this.pasteInto(this.folderAround(this.selectedNodes[0]));
    }

    private pasteInto(prefix: string): void {
        void this.fileActionService.paste.paste({ storageDescriptor: this.storageDescriptor, prefix });
    }

    /** What the toolbar's Compare opens for the selection, or why not. */
    get compareOffer(): CompareOffer {
        return this.fileActionService.compare.offer(this.storageDescriptor, this.selectedItems);
    }

    compareSelected(): void {
        this.fileActionService.compare.openOffer(this.compareOffer);
    }

    /** Folders go in too: the dialog leaves them out of pre-signed links itself. */
    onShareSelected(): void {
        this.fileActionService.share.open(this.storageDescriptor, this.selectedItems);
    }

    /** The selection, or the bucket (or the connection's scope) when nothing is selected. */
    onUseWithAi(): void {
        const items = this.selectedItems.length ? this.selectedItems
            : [folderItemAt(this.storageDescriptor, scopeRoot(this.storageDescriptor))];
        this.fileActionService.share.open(this.storageDescriptor, items, { method: 'ai' });
    }

    onCreateFolder(): void {
        this.createFolderIn(this.folderAround(this.selectedNodes[0]));
    }

    private createFolderIn(prefix: string): void {
        this.fileActionService.createFolder.openCreateFolderDialog({ storageDescriptor: this.storageDescriptor, key: prefix });
    }

    onItemMenu($event: MouseEvent, rowNode: any) {
        this.itemMenuRequests.next({
            storageDescriptor: this.storageDescriptor,
            browserEvent: $event,
            item: toExplorerItem(rowNode, this.storageDescriptor),
            parentPermission: this.parentPermissionOf(rowNode),
            selection: {
                items: this.selectedItems,
                run: {
                    share: () => this.onShareSelected(),
                    copy: items => this.copyItems(items),
                    cut: items => this.cutItems(items),
                    delete: items => this.deleteItems(items),
                },
                deleteDenied: this.selectionDenyReason,
            },
            siblings: () => this.siblingFilesOf(rowNode),
        });
    }

    get uploadDialogHeader(): string {
        const relative = toRelativeKey(this.storageDescriptor, this.uploadTargetPrefix ?? '');
        return relative ? `Upload to ${relative}` : 'Upload to bucket root';
    }

    /** The upload dialog, writing into `prefix`, or the scope's root when null. */
    showUploadDialog(prefix: string | null = null) {
        this.uploadTargetPrefix = prefix;
        this.uploadDialogVisible = true;
    }

    private untilDestroyed<T>(source: Observable<T>): Observable<T> {
        return source.pipe(takeUntilDestroyed(this.destroyRef));
    }
}
