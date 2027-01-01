import { aiAppsAvailable, aiEntryOffered, shareGate, shareOffered } from '../../share/share-options';
import { FeaturesService } from '../../../../service/features.service';
import { ServerFeatures } from '../../../../service/server-config/server-features.service';
import { namedReason } from './named-reason';
import {
  AfterViewInit,
  Component,
  DoCheck,
  ElementRef,
  EventEmitter,
  Inject,
  Input,
  NgZone,
  OnDestroy,
  Output,
  QueryList,
  ViewChild,
  ViewChildren,
  inject,
  ChangeDetectionStrategy
} from '@angular/core';
import { MenuItem } from 'primeng/api';
import { Tooltip } from 'primeng/tooltip';
import { FileHandle } from '../../../common/directives/file-drop-area/dropped-files';
import { EffectiveCapabilities } from '../../connectors/capabilities';
import { moveToTrashLabel } from '../../connectors/connection-types';
import { KEY_PLATFORM, KeyPlatform } from '../../common/keyboard/key-platform';
import { PANE_KEYS } from '../../common/keyboard/pane-keys';
import { commandShortcut, formatShortcut, ShortcutAction } from '../../common/keyboard/shortcuts';
import { CompareOffer } from '../../file-actions/compare/compare-selection.service';

type ExplorerActionId =
    'upload' | 'create-folder' | 'import-from-drive' | 'paste'
    | 'refresh' | 'search' | 'show-deleted' | 'show-hidden'
    | 'open' | 'compare' | 'download' | 'send-to-drive' | 'copy' | 'cut' | 'rename' | 'share' | 'ai'
    | 'delete';

type ActionGroup = 'place' | 'browse' | 'selection' | 'delete';

/** One control of the row: a button while it fits, an entry of the More menu when it does not. */
interface ExplorerAction {
    id: ExplorerActionId;
    group: ActionGroup;
    label: string;
    icon: string;
    /** The button's hover text; the menu entry shows `label` and the key instead. */
    tooltip: string;
    /**
     * The word the button shows beside its icon while the row has room for every control so
     * (`labelled`): the most used actions alone. Its name for a screen reader stays `label`.
     */
    short?: string;
    shortcut?: ShortcutAction;
    disabled: boolean;
    /** Why the control is greyed. Empty where no level withholds it, greyed or not. */
    reason: string;
    danger?: boolean;
    /** A toggle's state: the button reads as pressed, the menu entry as checked. Absent on a plain button. */
    pressed?: boolean;
    run: () => void;
}

/** A button, or the rule between two groups. */
type RowEntry = { kind: 'action'; action: ExplorerAction } | { kind: 'divider'; after: ActionGroup };

/**
 * The order the row gives its controls up in when it runs out of width: first to fold first.
 * Upload is not here, so it never folds — it is the row's one filled control and the thing a
 * first-time user came for. Before anything folds, the words beside New folder, Copy, Cut and
 * Delete go (`labelled`): they are shown only while every control fits with them. What a double-click or a key already does (Open,
 * Rename) and the Drive pair go before the clipboard, which goes before Refresh and Search,
 * which go before Download, New folder and Delete.
 */
const FOLD_ORDER: readonly ExplorerActionId[] = [
    'ai', 'compare', 'send-to-drive', 'import-from-drive', 'open', 'share', 'rename', 'cut', 'copy', 'paste',
    'show-hidden', 'show-deleted', 'refresh', 'search', 'download', 'create-folder', 'delete',
];

/** What a word beside an icon costs before it has been drawn: the gap and about a glyph a letter. */
const LABEL_GAP_FALLBACK = 8;
const LABEL_CHAR_FALLBACK = 7.5;

/** Stands in for a control that has never been measured: the icon buttons are all one size. */
const ICON_BUTTON_FALLBACK = 40;
const UPLOAD_FALLBACK = 112;
const DIVIDER_FALLBACK = 9;

/** What an Upload only place offers: the ways to add files. New folder is left out, since the
 *  person could not see into the folder they made. */
const UPLOAD_ONLY_ACTIONS: ReadonlySet<string> = new Set(['upload', 'import-from-drive', 'paste']);

