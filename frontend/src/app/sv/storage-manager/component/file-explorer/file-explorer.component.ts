import { folderItemAt } from '../../share/ai-place';
import { CompareOffer } from '../../file-actions/compare/compare-selection.service';
import { aiAppsAvailable, aiEntryOffered, shareGate, shareOffered } from '../../share/share-options';
import { ServerFeatures } from '../../../../service/server-config/server-features.service';
import { BreadcrumbShare, BreadcrumbSharing } from './explorer-breadcrumb/explorer-breadcrumb.component';
import { AfterViewInit, Component, DestroyRef, ElementRef, Input, NgZone, OnDestroy, OnInit, TemplateRef, ViewChild, inject, ChangeDetectionStrategy } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { PANE_KEYS } from '../../common/keyboard/pane-keys';
import { ActivatedRoute, Router } from '@angular/router';
import { Location } from '@angular/common';
import { MessageService } from 'primeng/api';
import { Splitter } from 'primeng/splitter';
import { BehaviorSubject, EMPTY, Observable, Subject, asyncScheduler, combineLatest, from, of } from 'rxjs';
import { catchError, distinctUntilChanged, filter, first, map, mergeMap, switchMap, take, tap, throttleTime } from 'rxjs/operators';
import { ConnectionScope, sameScopedStorage, sameStorage, StorageRef, storageRef } from '../../common/connection-scope';
import { ExplorerNavStateService } from '../../service/explorer-nav-state.service';
import { addFilesLabelOf, trashNameFor } from '../../connectors/connection-types';
import { ConnectorRegistry } from '../../connectors/connector-registry.service';
import { DEFAULT_CONNECTOR } from '../../connectors/connector-id';
import { EffectiveCapabilities, NO_CAPABILITIES, effectiveCapabilities } from '../../connectors/capabilities';
import { ActionsService } from '../../file-actions/actions.service';
import { BreadcrumbSegment } from './file-explorer-types';
import { ExplorerItem, parentOf } from '../../common/explorer-item';
import { FileListComponent } from './file-list/file-list.component';
import { ExplorerChange, FoldersLeft } from '../../common/explorer-change';
import { CutPaths } from '../../common/cut-paths';
import { DroppedFiles, ExistingFileDrop, FileHandle, FilesUploadDescriptor } from '../../../common/directives/file-drop-area/dropped-files';
import { FolderTreeComponent } from './folder-tree/folder-tree.component';
import { buildBreadcrumb } from './explorer-mappers';
import { toDisplayPrefix, toFolderId, toPlaceName } from './folder-id';
import { defaultOrder } from '../../common/entry-sort';
import { S3StateService } from '../../service/s3-state.service';
import { LocateRequest, SearchScope } from '../../search/types';
import { ItemMenuEvent, SelectionMenu } from '../item-menu/ItemMenuEvent';
import { ExplorerToolbarSlotService } from '../../service/explorer-toolbar-slot.service';
import { ExplorerPanesService, FOLDER_PANE_DEFAULT, PANE_ID, PaneReveal, REVEAL_TTL_MS } from '../../service/explorer-panes.service';
import { revealTarget, RevealTarget } from './reveal-target';
import { baseName } from '../../common/file-types';
import { renameRefusal } from '../../common/rename-refusal';
import { canWrite as writeAllowed, canDelete as deleteAllowed, denialReason, permissionAt,
    weakestPermissionAt, PlacePermission, readRefusal, writeOnly } from '../../common/access-level';
import { describeLoadError, editingFixes, LoadProblem, loadProblemToast } from '../../common/load-problem';
import { ConnectionEditor } from '../s3-connections/connection-editor';
import { LayoutService } from '../../../../layout/service/app.layout.service';
import { SendToDriveService } from '../../file-actions/send-to-drive/send-to-drive.service';
import { ImportFromDriveService } from '../../file-actions/import-from-drive/import-from-drive.service';
import { FeaturesService } from '../../../../service/features.service';
import { driveEnabled } from '../../../../service/drive-enabled';
import { appendPage, removeRow, upsertRow } from './explorer-rows';
import { pagedFolder } from '../../common/paged-folder';
import { folderPage } from '../../connectors/folder-page';
import { Connector } from '../../connectors/connector';
import { actionRefusal, changeDenial, PlaceCaps, placeCapsMemo, rowCaps, writeControlsShown,
    connectorNeverWrites, readOnlyReasonAt }
    from '../../common/keyboard/action-refusal';
import { ActionRow, ActionSource, ActionTarget, Destination, PaneDestination } from '../../common/keyboard/action-target';
import { DynamicS3ConnectionService } from '../../service/dynamic-s3-connection.service';
import { CommandAction } from '../../common/keyboard/shortcuts';
import { NewBucketOffers } from '../../service/new-bucket-offers';
import { FolderDeletions } from '../../file-actions/delete-object/folder-deletions.service';
import { BucketVersioningStore } from '../../service/bucket-versioning-store.service';
import { watchShowDeletedOffered } from '../../file-actions/version-history/version-history-access';
import { HiddenItemsSetting } from '../../connectors/disk/hidden-items.service';

const RELOAD_THROTTLE_MS = 300;

/** `down` runs from the folder on screen to the changed folder, both included. */
type PathPlace = { at: 'here' } | { at: 'above' } | { at: 'below'; down: ExplorerItem[] };


@Component({
    selector: 'app-file-explorer',
    templateUrl: './file-explorer.component.html',
    styleUrls: ['./file-explorer.component.scss'],
    standalone: false,
    // Its compact selector and its list share one scope of offers: see NewBucketOffers.
    changeDetection: ChangeDetectionStrategy.Eager,
    providers: [NewBucketOffers],
})
export class FileExplorerComponent implements OnInit, AfterViewInit, OnDestroy {

    sd: ConnectionScope | null = null;
    // NO_CAPABILITIES until a scope arrives: this template renders the toolbar
    // unguarded, so a null scope must yield a value rather than throw.
    caps: EffectiveCapabilities = NO_CAPABILITIES;
    prefix = '';
    /** The current folder's chain, scope root first. */
    currentAncestorIds: readonly string[] = [];
    rows: ExplorerItem[] = [];
    segments: BreadcrumbSegment[] = [];

    /** The scope the breadcrumb is describing, so it shows the right scheme and addresses. */
    breadcrumbScope: ConnectionScope | null = null;
    /** The breadcrumb menus' share entries for this connection, worked out with its caps. */
    breadcrumbSharing: BreadcrumbSharing | null = null;
    private readonly server = inject(ServerFeatures);
    /** The connector's own trail for the folder on screen, whose names the breadcrumb shows. */
    private ancestorChain: readonly ExplorerItem[] = [];
    selection: ExplorerItem[] = [];
    loading = false;
    /** The folder on screen has rows not yet shown; the list asks for them as it nears its end. */
    moreRows = false;
    private readonly loadMore$ = new Subject<void>();
    emptyFolderUploadDialogVisible = false;
    searchDialogVisible = false;
    searchScope: SearchScope | null = null;
    isNarrow = false;
    /** Id to select once the folder it lives in finishes loading (search locate). */
    pendingSelectionId: string | null = null;

    /** What a reveal adds to `pendingSelectionId`: whether the file opens once selected, and the
     *  row it looked up, which stands in while its page is not loaded (none when the lookup was
     *  refused, and the listing alone finds it). */
    private pendingReveal: { row?: ExplorerItem; view: boolean } | null = null;

    /**
     * Set while a row just landed on is held in view: no further page is shown until the user
     * scrolls, clicks or types in the pane, or moves. Landing at the end of the rows loaded (a row
     * spliced in ahead of its page) asks for the next page, which would sort in ahead of it, and
     * holding it there by landing again read the folder page after page.
     */
    private holdPages = false;

    /** The list asked for more while pages were held: it does not ask again, so it is served on release. */
    private heldMore = false;

