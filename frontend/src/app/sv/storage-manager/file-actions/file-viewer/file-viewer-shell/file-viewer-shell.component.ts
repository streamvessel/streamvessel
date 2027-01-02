import {
  AfterViewInit, ChangeDetectorRef, Component, ComponentRef, DestroyRef, ElementRef, Injector, NgZone,
  OnInit, Type, ViewChild, ViewContainerRef, ViewEncapsulation, inject,
  ChangeDetectionStrategy
} from '@angular/core';
import { opensInTab, wholeFileLink } from '../../../common/whole-file-link';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { DialogService, DynamicDialogConfig, DynamicDialogRef } from 'primeng/dynamicdialog';
import { Observable, Subject, from, of } from 'rxjs';
import { catchError, map, switchMap, takeUntil } from 'rxjs/operators';
import { ExplorerItem, rowFor } from '../../../common/explorer-item';
import { ConnectionScope, sameScopedStorage, storageRef } from '../../../common/connection-scope';
import { ExplorerChange } from '../../../common/explorer-change';
import { TextEditorChanges } from '../../text-editor/text-editor-changes.service';
import { effectiveCapabilities, EffectiveCapabilities } from '../../../connectors/capabilities';
import { ConnectorRegistry } from '../../../connectors/connector-registry.service';
import { ConnectionTypeResolver } from '../../../service/connection-type-resolver';
import { ConnectionTypeEnum } from '../../../service/dto/S3Connection';
import { AnalyticsService } from '../../../../../service/analytics.service';
import { AppMessagesService, summarizeError } from '../../../../../service/app-messages.service';
import {
    PackagedOriginAccessService, transferHostLabel, whenGranted,
} from '../../../../../service/packaged-origin-access.service';
import { imageUrl, revokeIfObjectUrl } from '../../../common/object-url';
import { FileOpeningComponent } from './file-opening.component';
import { FileDownloaderService } from '../../file-downloader/file-downloader.service';
import { ShareDialogService } from '../../../share/share-dialog.service';
import { TextEditorComponent } from '../../text-editor/text-editor.component';
import { MediaPlayerComponent } from '../../../../common/components/viewers/media-player/media-player.component';
import { LegacyVideoPlayerComponent } from '../../../../common/components/viewers/legacy-video-player/legacy-video-player.component';
import { ImageViewerComponent } from '../../../../common/components/viewers/image-viewer/image-viewer.component';
import { PdfViewerComponent } from '../../../../common/components/viewers/pdf-viewer/pdf-viewer.component';
import { OfficeViewerComponent } from '../../../../common/components/viewers/office-viewer/office-viewer.component';
import { ObjectViewEvent } from '../ObjectViewEvent';
import { isLegacyVideo, opensInTextEditor, ViewerKind, viewerFor } from '../viewer-routing';
import { canEditShown, editDenial, ViewerRequest, viewEventFor, viewerPathLabel } from '../viewer-request';
import { isLeaveGuard, isSaveChord, isViewerKeys, isViewerSave, isViewState, ViewerFailure, ViewerHost } from '../viewer-host';
import { findItem } from '../find-item';
import { mediaLoad, percentOf, ReadProgress } from '../media-load';
import { isTopmostWindow, openPropertiesDialog } from '../viewer-dialogs';
import { ActionOverlayService } from '../../action-overlay.service';
import { takesText } from '../../../common/keyboard/let-through';
import { looksBinary, SNIFF_BYTES } from '../../../common/content-sniff';
import { CompareSelection } from '../../compare/compare-selection.service';
import { FileCompareService } from '../../compare/file-compare.service';
import { baseName, fileTypeOf, kindLabel, mimeOf, defaultAppName } from '../../../common/file-types';
import { BrowserReadBlocked, browserReadBlocked } from '../../../common/cors-remedy/browser-read-blocked';
import { desktopApp, packagedApp } from '../../../../../service/target';
import { FileDiffComponent, FileDiffData } from '../../compare/file-diff/file-diff.component';
import { ComparePair } from '../../compare/compare-side';
import { BucketVersioningStore, historyMayExist } from '../../../service/bucket-versioning-store.service';
import { historyOffered } from '../../version-history/version-history-access';
import { ViewerHistoryBarComponent, VersionToShow } from '../../version-history/viewer-history-bar/viewer-history-bar.component';

/** What replaces the content area. Null while the hosted viewer is the content. */
export type ViewerState =
    /** `blocked`: the browser refused the read, and the remedy shows instead. */
    | ({ kind: 'error'; reason: string; blocked?: BrowserReadBlocked } & ViewerFailure)
    | { kind: 'empty' }
    /** A kind no viewer here shows, by the file-type table or by its first bytes. */
    | { kind: 'no-preview'; reason?: string }
    /** A slot for the size guard to fill. */
    | { kind: 'too-large'; reason?: string };

