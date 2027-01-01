import { AfterViewInit, Component, ElementRef, EventEmitter, Input, NgZone, OnChanges, OnDestroy, Optional, Output, SimpleChanges, ViewChild, ChangeDetectionStrategy } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MessageService, TreeNode } from 'primeng/api';
import { catchError, filter, firstValueFrom, of, Subject, Subscription } from 'rxjs';
import { Tree, TreeNodeExpandEvent, TreeNodeSelectEvent, TreeNodeUnSelectEvent } from 'primeng/tree';
import { ConnectorRegistry } from '../../../connectors/connector-registry.service';
import { ConnectionScope, sameStorage, toAbsoluteKey } from '../../../common/connection-scope';
import { ActionsService } from '../../../file-actions/actions.service';
import { scopeRootLabel } from '../explorer-mappers';
import { ExplorerItem, parentOf } from '../../../common/explorer-item';
import { ExplorerChange, FoldersLeft } from '../../../common/explorer-change';
import { DroppedFiles, ExistingFileDrop } from '../../../../common/directives/file-drop-area/dropped-files';
import { defaultOrder } from '../../../common/entry-sort';
import { CutPaths } from '../../../common/cut-paths';
import { PlacePermission } from '../../../common/access-level';
import type { ActionRow } from '../../../common/keyboard/action-target';
import { archiveSegmentLabel, isArchiveRootId } from '../../../common/archive/archive-path';
import { describeLoadError, loadProblemToast } from '../../../common/load-problem';
import { pagedFolder } from '../../../common/paged-folder';
import { folderPage } from '../../../connectors/folder-page';
import { revealDelta } from '../../../common/keyboard/current-row/reveal';
import { rootsAreFolders } from '../../../connectors/connection-types';
import { HiddenItemsSetting } from '../../../connectors/disk/hidden-items.service';

const NEVER_SUPERSEDED = (): boolean => false;

function withoutMore<T extends TreeNode<FolderData>>(children: T[] | undefined): T[] {
    return (children ?? []).filter(child => !child.data!.more);
}

function moreOf<T extends TreeNode<FolderData>>(children: T[] | undefined): T[] {
    return (children ?? []).filter(child => child.data!.more);
}

interface FolderData {
    id: string; displayPath: string; name: string; ancestorIds: readonly string[];
    /** A node's own level; the root's comes from its own listing and is absent where that listing reports none. */
    permission?: PlacePermission;
    /**
     * An archive's root, put into the tree while the pane is inside it. A folders-only listing
     * never names an archive (it is a file), so without this the tree would stop at the folder
     * holding it.
     */
    archive?: true;
    /** Another root, listed beside the open one: picking it switches the pane to that root. */
    place?: string;
    /** The position the listing asked for, kept so a later page sorts beside it the same way. */
    rank?: number;
    /** The "Load more" row closing a node whose folder has pages not yet shown. */
    more?: true;
}

/** Another root of the connection, listed beside the open one (This PC's Home and drives). */
export interface FolderPlace { rootId: string; label: string }

/** A place's node id: never a folder's, whose ids are keys within the open root. */
const PLACE_ID = '\u0000place:';

/** A node's pages: the reserve its pager holds back, and the trigger that shows it. */
interface NodePager {
    more$: Subject<void>;
    /** Sub-folders removed from this node: its pages fetched ahead leave them out. */
    removed$: Subject<string>;
    subscription: Subscription;
}