    private readonly host = inject(ElementRef<HTMLElement>);
    private readonly zone = inject(NgZone);
    /** Folder the item-menu Upload targeted; null = the folder on screen. */
    uploadTargetPrefix: string | null = null;
    pasteAvailable = false;
    cutPaths = CutPaths.EMPTY;
    deletingPaths = CutPaths.EMPTY;
    panelSizes: number[] = [FOLDER_PANE_DEFAULT, 100 - FOLDER_PANE_DEFAULT];
    readonly itemMenuRequests = new Subject<ItemMenuEvent>();
    readonly actionTarget: ActionTarget = {
        rows: () => this.actionRows(),
        ticked: () => this.selection.map(item => ({ item, parentPermission: this.folderPermission })),
        refusal: (action, rows, from = 'keys') => actionRefusal(action, rows, {
            scope: this.sd,
            caps: this.sd?.rootId ? rowCaps(this.storage.for(this.sd), rows.map(row => row.item)) : NO_CAPABILITIES,
            connectorCaps: this.caps,
            deletesForGood: !!this.writeConnector?.deleteForGood,
            held: this.actions.clipboard.contents,
            destination: this.writeDestination(from),
        }),
        run: (action, rows, from = 'keys') => this.runAction(action, rows, from),
        destination: () => this.paneDestination(),
    };

    @ViewChild(FolderTreeComponent) private folderTree?: FolderTreeComponent;
    @ViewChild(FileListComponent) private fileList?: FileListComponent;
    @ViewChild(Splitter) private splitter?: Splitter;
    @ViewChild('toolbarActions') private toolbarActionsTemplate!: TemplateRef<void>;

    private readonly destroyRef = inject(DestroyRef);
    private readonly paneId = inject(PANE_ID, { optional: true });
    private readonly versioning = inject(BucketVersioningStore);
    private readonly hiddenItems = inject(HiddenItemsSetting);
    /** Whether the toolbar offers Show deleted here (`showDeletedOffered`). */
    showDeletedOffered = false;
    private readonly connections = inject(DynamicS3ConnectionService);
    private readonly connectionEditor = inject(ConnectionEditor);
    private readonly openConnectionEditor = (): void => this.connectionEditor.edit(this.sd.connectionId);

    /** Edit connection where editing can fix the listing's failure. */
    get editConnection(): (() => void) | undefined {
        return editingFixes(this.loadError, this.sd) ? this.openConnectionEditor : undefined;
    }
    private readonly paneKeys = inject(PANE_KEYS);
    private connectionName = '';
    private lastRestoredSd: ConnectionScope | null = null;
    /** Last ?path seen, so a descriptor emission can be told from a URL move. */
    private lastUrlPath: string | null = null;
    private urlMovedSinceReconcile = false;
    /** `quiet`: a change-driven re-list, which keeps the folder's rows up without the mask. */
    private readonly refresh$ = new BehaviorSubject<{ quiet: boolean }>({ quiet: false });
    /** Absorbs the per-object changes a transfer publishes; refresh$ stays exact for
     *  the toolbar's own Refresh. */
    private readonly reloadRequest$ = new Subject<void>();
    /**
     * The listing in flight, until its first page lands or it ends, with the changes and the
     * reload request that arrived meanwhile; both are applied once it lands. Cancelling it per
     * change meant no listing landed during a transfer. Bound to one listing, so nothing held
     * for it reaches another folder's rows.
     */
    private pending: { entries: NonNullable<ExplorerChange['entry']>[]; reload: boolean } | null = null;
    /** Rows removed from the screen; the listing in flight keeps them off its later pages. */
    private readonly rowRemoved$ = new Subject<string>();
    /** The folder `rows` was listed from. Null while a listing runs and after one
     *  fails, which is when `rows` belongs to a folder that is no longer on screen. */
    private rowsPrefix: string | null = null;
    /** The folder `rows` belongs to; unlike `rowsPrefix`, kept through a refresh of that folder. */
    private shownPrefix: string | null = null;
    private shownSd: ConnectionScope | null = null;
    /** Bumped by `showListing` and by nothing else: the file list re-measures its
     *  columns on this, not on the rows array, so a spliced row keeps them. */
    listingId = 0;
    /** Why the folder on screen has no rows, when its listing failed. */
    loadError: LoadProblem | null = null;
    /**
     * The level held in the folder on screen, when a row for it has been seen.
     *
     * Component state ONLY. Never write this onto storageDescriptor.permission: pane state is
     * persisted through explorer-panes.service, where null means unrestricted — the opposite of the
     * backend's meaning — so a browse-only level parked there returns as full access after a reload.
     */
    private folderPermission?: PlacePermission | null;

    constructor(
        private nav: ExplorerNavStateService,
        private state: S3StateService,
        private storage: ConnectorRegistry,
        private actions: ActionsService,
        private route: ActivatedRoute,
        private router: Router,
        private location: Location,
        private messageService: MessageService,
        private toolbarSlot: ExplorerToolbarSlotService,
        private panes: ExplorerPanesService,
        private layoutService: LayoutService,
        private sendToDrive: SendToDriveService,
        private importer: ImportFromDriveService,
        private features: FeaturesService,
        private deletions: FolderDeletions,
    ) {}

    readonly driveAvailable = driveEnabled(this.features);

    /** The toolbar sends to the folder used last, and asks only when there is none
     *  or it has been revoked. Choosing among several lives in the item menu. */
    sendSelectionToDrive(): void {
        if (!this.sd) { return; }
        void this.sendToDrive.send(this.sd, this.selection, this.sendToDrive.destinations[0]);
    }

    importFromDrive(): void {
        if (!this.sd) { return; }
        void this.importer.import(this.sd, this.currentFolderId);
    }

    private capsFor(sd: ConnectionScope | null): EffectiveCapabilities {
        if (!sd) { return NO_CAPABILITIES; }
        const connector = this.storage.for(sd);
        return effectiveCapabilities(connector.capabilities(), {});
    }

    /** The item menu's gates for a folder: Share… and Use with AI apps…. */
    private sharingFor(sd: ConnectionScope | null): BreadcrumbSharing | null {
        if (!sd?.rootId) { return null; }
        return {
            share: shareOffered(shareGate(this.caps, this.server), false, !!sd.canManageAccess),
            ai: aiEntryOffered(aiAppsAvailable(this.features, this.server), this.caps, sd),
        };
    }

    // The mousedown that raises a menu action focuses its pane first, so focused is acting.
    private actingPane(): boolean {
        return !this.paneId || this.paneId === this.panes.focusedId;
    }

    // Scope-checked: a record speaks only for the storage it was recorded against,
    // so a descriptor that arrives by any other route cannot restore a stale folder.
    private rememberedPrefix(sd: ConnectionScope): string | undefined {
        const pane = this.paneId ? this.panes.panes.find(p => p.id === this.paneId) : undefined;
        return sameScopedStorage(pane?.storageDescriptor, sd) ? pane?.prefix : undefined;
    }

    onSplitResize(event: { sizes: (number | string)[] }): void {
        const folder = Number(event.sizes?.[0]);
        if (!Number.isFinite(folder) || !this.paneId) {
            return;
        }
        const size = Math.round(Math.min(Math.max(folder, 0), 100));
        this.panelSizes = [size, 100 - size];
        this.panes.setFolderPaneSize(this.paneId, size);
    }

    /** The pane's record, which moves without a drag here when a pane is added beside it, or closed. */
    @Input() set folderPaneSize(size: number | undefined) {
        const folder = size ?? FOLDER_PANE_DEFAULT;
        if (folder !== this.panelSizes[0]) {
            this.panelSizes = [folder, 100 - folder];
        }
    }