const STATE_TEXT: Record<ViewerState['kind'], { icon: string; title: string }> = {
    'error': { icon: 'pi pi-exclamation-triangle', title: "This file can't be shown" },
    'empty': { icon: 'pi pi-file', title: 'This file is empty' },
    'no-preview': { icon: 'pi pi-eye-slash', title: 'No preview for this type of file' },
    'too-large': { icon: 'pi pi-info-circle', title: 'This file is too large to preview' },
};

/** The data the shell is opened with. The requests stream carries every later open as well. */
export interface ViewerShellData {
    requests: Observable<ViewerRequest>;
}

/** A resolved file: the viewer to host and what it reads from `DynamicDialogConfig.data`. */
interface ViewerContent {
    component: Type<unknown>;
    data: Record<string, unknown>;
    /** Revoked when the content is replaced or the window closes; unreleased, it pins the file. */
    objectUrl?: string;
}

type Resolved = ViewerContent | ViewerState | ReadProgress;

/** The kinds a viewer here shows; `none` is the no-preview state and `unknown` is sniffed first. */
type ShownKind = Exclude<ViewerKind, 'none' | 'unknown'>;

/**
 * The viewer for each kind of file. One that loads its own bytes (the editor reads, the player
 * buffers) raises the window's spinner in its constructor, just after the window lowered it.
 */
const VIEWERS: Record<ShownKind, Type<unknown>> = {
    image: ImageViewerComponent,
    video: MediaPlayerComponent,
    audio: MediaPlayerComponent,
    pdf: PdfViewerComponent,
    office: OfficeViewerComponent,
    text: TextEditorComponent,
};

/** The parsers hold the whole file, unzipped, in the page; past this the window offers Download. */
export const OFFICE_PREVIEW_MAX_BYTES = 25 * 1024 * 1024;

/** How many files Back remembers; older ones are dropped. */
const MAX_TRAIL = 20;

/** The keys the window answers; every other keystroke leaves it without entering the zone. */
const SHELL_KEYS: ReadonlySet<string> = new Set(['Escape', 'ArrowLeft', 'ArrowRight']);

/** The History bar's keys: an older and a newer version, outside the editor and any field. */
const HISTORY_KEYS: ReadonlySet<string> = new Set(['[', ']']);

/**
 * Where the arrow keys move a caret, slider or playhead instead of changing files. A viewer region
 * that scrolls with the keys (a rendered file) opts in with `data-owns-arrows`.
 */
const OWNS_ARROWS = 'input, video, audio, avbridge-player, .monaco-editor, [role="slider"], [data-owns-arrows]';

/**
 * The one window every viewer opens in: its header, actions, Next/Previous and states. Each
 * viewer is hosted as content and sized by the content area, never by the viewport.
 *
 * One shell is open at a time. A second open arrives on `requests` and replaces the content
 * rather than stacking a window, which PrimeNG would refuse as a duplicate.
 */
@Component({
    selector: 'app-file-viewer-shell',
    templateUrl: './file-viewer-shell.component.html',
    styleUrls: ['./file-viewer-shell.component.scss'],
    // The window rules address PrimeNG's dialog element, which sits outside this component.
    encapsulation: ViewEncapsulation.None,
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false,
})
export class FileViewerShellComponent implements OnInit, AfterViewInit, ViewerHost {
    private readonly config = inject<DynamicDialogConfig<ViewerShellData>>(DynamicDialogConfig);
    private readonly ref = inject(DynamicDialogRef);
    private readonly dialogService = inject(DialogService);
    private readonly overlay = inject(ActionOverlayService);
    private readonly connectors = inject(ConnectorRegistry);
    private readonly types = inject(ConnectionTypeResolver);
    private readonly originAccess = inject(PackagedOriginAccessService);
    private readonly analytics = inject(AnalyticsService);
    private readonly downloader = inject(FileDownloaderService);
    private readonly sharer = inject(ShareDialogService);
    private readonly appMessages = inject(AppMessagesService);
    private readonly injector = inject(Injector);
    private readonly host = inject(ElementRef<HTMLElement>);
    private readonly cdr = inject(ChangeDetectorRef);
    private readonly zone = inject(NgZone);
    private readonly destroyRef = inject(DestroyRef);
    private readonly saves = inject(TextEditorChanges);
    private readonly compare = inject(CompareSelection);
    private readonly versioning = inject(BucketVersioningStore);

    @ViewChild('content', { read: ViewContainerRef, static: true }) private contentHost!: ViewContainerRef;

    @ViewChild('shell', { static: true }) private shell!: ElementRef<HTMLElement>;

    @ViewChild(FileOpeningComponent, { static: true }) private opening!: FileOpeningComponent;

    @ViewChild(ViewerHistoryBarComponent) private historyBar?: ViewerHistoryBarComponent;