@Component({
    selector: 'app-folder-tree',
    templateUrl: './folder-tree.component.html',
    styleUrls: ['./folder-tree.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class FolderTreeComponent implements OnChanges, AfterViewInit, OnDestroy {

    /**
     * Both inputs are declarative: the tree expands and selects down to `folderId`
     * whenever either changes. Angular applies all inputs before calling
     * ngOnChanges, so there is no window where a caller can ask for a location
     * the tree doesn't yet have a bucket for — which is why this is bound rather
     * than driven by the parent reaching in through a @ViewChild.
     */
    @Input() storageDescriptor: ConnectionScope | null = null;
    @Input() folderId = '';
    @Input() cutPaths = CutPaths.EMPTY;
    @Input() deletingPaths = CutPaths.EMPTY;
    /** The connection maximum; a row's own level, when it has one, overrides it. */
    @Input() connectionPermission?: PlacePermission;

    /**
     * The connection's roots, the open one among them, where they are folders (This PC): the tree
     * lists the others beside the open root, in this order, as File Explorer lists Home and the
     * drives side by side. Null for a tree of the open root alone.
     */
    @Input() places: readonly FolderPlace[] | null = null;
    /** A place picked: the pane switches to that root, which becomes the tree's open root. */
    @Output() switchPlace = new EventEmitter<string>();

    @Output() selectFolder = new EventEmitter<{ folderId: string; permission?: PlacePermission }>();
    /**
     * The level held in the folder the tree just revealed. Distinct from selectFolder because a
     * reveal is a consequence of navigation, not a request for it — emitting selectFolder here
     * would send the pane round the same loop that triggered the reveal.
     */
    @Output() folderResolved = new EventEmitter<{ folderId: string; permission?: PlacePermission }>();
    @Output() itemMenu = new EventEmitter<{ event: MouseEvent; item: ExplorerItem; parentPermission?: PlacePermission }>();
    @Output() uploadDrop = new EventEmitter<{ files: DroppedFiles; targetKey: string }>();
    @Output() copyMoveDrop = new EventEmitter<{ drop: ExistingFileDrop; targetKey: string }>();

    nodes: TreeNode<FolderData>[] = [];
    selected: TreeNode<FolderData> | null = null;
    loading = false;

    @ViewChild(Tree) private tree?: Tree;

    // A regex literal cannot appear in a template expression.
    readonly trailingSlash = /\/$/;

    /** Must match `.p-tree-node-content { height }` in the stylesheet. */
    readonly rowHeight = 28;
    /**
     * No space between rows either: the theme puts 2px between nodes and above each level, so rows
     * stood 30px apart while the scroller placed them 28px apart, and a folder revealed far down a
     * long tree was drawn below the view.
     */
    readonly treeTokens = { root: { gap: '0' } };

    /**
     * Rows are kept by folder, not by the row objects a redraw rebuilds: otherwise every redraw
     * re-creates every row and the one with keyboard focus drops it to the page. `key` is also
     * what PrimeNG finds a row by when it moves focus after a toggle.
     */
    readonly trackRow = (_: number, item: TreeNode<FolderData> | { node: TreeNode<FolderData> }): unknown =>
        ('node' in item ? item.node : item).key;

    /** The tree's name for a screen reader, which otherwise announced a bare "tree". */
    get ariaLabel(): string {
        const sd = this.storageDescriptor;
        return sd?.rootId ? `Folders in ${scopeRootLabel(sd)}` : 'Folders';
    }

    private readonly reloading = new Map<string, Promise<unknown>>();
    private readonly pendingReload = new Set<string>();
    /** Folders added to a node while its listing was in flight; that listing may predate them. */
    private readonly addedWhileLoading = new Map<TreeNode<FolderData>, ExplorerItem[]>();
    private readonly pagers = new Map<TreeNode<FolderData>, NodePager>();
    private revealVersion = 0;
    /** The bound folder's chain, scope root first: what the pane shows, which the selection can lag. */
    private openPath = new Set<string>();
    /** Folders on the open path that something left: each may be gone, which shows once the pane leaves it. */
    private emptiedOnPath = new Set<string>();
    // Resolves when the bucket root and its first level are loaded. Reveals await
    // it instead of re-listing the root themselves.
    private rootReady: Promise<void> | null = null;
    /** The open root's node: the first, unless places stand before it. */
    private root: TreeNode<FolderData> | null = null;

    constructor(private storage: ConnectorRegistry, private messageService: MessageService,
                private host: ElementRef<HTMLElement>, private zone: NgZone, actions: ActionsService,
                @Optional() hiddenItems?: HiddenItemsSetting) {
        // Show hidden items changes which folders there are: the tree lists again, and opens the
        // way to the pane's folder as it would on arriving.
        hiddenItems?.changes$.pipe(
            filter(() => !!this.storageDescriptor?.rootId && !!this.storage.for(this.storageDescriptor).capabilities().hiddenItems),
            takeUntilDestroyed(),
        ).subscribe(() => this.relist());
        // Every change on this storage, wherever it lies: the tree holds folders on any branch,
        // not only on the way to the one the pane shows.
        actions.changes$.pipe(
            filter(c => sameStorage(this.storageDescriptor, c.storage)),
            takeUntilDestroyed(),
        ).subscribe(c => void this.applyChange(c));
        actions.foldersLeft$.pipe(
            filter(left => sameStorage(this.storageDescriptor, left.storage)),
            takeUntilDestroyed(),
        ).subscribe(left => void this.checkEmptied(left));
    }

    /** Keeps the selected row in view when the tree gets shorter (the status strip appearing). */
    private resizeObserver?: ResizeObserver;
    private viewHeight = 0;

    ngAfterViewInit(): void {
        if (typeof ResizeObserver === 'undefined') { return; }
        // Not zone-patched: the callback runs outside Angular, and only scrolls.
        this.resizeObserver = new ResizeObserver(() => {
            const viewport = this.viewport();
            if (!viewport) { return; }
            const before = this.viewHeight;
            this.viewHeight = viewport.clientHeight;
            if (!this.selected || viewport.clientHeight >= before) { return; }
            const row = this.rowSpan(this.selected);
            // Only a row the shorter tree hid, which the taller one showed.
            if (row && row.bottom > viewport.scrollTop + viewport.clientHeight
                && row.bottom <= viewport.scrollTop + before) {
                this.tree?.scroller?.scrollTo({ top: row.bottom - viewport.clientHeight });
            }
        });
        this.resizeObserver.observe(this.host.nativeElement);
    }

    ngOnDestroy(): void {
        this.releasePagers();
        this.resizeObserver?.disconnect();
    }

    private releasePagers(): void {
        const pagers = [...this.pagers.values()];
        this.pagers.clear();
        pagers.forEach(pager => pager.subscription.unsubscribe());
    }

    ngOnChanges(changes: SimpleChanges): void {
        if (changes['storageDescriptor']) {
            this.releasePagers();
            const sd = this.storageDescriptor;
            this.openPath = new Set();
            this.emptiedOnPath.clear();
            if (!sd?.rootId) {
                this.nodes = [];
                this.root = null;
                this.selected = null;
                this.rootReady = null;
                return;
            }
            this.rootReady = this.initRoot(sd);
        } else if (changes['places'] && this.root) {
            this.arrange();
        }
        // Only these two drive the reveal. Any other input firing it would re-expand
        // whatever the user collapsed, since collapsing emits no navigation.
        if ((changes['storageDescriptor'] || changes['folderId']) && this.storageDescriptor?.rootId) {
            void this.reveal(this.folderId);
        }
    }

    /** The whole tree listed again from its root, the pane's folder revealed. */
    private relist(): void {
        const sd = this.storageDescriptor;
        if (!sd?.rootId) { return; }
        this.releasePagers();
        this.openPath = new Set();
        this.emptiedOnPath.clear();
        this.rootReady = this.initRoot(sd);
        void this.reveal(this.folderId);
    }

    private async initRoot(sd: ConnectionScope): Promise<void> {
        this.loading = true;
        const root: TreeNode<FolderData> = {
            key: toAbsoluteKey(sd, ''),
            label: scopeRootLabel(sd),
            data: {
                id: toAbsoluteKey(sd, ''), displayPath: '', name: scopeRootLabel(sd),
                ancestorIds: [toAbsoluteKey(sd, '')],
            },
            expanded: true,
            leaf: false,
            children: [],
        };
        this.root = root;
        this.arrange();
        this.selected = root;
        await this.loadChildren(root);
        // Read again: a pin restored before the roots were listed is named only by now.
        root.label = root.data.name = scopeRootLabel(sd);
        this.loading = false;
    }

    /** The open root among its places, each other place a node of its own that lists nothing. */
    private arrange(): void {
        const root = this.root!;
        const rootId = this.storageDescriptor?.rootId;
        const places = this.places ?? [];
        if (!places.some(place => place.rootId === rootId)) {
            this.nodes = [root];
            return;
        }
        this.nodes = places.map(place => place.rootId === rootId ? root : {
            key: PLACE_ID + place.rootId,
            label: place.label,
            data: { id: PLACE_ID + place.rootId, displayPath: '', name: place.label, ancestorIds: [], place: place.rootId },
            // A toggler, as File Explorer draws one: opening it opens the root.
            leaf: false,
            children: [],
        });
    }

    /** A place's node, picked by a click, Enter or its toggler: the pane goes to that root. */
    private pickPlace(node: TreeNode<FolderData>): void {
        node.expanded = false;
        this.selected = this.findNode(this.folderId) ?? this.root;
        if (this.tree) { this.tree.selection.set(this.selected); }
        this.redraw();
        this.switchPlace.emit(node.data!.place!);
    }

    isPlace(node: TreeNode<FolderData>): boolean {
        return !!node.data?.place;
    }

    /** A drive's place shows a drive, any other a folder. */
    isDrivePlace(node: TreeNode<FolderData>): boolean {
        return /^drive-/.test(node.data?.place ?? '');
    }

    /**
     * Re-lists an expanded node now, keeping the children it still has with their own subtrees,
     * so a branch open below it stays open. A collapsed node drops its children for its next
     * expand to list. Unknown folder is a no-op — nothing is cached.
     */
    async invalidate(folderId: string): Promise<void> {
        // A transfer publishes one change per object, so without coalescing a
        // 500-object move re-lists this node 500 times. One trailing
        // re-run still has to follow: the in-flight listing was issued before the
        // overlapping change landed, so it cannot show the result of it.
        const running = this.reloading.get(folderId);
        if (running !== undefined) {
            this.pendingReload.add(folderId);
            await running;
            return;
        }
        const node = this.findNode(folderId);
        if (!node) { return; }
        if (!node.expanded) {
            // The archive the pane is inside stays for loadChildren to carry over, and the node
            // then lists now: with that child left in place, an expand would not.
            const archives = (node.children ?? []).filter(child => child.data!.archive);
            node.children = archives;
            node.leaf = false;
            this.redraw();
            if (!archives.length) { return; }
        }
        const task = this.loadChildren(node).finally(() => {
            this.reloading.delete(folderId);
            if (this.pendingReload.delete(folderId)) { void this.invalidate(folderId); }
        });
        this.reloading.set(folderId, task);
        await task;
    }

    /**
     * Brings the tree in line with one change. What the producer described is applied without a
     * listing, since a transfer publishes one change per object; a re-list coalesces per node.
     */
    private async applyChange(c: ExplorerChange): Promise<void> {
        const entry = c.entry;
        // A change that names no row and no folder touches no folder.
        if (!entry && !c.entryIsFolder) { return; }
        const sd = this.storageDescriptor;
        const held = this.findNode(c.parentId);
        if (entry && !entry.gone) {
            if (!held) {
                const chain = await this.chainTo(c.parentId);
                if (sd !== this.storageDescriptor) { return; }
                this.descend(chain);
            }
            const parent = held ?? this.findNode(c.parentId);
            if (c.entryIsFolder && parent) { this.addTo(parent, entry.row); }
            return;
        }
        if (entry) {
            // The open folder (or one above it) stays while its delete waits on Undo: the pane
            // still shows it, and the server still has it.
            const shown = c.staged && this.openPath.has(entry.row.id);
            if (c.entryIsFolder && held && !shown) {
                this.removeChild(held, entry.row.id);
                // A listing already in flight was issued before the removal and would bring it back.
                if (held.loading) { void this.invalidate(c.parentId); }
            }
        } else if (held) {
            // A folder changed there, undescribed: a move's source side, one per object.
            void this.invalidate(c.parentId);
        }
    }

    /**
     * The removals ended, and each folder they left may have emptied away, since an S3
     * prefix exists only while a key sits under it, and with it every folder above that held
     * nothing else. A folder on the open path is checked once the pane leaves it.
     */
    private async checkEmptied(left: FoldersLeft): Promise<void> {
        const sd = this.storageDescriptor;
        const folders: string[] = [];
        for (const id of left.folderIds) {
            if (this.openPath.has(id)) {
                this.emptiedOnPath.add(id);
            } else {
                folders.push(id);
            }
        }
        const chains = await Promise.all(folders.map(async id => {
            const held = this.findNode(id);
            return held ? held.data!.ancestorIds : (await this.chainTo(id)).map(folder => folder.id);
        }));
        if (sd !== this.storageDescriptor) { return; }
        // Each folder above once, however many of the emptied ones share it.
        const listed = new Set<string>();
        for (const chain of chains) {
            this.relistAbove(chain, listed);
        }
    }

    /** A folder emptied while the pane showed it is checked once the pane has left it. */
    private relistEmptiedLeftBehind(): void {
        const listed = new Set<string>();
        for (const id of [...this.emptiedOnPath]) {
            if (this.openPath.has(id)) { continue; }
            this.emptiedOnPath.delete(id);
            const node = this.findNode(id);
            if (node) { this.relistAbove(node.data!.ancestorIds, listed); }
        }
    }

    /** Scope root first, `folderId` last; empty where the connector cannot say, since a
     *  change the tree cannot place is one it can skip. */
    private chainTo(folderId: string): Promise<ExplorerItem[]> {
        const sd = this.storageDescriptor;
        if (!sd?.rootId) { return Promise.resolve([]); }
        return firstValueFrom(this.storage.for(sd).ancestors(sd, folderId).pipe(
            catchError(() => of([] as ExplorerItem[]))), { defaultValue: [] });
    }

    /** Walks `chain` down from the root, adding the first folder a listed node lacks. */
    private descend(chain: readonly ExplorerItem[]): void {
        let node: TreeNode<FolderData> | undefined = this.root ?? undefined;
        if (!node || chain[0]?.id !== node.data!.id) { return; }
        for (const folder of chain.slice(1)) {
            const child = node.children?.find(c => c.data!.id === folder.id);
            if (!child) {
                this.addTo(node, folder);
                return;
            }
            node = child;
        }
    }

    /**
     * Re-lists each folder the tree holds above the last one in `chain` (scope root first), from
     * its parent up to the first folder on the open path: any of them may have gone with what
     * left, and the open path itself is what the pane shows. Re-lists keep their nodes and
     * coalesce per folder, so a transfer's one change per object costs a listing or two each.
     */
    private relistAbove(chain: readonly string[], listed = new Set<string>()): void {
        for (let i = chain.length - 2; i >= 0; i--) {
            if (!listed.has(chain[i])) {
                listed.add(chain[i]);
                void this.invalidate(chain[i]);
            }
            if (this.openPath.has(chain[i])) { return; }
        }
    }

    private removeChild(node: TreeNode<FolderData>, id: string): void {
        // Whether or not it is on screen yet: a page held ahead may still name it.
        this.pagers.get(node)?.removed$.next(id);
        const left = (node.children ?? []).filter(child => child.data!.id !== id);
        if (left.length === (node.children ?? []).length) { return; }
        node.children = left;
        // Listed and now empty, which only `leaf` says (see reveal()).
        node.leaf = node.children.length === 0;
        this.redraw();
    }

    /** What a node shows of its row, the same for a fresh node and a kept one. */
    private rowData(row: ExplorerItem): Pick<FolderData, 'displayPath' | 'name' | 'permission' | 'rank'> {
        return {
            displayPath: row.displayPath, name: row.name, permission: row.permission,
            ...(row.rank !== undefined ? { rank: row.rank } : {}),
        };
    }

    /** A kept node takes what the new listing says about it, as a fresh one would. */
    private refreshNode(node: TreeNode<FolderData>, row: ExplorerItem): void {
        const { rank: _stale, ...kept } = node.data!;
        node.label = row.name;
        node.data = { ...kept, ...this.rowData(row) };
    }

    /**
     * A folder that appeared: it joins the node's children when they are listed, and is simply
     * already there for the second of a transfer's five hundred objects. A node never listed is
     * left alone — its expand lists it.
     */
    private addTo(node: TreeNode<FolderData>, row: ExplorerItem): void {
        if (node.loading) {
            this.addedWhileLoading.set(node, [...(this.addedWhileLoading.get(node) ?? []), row]);
            return;
        }
        if (this.insertChild(node, row)) {
            this.redraw();
        }
    }

    /** @returns whether the row was added; a node never listed is left to its expand. */
    private insertChild(node: TreeNode<FolderData>, row: ExplorerItem): boolean {
        // `leaf` is what separates "listed and empty" from "never listed" (see reveal()).
        const listed = node.leaf || !!node.children?.length;
        if (!listed || node.children!.some(child => child.data!.id === row.id)) { return false; }
        // Inserted where the listing would have put it, as upsertRow does for the pane.
        const next = withoutMore(node.children);
        const before = next.findIndex(sibling => defaultOrder(row, this.itemFor(sibling)) < 0);
        next.splice(before === -1 ? next.length : before, 0, this.childOf(node, row));
        node.children = [...next, ...moreOf(node.children)];
        node.leaf = false;
        return true;
    }

    private childOf(parent: TreeNode<FolderData>, row: ExplorerItem): TreeNode<FolderData> {
        return {
            key: row.id,
            label: row.name,
            data: { id: row.id, ...this.rowData(row), ancestorIds: [...parent.data!.ancestorIds, row.id] },
            leaf: false,
            children: [],
        };
    }

    /**
     * The archive the pane stepped into, as a node under the folder holding it. Its id is the
     * archive's root (`a.zip!/`), the id it lists and its children extend, never the archive's own
     * key. Read-only, so a drop onto it is refused before the connector has to; after the folders,
     * where the file sits in the pane's own order.
     */
    private graftArchive(parent: TreeNode<FolderData>, archive: ExplorerItem): TreeNode<FolderData> {
        const node = this.childOf(parent, { ...archive, name: archiveSegmentLabel(archive.name), permission: 'READ' });
        node.data!.archive = true;
        this.insertBeforeMore(parent, node);
        return node;
    }

    /**
     * A folder the pane is in whose parent's page naming it has not loaded yet: put in now so the
     * tree can reveal it, and kept, not doubled, when its page arrives.
     */
    private graftFolder(parent: TreeNode<FolderData>, folder: ExplorerItem): TreeNode<FolderData> {
        const node = this.childOf(parent, folder);
        this.insertBeforeMore(parent, node);
        return node;
    }

    private insertBeforeMore(parent: TreeNode<FolderData>, node: TreeNode<FolderData>): void {
        parent.children = [...withoutMore(parent.children), node, ...moreOf(parent.children)];
        parent.leaf = false;
    }

    /** The "Load more" row: shows the page the node's pager holds in reserve. */
    onLoadMore(more: TreeNode<FolderData>): void {
        this.pagers.get(more.parent as TreeNode<FolderData>)?.more$.next();
    }

    private pruneArchives(keep: ReadonlySet<string>): void {
        const stale = (node: TreeNode<FolderData>) => !!node.data!.archive && !keep.has(node.data!.id);
        const walk = (nodes: TreeNode<FolderData>[]): void => {
            for (const node of nodes) {
                if (node.children?.some(stale)) {
                    node.children = node.children.filter(child => !stale(child));
                    // A graft lands only on a listed node, so one left with nothing is listed and
                    // empty, which only `leaf` says (see reveal()); otherwise a folder created
                    // there later is dropped as landing in an unlisted node.
                    node.leaf = node.children.length === 0;
                }
                if (node.children?.length) { walk(node.children); }
            }
        };
        walk(this.nodes);
        this.redraw();
    }

    /**
     * The virtual scroller draws a flattened copy of the tree that PrimeNG rebuilds only when
     * `nodes` is replaced or a row is toggled. Children here are listed into a node in place,
     * so every such change rebuilds it, or the rows it brought stay undrawn. The tree is
     * OnPush, and a rebuild changes none of its inputs, so it is marked to be checked too.
     */
    private redraw(): void {
        this.tree?.updateSerializedValue();
        this.tree?.cd.markForCheck();
    }

    private findNode(folderId: string): TreeNode<FolderData> | null {
        const walk = (nodes: TreeNode<FolderData>[]): TreeNode<FolderData> | null => {
            for (const node of nodes) {
                if (node.data!.id === folderId) { return node; }
                const hit = node.children?.length ? walk(node.children) : null;
                if (hit) { return hit; }
            }
            return null;
        };
        return walk(this.nodes);
    }

    async onExpand(event: TreeNodeExpandEvent): Promise<void> {
        const node = event.node as TreeNode<FolderData>;
        if (this.isPlace(node)) { this.pickPlace(node); return; }
        if (node.children?.length) { return; }
        const sd = this.storageDescriptor;
        const from = this.folderId;
        const loaded = await this.loadChildren(node, NEVER_SUPERSEDED, true);
        // A listing outlives the click that started it, so acting on one the user has
        // collapsed or navigated away from would move them somewhere they did not ask.
        const current = node.expanded && sd === this.storageDescriptor && from === this.folderId;
        // An expand that finds nothing removes the toggler and leaves no other trace.
        if (loaded && node.leaf && current && node.data!.id !== from) {
            this.selectFolder.emit({ folderId: node.data!.id, permission: node.data!.permission });
        }
    }

    onSelect(event: TreeNodeSelectEvent): void {
        const node = event.node as TreeNode<FolderData>;
        if (this.isPlace(node)) { this.pickPlace(node); return; }
        this.selectFolder.emit({ folderId: node.data!.id, permission: node.data!.permission });
    }

    /** PrimeNG clears its selection on a click of the selected row, then emits
     *  selectionChange from that field — so the node goes back before that emit. */
    onUnselect(event: TreeNodeUnSelectEvent): void {
        if (this.tree) { this.tree.selection.set(event.node); }
        // Restoring the highlight costs the click its navigation, which a row that is
        // highlighted without being the open folder still needs.
        const node = event.node as TreeNode<FolderData>;
        if (node.data!.id !== this.folderId) {
            this.selectFolder.emit({ folderId: node.data!.id, permission: node.data!.permission });
        }
    }

    /**
     * Only an unscoped connection's root node is the bucket itself. A scoped
     * connection roots the tree at `rootPrefix`, which is a folder — and the
     * breadcrumb already renders the bucket as its own segment there.
     */
    isBucketRoot(node: TreeNode<FolderData>): boolean {
        return !this.storageDescriptor?.rootPrefix && !rootsAreFolders(this.storageDescriptor?.connector)
            && node.data!.id === toAbsoluteKey(this.storageDescriptor!, '');
    }

    /** CutPaths is built from absolute ids, which is what a node is keyed on. */
    absoluteNodePath(node: TreeNode<FolderData>): string {
        return node.data!.id;
    }

    itemFor(node: TreeNode<FolderData>): ExplorerItem {
        return {
            id: node.data!.id,
            parentId: parentOf(node.data!.id),
            name: node.data!.name,
            displayPath: node.data!.displayPath,
            isFolder: true,
            extension: '',
            permission: node.data!.permission,
            ...(node.data!.rank !== undefined ? { rank: node.data!.rank } : {}),
        };
    }

    /** The node PrimeNG has keyboard focus on, which is not always the open folder. */
    focusedFolder(): ActionRow | null {
        const treeitem = document.activeElement?.closest('[role="treeitem"]');
        if (!treeitem || !this.host.nativeElement.contains(treeitem)) {
            return null;
        }
        const id = treeitem.querySelector(':scope > .p-tree-node-content [data-folder-id]')?.getAttribute('data-folder-id');
        const node = id == null ? null : this.findNode(id);
        return node ? { item: this.itemFor(node), parentPermission: this.parentPermissionOf(node) } : null;
    }

    /** Opens actions for the node without turning the menu button into navigation. */
    onKebab(event: MouseEvent, node: TreeNode<FolderData>): void {
        event.stopPropagation();
        this.itemMenu.emit({ event, item: this.itemFor(node), parentPermission: this.parentPermissionOf(node) });
    }

    private parentPermissionOf(node: TreeNode<FolderData>): PlacePermission | undefined {
        const ancestors = node.data?.ancestorIds ?? [];
        return ancestors.length > 1
            ? this.findNode(ancestors[ancestors.length - 2])?.data?.permission
            : undefined;
    }

    /**
     * @param superseded polled once the first page lands; true drops it unwritten, so a
     *   reveal that has been overtaken cannot replace children a newer one is using. Later pages
     *   are the node's own, asked for by its Load more row, and land whatever the pane did since.
     * @param announce toasts a failure. Only an expand the user asked for does: every other
     *   listing here runs beside the pane's own, which already shows the same failure inline.
     * @returns whether the first page landed — a failure empties the node too. Settles false if
     *   the listing is cancelled first, by a newer one of the node or a change of connection.
     */
    private loadChildren(
        node: TreeNode<FolderData>, superseded: () => boolean = NEVER_SUPERSEDED, announce = false,
    ): Promise<boolean> {
        const sd = this.storageDescriptor;
        if (!sd) { return Promise.resolve(false); }
        this.pagers.get(node)?.subscription.unsubscribe();
        node.loading = true;
        // Only a plain listing reports the root's own level; its later pages need only the folders.
        const isRoot = node === this.root;
        const connector = this.storage.for(sd);
        const more$ = new Subject<void>();
        const removed$ = new Subject<string>();
        return new Promise<boolean>(resolve => {
            let pending = true;
            const settle = (loaded: boolean, cancelled = false) => {
                if (!pending) { return; }
                pending = false;
                node.loading = false;
                if (!cancelled) {
                    // A cancelled listing leaves these for the one that replaced it.
                    const added = this.addedWhileLoading.get(node) ?? [];
                    this.addedWhileLoading.delete(node);
                    added.forEach(row => this.insertChild(node, row));
                }
                this.redraw();
                resolve(loaded);
            };
            // Registered before subscribing: a connector may answer synchronously.
            const subscription = new Subscription(() => settle(false, true));
            this.pagers.set(node, { more$, removed$, subscription });
            const stop = () => {
                if (this.pagers.get(node)?.subscription === subscription) { this.pagers.delete(node); }
                subscription.unsubscribe();
            };
            subscription.add(pagedFolder(
                token => folderPage(connector, sd, node.data!.id, { foldersOnly: !isRoot || !!token || undefined, token }),
                more$,
                removed$,
            ).subscribe({
                next: step => {
                    if (!step.first) {
                        this.setChildren(node, step.rows, withoutMore(node.children), !step.complete);
                        return;
                    }
                    if (superseded()) {
                        settle(false);
                        stop();
                        return;
                    }
                    if (isRoot && step.folderPermission !== undefined) {
                        node.data!.permission = step.folderPermission === null ? 'NONE' : step.folderPermission;
                    }
                    // A grafted archive is no folder, so no listing brings it back: kept, or a
                    // re-list of its parent while the pane is inside drops it with nothing to
                    // reveal it again. A folder still listed keeps its node, and with it whatever
                    // is open below it; a fresh node would close that branch. So does the open
                    // path while pages remain: its folder may sit on a later one.
                    const named = new Map(step.rows.filter(r => r.isFolder).map(r => [r.id, r]));
                    withoutMore(node.children).forEach(child => {
                        const row = named.get(child.data!.id);
                        if (row) { this.refreshNode(child, row); }
                    });
                    const kept = withoutMore(node.children).filter(child => child.data!.archive
                        || named.has(child.data!.id) || (!step.complete && this.openPath.has(child.data!.id)));
                    this.setChildren(node, step.rows, kept, !step.complete);
                    settle(true);
                },
                error: err => {
                    const shown = !pending;
                    if (pending && superseded()) {
                        settle(false);
                        stop();
                        return;
                    }
                    if (announce) {
                        this.messageService.add(loadProblemToast(describeLoadError(err, this.storageDescriptor)));
                    }
                    if (shown) {
                        // A later page failed: the folders shown stay, and Load more goes.
                        node.children = withoutMore(node.children);
                        this.redraw();
                    } else {
                        // End the spinner rather than leave it running. The node stays non-leaf so
                        // it keeps a toggler and the next expand or reveal retries it.
                        node.children = [];
                        node.leaf = false;
                        settle(false);
                    }
                    stop();
                },
            }));
        });
    }

    /**
     * Puts a page's folders under `node` beside the children it keeps, in the tree's order, and
     * the "Load more" row last while pages remain. S3 returns CommonPrefixes in byte order, so a
     * listing that names no order of its own cannot be trusted with one.
     */
    private setChildren(node: TreeNode<FolderData>, rows: ExplorerItem[],
                        kept: TreeNode<FolderData>[], more: boolean): void {
        const keptIds = new Set(kept.map(child => child.data!.id));
        const folders = [
            ...kept.filter(child => !child.data!.archive),
            ...rows.filter(r => r.isFolder && !keptIds.has(r.id)).map(r => this.childOf(node, r)),
        ].sort((a, b) => defaultOrder(this.itemFor(a), this.itemFor(b)));
        const archives = kept.filter(child => child.data!.archive);
        node.children = [...folders, ...archives, ...(more ? [this.moreRow(node)] : [])];
        node.leaf = node.children.length === 0;
        this.redraw();
    }

    private moreRow(parent: TreeNode<FolderData>): TreeNode<FolderData> {
        const id = parent.data!.id;
        return {
            key: `${id}\u0000more`,
            type: 'more',
            parent,
            label: 'Load more',
            selectable: false,
            leaf: true,
            data: {
                id: `${id}\u0000more`, displayPath: '', name: '',
                ancestorIds: [...parent.data!.ancestorIds, `${id}\u0000more`], more: true,
            },
        };
    }

    /**
     * Expand/select down to the bound folder, lazy-loading intermediate levels.
     * Walks the connector's ancestor chain rather than splitting the id, because a
     * connector's ids need not encode hierarchy. Guarded by a version counter so a
     * slower earlier reveal can't override the selection set by a newer one.
     */
    private async reveal(folderId: string): Promise<void> {
        // Claim a version before suspending so "newest reveal wins" does not depend
        // on the order the awaiters happen to resume in.
        const version = ++this.revealVersion;
        const sd = this.storageDescriptor;
        if (!sd) { return; }
        // Wait for the root rather than listing it again — initRoot already loads
        // the first level, and re-entering loadChildren here would duplicate that
        // S3 request on every restore.
        if (this.rootReady !== null) { await this.rootReady; }
        if (version !== this.revealVersion) { return; }
        let node = this.root; // scope root
        if (!node) { return; }
        const chain = await firstValueFrom(this.storage.for(sd).ancestors(sd, folderId));
        if (version !== this.revealVersion) { return; }
        this.openPath = new Set(chain.map(ancestor => ancestor.id));
        this.relistEmptiedLeftBehind();
        // An archive left behind is a file again, so its node goes.
        this.pruneArchives(this.openPath);
        // slice(1) skips the scope root, which is already `node`.
        const superseded = () => version !== this.revealVersion;
        for (const ancestor of chain.slice(1)) {
            if (!node.children?.length) {
                await this.loadChildren(node, superseded);
                if (superseded()) { return; }
            }
            // Grafted only onto a listed node (`leaf` or children): a failed listing must stay
            // retryable, which pruning the graft would undo by marking it listed and empty.
            const listed = node.leaf || !!node.children?.length;
            const hasMore = moreOf(node.children).length > 0;
            const child = (node.children ?? []).find(c => c.data!.id === ancestor.id)
                ?? (listed && isArchiveRootId(ancestor.id) ? this.graftArchive(node, ancestor)
                    : hasMore ? this.graftFolder(node, ancestor) : undefined);
            if (!child) {
                this.redraw();
                return;
            }
            child.expanded = true;
            node = child;
        }
        // `leaf`, not an empty children array, is what separates "never listed" from
        // "listed and empty" — without it every empty folder re-lists on every reveal.
        // The scope root is excluded because initRoot has already attempted it, and a
        // failed attempt leaves exactly the shape this condition looks for.
        if (node !== this.root && !node.leaf && !node.children?.length) {
            await this.loadChildren(node, superseded);
            if (superseded()) { return; }
        }
        if (version === this.revealVersion) {
            // The walk above expanded each ancestor without a toggle.
            this.redraw();
            this.selected = node;
            this.folderResolved.emit({ folderId: node.data!.id, permission: node.data!.permission });
            this.bringIntoView(node, version);
        }
    }

    /**
     * Scrolls the tree to a node it selected, unless it is already in view. The tree draws only the
     * rows in view, so a folder revealed far down a long tree (an assistant link, a folder opened
     * from the list) was selected but nowhere on screen. Placed a third of the way down, so the
     * folders above it show where it is.
     */
    private bringIntoView(node: TreeNode<FolderData>, version: number, frames = 20): void {
        // After the tree has drawn the rows the walk opened, and on a tree just made (the pane
        // turning to this view) once it has been laid out. Outside the zone: it only scrolls.
        this.zone.runOutsideAngular(() => requestAnimationFrame(() => {
            if (version !== this.revealVersion) { return; }
            const viewport = this.viewport();
            const row = this.rowSpan(node);
            if (!viewport?.clientHeight || !row) {
                if (frames > 1) { this.bringIntoView(node, version, frames - 1); }
                return;
            }
            this.viewHeight = viewport.clientHeight;
            const view = { top: viewport.scrollTop, bottom: viewport.scrollTop + viewport.clientHeight };
            const delta = revealDelta(row, view);
            if (delta === 0) { return; }
            // A row partly in view (a click on one cut off at the edge) moves only as far as it must,
            // so it stays under the pointer; one wholly out of view goes a third of the way down.
            const partly = row.bottom > view.top && row.top < view.bottom;
            const top = partly ? viewport.scrollTop + delta : row.top - Math.floor(viewport.clientHeight / 3);
            this.tree?.scroller?.scrollTo({ top: Math.max(0, top) });
        }));
    }

    private viewport(): HTMLElement | undefined {
        return this.tree?.scroller?.elementViewChild?.nativeElement as HTMLElement | undefined;
    }

    /** Where a node's row sits in the scrolled list, by the rows the scroller places at `rowHeight`. */
    private rowSpan(node: TreeNode<FolderData>): { top: number; bottom: number } | null {
        // Typed as nodes, but each entry is PrimeNG's row around one: { node, parent, level, visible }.
        const rows = (this.tree?.serializedValue ?? []) as unknown as { node: TreeNode<FolderData> }[];
        const index = rows.findIndex(row => row.node === node);
        return index < 0 ? null : { top: index * this.rowHeight, bottom: (index + 1) * this.rowHeight };
    }
}