    ngOnInit(): void {
        this.toolbarSlot.setActionTarget(this.actionTarget);

        // Outside the zone, and only a field: the user's own scroll or input ends a landing's hold.
        this.zone.runOutsideAngular(() => {
            const listening = new AbortController();
            for (const type of ['wheel', 'pointerdown', 'keydown', 'touchstart']) {
                (this.host.nativeElement as HTMLElement).addEventListener(type, () => this.releasePages(),
                    { capture: true, passive: true, signal: listening.signal });
            }
            this.destroyRef.onDestroy(() => listening.abort());
        });

        // Seeded, not read for its value: this is what makes the first pair count as
        // "the URL has not moved", so a cold start opens the bucket's saved folder
        // rather than treating the absent ?path as a deliberate navigation to the root.
        this.lastUrlPath = this.route.snapshot.queryParamMap.get('path');

        this.layoutService.isNarrow$.pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe(isNarrow => this.isNarrow = isNarrow);

        // One stream decides which folder is shown, because the URL and the storage
        // descriptor arrive independently and either can be first. Pairing them
        // means a path is only ever evaluated with storage in hand: combineLatest
        // re-delivers the latest path the moment a descriptor lands, so "no storage
        // yet" needs no holding pen and no special case.
        combineLatest([
            // Maps to null rather than filtering out: combineLatest needs this leg to
            // keep emitting, or a pane opened while several are up never lists.
            this.route.queryParamMap.pipe(
                map(params => this.panes.panes.length > 1 ? null : params.get('path'))),
            this.nav.storageDescriptor$,
        ]).pipe(
            // Runs before the filter for two reasons. Other surfaces read this.sd even
            // while no bucket is selected — a connection change emits bucket:'' before
            // it navigates. And the URL moves during that gap too, so whether it moved
            // has to be recorded here or the move is lost with the filtered emission.
            tap(([urlPath, sd]) => {
                // The nav service resets the prefix itself when the storage changes, so the
                // bucketless descriptor a connection change emits is filtered out below and
                // never reaches applyPrefix. Without this the level held in the folder we
                // just left would gate the connection we just opened.
                if (!sameScopedStorage(this.sd, sd)) { this.folderPermission = undefined; }
                this.sd = sd;
                this.caps = this.capsFor(sd);
                this.breadcrumbSharing = this.sharingFor(sd);
                if (urlPath !== this.lastUrlPath) {
                    this.lastUrlPath = urlPath;
                    // The suppressed read above differs from what was last seen, and
                    // would otherwise count as a deliberate move to the root.
                    if (this.panes.panes.length <= 1) {
                        this.urlMovedSinceReconcile = true;
                    }
                }
            }),
            filter(([, sd]) => !!sd?.rootId),
            takeUntilDestroyed(this.destroyRef),
        ).subscribe(([urlPath, sd]) => this.showFolder(urlPath, sd!));

        // switchMap for the same reason the listing below uses one: a connector can
        // resolve the chain over the network, and without cancellation every folder
        // move leaves another call in flight for the lifetime of the component.
        combineLatest([this.nav.storageDescriptor$, this.nav.prefix$]).pipe(
            switchMap(([sd, prefix]) => {
                // Cleared here rather than in a sibling subscription, so the clear can
                // never land after the answer it was meant to precede.
                this.currentAncestorIds = [];
                return sd?.rootId ? this.storage.for(sd).ancestors(sd, prefix) : of([] as ExplorerItem[]);
            }),
            takeUntilDestroyed(this.destroyRef),
        ).subscribe(chain => {
            this.currentAncestorIds = chain.map(i => i.id);
            this.ancestorChain = chain;
            this.nameSegments();
        });

        // Re-lists the folder on screen when something outside the app changes it (This PC): one
        // watch per pane, that folder only.
        combineLatest([this.nav.storageDescriptor$, this.nav.prefix$]).pipe(
            distinctUntilChanged(([a, aPrefix], [b, bPrefix]) => aPrefix === bPrefix && sameStorage(a, b)),
            switchMap(([sd, prefix]) => (sd?.rootId && this.storage.for(sd).watchFolder?.(sd, prefix)
                .pipe(catchError(() => EMPTY))) || EMPTY),
            takeUntilDestroyed(this.destroyRef),
        ).subscribe(() => this.reloadRequest$.next());

        // Show hidden items is one setting for every view of This PC: each pane on it lists again.
        this.hiddenItems.changes$.pipe(
            filter(() => this.showHiddenOffered),
            takeUntilDestroyed(this.destroyRef),
        ).subscribe(() => this.refresh());

        // Breadcrumb updates synchronously, then a cancellable folder load: switchMap
        // aborts an in-flight listing when the prefix/bucket changes, so a slow
        // response can't overwrite a newer view. refresh$ re-runs the load. The
        // folder tree needs no call from here — it reveals off its [folderId] binding.
        // Show deleted is offered once the bucket's facts say so, and goes off where they do not.
        watchShowDeletedOffered(this.nav.storageDescriptor$, this.versioning).pipe(
            takeUntilDestroyed(this.destroyRef),
        ).subscribe(offered => {
            this.showDeletedOffered = offered;
            if (!offered && this.nav.showDeleted) { this.nav.setShowDeleted(false); }
        });

        combineLatest([this.nav.storageDescriptor$, this.nav.prefix$, this.refresh$, this.nav.showDeleted$]).pipe(
                tap(([sd, prefix]) => {
                    this.prefix = prefix;
                    this.segments = sd?.rootId ? buildBreadcrumb(sd, toDisplayPrefix(sd, prefix)) : [];
                    // Set with the segments, not resolved in the template: both describe
                    // the same location, and reading it separately lets the scheme lag a
                    // connection switch by a frame.
                    this.breadcrumbScope = sd ?? null;
                    this.nameSegments();
                }),
                switchMap(([sd, prefix, refresh, showDeleted]) => {
                    this.moreRows = false;
                    this.pending = null;
                    // Only a re-list of the folder already on screen can stay quiet: anywhere else
                    // the rows on screen are another folder's.
                    const quiet = refresh.quiet && this.rowsOnScreen;
                    if (!sd?.rootId) {
                        this.showListing([], null);
                        this.rowsPrefix = null;
                        return EMPTY;
                    }
                    if (!quiet) {
                        this.loading = true;
                    }
                    // A failure on screen would otherwise outrank the loading state, Try
                    // again included, until this listing settles.
                    this.loadError = null;
                    this.rowsPrefix = null;
                    const pending = { entries: [], reload: false };
                    this.pending = pending;
                    const connector = this.storage.for(sd);
                    const includeDeleted = showDeleted || undefined;
                    return pagedFolder(token => folderPage(connector, sd, prefix, { token, includeDeleted }), this.loadMore$, this.rowRemoved$).pipe(
                        // The pane's own listing is the primary source for the folder's level:
                        // it arrives on every visit and every refresh, and owes nothing to the
                        // sidebar, whose reveal can fail or never emit.
                        tap(step => {
                            if (step.first) {
                                this.recordFolderPermission(step.folderPermission);
                                this.rowsPrefix = prefix;
                            }
                            this.moreRows = !step.complete;
                        }),
                        catchError(err => {
                            this.loading = false;
                            // What the failed listing held still applies to the kept rows below,
                            // and a reload asked for meanwhile still runs.
                            const held = this.pending === pending ? pending : null;
                            this.pending = null;
                            // Nothing listens for more once the listing has failed.
                            this.moreRows = false;
                            const problem = describeLoadError(err, this.sd);
                            // The rows on screen belong to the folder we came from, under a
                            // breadcrumb that already names this one. A failed refresh of the
                            // folder on screen keeps its rows: they are still that folder's,
                            // and with nowhere inline to say so, only that case toasts. An
                            // empty folder has that place, so it shows the failure instead.
                            // Shown for no prefix, so a folder that never listed is not taken
                            // for one on screen (a copy target, a select-all) and a later
                            // failure replaces this one's message. A later page failing lands
                            // here too, with the pages before it on screen.
                            if (!this.rowsOnScreen || this.rows.length === 0) {
                                this.showListing([], null, problem);
                                this.pruneSelection([]);
                            } else {
                                this.messageService.add(loadProblemToast(problem));
                                // The rows kept are still this folder's.
                                held?.entries.forEach(entry => this.applyEntry(entry));
                            }
                            if (held?.reload) {
                                this.reloadRequest$.next();
                            }
                            return EMPTY;
                        }),
                    );
                }),
                takeUntilDestroyed(this.destroyRef),
            ).subscribe(step => {
                if (step.first) {
                    // Sorted here rather than by seeding the table's `sortField`, which
                    // would make a first Name click flip straight to descending where
                    // the tree-table, seeding nothing, goes ascending.
                    const rows = step.rows.slice().sort(defaultOrder);
                    this.showListing(rows, this.prefix);
                    // Issued before these changes landed, the listing may not show them yet.
                    const landed = this.pending;
                    this.pending = null;
                    landed?.entries.forEach(entry => this.applyEntry(entry));
                    this.pruneSelection(this.rows);
                    this.applyPendingSelection(this.rows);
                    if (landed?.reload) {
                        this.reloadRequest$.next();
                    }
                    return;
                }
                const rows = appendPage(this.rows, step.rows);
                if (rows !== this.rows) {
                    // A bare assignment like a spliced row: the list keeps its scroll and columns.
                    this.rows = rows;
                    this.applyPendingSelection(rows);
                }
            });

        // A place the assistant links to, shown in this pane without drawing it afresh. Subscribed
        // after showFolder, so a storage change has already put the pane in its remembered folder.
        combineLatest([this.panes.reveal$, this.nav.storageDescriptor$]).pipe(
            filter(([reveal, sd]) => !!reveal && !!this.paneId && reveal.paneId === this.paneId
                && !!sd?.rootId && sameScopedStorage(reveal.scope, sd)),
            map(([reveal]) => reveal!),
            tap(reveal => this.panes.takeReveal(reveal)),
            filter(reveal => Date.now() - reveal.at <= REVEAL_TTL_MS),
            switchMap(reveal => {
                const sd = this.sd!;
                const root = toFolderId(sd, '');
                // A folder (its slash says so) opens at once; the lookup only finds out if it is gone.
                if (reveal.id.endsWith('/') && reveal.id.startsWith(root)) { this.moveTo(reveal.id); }
                const from = this.nav.prefix;
                return revealTarget(this.storage.for(sd), sd, reveal.id, root).pipe(
                    // The user went somewhere else while it was looked up: that wins.
                    filter(() => this.nav.prefix === from && sameScopedStorage(this.sd, sd)),
                    map(target => ({ reveal, target })));
            }),
            takeUntilDestroyed(this.destroyRef),
        ).subscribe(({ reveal, target }) => this.applyReveal(reveal, target));

        this.nav.selection$.pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe(rows => {
                this.selection = rows;
                this.toolbarSlot.setSelectionCount(rows.length);
            });

        this.actions.searchFolder$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(event => {
            if (!this.showing(event.storageDescriptor) || !this.actingPane()) { return; }
            this.searchScope = { storageDescriptor: event.storageDescriptor, prefix: event.prefix };
            this.searchDialogVisible = true;
        });

        this.actions.uploadRequest$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(event => {
            if (!this.showing(event.storageDescriptor) || !this.actingPane()) { return; }
            this.openUploadDialog(event.prefix);
        });

        this.nav.storageDescriptor$.pipe(
            filter(() => this.paneKeys),
            map(sd => sd?.connectionId ?? null),
            distinctUntilChanged(),
            switchMap(id => {
                this.connectionName = '';
                return id
                    ? this.connections.getConnections(true).pipe(
                        map(list => list.find(c => c.connectionId === id)?.connectionName ?? ''),
                        catchError(() => of('')))
                    : of('');
            }),
            takeUntilDestroyed(this.destroyRef),
        ).subscribe(name => this.connectionName = name);

        combineLatest([this.actions.clipboard.contents$, this.nav.storageDescriptor$])
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe(([contents, sd]) => {
                this.pasteAvailable = !!contents;
                this.cutPaths = CutPaths.from(contents, sd);
            });
        combineLatest([this.deletions.changed$, this.nav.storageDescriptor$])
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe(([, sd]) => this.deletingPaths = this.deletions.pathsIn(sd));

        this.actions.rename.result$.pipe(
            filter(result => result.complete && sameStorage(this.sd, result.storage)),
            takeUntilDestroyed(this.destroyRef),
        ).subscribe(result => {
            const from = result.item.id;
            if (this.selection.some(row => row.id === from)) {
                this.nav.setSelection(this.selection.filter(row => row.id !== from));
            }
            if (result.item.isFolder && this.prefix.startsWith(from)) {
                this.navigate(result.newId + this.prefix.slice(from.length), true, false);
            } else if (result.item.parentId === this.prefix && this.actingPane()) {
                this.fileList?.cursor?.prefer(result.newId);
            }
        });

        // The folder on screen, or one above it, deleted: the pane goes to the folder that held
        // it once the delete is sent, never while it waits on Undo. Only a delete: a rename or a
        // move publishes the same removal, and the pane follows those to the new place. The
        // history entry is replaced, so Back does not return to a folder that no longer exists.
        this.actions.changes$.pipe(
            filter(c => sameStorage(this.sd, c.storage) && !!c.deleted && c.entryIsFolder
                && !!c.entry && this.prefix.startsWith(c.entry.row.id)),
            takeUntilDestroyed(this.destroyRef),
        ).subscribe(c => this.navigate(c.entry!.row.parentId, true));

        this.actions.createFolder.result$.pipe(
            filter(created => sameStorage(this.sd, created.storage) && parentOf(created.key) === this.prefix
                && this.actingPane()),
            takeUntilDestroyed(this.destroyRef),
        ).subscribe(created => this.fileList?.cursor?.prefer(created.key));

        this.actions.openFolder$.pipe(
            filter(req => this.showing(req.storageDescriptor) && this.actingPane()),
            takeUntilDestroyed(this.destroyRef),
        ).subscribe(req => this.navigate(req.folderId));

        this.reloadRequest$.pipe(
            throttleTime(RELOAD_THROTTLE_MS, asyncScheduler, { leading: true, trailing: true }),
            takeUntilDestroyed(this.destroyRef),
        ).subscribe(() => {
            // Let a listing in flight land and run once after it: cancelling it per request meant
            // no listing landed during a transfer.
            if (this.pending) {
                this.pending.reload = true;
                return;
            }
            this.refresh({ quiet: true });
        });

        // A folder the removals left below this one may have emptied away (an S3 folder exists only
        // while something sits under it), and the subfolder shown here with it: re-list once.
        this.actions.foldersLeft$.pipe(
            filter(left => sameStorage(this.sd, left.storage)),
            mergeMap(left => this.leftBelow(left)),
            filter(below => below),
            takeUntilDestroyed(this.destroyRef),
        ).subscribe(() => this.reloadRequest$.next());

        this.actions.changes$.pipe(
            filter(c => sameStorage(this.sd, c.storage)),
            // catchError inside: an error reaching the outer stream would end this
            // subscription, and the pane would never refresh again.
            mergeMap(c => this.placeOnPath(c).pipe(
                catchError(() => of(null)), map(place => ({ c, place })))),
            filter(({ place }) => place !== null),
            takeUntilDestroyed(this.destroyRef),
        ).subscribe(({ c, place }) => {
            const added = c.entry && !c.entry.gone ? c.entry : null;
            switch (place.at) {
                case 'here':
                    this.takeChangeHere(c);
                    break;
                case 'above':
                    // An addition above cannot touch this folder; only removing a folder it sits in can.
                    if (!added && (!c.entry || this.onCurrentPath(c.entry.row.id))) {
                        this.reloadRequest$.next();
                    }
                    break;
                case 'below':
                    // An addition below shows here only as the subfolder on its way down. Any
                    // other change below re-lists (a removal never gets here: placeOnPath).
                    if (added) {
                        this.applyOrHold({ row: place.down[1] });
                    } else {
                        this.reloadRequest$.next();
                    }
                    break;
            }
        });
    }