@Component({
    selector: 'app-explorer-actions',
    templateUrl: './explorer-actions.component.html',
    styleUrls: ['./explorer-actions.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class ExplorerActionsComponent implements DoCheck, AfterViewInit, OnDestroy {
    // Required so a view that forgets to bind fails the BUILD rather than throwing at render.
    // The defensive alternative (caps?.download) would silently hide every gated button.
    @Input({ required: true }) caps!: EffectiveCapabilities;
    // Required for the same reason as caps: a view that forgets to bind fails the
    // BUILD, not at render. A silent 0 renders the empty state, which looks correct.
    @Input({ required: true }) selectionCount!: number;
    /** Folders alone have only invites and public links (shareOffered). */
    @Input() selectionHasFile = true;
    /** `ConnectionScope.canManageAccess`. */
    @Input() canManageAccess = true;
    /** `ConnectionScope.accountConnection`: AI apps reach only a connection on the account. */
    @Input() accountConnection = false;
    @Input() searchDisabled = false;
    /**
     * An Upload only place: nothing in it can be seen, so only the controls that add files are
     * shown. Hidden, not greyed: no selection or grant here would make the others work.
     */
    @Input() uploadOnly = false;
    /** Why search can't read here, as on a connection shared as Upload only; '' when it can. */
    @Input() searchRefusal = '';
    @Input() pasteAvailable = false;
    /** The folder on screen: gates Upload, New folder and Paste. */
    @Input() canWriteHere = true;
    /** False where the folder on screen takes no writes at all: see `ItemCapabilities.write`. */
    @Input() writableHere = true;
    /** The weakest level across the selection: gates Cut and Delete. */
    @Input() canDeleteSelection = true;
    /** Where Delete moves things, as the connector words it (`trashNameFor`). */
    @Input() trashName = 'the trash';
    /**
     * Why the greyed controls are greyed, one reason per scope. Empty when nothing is restricted,
     * and each is shown on the controls its own level gates.
     *
     * Two, not one: a selection can be denied where the folder on screen is not — tick a
     * read-only row in a writable folder — and a Cut greyed by the selection cannot be explained
     * by the location's level, which withholds nothing. One shared reason is then empty exactly
     * where an explanation is needed, or blames the wrong folder.
     */
    @Input() locationDenyReason = '';
    @Input() selectionDenyReason = '';
    @Input() renameDenyReason = '';
    /** Separate from caps: the gate is the build and the flag, not the source connector. */
    @Input() driveAvailable = false;
    /**
     * What Compare would open for the selection (`CompareSelection.offer`), or why it cannot; null
     * leaves the control out, as where the build does not offer comparing.
     */
    @Input() compareOffer: CompareOffer | null = null;
    /** False where Alt+N and Ctrl+V act on a different folder than these buttons. */
    @Input() folderKeys = true;
    /**
     * Whether controls that do not fit the row fold into the More menu. Off in the views'
     * own narrow-screen rows, which scroll sideways instead: there the host is as wide as
     * its content, so nothing would fold anyway, and a row that scrolls must keep every
     * control in it.
     */
    @Input() foldable = true;
    /**
     * Whether Show deleted is offered here (`showDeletedOffered`): left out, not greyed, elsewhere,
     * since nothing the user holds could make it work.
     */
    @Input() showDeletedOffered = false;
    @Input() showDeleted = false;
    /** Azure does not say whether it keeps versions, so Show deleted says what it depends on. */
    @Input() versioningUnknown = false;
    /**
     * Whether Show hidden items is offered (`ConnectorCapabilities.hiddenItems`, This PC): left
     * out elsewhere, where nothing is hidden from the views.
     */
    @Input() showHiddenOffered = false;
    @Input() showHidden = false;
    /** The primary control's word: Upload, or Add files where the files are already on this computer. */
    @Input() uploadLabel = 'Upload';

    /**
     * Whether the search dialog is up. Search's tooltip is put away each time it opens or
     * closes: on a phone the tap that opened it leaves the tooltip up with no pointer to leave
     * the button, so it would otherwise sit over the dialog and stay after it.
     */
    @Input() set searchOpen(open: boolean) {
        if (!!open !== this.searchWasOpen) {
            this.searchWasOpen = !!open;
            this.tooltips?.forEach(tooltip => tooltip.deactivate());
        }
    }

    private searchWasOpen = false;

    @ViewChildren(Tooltip) private tooltips?: QueryList<Tooltip>;
    @ViewChildren('measured', { read: ElementRef }) private entryElements?: QueryList<ElementRef<HTMLElement>>;
    @ViewChild('moreButton', { read: ElementRef }) private moreButton?: ElementRef<HTMLElement>;

    @Output() upload = new EventEmitter<FileHandle[]>();
    @Output() open = new EventEmitter<void>();
    @Output() download = new EventEmitter<void>();
    @Output() createFolder = new EventEmitter<void>();
    // Not named copy/cut/paste: those collide with native DOM ClipboardEvents
    // and @angular-eslint/no-output-native rejects the binding.
    @Output() copySelected = new EventEmitter<void>();
    @Output() cutSelected = new EventEmitter<void>();
    @Output() renameSelected = new EventEmitter<void>();
    @Output() pasteSelected = new EventEmitter<void>();
    @Output() refresh = new EventEmitter<void>();
    @Output() searchRequested = new EventEmitter<void>();
    @Output() shareSelected = new EventEmitter<void>();
    /** Opens what `compareOffer` names. */
    @Output() compareSelected = new EventEmitter<void>();
    /** "Use with AI apps": the one item selected, or the folder on screen when none is. */
    @Output() useWithAi = new EventEmitter<void>();
    @Output() sendToDrive = new EventEmitter<void>();
    @Output() importFromDrive = new EventEmitter<void>();
    @Output() deleteSelected = new EventEmitter<void>();
    @Output() showDeletedChange = new EventEmitter<boolean>();
    @Output() showHiddenChange = new EventEmitter<boolean>();

    /** Every control the view wires, in row order, whether or not it fits. */
    actions: ExplorerAction[] = [];
    /** The controls on the row, with the rules between their groups. */
    row: RowEntry[] = [];
    /** The controls the row had no width for, as entries of the More menu. */
    moreItems: MenuItem[] = [];

    private folded = new Set<ExplorerActionId>();
    /** Whether the most used controls show their word: only while every control fits so. */
    labelled = false;
    /** Set when a fold changed what is drawn: the next check measures the new controls. */
    private relayoutAfterRender = false;
    private actionKey = '';
    private menuKey = '';
    private layoutQueued = false;
    private observer?: ResizeObserver;
    private readonly server = inject(ServerFeatures);
    private readonly features = inject(FeaturesService);
    /** Natural widths by control, kept so a folded control can be sized without being drawn. */
    private readonly widths = new Map<string, number>();

    constructor(private host: ElementRef<HTMLElement>,
                private zone: NgZone,
                @Inject(KEY_PLATFORM) private platform: KeyPlatform,
                @Inject(PANE_KEYS) private paneKeys: boolean) {
    }

    ngDoCheck(): void {
        // Before the template is checked, so every binding below reads one consistent set.
        this.actions = this.buildActions();
        const actionKey = this.actions.map(action => `${action.id}:${action.label}`).join() + (this.foldable ? '' : '|all');
        if (actionKey !== this.actionKey || this.relayoutAfterRender) {
            this.actionKey = actionKey;
            this.relayoutAfterRender = false;
            this.scheduleLayout();
        }
        this.row = this.withRules(action => !this.folded.has(action.id));
        const menuKey = this.actions
            .filter(action => this.folded.has(action.id))
            .map(action => `${action.id}:${action.disabled}:${action.reason}:${action.label}`).join();
        if (menuKey !== this.menuKey) {
            this.menuKey = menuKey;
            this.moreItems = this.buildMenu();
        }
    }

    ngAfterViewInit(): void {
        if (typeof ResizeObserver === 'undefined') {
            return;
        }
        // ResizeObserver is not zone-patched, so the callback lands outside Angular.
        this.observer = new ResizeObserver(() => this.zone.run(() => this.layout()));
        this.observer.observe(this.host.nativeElement);
    }

    ngOnDestroy(): void {
        this.observer?.disconnect();
    }

    get hasSelection(): boolean { return this.selectionCount > 0; }

    get hasMore(): boolean { return this.folded.size > 0; }

    trackEntry(_index: number, entry: RowEntry): string {
        return entry.kind === 'action' ? entry.action.id : `divider-${entry.after}`;
    }

    /*
     * Why each control is greyed, empty while it is usable. Every control has one, because a
     * greyed control cannot fire its own tooltip and so has nothing else to explain itself
     * with. That also means a reason and the control's own tooltip can never open together.
     */
    get locationReason(): string {
        return this.canWriteHere ? '' : this.locationDenyReason;
    }

    get pasteReason(): string {
        if (!this.canWriteHere) { return this.locationDenyReason; }
        return this.pasteAvailable ? '' : commandShortcut('paste').refusals.empty;
    }

    get searchReason(): string {
        return this.searchDisabled ? 'Choose a bucket first.' : this.searchRefusal;
    }

    get selectionRequiredReason(): string {
        return this.hasSelection ? '' : 'Select a file or folder first.';
    }

    /** Cut and Delete answer to the selection's access level as well as to having one. */
    get destructiveReason(): string {
        return this.canDeleteSelection ? this.selectionRequiredReason : this.selectionDenyReason;
    }

    get renameReason(): string {
        return this.selectionCount === 1 ? this.renameDenyReason : commandShortcut('rename').refusals.count;
    }

    // Whether a control is on screen at all is decided here rather than in the template, so
    // that the divider ahead of the group cannot drift from the buttons it introduces.
    get showsUpload(): boolean { return this.upload.observed && this.writableHere; }

    get showsCreateFolder(): boolean { return this.createFolder.observed && this.writableHere; }

    get showsImportFromDrive(): boolean {
        return this.importFromDrive.observed && this.driveAvailable && this.writableHere;
    }

    get showsPaste(): boolean { return this.pasteSelected.observed && this.writableHere; }

    get showsOpen(): boolean { return this.open.observed && this.caps.view; }

    get showsDownload(): boolean { return this.download.observed && this.caps.download; }

    get showsCompare(): boolean { return this.compareSelected.observed && !!this.compareOffer; }

    get compareReason(): string {
        return this.compareOffer && 'reason' in this.compareOffer ? this.compareOffer.reason : '';
    }

    get compareLabel(): string {
        return this.compareOffer && 'label' in this.compareOffer ? this.compareOffer.label : 'Compare two files';
    }

    get showsSendToDrive(): boolean {
        return this.sendToDrive.observed && this.driveAvailable && this.caps.download;
    }

    get showsCopy(): boolean { return this.copySelected.observed && this.caps.copy; }

    get showsCut(): boolean { return this.cutSelected.observed && this.caps.move; }

    get showsRename(): boolean { return this.renameSelected.observed && this.caps.rename; }

    /** The item menu's gate (share-options.ts), so the toolbar and the menu never disagree. */
    get showsShare(): boolean {
        return this.shareSelected.observed && shareOffered(shareGate(this.caps, this.server), this.selectionHasFile, this.canManageAccess);
    }

    /** The item menu's gate too: an account S3 or Azure connection, where this build and the server offer AI apps. */
    get showsAi(): boolean {
        return this.useWithAi.observed && aiEntryOffered(aiAppsAvailable(this.features, this.server), this.caps,
            { canManageAccess: this.canManageAccess, accountConnection: this.accountConnection });
    }

    get showsDelete(): boolean { return this.deleteSelected.observed && this.caps.delete; }

    /** Every control the view wires, in row order. One the user cannot use right now is
     *  greyed, never left out, and says why; the one exception is a place that takes no
     *  writes at all (writableHere: inside an archive), which leaves the write controls out. */
    private buildActions(): ExplorerAction[] {
        const folderKey = (action: ShortcutAction): ShortcutAction | undefined => this.folderKeys ? action : undefined;
        const all: (ExplorerAction | false)[] = [
            this.showsUpload && {
                id: 'upload', group: 'place', label: this.uploadLabel, icon: 'sv-icon sv-icon-upload',
                tooltip: 'Add files to this folder', disabled: !this.canWriteHere, reason: this.locationReason,
                // Never folded, so never run from the menu: the button opens its own file picker.
                run: () => {},
            },
            this.showsCreateFolder && {
                id: 'create-folder', group: 'place', label: 'New folder', short: 'New folder', icon: 'sv-icon sv-icon-folder-plus',
                tooltip: 'New folder here', shortcut: folderKey('newFolder'),
                disabled: !this.canWriteHere, reason: this.locationReason, run: () => this.createFolder.emit(),
            },
            // Folder-scoped: Google's picker chooses the source, so there is nothing to select here.
            this.showsImportFromDrive && {
                id: 'import-from-drive', group: 'place', label: 'Import from Drive', icon: 'sv-icon sv-icon-drive',
                tooltip: 'Bring files in from Google Drive',
                disabled: !this.canWriteHere, reason: this.locationReason, run: () => this.importFromDrive.emit(),
            },
            // Folder-scoped: pasting targets the folder on screen, not a selection.
            this.showsPaste && {
                id: 'paste', group: 'place', label: 'Paste', icon: 'sv-icon sv-icon-clipboard-paste',
                tooltip: 'Paste into this folder', shortcut: folderKey('paste'),
                disabled: !this.canWriteHere || !this.pasteAvailable, reason: this.pasteReason, run: () => this.pasteSelected.emit(),
            },
            this.refresh.observed && {
                id: 'refresh', group: 'browse', label: 'Refresh', icon: 'sv-icon sv-icon-refresh-cw',
                tooltip: 'Read this folder again', disabled: false, reason: '', run: () => this.refresh.emit(),
            },
            this.showDeletedOffered && this.showDeletedChange.observed && {
                id: 'show-deleted', group: 'browse', label: this.showDeleted ? 'Hide deleted' : 'Show deleted',
                icon: 'sv-icon sv-icon-archive-restore',
                tooltip: this.showDeleted ? 'Hide deleted files' : 'Show deleted files, to restore them'
                    + (this.versioningUnknown ? '. There are none unless the Azure storage account keeps or kept versions' : ''),
                disabled: false, reason: '', pressed: this.showDeleted,
                run: () => this.showDeletedChange.emit(!this.showDeleted),
            },
            this.showHiddenOffered && this.showHiddenChange.observed && {
                id: 'show-hidden', group: 'browse', label: this.showHidden ? 'Hide hidden items' : 'Show hidden items',
                icon: this.showHidden ? 'sv-icon sv-icon-eye' : 'sv-icon sv-icon-eye-off',
                tooltip: this.showHidden ? 'Hide hidden files and folders' : 'Show hidden files and folders, as dot-files and AppData',
                disabled: false, reason: '', pressed: this.showHidden,
                run: () => this.showHiddenChange.emit(!this.showHidden),
            },
            this.searchRequested.observed && this.caps.search !== 'none' && {
                id: 'search', group: 'browse', label: 'Search', icon: 'sv-icon sv-icon-search',
                tooltip: 'Find files anywhere in this bucket', shortcut: 'search',
                disabled: this.searchDisabled || !!this.searchRefusal, reason: this.searchReason, run: () => this.searchRequested.emit(),
            },
            this.showsOpen && {
                id: 'open', group: 'selection', label: 'Open', icon: 'sv-icon sv-icon-eye',
                tooltip: 'Preview the selected file',
                disabled: !this.hasSelection, reason: this.selectionRequiredReason, run: () => this.open.emit(),
            },
            this.showsCompare && {
                id: 'compare', group: 'selection', label: 'Compare', icon: 'sv-icon sv-icon-git-compare',
                tooltip: this.compareLabel,
                disabled: !!this.compareReason, reason: this.compareReason, run: () => this.compareSelected.emit(),
            },
            this.showsDownload && {
                id: 'download', group: 'selection', label: 'Download', icon: 'sv-icon sv-icon-download',
                tooltip: 'Save the selection to this computer',
                disabled: !this.hasSelection, reason: this.selectionRequiredReason, run: () => this.download.emit(),
            },
            this.showsSendToDrive && {
                id: 'send-to-drive', group: 'selection', label: 'Send to Drive', icon: 'sv-icon sv-icon-drive',
                tooltip: 'Copy the selection to Google Drive',
                disabled: !this.hasSelection, reason: this.selectionRequiredReason, run: () => this.sendToDrive.emit(),
            },
            this.showsCopy && {
                id: 'copy', group: 'selection', label: 'Copy', short: 'Copy', icon: 'sv-icon sv-icon-copy',
                tooltip: 'Copy the selection, to paste elsewhere', shortcut: 'copy',
                disabled: !this.hasSelection, reason: this.selectionRequiredReason, run: () => this.copySelected.emit(),
            },
            this.showsCut && {
                id: 'cut', group: 'selection', label: 'Cut', short: 'Cut', icon: 'sv-icon sv-icon-scissors',
                tooltip: 'Move the selection, to paste elsewhere', shortcut: 'cut',
                disabled: !this.hasSelection || !this.canDeleteSelection, reason: this.destructiveReason, run: () => this.cutSelected.emit(),
            },
            this.showsRename && {
                id: 'rename', group: 'selection', label: 'Rename', icon: 'sv-icon sv-icon-pencil-line',
                tooltip: 'Rename the selected item', shortcut: 'rename',
                disabled: !!this.renameReason, reason: this.renameReason, run: () => this.renameSelected.emit(),
            },
            this.showsShare && {
                id: 'share', group: 'selection', label: 'Share', icon: 'sv-icon sv-icon-share-2',
                tooltip: 'Invite people, or make a link to the selection',
                disabled: !this.hasSelection, reason: this.selectionRequiredReason, run: () => this.shareSelected.emit(),
            },
            this.showsAi && {
                id: 'ai', group: 'selection', label: 'Use with AI apps', icon: 'sv-icon sv-icon-sparkles',
                tooltip: 'Give an AI app the selected folder, or the folder you are in',
                disabled: false, reason: '', run: () => this.useWithAi.emit(),
            },
            this.showsDelete && {
                id: 'delete', group: 'delete', label: this.caps.trash ? moveToTrashLabel(this.trashName) : 'Delete',
                short: 'Delete', icon: 'sv-icon sv-icon-trash-2',
                tooltip: this.caps.trash ? `Move the selection to ${this.trashName}` : 'Delete the selection for good',
                shortcut: 'delete', danger: true,
                disabled: !this.hasSelection || !this.canDeleteSelection, reason: this.destructiveReason, run: () => this.deleteSelected.emit(),
            },
        ];
        return all.filter((action): action is ExplorerAction => !!action)
            .filter(action => !this.uploadOnly || UPLOAD_ONLY_ACTIONS.has(action.id));
    }

    /** A greyed row button's reason. The More menu shows the label beside it, so it keeps the bare reason. */
    rowReason(action: ExplorerAction): string {
        return namedReason(action.label, action.reason);
    }

    /** The hover text, with the key where the control has one that acts here. */
    tooltipOf(action: ExplorerAction): string {
        return action.shortcut ? `${action.tooltip} (${this.keyOf(action)})` : action.tooltip;
    }

    private keyOf(action: ExplorerAction): string {
        return action.shortcut ? formatShortcut(action.shortcut, this.platform, this.paneKeys) : '';
    }

    /** The actions `keep` passes, in row order, with a rule wherever the group changes. */
    private withRules(keep: (action: ExplorerAction) => boolean): RowEntry[] {
        const entries: RowEntry[] = [];
        let group: ActionGroup | null = null;
        for (const action of this.actions.filter(keep)) {
            if (group !== null && group !== action.group) {
                entries.push({ kind: 'divider', after: group });
            }
            entries.push({ kind: 'action', action });
            group = action.group;
        }
        return entries;
    }

    /** The folded controls as menu entries, in row order, a rule between groups. */
    private buildMenu(): MenuItem[] {
        return this.withRules(action => this.folded.has(action.id)).map(entry => {
            if (entry.kind === 'divider') {
                return { separator: true };
            }
            const action = entry.action;
            const key = this.keyOf(action);
            const classes = [action.danger ? 'sv-menu-item-danger' : '', action.reason ? 'sv-menu-item-denied' : '']
                .filter(Boolean).join(' ');
            return {
                label: action.label,
                icon: action.icon,
                disabled: action.disabled,
                command: () => action.run(),
                styleClass: classes || undefined,
                state: { testid: `action-${action.id}` },
                ...(key ? { badge: key, badgeStyleClass: 'sv-menu-key' } : {}),
                // The greyed entry keeps its pointer events (sv-menu-item-denied), so this shows.
                ...(action.reason ? { tooltipOptions: { tooltipLabel: action.reason, tooltipPosition: 'left' } } : {}),
            };
        });
    }

    private scheduleLayout(): void {
        if (this.layoutQueued) {
            return;
        }
        this.layoutQueued = true;
        // After this check's render, before paint: the new controls are in the DOM to be
        // measured, and a fold decided here never reaches the screen unfolded.
        queueMicrotask(() => {
            this.layoutQueued = false;
            this.layout();
        });
    }

    /**
     * Decides which controls fold. The host is a flex item that takes whatever width the
     * toolbar row has left, whatever is drawn in it, so its own width is the budget; the
     * controls are measured where they are drawn and remembered, so one that is folded now
     * can still be costed. The fold is in FOLD_ORDER: controls come off that list's front
     * until the rest, the rules between them and the More button fit.
     */
    private layout(): void {
        this.measure();
        const next = new Set<ExplorerActionId>();
        const host = this.host.nativeElement;
        let labelled = false;
        // Not laid out (display:none, a detached fixture): nothing is known, so nothing folds.
        // Laid out at no width is different: the row has no room, so everything foldable folds.
        // The words go first, before any control folds: a row of icons beats a shorter row.
        if (this.foldable && host.getClientRects().length > 0) {
            const available = host.clientWidth;
            const gap = this.gap();
            const fits = (folded: Set<ExplorerActionId>, words: boolean): boolean => {
                const needed = this.rowWidth(folded, gap, words)
                    + (folded.size ? 2 * gap + this.widthOf('divider') + this.widthOf('more') : 0);
                return needed <= available + 0.5;
            };
            labelled = fits(next, true);
            const ids = new Set(this.actions.map(action => action.id));
            for (const id of FOLD_ORDER) {
                if (labelled || fits(next, false)) {
                    break;
                }
                if (ids.has(id)) {
                    next.add(id);
                }
            }
        }
        if (!sameSet(next, this.folded) || labelled !== this.labelled) {
            this.folded = next;
            this.labelled = labelled;
            this.relayoutAfterRender = true;
        }
    }

    private measure(): void {
        for (const entry of this.entryElements ?? []) {
            const element = entry.nativeElement;
            const width = outerWidth(element);
            if (width > 0) {
                const entry = element.dataset['entry'] ?? '';
                // A control drawn with its word is a width of its own, beside its icon's.
                this.widths.set(this.labelled && this.shortOf(entry) ? labelledKey(entry) : entry, width);
            }
        }
        const more = this.moreButton ? outerWidth(this.moreButton.nativeElement) : 0;
        if (more > 0) {
            this.widths.set('more', more);
        }
    }

    private widthOf(key: string): number {
        const known = this.widths.get(key);
        if (known !== undefined) {
            return known;
        }
        if (key === 'upload') {
            return UPLOAD_FALLBACK;
        }
        if (key === 'divider') {
            return DIVIDER_FALLBACK;
        }
        // Any icon button already measured is the size of every other one.
        for (const [id, width] of this.widths) {
            if (id !== 'upload' && id !== 'divider' && !id.endsWith(LABELLED)) {
                return width;
            }
        }
        return ICON_BUTTON_FALLBACK;
    }

    private rowWidth(folded: Set<ExplorerActionId>, gap: number, words = false): number {
        const entries = this.withRules(action => !folded.has(action.id));
        return entries.reduce((width, entry) =>
            width + (entry.kind === 'divider' ? this.widthOf('divider') : this.costOf(entry.action, words)), 0)
            + Math.max(0, entries.length - 1) * gap;
    }

    /** A control's width with its word, where it has one and `words`, else as an icon. */
    private costOf(action: ExplorerAction, words: boolean): number {
        if (!words || !action.short) {
            return this.widthOf(action.id);
        }
        return this.widths.get(labelledKey(action.id))
            ?? this.widthOf(action.id) + LABEL_GAP_FALLBACK + action.short.length * LABEL_CHAR_FALLBACK;
    }

    private shortOf(id: string): string | undefined {
        return this.actions.find(action => action.id === id)?.short;
    }

    private gap(): number {
        const gap = parseFloat(getComputedStyle(this.host.nativeElement).columnGap);
        return Number.isFinite(gap) ? gap : 0;
    }
}

const LABELLED = '+word';

function labelledKey(id: string): string {
    return id + LABELLED;
}

/** Border box plus margins, which is what the control costs the row: the rules carry margins. */
function outerWidth(element: HTMLElement): number {
    const style = getComputedStyle(element);
    return element.getBoundingClientRect().width
        + (parseFloat(style.marginLeft) || 0) + (parseFloat(style.marginRight) || 0);
}

function sameSet<T>(a: Set<T>, b: Set<T>): boolean {
    return a.size === b.size && [...a].every(value => b.has(value));
}