    storageDescriptor: ConnectionScope | null = null;
    items: readonly ExplorerItem[] = [];
    index = 0;
    event: ObjectViewEvent | null = null;
    caps: EffectiveCapabilities | null = null;
    /** What replaces the hosted viewer; null while the viewer is the content. */
    state: ViewerState | null = null;
    /** The shell's spinner, over whatever the content area shows. */
    loading = true;
    /** Reading mode: the hosted viewer asked for the whole screen (`ViewerHost.setImmersive`). */
    immersive = false;
    /** Under the spinner while a file that cannot stream is read whole. */
    progress: ReadProgress | null = null;
    /** What the viewer reported once the file loaded (an image's pixel size); cleared per file. */
    details: string | null = null;

    private contentRef: ComponentRef<unknown> | null = null;
    private objectUrl: string | undefined;
    private readonly shows = new Subject<ObjectViewEvent>();
    /** Bumped per file, so a report from a viewer already replaced is ignored. */
    private generation = 0;
    /** Emits once the window is closing: a file still resolving then has nowhere to go. */
    private readonly closed$ = new Subject<void>();
    private closing = false;
    /** What Back returns to: the listings left by following links, newest last. */
    private trail: Array<{ items: readonly ExplorerItem[]; index: number; state: unknown }> = [];
    /** View state handed to the next viewer when Back recreates it. */
    private pendingViewState: unknown;

    /**
     * The History bar's file: the scope and row of the file as it is now, kept while the bar shows an
     * older version or a comparison in its place. Null while the bar is closed. Its list is read only
     * when the bar opens, never when a file does.
     */
    history: { scope: ConnectionScope; item: ExplorerItem } | null = null;
    /** The older version shown in place of the file; null for the file as it is now. */
    shownVersion: VersionToShow | null = null;
    /** The two versions compared in place of the file. */
    comparing: ComparePair | null = null;