    private takeChangeHere(c: ExplorerChange): void {
        if (c.entry) {
            this.applyOrHold(c.entry);
        } else {
            this.reloadRequest$.next();
        }
    }

    /**
     * Splices an entry into this folder's rows. While a listing is in flight (it would overwrite
     * the spliced row) the entry waits for it; after one failed, the rows may be another
     * folder's, so the folder re-lists.
     */
    private applyOrHold(entry: NonNullable<ExplorerChange['entry']>): void {
        if (this.rowsPrefix === this.prefix) {
            this.applyEntry(entry);
        } else if (this.pending) {
            this.pending.entries.push(entry);
        } else {
            this.reloadRequest$.next();
        }
    }

    /**
     * Whether a folder `left` names lies below the folder on screen, and the pane still shows
     * that folder when the answer arrives (a pane that moved on lists its new folder anyway).
     */
    private leftBelow(left: FoldersLeft): Observable<boolean> {
        const sd = this.sd;
        const prefix = this.prefix;
        return from(left.folderIds).pipe(
            // A folder whose chain cannot be resolved counts as not below, so one failed
            // lookup cannot hold back the others.
            mergeMap(id => this.placeOnPath({ parentId: id, entryIsFolder: true }).pipe(
                take(1), catchError(() => of(null)))),
            first(place => place?.at === 'below', null),
            map(place => !!place && prefix === this.prefix && sameScopedStorage(sd, this.sd)),
        );
    }

    /** The folder on screen, or one it sits in. Ids are the connector's, so no path arithmetic. */
    private onCurrentPath(id: string): boolean {
        return id === this.prefix || this.currentAncestorIds.includes(id);
    }

    /**
     * Where the changed folder sits against the one on screen, or null when the two lie on no
     * one root-to-node path, or when it is a removal below, which shows here only through
     * foldersLeft$. At-or-above needs no request; only the below direction has to ask.
     */
    private placeOnPath(c: Pick<ExplorerChange, 'parentId' | 'entryIsFolder' | 'entry'>): Observable<PathPlace | null> {
        if (c.parentId === this.prefix) { return of({ at: 'here' }); }
        // Above, only a folder matters: it can be this folder's own ancestor going
        // away. A file up there changes nothing that is on screen.
        if (this.currentAncestorIds.includes(c.parentId)) {
            return of(c.entryIsFolder ? { at: 'above' } : null);
        }
        if (!this.sd?.rootId || c.entry?.gone) { return of(null); }
        return this.storage.for(this.sd).ancestors(this.sd, c.parentId).pipe(map(chain => {
            const at = chain.findIndex(i => i.id === this.prefix);
            return at >= 0 && at < chain.length - 1 ? { at: 'below', down: chain.slice(at) } : null;
        }));
    }

    // Deferred: publishing synchronously here mutates a value the shell's toolbar
    // row (rendered ahead of <app-file-explorer> in the shell's template) already
    // checked in this same change-detection pass, which trips
    // ExpressionChangedAfterItHasBeenCheckedError in dev builds. Queuing a
    // microtask runs it after Angular's checkNoChanges pass instead. Mirrors
    // S3ExplorerComponent.ngAfterViewInit.
    ngAfterViewInit(): void {
        queueMicrotask(() => this.toolbarSlot.setTemplate(this.toolbarActionsTemplate));
        // PrimeNG's splitter re-derives its sizes in its own ngAfterViewInit with
        // `size || 100 / panels`, which turns a collapsed 0 into half the pane. Its
        // panelSizes setter uses ?? and is correct, so assigning through it again wins.
        if (this.splitter) {
            this.splitter.panelSizes = this.panelSizes;
        }
    }

    ngOnDestroy(): void {
        this.toolbarSlot.setTemplate(null);
        this.toolbarSlot.setSelectionCount(0);
        this.toolbarSlot.clearActionTarget(this.actionTarget);
    }

    /**
     * Stays pending while the row is absent — its folder's listing may still be
     * in flight. navigate() clears it, so a locate cannot outlive its navigation.
     */
    // A delete or a move away leaves rows selected that no longer exist. PrimeNG
    // appends the next checkbox click to whatever it still holds, so a survivor is
    // invisible but live and every toolbar action keeps acting on it.
    //
    // Survivors are replaced by the row the listing just returned, not merely kept: a
    // grant narrowed server-side changes a row's level without changing its id, and the
    // old object would gate the selection at the level it held before the refresh.
    private pruneSelection(rows: ExplorerItem[]): void {
        const present = new Map(rows.map(row => [row.id, row]));
        const kept = this.selection.map(item => present.get(item.id)).filter(row => !!row);
        if (kept.length !== this.selection.length
                || kept.some((row, i) => row !== this.selection[i])) {
            this.onSelectionChange(kept);
        }
    }

    /** A fresh listing of the folder, as opposed to a row spliced into the one on
     *  screen, which is `applyEntry`'s bare assignment. */
    private showListing(rows: ExplorerItem[], prefix: string | null, loadError: LoadProblem | null = null): void {
        this.rows = rows;
        this.loadError = loadError;
        this.shownPrefix = prefix;
        this.shownSd = this.sd;
        this.listingId++;
        this.loading = false;
    }

    private applyEntry(entry: NonNullable<ExplorerChange['entry']>): void {
        if (entry.gone) {
            this.rowRemoved$.next(entry.row.id);
        }
        const next = entry.gone ? removeRow(this.rows, entry.row.id)
                                : upsertRow(this.rows, entry.row, this.locationLevel);
        if (next === this.rows) {
            return;
        }
        this.rows = next;
        if (entry.gone && this.selection.length) {
            this.pruneSelection(next);
        }
    }

    private applyPendingSelection(rows: ExplorerItem[]): void {
        if (!this.pendingSelectionId) { return; }
        const hit = rows.find(r => r.id === this.pendingSelectionId);
        if (!hit) {
            // Not on the first page: the row a reveal looked up stands in until its page lands.
            // A later page that brings it is deduplicated by appendPage.
            const looked = this.pendingReveal?.row;
            if (looked?.id === this.pendingSelectionId && rows === this.rows) {
                this.rows = upsertRow(rows, looked, this.locationLevel);
                this.applyPendingSelection(this.rows);
            }
            return;
        }
        const open = this.pendingReveal?.view;
        this.pendingSelectionId = null;
        this.pendingReveal = null;
        this.onSelectionChange([hit]);
        this.fileList?.landOn(hit.id);
        this.holdPages = true;
        // Opened only where it can be viewed: a link shows, it never starts a download.
        if (open && this.viewable(hit)) {
            this.onOpenFile(hit);
        }
    }

    private showing(ref: StorageRef): boolean {
        return sameStorage(this.sd, ref);
    }

    /**
     * Identifies the storage a history entry's path belongs to. Connection *and*
     * bucket, because neither alone is an identity: switching bucket keeps the
     * connection, and two connections can expose the same bucket name.
     */
    private storageToken(): string | null {
        return this.sd?.rootId ? `${this.sd.connectionId}:${this.sd.rootId}` : null;
    }

    /**
     * Whether the active history entry's path belongs to the storage on screen.
     *
     * Absent means an entry this component never wrote — a hand-typed link or one
     * shared from another install — which keeps its pre-token behaviour of being
     * applied. Everything this component writes carries a token, so the permissive
     * branch covers nothing the app produced.
     */
    private entryIsOurs(): boolean {
        const entryToken = this.entryStorageToken();
        return !entryToken || entryToken === this.storageToken();
    }

    /** The storage token on the active history entry, or null if we never wrote one. */
    private entryStorageToken(): string | null {
        return (this.location.getState() as { storage?: string } | null)?.storage ?? null;
    }

    private writePathToUrl(prefix: string, replaceUrl: boolean): void {
        // Read per call, not once: panes are added and closed long after ngOnInit, and
        // closing back to one pane has to resume writing.
        if (this.panes.panes.length > 1) { return; }
        // Our own write is not a move. Recorded here rather than waiting for the echo,
        // because Angular suppresses a navigation whose params are shallow-equal — so
        // the echo is not guaranteed to arrive at all.
        this.lastUrlPath = prefix || null;
        void this.router.navigate([], {
            relativeTo: this.route,
            queryParams: { path: prefix || null },
            queryParamsHandling: 'merge',
            replaceUrl,
            // Which storage the path refers to, recorded per history entry rather than
            // in the URL. Switching bucket or connection only *replaces* the newest
            // entry, so older ones survive; without this, Back onto one applies a folder
            // from the wrong storage and persists it there.
            //
            // Not a query param: a link shared from another install would then carry a
            // foreign token, and entryIsOurs() would drop the path that link names.
            state: { storage: this.storageToken() },
        });
    }