    ngOnInit(): void {
        this.shows.pipe(
            // A file left before it resolved is cancelled, and so is one open when the window closes.
            switchMap(event => this.resolve(event)),
            takeUntil(this.closed$),
            takeUntilDestroyed(this.destroyRef),
        ).subscribe(resolved => this.present(resolved));
        this.config.data.requests.pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe(request => void this.open(request));
        // However the window goes (its Close, Esc, or the dialog service), nothing it showed outlives it.
        this.ref.onClose.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => this.finish());
        // A saved file's row takes its new size and time, so stepping away and back shows them.
        this.saves.changes$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(change => this.followSave(change));
        this.destroyRef.onDestroy(() => this.finish());
        const onKeydown = (event: KeyboardEvent) => this.onKeydown(event);
        this.zone.runOutsideAngular(() => document.addEventListener('keydown', onKeydown));
        this.destroyRef.onDestroy(() => document.removeEventListener('keydown', onKeydown));
    }

    /**
     * Takes the focus as the window is drawn, before the file it shows can. PrimeNG would take it after
     * the opening animation (off in `FileViewService`), from a page number already being typed in the PDF.
     */
    ngAfterViewInit(): void {
        this.shell.nativeElement.focus({ preventScroll: true });
    }

    // ── what the template reads ──────────────────────────────────────────────────

    get item(): ExplorerItem | null { return this.items[this.index] ?? null; }
    get name(): string { return this.item?.name ?? ''; }
    /** The size the file is shown at; undefined where the listing gave none (an archive's stand-in). */
    get size(): number | undefined { return this.event?.size ?? undefined; }
    get viewer(): ViewerKind { return viewerFor(this.event?.extension ?? '', this.event?.name); }
    get typeLabel(): string {
        const viewer = this.viewer;
        return (this.event?.extension || (viewer === 'none' || viewer === 'unknown' ? 'file' : viewer)).toUpperCase();
    }
    get path(): string {
        return this.storageDescriptor && this.item ? viewerPathLabel(this.storageDescriptor, this.item) : '';
    }

    get readOnly(): boolean { return !!this.event && !canEditShown(this.event); }
    /** The chip's words: an older version says what it is, as its tooltip does. */
    get readOnlyLabel(): string { return this.shownVersion ? `${this.shownVersion.scope.version?.label} · read-only` : 'Read-only'; }

    /**
     * History, on a file whose bucket keeps versions, for the owner and a recipient given history. Not
     * on a version opened from Version history (its scope carries one), which has its own way back.
     */
    get offersHistory(): boolean {
        if (this.history) { return true; }
        const sd = this.storageDescriptor;
        const item = this.item;
        return !!sd && !sd.version && !!item && !item.isFolder && !!this.caps?.history && historyOffered(sd)
            && historyMayExist(this.versioning.peek(sd));
    }

    /** Only text is compared, as in Version history: two binaries would be read whole for a verdict. */
    get historyComparable(): boolean {
        return opensInTextEditor(this.event?.extension ?? '', this.event?.name);
    }
    /** Why the file cannot be changed, for the read-only chip's tooltip. */
    get readOnlyReason(): string { return editDenial(this.event); }

    get maximized(): boolean { return !!this.dialogService.getInstance(this.ref)?.maximized; }

    get stateIcon(): string { return this.state ? STATE_TEXT[this.state.kind].icon : ''; }
    get stateTitle(): string {
        if (!this.state) { return ''; }
        return (this.state.kind === 'error' && this.state.title) || STATE_TEXT[this.state.kind].title;
    }
    /** Why the state replaced the content, for the states that carry one. */
    get reason(): string | undefined {
        return this.state && 'reason' in this.state ? this.state.reason : undefined;
    }
    get blocked(): BrowserReadBlocked | undefined {
        return this.state?.kind === 'error' ? this.state.blocked : undefined;
    }
    /** Download is the way out of every state but an empty file. */
    get offersDownload(): boolean {
        return this.canDownload && this.state?.kind !== 'empty';
    }

    get hasPrevious(): boolean { return this.index > 0; }
    get hasNext(): boolean { return this.index < this.items.length - 1; }
    /** None of the file's own actions while two versions are compared in its place. */
    get canDownload(): boolean { return !!this.caps?.download && !this.comparing; }
    /** Left out where it would not work, rather than refused after the click. */
    get canOpenTab(): boolean {
        const event = this.event;
        return !!event && this.canDownload
            && opensInTab(this.connectors.for(event.storageDescriptor), event.storageDescriptor, event.key, event.name);
    }
    /** The name the default program's copy takes; undefined where this build or this file has none. */
    get defaultAppName(): string | undefined {
        return this.event && this.canDownload && this.downloader.opensWithDefaultApp
            ? defaultAppName(this.event.key, this.event.name) : undefined;
    }
    /** The desktop app has no tabs: the link goes to the system browser. */
    get openTabLabel(): string { return desktopApp() ? 'Open in browser' : 'Open in new tab'; }
    /** The viewer only ever holds a file, which always has its pre-signed link. */
    // A link and the properties are of the file as it is now, not of an older version on screen.
    get canShare(): boolean { return this.caps?.share === 'presigned' && !this.comparing && !this.shownVersion; }
    get canShowProperties(): boolean { return !!this.caps?.properties && !this.comparing && !this.shownVersion; }
    /** "Compare with '…'" on the file shown, once another was chosen with Select for compare. */
    get compareWith(): string {
        const sd = this.storageDescriptor;
        const item = this.item;
        return sd && item && !this.history && this.compare.canCompareWith(sd, item) ? this.compare.compareWithLabel() : '';
    }
    /**
     * Select for compare, until a file is chosen: the header has room for one compare button, and
     * once a file is chosen it offers Compare with on every other. Choosing again is the item menu's.
     */
    get offersSelectForCompare(): boolean {
        return !!this.storageDescriptor && !!this.item && !this.history && !this.compare.first;
    }
    get position(): string { return this.items.length > 1 ? `${this.index + 1} of ${this.items.length}` : ''; }
    get percent(): number | undefined {
        return this.progress ? percentOf(this.progress) : undefined;
    }

    // ── ViewerHost ──────────────────────────────────────────────────────────────

    setLoading(loading: boolean): void {
        this.loading = loading;
        this.cdr.markForCheck();
    }

    setImmersive(immersive: boolean): void {
        this.immersive = immersive;
        this.cdr.markForCheck();
    }

    fail(reason: string, failure: ViewerFailure = {}): void {
        this.loading = false;
        // Read the link before clearing the content forgets it.
        const blocked = failure.blocked ?? (failure.browserRead ? this.refusedRead(this.objectUrl) : undefined);
        this.state = { kind: 'error', reason, ...failure, ...(blocked ? { blocked } : {}) };
        this.clearContent();
        this.cdr.markForCheck();
    }

    private followSave(change: ExplorerChange): void {
        const row = change.entry?.row;
        // Its id is scope-relative: only the same scope's rows can be it.
        const at = row && sameScopedStorage(this.storageDescriptor, change.storage)
            ? this.items.findIndex(item => item.id === row.id) : -1;
        if (at < 0) { return; }
        this.items = this.items.map((item, i) => i === at ? row : item);
        if (at === this.index && this.event) {
            this.event = { ...this.event, size: row.size, lastModified: row.lastModified, item: row };
        }
        this.cdr.markForCheck();
    }

    describe(details: string): void {
        this.details = details;
        this.cdr.markForCheck();
    }

    // ── navigation ──────────────────────────────────────────────────────────────

    /** Takes a new request: the same window, its content replaced. */
    open(request: ViewerRequest): Promise<void> {
        return this.afterLeave(() => {
            // A file opened from the explorer clears Back, which only covers followed links.
            this.trail = [];
            this.storageDescriptor = request.storageDescriptor;
            this.items = request.items;
            this.show(request.index, !!request.edit);
        });
    }

    /**
     * Opens a linked file on its own (Next and Previous are hidden). It opens from its listed row:
     * one this window already has, or one `findItem` answers (the connector's one-item lookup, or
     * pages of the folder where it has none), so its size, version and level match the explorer's.
     * A missing file or a folder shows a message and nothing changes.
     */
    openLinked(id: string): void {
        const sd = this.storageDescriptor;
        if (!sd || !id) { return; }
        const generation = this.generation;
        const name = baseName(id);
        // Use the row this window already has, if any; otherwise look it up.
        const listed = rowFor(this.items, id);
        (listed ? of(listed) : findItem(this.connectors.for(sd), sd, id)).subscribe({
            next: item => this.zone.run(() => {
                // The reader moved on while the lookup ran.
                if (generation !== this.generation || sd !== this.storageDescriptor) { return; }
                if (!item) {
                    this.appMessages.showWarn(`${name} wasn't found next to this file`);
                } else if (item.isFolder) {
                    this.appMessages.showInfo(`${name} is a folder. Open it from the explorer.`);
                } else {
                    void this.followTo(item);
                }
            }),
            error: error => this.zone.run(() => {
                if (generation === this.generation && sd === this.storageDescriptor) {
                    this.appMessages.showError(error, `Couldn't open ${name}`);
                }
            }),
        });
    }

    private followTo(item: ExplorerItem): Promise<void> {
        return this.afterLeave(() => {
            const content = this.contentRef?.instance;
            this.trail.push({ items: this.items, index: this.index, state: isViewState(content) ? content.viewState() : undefined });
            if (this.trail.length > MAX_TRAIL) {
                this.trail.shift();
            }
            this.items = [item];
            this.show(0);
        });
    }

    get canGoBack(): boolean { return this.trail.length > 0; }

    /** Name of the file Back returns to, for the tooltip. */
    get backName(): string {
        const last = this.trail[this.trail.length - 1];
        return last?.items[last.index]?.name ?? '';
    }

    back(): Promise<void> {
        if (!this.canGoBack) { return Promise.resolve(); }
        return this.afterLeave(() => {
            const { items, index, state } = this.trail.pop();
            this.items = items;
            this.show(index, false, state);
        });
    }

    previous(): Promise<void> {
        return this.hasPrevious ? this.afterLeave(() => this.show(this.index - 1)) : Promise.resolve();
    }

    next(): Promise<void> {
        return this.hasNext ? this.afterLeave(() => this.show(this.index + 1)) : Promise.resolve();
    }

    /** Once: a second Esc while the editor asks about unsaved changes is not a second close. */
    close(): Promise<void> {
        return this.afterLeave(() => {
            if (this.closing) { return; }
            this.closing = true;
            this.ref.close();
        });
    }

    toggleMaximize(): void {
        // PrimeNG's own toggle, so the dialog takes its own maximized class and styles.
        this.dialogService.getInstance(this.ref)?.maximize();
    }

    /**
     * Bound outside the zone in ngOnInit: every keystroke in the editor passes through here. Keys
     * the window does not take go to a viewer that answers keys of its own (`ViewerKeys`), still
     * outside the zone, through the same gate.
     */
    onKeydown(event: KeyboardEvent): void {
        if (this.history && HISTORY_KEYS.has(event.key)) {
            if (!event.defaultPrevented && !event.ctrlKey && !event.metaKey && !event.altKey
                && !this.ownsText(event.target) && this.isTopmost()) {
                event.preventDefault();
                this.zone.run(() => this.historyBar?.step(event.key === '[' ? 1 : -1));
            }
            return;
        }
        if (SHELL_KEYS.has(event.key)) {
            this.zone.run(() => this.onShellKey(event));
            return;
        }
        const content = this.contentRef?.instance;
        if (isSaveChord(event)) {
            if (isViewerSave(content) && !event.defaultPrevented && this.isTopmost()
                && this.zone.run(() => content.onSaveKey())) {
                event.preventDefault();
            }
            return;
        }
        if (isViewerKeys(content) && !event.defaultPrevented && !event.ctrlKey && !event.metaKey
            && !event.altKey && !takesText(event.target) && this.isTopmost() && content.onViewerKey(event)) {
            event.preventDefault();
        }
    }

    private onShellKey(event: KeyboardEvent): void {
        if (event.defaultPrevented || !this.isTopmost()) { return; }
        if (event.key === 'Escape') {
            event.preventDefault();
            // Esc leaves a comparison for the version it was opened from, then closes the window.
            if (this.comparing && this.historyBar) {
                this.historyBar.setMode('view');
                return;
            }
            void this.close();
            return;
        }
        if (!this.ownsArrows(event.target)) {
            event.preventDefault();
            void (event.key === 'ArrowLeft' ? this.previous() : this.next());
        }
    }

    // ── actions ─────────────────────────────────────────────────────────────────

    /** The file shown: an older version where the History bar shows one. */
    download(): void {
        const item = this.shownVersion?.item ?? this.item;
        const sd = this.shownVersion?.scope ?? this.storageDescriptor;
        if (!item || !sd) { return; }
        this.downloader.download({ storageDescriptor: sd, key: item.id, name: item.name, size: item.size });
    }

    openWithDefaultApp(): void {
        const name = this.defaultAppName;
        if (!name) { return; }
        this.opening.inDefaultApp({ storageDescriptor: this.event.storageDescriptor, key: this.event.key, name, size: this.event.size });
    }

    copyLink(): void {
        const item = this.item;
        if (!item || !this.storageDescriptor) { return; }
        this.sharer.open(this.storageDescriptor, [item]);
    }

    properties(): void {
        const item = this.item;
        if (!item || !this.storageDescriptor) { return; }
        // Over the shell rather than in it: Properties is its own dialog everywhere else.
        openPropertiesDialog(this.dialogService, this.overlay,
            { storageDescriptor: this.storageDescriptor, key: item.id, permission: item.permission,
              name: item.name, displayPath: item.displayPath });
    }

    /** Opens the shown file in a browser tab (`FileOpeningComponent.inTab`). */
    openInNewTab(): void {
        if (this.event) { this.opening.inTab(this.event); }
    }

    /**
     * Shows a file the window had no viewer for in the editor, read-only for good: what Monaco
     * shows of a binary file is not what is stored, and saving it would write that back. A viewer
     * opens its file's source the same way, with its own reason (an SVG's View source).
     */
    openAsText(readOnlyReason = "Opened as text from a file that isn't text, so it can't be edited here"): void {
        if (!this.event) { return; }
        this.generation++;
        this.clearContent();
        this.state = null;
        this.event = { ...this.event, edit: false, readOnlyReason };
        this.present({ component: VIEWERS.text, data: { event: this.event } });
    }

    selectForCompare(): void {
        if (this.storageDescriptor && this.item) { this.compare.select(this.storageDescriptor, this.item); }
    }

    /** Opens the comparison over this window, which Esc there closes back to. */
    compareWithChosen(): void {
        if (this.storageDescriptor && this.item) {
            this.injector.get(FileCompareService).open(this.compare.pairWith(this.storageDescriptor, this.item));
        }
    }

    retry(): void {
        if (this.comparing) {
            void this.showCompare(this.comparing);
            return;
        }
        this.show(this.index, !!this.event?.edit, undefined, this.shownVersion ?? undefined);
    }

    // ── the History bar ─────────────────────────────────────────────────────────

    /** Opens the bar, which lists the history now; closing it shows the file as it is now again. */
    toggleHistory(): Promise<void> {
        if (!this.history) {
            const sd = this.storageDescriptor;
            const item = this.item;
            if (sd && item) { this.history = { scope: sd, item }; }
            return Promise.resolve();
        }
        if (!this.shownVersion && !this.comparing) {
            this.history = null;
            return Promise.resolve();
        }
        return this.afterLeave(() => {
            this.leaveHistory();
            this.show(this.index);
        });
    }

    /** Shows an older version read-only in place of the file, or the file again for null. */
    showVersion(shown: VersionToShow | null): Promise<void> {
        if (!this.history) { return Promise.resolve(); }
        if (!shown && !this.shownVersion && !this.comparing) { return Promise.resolve(); }
        return this.afterLeave(() => {
            this.historyBar?.accepted();
            this.comparing = null;
            this.shownVersion = shown;
            this.show(this.index, false, undefined, shown ?? undefined);
        }, () => this.historyBar?.refused());
    }

    /** Shows two versions in the diff, in place of the file, with the bar naming the sides. */
    showCompare(pair: ComparePair): Promise<void> {
        if (!this.history) { return Promise.resolve(); }
        return this.afterLeave(() => {
            this.historyBar?.accepted();
            this.generation++;
            this.clearContent();
            this.shownVersion = null;
            this.comparing = pair;
            this.state = null;
            this.progress = null;
            this.details = null;
            this.present({ component: FileDiffComponent, data: { pair, embedded: true } satisfies FileDiffData });
        }, () => this.historyBar?.refused());
    }

    /** The same two sides the other way round: the diff on screen turns, without reading both again. */
    swapCompare(pair: ComparePair): void {
        const diff = this.contentRef?.instance;
        if (this.comparing && diff instanceof FileDiffComponent) {
            this.comparing = pair;
            diff.swap();
            return;
        }
        void this.showCompare(pair);
    }

    /** Back to the file as it is now, the bar closed: another file, or Back, leaves its history. */
    private leaveHistory(): void {
        this.history = null;
        this.shownVersion = null;
        this.comparing = null;
    }

    // ── internals ───────────────────────────────────────────────────────────────

    /**
     * `at` shows an older version of the file at `index` in its place (the History bar). Any other
     * file than the one the bar lists (Next, Previous, Back, a link, a new request) closes the bar.
     */
    private show(index: number, edit = false, viewState?: unknown, at?: { scope: ConnectionScope; item: ExplorerItem }): void {
        if (!at && this.history && this.items[index] !== this.history.item) { this.leaveHistory(); }
        const sd = at?.scope ?? this.storageDescriptor;
        const item = at?.item ?? this.items[index];
        if (!sd || !item) { return; }
        this.pendingViewState = viewState;
        const connector = this.connectors.for(sd);
        this.generation++;
        this.clearContent();
        this.index = index;
        this.event = viewEventFor(connector, sd, item, edit);
        this.caps = effectiveCapabilities(connector.capabilities(), connector.itemCapabilities(item));
        this.state = null;
        this.loading = true;
        this.progress = null;
        this.details = null;
        this.analytics.trackViewFile(this.event.extension, sd.connector);
        this.shows.next(this.event);
    }

    private resolve(event: ObjectViewEvent): Observable<Resolved> {
        const viewer = viewerFor(event.extension, event.name);
        // An empty file of no known type is a text file waiting to be written.
        if (viewer === 'text' || (viewer === 'unknown' && event.size === 0)) {
            return of({ component: VIEWERS.text, data: { event } });
        }
        if (event.size === 0) {
            return of({ kind: 'empty' });
        }
        if (viewer === 'none') {
            return of(this.noPreview(event));
        }
        if (viewer === 'unknown') {
            return this.sniff(event);
        }
        if (viewer === 'office' && event.size > OFFICE_PREVIEW_MAX_BYTES) {
            return of({ kind: 'too-large', reason: 'Word documents and spreadsheets up to 25 MB are shown here. '
                + 'Download it to open it in an app.' });
        }
        const sd = event.storageDescriptor;
        const connector = this.connectors.for(sd);
        const legacy = viewer === 'video' && isLegacyVideo(event.extension);
        const component = legacy ? LegacyVideoPlayerComponent : VIEWERS[viewer as ShownKind];
        const content$: Observable<Resolved> = viewer !== 'pdf' && viewer !== 'office'
            // Streamed from a link where the connector has one, read whole with progress where
            // not. A link carries `renew`, for when it expires mid-viewing.
            ? mediaLoad(connector, event, this.zone).pipe(
                // avbridge fetches the link from the page, as the PDF viewer does; `<video>` needs no grant.
                switchMap(load => legacy && 'url' in load ? this.reachable(sd, load.url).pipe(map(() => load)) : of(load)),
                switchMap((load): Observable<Resolved> => {
                    if ('loaded' in load) { return of(load); }
                    if ('blob' in load) {
                        return imageUrl(load.blob).pipe(map(url =>
                            ({ ...this.content(component, event, url), data: { event, url, blob: load.blob } })));
                    }
                    return of({ ...this.content(component, event, load.url), data: { event, url: load.url, renew: load.renew } });
                }))
            // The PDF and Office viewers fetch their link in the page and hand the frame the bytes.
            : this.linkTo(event).pipe(
                switchMap(url => this.reachable(sd, url)),
                map(url => this.content(component, event, url)));
        return content$.pipe(catchError(err => {
            const blocked = browserReadBlocked(err);
            return of<Resolved>({ kind: 'error', reason: summarizeError(err, 'Failed to preview file'),
                ...(blocked ? { blocked } : {}) });
        }));
    }

    /**
     * A name the type table does not know has its first bytes read, and a binary one gets the
     * no-preview state: Monaco would show it as replacement characters and offer to save that
     * back over the file. Only the connector's own ranged read is used; reading the start of
     * `downloadStream` would fetch a whole GitHub blob, or an LFS object, just to look at it. A
     * head that is not read is not called binary: the editor opens, told to test what it loads
     * before it offers an edit, and its own guard keeps a large file from being read whole.
     * Leaving the file cancels the read, as `shows` is a switchMap.
     */
    private sniff(event: ObjectViewEvent): Observable<Resolved> {
        const editor = (shown: ObjectViewEvent): Resolved => ({ component: VIEWERS.text, data: { event: shown } });
        const unread = editor({ ...event, checkLoaded: true });
        const sd = event.storageDescriptor;
        const head$ = this.connectors.for(sd).readHead?.(sd, event.key, SNIFF_BYTES);
        if (!head$) { return of(unread); }
        return head$.pipe(
            switchMap(head => from(head.arrayBuffer())),
            map(bytes => looksBinary(new Uint8Array(bytes)) ? this.noPreview(event) : editor(event)),
            catchError(() => of(unread)));
    }

    /** What the no-preview state says the file is: its kind and MIME type, by name or by its bytes. */
    private noPreview(event: ObjectViewEvent): ViewerState {
        const type = fileTypeOf(event.extension, event.name);
        return { kind: 'no-preview', reason: type
            ? `${kindLabel(type.kind)} · ${mimeOf(event.extension, event.name)}`
            : `${kindLabel('binary')}, by its contents` };
    }

    /** A viewer's own refused read of `link`, typed as the connector's reads are. Web only, where CORS applies. */
    private refusedRead(link: string | undefined): BrowserReadBlocked | undefined {
        const sd = this.storageDescriptor;
        if (packagedApp() || !sd || !this.event || !link || /^(blob|data):/.test(link)
            || !this.connectors.for(sd).diagnoseBrowserRead) { return undefined; }
        return new BrowserReadBlocked(storageRef(sd), this.event.key, link);
    }

    private linkTo({ storageDescriptor: sd, key }: ObjectViewEvent): Observable<string> {
        return wholeFileLink(this.connectors.for(sd), sd, key);
    }

    /** A link the page itself fetches. A device connection reads its own bucket: no transfer host to grant. */
    private reachable(sd: ConnectionScope, url: string): Observable<string> {
        return this.types.typeOf(sd.connectionId).pipe(switchMap(type => type === ConnectionTypeEnum.local ? of(url)
            : whenGranted(transferHostLabel(url), this.originAccess.ensureForTransferUrl(url), url)));
    }

    private content(component: Type<unknown>, event: ObjectViewEvent, url: string): ViewerContent {
        return { component, data: { event, url }, objectUrl: url };
    }

    private present(resolved: Resolved): void {
        if ('loaded' in resolved) {
            this.progress = resolved;
            this.cdr.markForCheck();
            return;
        }
        this.progress = null;
        // Lowered before the viewer is created: one that loads its own bytes raises it again
        // as it is constructed.
        this.loading = false;
        if (!('component' in resolved)) {
            this.state = resolved;
            this.cdr.markForCheck();
            return;
        }
        this.objectUrl = resolved.objectUrl;
        const generation = this.generation;
        // A viewer already replaced reports to nothing.
        const live = <A extends unknown[]>(report: (...args: A) => void) =>
            (...args: A): void => { if (generation === this.generation) { report(...args); } };
        const host: ViewerHost = {
            setLoading: live((loading: boolean) => this.setLoading(loading)),
            fail: live((reason: string, failure?: ViewerFailure) => this.fail(reason, failure)),
            describe: live((details: string) => this.describe(details)),
            openAsText: live((reason: string) => this.openAsText(reason)),
            setImmersive: live((immersive: boolean) => this.setImmersive(immersive)),
            openLinked: live((id: string) => this.openLinked(id)),
        };
        // A config of its own per file: the viewers read `data`, and a shared object would hand
        // one file's event to the next.
        const config = Object.assign(new DynamicDialogConfig(), { data: resolved.data });
        const injector = Injector.create({
            parent: this.injector,
            providers: [
                { provide: DynamicDialogConfig, useValue: config },
                { provide: ViewerHost, useValue: host },
            ],
        });
        this.contentRef = this.contentHost.createComponent(resolved.component, { injector });
        const restored = this.contentRef.instance;
        if (this.pendingViewState !== undefined && isViewState(restored)) {
            restored.restoreViewState(this.pendingViewState);
        }
        this.pendingViewState = undefined;
        if (this.state) {
            // The viewer failed while it was being created: `fail` cleared
            // before there was anything to clear, so clear what it left behind now.
            this.clearContent();
            this.cdr.markForCheck();
            return;
        }
        (this.contentRef.location.nativeElement as HTMLElement).classList.add('viewer-hosted');
        this.cdr.markForCheck();
    }

    private finish(): void {
        this.closed$.next();
        this.closed$.complete();
        this.clearContent();
    }

    private clearContent(): void {
        this.immersive = false;
        this.contentHost?.clear();
        this.contentRef = null;
        revokeIfObjectUrl(this.objectUrl);
        this.objectUrl = undefined;
    }

    /**
     * Runs `go` once the viewer lets the file go: at once when it holds nothing, which is
     * every viewer but an editor with unsaved changes. `refused` runs when the user keeps the file.
     */
    private afterLeave(go: () => void, refused?: () => void): Promise<void> {
        const content = this.contentRef?.instance;
        if (!isLeaveGuard(content)) {
            go();
            return Promise.resolve();
        }
        return content.canLeave().then(leave => {
            if (!leave) {
                refused?.();
                return;
            }
            go();
            this.cdr.markForCheck();
        });
    }

    /** False while something opened over the shell (Properties, a confirmation) has the keys. */
    private isTopmost(): boolean {
        return isTopmostWindow(this.host.nativeElement);
    }

    /** Where `[` and `]` are typed or belong to the editor, never a step through versions. */
    private ownsText(target: EventTarget | null): boolean {
        return takesText(target) || !!(target as HTMLElement | null)?.closest?.('.monaco-editor');
    }

    /** Arrows that move a caret, a slider or a media position are not Next and Previous. */
    private ownsArrows(target: EventTarget | null): boolean {
        return takesText(target) || !!(target as HTMLElement | null)?.closest?.(OWNS_ARROWS);
    }
}