    /**
     * Reconciles the URL against the storage on screen. Two cases, and which one
     * applies is decided by whether the bucket changed since the last reconcile:
     *
     * - **Bucket changed** — restore. The URL wins when it names a path *for this
     *   storage*, because a path in the bar is deliberate; otherwise the bucket's saved
     *   folder wins. A token naming other storage means the param is left over from the
     *   bucket we just left, not intent: switching bucket does not navigate, so the URL
     *   still carries the previous bucket's path.
     * - **Same bucket** — the URL moved on its own (Back/Forward), so follow it.
     */
    private showFolder(urlPath: string | null, sd: ConnectionScope): void {
        // combineLatest re-emits the cached path whenever the descriptor moves, so
        // without this the follow branch would re-apply a path the user never touched.
        const urlMoved = this.urlMovedSinceReconcile;
        this.urlMovedSinceReconcile = false;

        const bucketChanged = !this.lastRestoredSd
            || this.lastRestoredSd.connectionId !== sd.connectionId
            || this.lastRestoredSd.rootId !== sd.rootId;

        if (bucketChanged) {
            this.lastRestoredSd = sd;
            // The root is the ABSENCE of ?path, so a null path only counts as intent
            // when the URL moved to it AND the entry carries a token we wrote — that
            // pair means a Back landed on one of our root entries before storage
            // resolved. Neither alone is enough: a null path sitting there since mount
            // is a cold start, and a tokenless clearing is a connection change, which
            // navigates without preserving ?path. Both must restore the saved folder.
            const entryToken = this.entryStorageToken();
            const urlWins = this.entryIsOurs()
                && (urlPath !== null || (urlMoved && entryToken !== null));
            const restored = urlWins ? (urlPath ?? '') : (this.rememberedPrefix(sd) ?? this.state.getCurrentPrefix(sd));
            // A restore is not a user navigation — replace the entry so it adds no
            // spurious Back step, and stamp it with the storage it now refers to. It
            // also must not rewrite the shared folder, or a pane restoring its own
            // memory would decide where every other pane on this root reopens.
            this.navigate(toFolderId(sd, restored), true, urlWins);
            return;
        }

        if (!urlMoved) { return; }
        if (!this.entryIsOurs()) { return; }
        // Coerced before the echo guard: a legacy slash-free ?path would otherwise
        // never compare equal to the id in nav, and would install a non-id.
        const folderId = toFolderId(sd, urlPath ?? '');
        // Every navigate() writes the URL, which comes straight back through this
        // stream; without this the component would re-enter its own navigation.
        if (folderId === this.nav.prefix) { return; }
        this.applyPrefix(folderId);
    }

    /**
     * Moves the view without touching the URL. Used when the URL is already the source
     * of the change — following Back or Forward — where writing it back would push a
     * fresh entry for a move the user made with the browser's own controls.
     */
    private applyPrefix(prefix: string, persistShared = true): void {
        // Every folder change funnels through here, and most carry no answer for the new
        // folder; the two that do record it after navigating.
        this.folderPermission = undefined;
        // Invalidates a locate that has not landed, so it cannot select in another folder.
        this.pendingSelectionId = null;
        this.pendingReveal = null;
        this.holdPages = this.heldMore = false;
        this.nav.setPrefix(prefix);
        // Recorded here rather than off nav.prefix$: setStorageDescriptor emits an
        // empty-prefix reset of its own, and recording that would outrank the root's
        // saved folder and then overwrite it with ''.
        if (this.paneId) {
            this.panes.setPrefix(this.paneId, prefix);
        }
        // A background pane must not decide where every other pane on this root reopens.
        if (persistShared && this.sd?.rootId && this.actingPane()) {
            this.state.saveCurrentPrefix(this.sd, prefix);
        }
    }

    // replaceUrl=false (default) pushes a history entry, and the queryParamMap
    // subscription in ngOnInit is what makes Back/Forward act on those entries;
    // restores pass replaceUrl=true so they add no step of their own.
    private navigate(prefix: string, replaceUrl = false, persistShared = true): void {
        this.applyPrefix(prefix, persistShared);
        this.writePathToUrl(prefix, replaceUrl);
    }

    onBreadcrumbNavigate(displayPrefix: string): void {
        this.navigate(this.sd ? toFolderId(this.sd, displayPrefix) : '');
    }
    // Both set the level AFTER navigating: applyPrefix clears it, so an answer recorded
    // first would be wiped by the very navigation it belongs to.
    onFolderTreeSelect(selection: { folderId: string; permission?: PlacePermission }): void {
        this.navigate(selection.folderId);
        this.recordFolderPermission(selection.permission);
    }

    onOpenFolder(row: ExplorerItem): void {
        this.navigate(row.id);
        this.recordFolderPermission(row.permission);
    }

    // The `...` row carries no level of its own; the parent's own listing supplies it.
    onOpenParent(folderId: string): void { this.navigate(folderId); }

    /**
     * The tree's answer for the folder it revealed. Secondary to the pane's own listing: a
     * bucket root has no row of its own, and the tree has one for every folder below it.
     */
    onFolderResolved(resolved: { folderId: string; permission?: PlacePermission }): void {
        // A reveal can land after a newer navigation; ignore an answer for a folder we have left.
        if (resolved.folderId !== this.prefix) { return; }
        this.recordFolderPermission(resolved.permission);
    }

    /**
     * Records an answer for the folder on screen. Several sources answer for one folder and
     * only some of them can — an undefined must not erase an answer already held, or the last
     * source to speak would decide. `applyPrefix` is what clears it on a move.
     */
    private recordFolderPermission(permission?: PlacePermission | null): void {
        if (permission !== undefined) { this.folderPermission = permission; }
    }

    onOpenFile(row: ExplorerItem): void {
        if (!this.sd) { return; }
        const folderId = this.storage.for(this.sd).openAsFolder?.(row);
        if (folderId !== undefined) {
            this.navigate(folderId);
            return;
        }
        // The list shares this array and its column sort orders it in place: Next follows the screen.
        this.actions.open(this.sd, row, this.rows);
    }

    onSelectionChange(rows: ExplorerItem[]): void { this.nav.setSelection(rows); }

    onStorageSelect(sd: ConnectionScope): void {
        if (this.paneId) {
            this.panes.setDescriptor(this.paneId, sd);
        }
    }

    onItemMenu(request: { event: MouseEvent; item: ExplorerItem; parentPermission?: PlacePermission | null }): void {
        if (!this.sd) { return; }
        const fromList = !('parentPermission' in request);
        this.itemMenuRequests.next({
            storageDescriptor: this.sd, browserEvent: request.event, item: request.item,
            // A tree node names its own parent, even an unknown one; a list row sits in the folder on screen.
            parentPermission: fromList ? this.folderPermission : request.parentPermission,
            // A list row's View walks the list, as its double-click does, and its menu can act on
            // the list's selection; a tree node is no list row.
            siblings: fromList ? () => this.rows : undefined,
            selection: fromList ? this.selectionMenu() : undefined,
        });
    }

    /** The toolbar's selection actions, for a menu opened on a selected row. */
    private selectionMenu(): SelectionMenu {
        return {
            items: this.selection,
            run: {
                share: () => this.shareSelected(),
                copy: items => this.copyItems(items),
                cut: items => this.cutItems(items),
                delete: items => this.deleteItems(items),
            },
            deleteDenied: this.selectionDenyReason,
        };
    }

    /** The user scrolled, clicked or typed: a landing's hold ends, and more asked for meanwhile is shown. */
    private releasePages(): void {
        this.holdPages = false;
        if (this.heldMore) {
            this.heldMore = false;
            // From a listener outside the zone: the rows it adds are drawn in it.
            this.zone.run(() => this.loadMore$.next());
        }
    }

    /** The list scrolled near its end, or Load more was pressed: show the page held in reserve. */
    loadMore(): void {
        if (this.holdPages) {
            this.heldMore = true;
            return;
        }
        this.loadMore$.next();
    }

    refresh(opts: { quiet?: boolean } = {}): void { this.refresh$.next({ quiet: !!opts.quiet }); }

    /** This pane's Show deleted, kept in the nav state. */
    get showDeleted(): boolean { return this.nav.showDeleted; }

    /** The toolbar's Show deleted: lists the folder again, from its history or without it. */
    setShowDeleted(on: boolean): void { this.nav.setShowDeleted(on); }

    /** The folder on screen's own level, for surfaces that act on the folder rather than a row. */
    get currentFolderPermission(): PlacePermission | null | undefined { return this.folderPermission; }

    /** The folder on screen: what Upload, New folder and Paste target. */
    private get locationLevel(): PlacePermission | undefined {
        return permissionAt(this.folderPermission, this.sd?.permission);
    }

    /** The weakest level across the selection, so one read-only row gates the batch. */
    private get selectionLevel(): PlacePermission | undefined {
        const selected = this.selection ?? [];
        return selected.length
            ? weakestPermissionAt(selected, this.sd?.permission)
            : this.locationLevel;
    }

    /** Shared as Upload only: the toolbar keeps only the ways to add files. */
    get writeOnlyHere(): boolean { return writeOnly(this.locationLevel); }

    /** Search reads the whole bucket, which a connection shared only as Upload only cannot. */
    get searchRefusal(): string { return readRefusal(this.sd?.permission, 'this connection'); }

    get canWriteHere(): boolean { return writeAllowed(this.locationLevel) && !this.deletingHere; }

    private get deletingHere(): string | null {
        return this.sd ? this.deletions.refusalInto(storageRef(this.sd), this.currentFolderId) : null;
    }

    private readonly placeAt = placeCapsMemo();

    /** The toolbar's capabilities in the folder on screen, which may take no writes at all. */
    private get placeHere(): PlaceCaps {
        return this.placeAt(this.sd?.rootId ? this.storage.for(this.sd) : undefined, this.caps, this.currentFolderId);
    }

    get toolbarCaps(): EffectiveCapabilities { return this.placeHere.caps; }

    get trashName(): string {
        return this.sd ? trashNameFor(this.storage.for(this.sd), this.sd.connector) : 'the trash';
    }

    /** Upload, or Add files where the files are already on this computer (This PC). */
    get uploadLabel(): string {
        return addFilesLabelOf(this.sd?.connector);
    }

    /** Whether the toolbar offers Show hidden items: a connector that hides some (This PC). */
    get showHiddenOffered(): boolean {
        return !!this.sd?.rootId && !!this.storage.for(this.sd).capabilities().hiddenItems;
    }

    get showHidden(): boolean { return this.hiddenItems.showing; }

    /** The toolbar's Show hidden items: kept, and every view of This PC lists again. */
    setShowHidden(on: boolean): void { void this.hiddenItems.set(on); }

    /** False inside an archive: the write controls are left out, not greyed. */
    private get writeConnector(): Connector | undefined {
        return this.sd?.rootId ? this.storage.for(this.sd) : undefined;
    }

    get writableHere(): boolean {
        return writeControlsShown(this.placeHere, this.writeConnector, this.canWriteHere);
    }

    get neverWrittenHere(): boolean {
        return connectorNeverWrites(this.writeConnector);
    }

    /** True with nothing selected too, so the toolbar's Share stays where a file could be picked. */
    get selectionHasFile(): boolean { return !this.selection.length || this.selection.some(i => !i.isFolder); }

    get canDeleteSelection(): boolean { return deleteAllowed(this.selectionLevel); }

    /** One reason per scope; ExplorerActionsComponent's inputs say why there are two. */
    /** Why writes into the folder on screen are refused: the place's own reason first (GitHub,
     *  an archive), since no grant changes it; otherwise the level's. */
    get locationDenyReason(): string {
        return this.deletingHere || readOnlyReasonAt(this.writeConnector, this.sd, this.currentFolderId) || this.levelDenyReason;
    }

    private get levelDenyReason(): string {
        return denialReason(this.locationLevel, { name: this.placeName });
    }

    get selectionDenyReason(): string {
        return this.selection?.length ? changeDenial(this.selection, this.sd) : this.levelDenyReason;
    }

    get renameDenyReason(): string {
        const [only] = this.selection ?? [];
        return only
            ? renameRefusal(this.sd, only, this.folderPermission, { name: 'the selected item' })
            : '';
    }

    rename(items: readonly ExplorerItem[]): void {
        if (!this.sd || items.length !== 1) { return; }
        this.actions.rename.openDialog({ storageDescriptor: this.sd, item: items[0] });
    }

    /** A folder as the user sees it, not its absolute key. */
    private folderName(folderId: string): string {
        return (this.sd ? toPlaceName(this.sd, folderId) : '') || 'this connection';
    }

    private get placeName(): string { return this.folderName(this.prefix); }

    /** The folder on screen, in id-space. `prefix` IS the id. */
    get currentFolderId(): string { return this.prefix; }

    /** Null at the scope root, whose chain is one long, and while a chain that
     *  a connector resolved asynchronously still describes the folder just left. */
    get parentFolderId(): string | null {
        const chain = this.currentAncestorIds;
        return chain.length > 1 && chain[chain.length - 1] === this.prefix
            ? chain[chain.length - 2]
            : null;
    }

    // Upload / New folder / Search / Paste target the current folder, not the selection:
    // this view has an explicit location, which is unambiguous when nothing is selected.
    uploadFiles(fileHandles: FileHandle[]): void {
        this.uploadFilesTo(fileHandles, this.currentFolderId);
    }

    /** The shared dialog serves both the empty-state link and the item menu. */
    /** The upload dialog, writing into `prefix`, or the folder on screen when null. */
    openUploadDialog(prefix: string | null): void {
        this.uploadTargetPrefix = prefix;
        this.emptyFolderUploadDialogVisible = true;
    }

    uploadFilesFromDialog(fileHandles: FileHandle[]): void {
        this.uploadFilesTo(fileHandles, this.uploadTargetPrefix ?? this.currentFolderId);
        this.uploadTargetPrefix = null;
    }

    private uploadFilesTo(fileHandles: FileHandle[], prefix: string, sd = this.sd): void {
        if (!sd?.rootId) { return; }
        this.actions.filesUpload.upload(new FilesUploadDescriptor(sd, prefix, fileHandles));
        this.emptyFolderUploadDialogVisible = false;
    }

    /**
     * OS files dropped on a folder row, a tree node, or the empty-list area. A folder is read
     * after the drop, so its storage is held from the drop: the pane may show another by then.
     */
    onUploadDrop(request: { files: DroppedFiles; targetKey: string }): void {
        const sd = this.sd;
        void request.files.then(files => {
            if (files.length) {
                this.uploadFilesTo(files, request.targetKey, sd);
            }
        });
    }

    async onCopyMoveDrop(request: { drop: ExistingFileDrop; targetKey: string }): Promise<void> {
        if (!this.sd?.rootId) { return; }
        const sd = this.sd;
        const batchId = crypto.randomUUID();
        await this.actions.copyMove.copyMoveChecked([{
            sourceStorageDescriptor: request.drop.source,
            copyMoveItemsHandle: request.drop.handle,
            destinationStorageDescriptor: sd,
            destinationPrefix: request.targetKey,
            batchId,
        }]);
        this.storage.for(sd).releaseBatch(batchId);
    }

    createFolder(): void {
        this.createFolderIn(this.currentFolderId);
    }

    private createFolderIn(folderId: string): void {
        if (!this.sd) { return; }
        this.actions.createFolder.openCreateFolderDialog({ storageDescriptor: this.sd, key: folderId });
    }

    openSearch(): void {
        if (!this.sd) { return; }
        this.searchScope = { storageDescriptor: this.sd, prefix: this.currentFolderId };
        this.searchDialogVisible = true;
    }

    private get rowsOnScreen(): boolean {
        return this.shownPrefix === this.prefix && sameScopedStorage(this.shownSd, this.sd);
    }

    private actionRows(): ActionRow[] {
        const node = this.folderTree?.focusedFolder();
        if (node) {
            return [node];
        }
        const current = this.rowsOnScreen ? this.fileList?.currentItem() : null;
        const items = this.selection.length ? this.selection : current ? [current] : [];
        return items.map(item => ({ item, parentPermission: this.folderPermission }));
    }

    /** Keys write into the focused tree node, else the folder on screen; the menu, as the toolbar, there. */
    private writeDestination(from: ActionSource): Destination {
        const folder = from === 'keys' ? this.folderTree?.focusedFolder()?.item : undefined;
        return folder
            ? { id: folder.id, level: permissionAt(folder.permission, this.sd?.permission), name: this.folderName(folder.id),
                readOnlyReason: readOnlyReasonAt(this.writeConnector, this.sd, folder.id) }
            : { id: this.currentFolderId, level: this.locationLevel, name: this.placeName,
                readOnlyReason: readOnlyReasonAt(this.writeConnector, this.sd, this.currentFolderId) };
    }

    /**
     * The breadcrumb is built from the folder id, which is a path only on S3: a Zoom meeting is
     * an encoded uuid, a GitHub branch an encoded ref. Elsewhere the labels come from the
     * connector's own trail, once it answers for the folder on screen; the prefixes stay, so a
     * click still navigates by id.
     */
    private nameSegments(): void {
        const chain = this.ancestorChain;
        const here = chain[chain.length - 1]?.id ?? null;
        if ((this.breadcrumbScope?.connector ?? DEFAULT_CONNECTOR) === DEFAULT_CONNECTOR || here === null
            || here.replace(/\/$/, '') !== (this.prefix ?? '').replace(/\/$/, '')
            || chain.length !== this.segments.length) {
            return;
        }
        this.segments = this.segments.map((segment, i) => ({ ...segment, label: chain[i].name, id: chain[i].id }));
    }

    private paneDestination(): PaneDestination | null {
        if (!this.sd?.rootId || !this.rowsOnScreen) { return null; }
        const path = this.segments.map(segment => segment.label).join('/') + '/';
        return {
            storageDescriptor: this.sd,
            prefix: this.currentFolderId,
            level: this.locationLevel,
            readOnlyReason: readOnlyReasonAt(this.writeConnector, this.sd, this.currentFolderId),
            label: this.connectionName ? `${this.connectionName} · ${path}` : path,
        };
    }

    private runAction(action: CommandAction, rows: readonly ActionRow[], from: ActionSource): void {
        const items = rows.map(row => row.item);
        switch (action) {
            case 'rename': this.rename(items); break;
            case 'delete': this.deleteItems(items); break;
            case 'deleteForGood': this.deleteItems(items, true); break;
            case 'copy': this.copyItems(items); break;
            case 'cut': this.cutItems(items); break;
            case 'paste': this.pasteInto(this.writeDestination(from).id); break;
            case 'newFolder': this.createFolderIn(this.writeDestination(from).id); break;
            case 'properties':
                if (this.sd) {
                    this.actions.handleItemMenuClick({ action: 'properties', storageDescriptor: this.sd, item: items[0] });
                }
                break;
            case 'selectAll':
                if (this.rowsOnScreen) { this.onSelectionChange([...this.rows]); }
                break;
            case 'search': this.openSearch(); break;
            case 'refresh': this.refresh(); break;
            case 'download': if (this.sd) { this.actions.downloadFiles.download(this.sd, items); } break;
            // The dialog rather than the system's file picker: a menu pick is no user gesture,
            // and Chromium opens a file picker only on one.
            case 'upload': this.openUploadDialog(this.writeDestination(from).id); break;
        }
    }

    /**
     * No tree reveal needed, unlike the tree-table: this view loads one folder, so the
     * row exists as soon as it renders, and the file list scrolls to it (`landOn`).
     */
    onSearchLocate(req: LocateRequest): void {
        this.searchDialogVisible = false;
        // req.key is an absolute object key, so its parent IS a folder id.
        this.navigate(parentOf(req.key));
        // After navigate, not before: setPrefix() clears the selection as its last
        // act, wiping a key set beforehand when the listing resolves synchronously.
        this.pendingSelectionId = req.key;
        this.applyPendingSelection(this.rows);
    }

    /**
     * Moves to what a reveal found, in place: a folder opens, a file is selected and scrolled to in
     * its folder (spliced in if its page is not loaded yet, so no page is read just to find it) and
     * opened when asked, as a double-click would. Something gone opens the nearest folder still
     * there and says so; nothing is opened in its place.
     */
    private applyReveal(reveal: PaneReveal, target: RevealTarget): void {
        if (target.kind === 'folder') {
            this.moveTo(target.folderId);
            return;
        }
        if (target.kind === 'missing') {
            this.moveTo(target.folderId);
            this.messageService.add({
                severity: 'warn',
                summary: `${baseName(reveal.id)} isn't there any more.`,
                detail: target.folderId ? `Showing ${toPlaceName(this.sd!, target.folderId)}, the nearest folder still there.` : 'Showing the top of the bucket.',
                life: 6000,
            });
            return;
        }
        const folderId = target.kind === 'file' ? parentOf(target.item.id) : target.folderId;
        this.moveTo(folderId);
        // After the move, as with a search locate: a move clears what is pending.
        this.pendingSelectionId = target.kind === 'file' ? target.item.id : reveal.id;
        this.pendingReveal = target.kind === 'file' ? { row: target.item, view: reveal.view } : { view: reveal.view };
        if (this.rowsOnScreen) {
            this.applyPendingSelection(this.rows);
        }
    }

    private viewable(item: ExplorerItem): boolean {
        const connector = this.sd ? this.storage.for(this.sd) : null;
        return !!connector && !!effectiveCapabilities(connector.capabilities(), connector.itemCapabilities(item)).view;
    }

    /** The folder on screen, unless it already is. */
    private moveTo(folderId: string): void {
        if (folderId !== this.prefix || !sameScopedStorage(this.shownSd, this.sd)) {
            this.navigate(folderId);
        }
    }

    deleteItems(items: readonly ExplorerItem[], forGood = false): void {
        if (!this.sd) { return; }
        if (items.length === 0) {
            this.messageService.add({ severity: 'warn', summary: 'Select at least one item to delete.', life: 4000 });
            return;
        }
        this.actions.delete.delete({ storageDescriptor: this.sd, items: [...items], forGood });
    }

    copyItems(items: readonly ExplorerItem[]): void {
        this.putOnClipboard(items, 'copy', 'copy');
    }

    cutItems(items: readonly ExplorerItem[]): void {
        this.putOnClipboard(items, 'move', 'cut');
    }

    private putOnClipboard(items: readonly ExplorerItem[], mode: 'copy' | 'move', verb: 'copy' | 'cut'): void {
        if (!this.sd?.rootId) { return; }
        if (items.length === 0) {
            this.messageService.add({ severity: 'warn', summary: `Select at least one item to ${verb}.`, life: 4000 });
            return;
        }
        this.actions.clipboard.set(this.sd, [...items], mode);
    }

    pasteSelected(): void {
        this.pasteInto(this.currentFolderId);
    }

    // The bucket selector emits a bucketless descriptor while the listing loads, and
    // a paste dispatched then would clear a cut hold on a request that cannot succeed.
    private pasteInto(folderId: string): void {
        if (!this.sd?.rootId) { return; }
        void this.actions.paste.paste({ storageDescriptor: this.sd, prefix: folderId });
    }

    openSelected(): void {
        const files = this.selection.filter(r => !r.isFolder);
        if (files.length !== 1) {
            this.messageService.add({ severity: 'warn', summary: 'Select a single file to open.', life: 4000 });
            return;
        }
        this.onOpenFile(files[0]);
    }

    downloadSelected(): void {
        if (!this.sd) { return; }
        this.actions.downloadFiles.download(this.sd, this.selection);
    }

    /** What the toolbar's Compare opens for the selection, or why not. */
    get compareOffer(): CompareOffer {
        return this.actions.compare.offer(this.sd, this.selection);
    }

    compareSelected(): void {
        this.actions.compare.openOffer(this.compareOffer);
    }

    /** Folders go in too: the dialog leaves them out of pre-signed links itself. */
    shareSelected(): void {
        if (this.sd) { this.actions.share.open(this.sd, this.selection); }
    }

    /** A folder of the breadcrumb, the bucket root included, from its right-click or copy menu. */
    shareFromBreadcrumb(share: BreadcrumbShare): void {
        if (!this.sd) { return; }
        this.actions.share.open(this.sd, [folderItemAt(this.sd, share.id)], share.method ? { method: share.method } : {});
    }

    /** One item selected, or the folder on screen; several open the dialog on why not. */
    useWithAi(): void {
        if (!this.sd) { return; }
        const items = this.selection.length ? this.selection : [folderItemAt(this.sd, this.currentFolderId)];
        this.actions.share.open(this.sd, items, { method: 'ai' });
    }
}
