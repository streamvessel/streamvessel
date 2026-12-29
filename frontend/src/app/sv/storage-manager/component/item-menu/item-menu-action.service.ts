import { restoreRefusal } from '../../file-actions/version-history/version-history-access';
import { isArchivePath } from '../../common/archive/archive-path';
import { Inject, Injectable, Injector, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { ServerFeatures } from '../../../../service/server-config/server-features.service';
import { plural } from '../../common/plural';
import { ItemMenuEvent, SelectionMenu, SelectionMenuAction } from "./ItemMenuEvent";
import { MenuItem } from "primeng/api";
import { ConnectionScope, scopeRoot } from "../../common/connection-scope";
import { containingPrefix, ExplorerItem } from "../../common/explorer-item";
import { ActionsService } from "../../file-actions/actions.service";
import { opensInTextEditor } from "../../file-actions/file-viewer/viewer-routing";
import { ExplorerClipboardService } from "../../file-actions/clipboard/explorer-clipboard.service";
import { canDelete, canWrite, DenyPlace, denialReason, permissionAt, PlacePermission, readRefusal }
    from "../../common/access-level";
import { renameRefusal } from "../../common/rename-refusal";
import { moveToTrashLabel, trashNameFor } from "../../connectors/connection-types";
import { ConnectorRegistry } from "../../connectors/connector-registry.service";
import { EffectiveCapabilities, effectiveCapabilities, writableInto } from "../../connectors/capabilities";
import { SendToDriveService } from "../../file-actions/send-to-drive/send-to-drive.service";
import { ImportFromDriveService } from "../../file-actions/import-from-drive/import-from-drive.service";
import { DriveDestination } from "../../connectors/drive/drive-destination";
import { FeaturesService } from "../../../../service/features.service";
import { driveEnabled } from "../../../../service/drive-enabled";
import { KEY_PLATFORM, KeyPlatform } from "../../common/keyboard/key-platform";
import { PANE_KEYS } from "../../common/keyboard/pane-keys";
import { MENU_BAR } from "../../common/keyboard/menu-bar";
import { formatShortcut, matchesShortcut, ShortcutAction } from "../../common/keyboard/shortcuts";
import { LogViewerService } from "../../file-actions/log-viewer/log-viewer.service";
import { looksLikeLog } from "../../file-actions/log-viewer/log-files";
import { readOnlyReasonAt, rowCaps, writeControlsShown } from "../../common/keyboard/action-refusal";
import { aiAppsAvailable, aiEntryOffered, shareGate, shareOffered } from "../../share/share-options";
import { AutomationDialogService } from "../../../automations/automation-dialog.service";
import { VersionHistoryService } from '../../file-actions/version-history/version-history.service';
import { isRecordingsConnector } from "../../service/dto/connection";
import { CompareSelection } from "../../file-actions/compare/compare-selection.service";
import { AppMessagesService } from "../../../../service/app-messages.service";

export type ItemMenuEventAction = "view" | "edit" | "delete" | "download" | "share" | "properties" | "createFolder" | "searchFolder" | "upload" | "copy" | "cut" | "rename" | "paste";

export interface ItemMenuClickEvent {
    action: ItemMenuEventAction;
    storageDescriptor: ConnectionScope;
    item: ExplorerItem;
    /** The listing `item` sits in, in the order on screen, for the viewer's Next and Previous. */
    siblings?: readonly ExplorerItem[];
}

/**
 * The menu's sections, in order: what you do with the item, who else gets it, where it
 * goes, and removing it. A rule is drawn wherever the section changes, so a section with
 * nothing to offer leaves no empty rule behind.
 */
export type MenuGroup = 'open' | 'share' | 'organise' | 'delete';

/** How many rows a selection menu acts on, and how many of them are files. */
interface SelectionCount { all: number; files: number }

/** How an entry is offered on a row that is one of several selected. */
interface SelectionCapability {
    /** The view's runner it calls; absent where the menu acts on the items itself. */
    run?: SelectionMenuAction;
    command?: (event: ItemMenuEvent, items: readonly ExplorerItem[]) => void;
    children?: (event: ItemMenuEvent, items: readonly ExplorerItem[]) => MenuItem[];
    label: (count: SelectionCount, caps: EffectiveCapabilities, event: ItemMenuEvent) => string;
    /** Read against the capabilities every selected row allows. */
    available: (caps: EffectiveCapabilities, count: SelectionCount, event: ItemMenuEvent) => boolean;
    /** Removes the selection, so it greys with the view's reason when that may not happen. */
    removes?: boolean;
}

/** One entry before it is drawn: the item menu and the selection menu both reduce to these. */
interface MenuEntry {
    group: MenuGroup;
    label: string;
    icon?: string;
    shortcut?: ShortcutAction;
    /** Why the entry is greyed, or '' when it may run. */
    denied: string;
    command?: () => void;
    /** A submenu: the row issues no command of its own. */
    items?: MenuItem[];
}

export interface MenuCapability {
    itemType: 'all' | 'object' | 'folder',
    group: MenuGroup,
    /** Absent when `children` is present: a parent row issues no action of its own. */
    action?: ItemMenuEventAction,
    name: string,
    /** The name where it depends on the connector: Delete reads "Move to trash" where it trashes. */
    label?: (caps: EffectiveCapabilities, event: ItemMenuEvent) => string;
    icon?: string;
    /** Extra condition beyond itemType. Evaluated per menu open, not at construction. */
    available?: (event: ItemMenuEvent, caps: EffectiveCapabilities) => boolean;
    /**
     * Whether the caller may actually do this here. False renders the entry greyed with a reason
     * rather than removing it — a missing control cannot explain itself.
     */
    permitted?: (event: ItemMenuEvent) => boolean;
    /** The greyed entry's explanation, where it is not the item's own level. */
    reason?: (event: ItemMenuEvent) => string;
    /** The key that does the same to the current row. */
    shortcut?: ShortcutAction;
    /** Writes into the folder itself: left out where `ItemCapabilities.write` withdraws that. */
    writesInto?: true;
    /** Builds a submenu instead of a command. Read per menu open, not at construction. */
    children?: (event: ItemMenuEvent) => MenuItem[];
    /** Runs instead of dispatching an action. It has no `action`, so excludeActions
     *  cannot hide it. */
    command?: (event: ItemMenuEvent) => void;
    /** Offered on a row inside a selection of several, acting on all of it. */
    selection?: SelectionCapability;
}

/** Where a menu item keeps the action whose key it shows. */
const SHORTCUT_OF = 'shortcutAction';
/** Greys the entry. Paired with `disabled`, and the hook styles.scss hangs the tooltip fix on. */
const DENIED_CLASS = 'sv-menu-item-denied';
/** Delete, set apart in its own colour (styles.scss). */
const DANGER_CLASS = 'sv-menu-item-danger';

function classesOf(group: MenuGroup, denied: boolean): string | undefined {
    const classes = [group === 'delete' ? DANGER_CLASS : '', denied ? DENIED_CLASS : ''].filter(Boolean);
    return classes.length ? classes.join(' ') : undefined;
}

/** The bytes can be read here. This PC offers no Download, as its files are on the computer already, yet reads them. */
function readsContent(caps: EffectiveCapabilities): boolean {
    return caps.view || caps.download;
}

function filesOf(items: readonly ExplorerItem[]): ExplorerItem[] {
    return items.filter(item => !item.isFolder);
}

/** A selection of several rows that includes the one the menu was opened on. */
function selectionAround(event: ItemMenuEvent): SelectionMenu | null {
    const selection = event.selection;
    return selection && selection.items.length > 1 && selection.items.some(i => i.id === event.item.id)
        ? selection : null;
}

function isScopeRoot(event: ItemMenuEvent): boolean {
    return event.item.id === scopeRoot(event.storageDescriptor);
}

/** The level held at the item under the cursor, falling back to the connection maximum. */
function levelAt(event: ItemMenuEvent): PlacePermission | undefined {
    return permissionAt(event.item.permission, event.storageDescriptor.permission);
}

const HERE: DenyPlace = { name: 'here', preposition: '', unchangeable: 'anything' };

/** An Upload only folder can take files but not be read, so nothing that reads it is offered. */
function readRefusalAt(event: ItemMenuEvent): string {
    return readRefusal(levelAt(event));
}

/** The gate of every entry that reads the place: greyed, with the reason, where it cannot be read. */
const READS_PLACE = { permitted: (e: ItemMenuEvent) => !readRefusalAt(e), reason: readRefusalAt };

function renameRefusalAt(event: ItemMenuEvent): string {
    return renameRefusal(event.storageDescriptor, event.item, event.parentPermission, HERE);
}

/** The actions that open the viewer, the only ones that read the row's listing. */
const OPENS_VIEWER: ReadonlySet<ItemMenuEventAction> = new Set(['view', 'edit']);

@Injectable()
export class ItemMenuActionService {

    private readonly server = inject(ServerFeatures);
    private readonly compare = inject(CompareSelection);
    /** SvModule's; absent where a menu is built outside it, which then offers no history. */
    private readonly history = inject(VersionHistoryService, { optional: true });
    /** Asked for on a failure alone: a menu is built where no toast is provided. */
    private readonly injector = inject(Injector);
    private readonly connectorOf = (event: ItemMenuEvent) => this.storage.for(event.storageDescriptor);
    private readonly failed = (error: unknown, summary: string) => this.injector.get(AppMessagesService).showError(error, summary);

    actionMenuCapabilities: MenuCapability[] = [
        { itemType: 'object', group: 'open', name: 'View', action: 'view', shortcut: 'open', icon: 'sv-icon sv-icon-eye',
            available: (e, c) => c.view },
        // Reads the bytes, as View and Download do. No `action`: it opens a dialog and nothing else.
        { itemType: 'object', group: 'open', name: 'View as log', icon: 'sv-icon sv-icon-scroll-text',
            available: (e, c) => readsContent(c) && looksLikeLog(e.item.name),
            command: e => this.logViewer.open(e.storageDescriptor, e.item) },
        { itemType: 'object', group: 'open', name: 'Edit', action: 'edit', icon: 'sv-icon sv-icon-file-pen',
            available: (e, c) => c.editText && opensInTextEditor(e.item.extension, e.item.name),
            permitted: e => canWrite(levelAt(e)) },
        { itemType: 'object', group: 'open', name: 'Download', action: 'download', icon: 'sv-icon sv-icon-download',
            available: (e, c) => c.download,
            // Folders count where they can be saved, into a chosen folder; elsewhere they are skipped.
            selection: { label: n => n.files === n.all || !this.actionsService.downloadFiles.savesFolders
                    ? `Download ${plural(n.files, 'file')}` : `Download ${plural(n.all, 'item')}`,
                available: (c, n) => c.download && (n.files > 0 || this.actionsService.downloadFiles.savesFolders),
                command: (e, items) => this.actionsService.downloadFiles.download(e.storageDescriptor, items) } },
        { itemType: 'object', group: 'open', name: 'Save as…', icon: 'sv-icon sv-icon-save',
            available: (e, c) => c.download && this.actionsService.downloadFile.savesAs(e.storageDescriptor),
            command: e => this.actionsService.downloadFile.saveAs(
                { storageDescriptor: e.storageDescriptor, key: e.item.id, name: e.item.name }) },
        // Only into a chosen folder, the one way to keep its shape. Not the scope root, as for Copy.
        { itemType: 'folder', group: 'open', name: 'Download', icon: 'sv-icon sv-icon-download',
            available: (e, c) => c.download && this.actionsService.downloadFiles.savesFolders && !isScopeRoot(e),
            ...READS_PLACE,
            command: e => this.actionsService.downloadFiles.download(e.storageDescriptor, [e.item]) },
        // Comparing, as VS Code does it: choose one file, then compare any other with it. Two files
        // selected together compare with each other, the older on the left (compare-side.ts).
        { itemType: 'object', group: 'open', name: 'Compare with', icon: 'sv-icon sv-icon-git-compare',
            label: () => this.compare.compareWithLabel(),
            available: e => this.compare.canCompareWith(e.storageDescriptor, e.item),
            command: e => this.actionsService.compare.open(this.compare.pairWith(e.storageDescriptor, e.item)),
            selection: { label: () => 'Compare',
                available: (_, n) => n.all === 2 && n.files === 2,
                command: (e, items) => this.actionsService.compare.open(this.compare.pairOf(e.storageDescriptor, items, e.item)) } },
        { itemType: 'object', group: 'open', name: 'Select for compare', icon: 'sv-icon sv-icon-pin',
            // A deleted file has no content to compare.
            available: e => !e.item.deleted && !this.compare.isFirst(e.storageDescriptor, e.item),
            command: e => this.compare.select(e.storageDescriptor, e.item) },
        // Where the item is a file on this computer (This PC), which Explorer and its programs reach.
        // Not a file inside an archive: no program could open it where it is.
        { itemType: 'object', group: 'open', name: 'Open with default app', icon: 'sv-icon sv-icon-external-link',
            available: e => !!this.connectorOf(e).openWithDefault && !isArchivePath(e.item.id),
            command: e => this.connectorOf(e).openWithDefault!(e.storageDescriptor, e.item.id)
                .subscribe({ error: error => this.failed(error, `Could not open ${e.item.name}`) }) },
        { itemType: 'all', group: 'open', name: 'Show in folder', icon: 'sv-icon sv-icon-folder-open',
            available: e => !!this.connectorOf(e).showInFolder,
            command: e => this.connectorOf(e).showInFolder!(e.storageDescriptor, e.item.id)
                .subscribe({ error: error => this.failed(error, `Could not show ${e.item.name}`) }) },
        { itemType: 'object', group: 'open', name: 'Properties', action: 'properties', shortcut: 'properties', icon: 'sv-icon sv-icon-info',
            available: (e, c) => c.properties },
        // Greyed for a recipient whose share holds no history there, since the owner could give it;
        // left out wherever no grant would make it work.
        { itemType: 'object', group: 'open', name: 'Version history', icon: 'sv-icon sv-icon-history',
            available: (e, c) => !!this.history?.offered(e.storageDescriptor, e.item, c),
            permitted: e => !this.history?.refusal(e.storageDescriptor, e.item),
            reason: e => this.history?.refusal(e.storageDescriptor, e.item) ?? '',
            command: e => this.history?.open(e.storageDescriptor, e.item) },
        { itemType: 'folder', group: 'open', name: 'Search', action: 'searchFolder', icon: 'sv-icon sv-icon-search',
            available: (e, c) => c.search !== 'none',
            ...READS_PLACE },
        { itemType: 'folder', group: 'open', name: 'View logs', icon: 'sv-icon sv-icon-scroll-text',
            available: (e, c) => readsContent(c) && !isRecordingsConnector(e.storageDescriptor.connector),
            ...READS_PLACE,
            command: e => this.logViewer.open(e.storageDescriptor, e.item) },
        // One entry for every way to share, gated in share-options.ts; the dialog says which work here.
        { itemType: 'all', group: 'share', name: 'Share…', action: 'share', icon: 'sv-icon sv-icon-share-2',
            available: (e, c) => shareOffered(shareGate(c, this.server), !e.item.isFolder, !!e.storageDescriptor.canManageAccess),
            selection: { run: 'share', label: n => `Share ${plural(n.all, 'item')}…`,
                available: (c, n, e) => shareOffered(shareGate(c, this.server), n.files > 0, !!e.storageDescriptor.canManageAccess) } },
        // Opens the Share dialog on its AI apps way, which says why where a file or several items
        // cannot be given (AI access covers one folder) and offers the folder instead.
        { itemType: 'all', group: 'share', name: 'Use with AI apps…', icon: 'sv-icon sv-icon-sparkles',
            available: (e, c) => aiEntryOffered(aiAppsAvailable(this.features, this.server), c, e.storageDescriptor),
            command: e => this.actionsService.share.open(e.storageDescriptor, [e.item], { method: 'ai' }) },
        // No `action`, so nothing is added to the union and nothing has to be handled in
        // ActionsService's switch — which has no exhaustiveness check to catch a miss.
        // No `permitted` either: sending reads the source, it does not write to it.
        { itemType: 'object', group: 'share', name: 'Send to Drive', icon: 'sv-icon sv-icon-drive',
            available: (e, c) => driveEnabled(this.features) && c.download,
            children: event => this.driveDestinationItems(event.storageDescriptor, [event.item]),
            selection: { label: n => `Send ${plural(n.files, 'file')} to Drive`,
                available: (c, n) => driveEnabled(this.features) && c.download && n.files > 0,
                children: (e, items) => this.driveDestinationItems(e.storageDescriptor, filesOf(items)) } },
        // S3 folders only, not inside an archive: the backend reads the folder itself.
        { itemType: 'folder', group: 'share', name: 'Automate…', icon: 'sv-icon sv-icon-zap',
            available: (event, c) => this.server.shown('automations')
                && (event.storageDescriptor.connector ?? 's3') === 's3' && c.download && c.share !== 'none',
            ...READS_PLACE,
            command: e => this.automations.openNew({
                connectionId: e.storageDescriptor.connectionId, bucket: e.storageDescriptor.rootId,
                prefix: containingPrefix(e.item) }).subscribe() },
        // Upload, Create folder and Paste all target containingPrefix(item), which for a
        // folder is its own id — so the folder's own level is the one they would write at.
        { itemType: 'folder', group: 'organise', name: 'Upload', action: 'upload', icon: 'sv-icon sv-icon-upload',
            writesInto: true, permitted: e => canWrite(levelAt(e)) },
        { itemType: 'folder', group: 'organise', name: 'Create folder', action: 'createFolder', icon: 'sv-icon sv-icon-folder-plus',
            writesInto: true, permitted: e => canWrite(levelAt(e)) },
        { itemType: 'folder', group: 'organise', name: 'Import from Google Drive', icon: 'sv-icon sv-icon-drive',
            writesInto: true,
            available: () => driveEnabled(this.features),
            permitted: e => canWrite(levelAt(e)),
            command: e => void this.importFromDrive.import(
                e.storageDescriptor, containingPrefix(e.item)) },
        // The folder tree's root node IS the scope; transferring the whole scope is
        // not something a single unconfirmed action should offer.
        { itemType: 'all', group: 'organise', name: 'Copy', action: 'copy', shortcut: 'copy', icon: 'sv-icon sv-icon-copy',
            available: (e, c) => c.copy && !isScopeRoot(e),
            ...READS_PLACE,
            selection: { run: 'copy', label: n => `Copy ${plural(n.all, 'item')}`, available: c => c.copy } },
        { itemType: 'all', group: 'organise', name: 'Cut', action: 'cut', shortcut: 'cut', icon: 'sv-icon sv-icon-scissors',
            available: (e, c) => c.move && !isScopeRoot(e),
            permitted: e => canDelete(levelAt(e)),
            selection: { run: 'cut', label: n => `Cut ${plural(n.all, 'item')}`, available: c => c.move, removes: true } },
        // Which key must hold depends on what is held: pasting a cut is a move.
        { itemType: 'folder', group: 'organise', name: 'Paste', action: 'paste', icon: 'sv-icon sv-icon-clipboard-paste',
            writesInto: true,
            available: (e, c) => {
                const held = this.clipboard.contents;
                return !!held && (held.action === 'copy' ? c.copy : c.move);
            },
            permitted: e => canWrite(levelAt(e)) },
        { itemType: 'all', group: 'organise', name: 'Rename', action: 'rename', shortcut: 'rename', icon: 'sv-icon sv-icon-pencil-line',
            available: (e, c) => c.rename && !isScopeRoot(e),
            permitted: e => !renameRefusalAt(e),
            reason: renameRefusalAt },
        // Not an action: it moves out of a trash, or brings back a deleted S3 file; itemCapabilities gates it, no level does.
        // It undoes a delete, so it is not set apart in the delete group's colour.
        // A deleted S3 file comes back by its history, which a share may not allow there.
        { itemType: 'all', group: 'organise', name: 'Restore', icon: 'sv-icon sv-icon-rotate-ccw',
            available: (e, c) => c.restore,
            permitted: e => !e.item.deleted || !restoreRefusal(e.storageDescriptor, e.item),
            reason: e => restoreRefusal(e.storageDescriptor, e.item),
            command: e => this.actionsService.delete.restore(e.storageDescriptor, e.item) },
        { itemType: 'all', group: 'delete', name: 'Delete', action: 'delete', shortcut: 'delete', icon: 'sv-icon sv-icon-trash-2',
            label: (c, e) => c.trash ? moveToTrashLabel(this.trashName(e)) : 'Delete',
            available: (e, c) => c.delete,
            permitted: e => canDelete(levelAt(e)),
            selection: { run: 'delete', label: (n, c, e) => c.trash ? moveToTrashLabel(this.trashName(e), plural(n.all, 'item'))
                    : `Delete ${plural(n.all, 'item')}`, available: c => c.delete,
                removes: true } },
        // Past the bin Delete moves to (This PC). The connector asks before anything goes.
        { itemType: 'all', group: 'delete', name: 'Delete permanently', shortcut: 'deleteForGood', icon: 'sv-icon sv-icon-x',
            available: (e, c) => c.delete && !!this.connectorOf(e).deleteForGood && !isScopeRoot(e),
            permitted: e => canDelete(levelAt(e)),
            command: e => this.deleteForGood(e, [e.item]),
            selection: { label: n => `Delete ${plural(n.all, 'item')} permanently`,
                available: (c, n, e) => c.delete && !!this.connectorOf(e).deleteForGood,
                command: (e, items) => this.deleteForGood(e, items), removes: true } },
    ];

    constructor(private actionsService: ActionsService,
                private clipboard: ExplorerClipboardService,
                private storage: ConnectorRegistry,
                private sendToDrive: SendToDriveService,
                private importFromDrive: ImportFromDriveService,
                private features: FeaturesService,
                private logViewer: LogViewerService,
                private automations: AutomationDialogService,
                @Inject(KEY_PLATFORM) private platform: KeyPlatform,
                @Inject(PANE_KEYS) private paneKeys: boolean,
                @Inject(MENU_BAR) private menuBar: boolean) {
    }

    private trashName(event: ItemMenuEvent): string {
        return trashNameFor(this.connectorOf(event), event.storageDescriptor.connector);
    }

    private deleteForGood(event: ItemMenuEvent, items: readonly ExplorerItem[]): void {
        this.actionsService.delete.delete({ storageDescriptor: event.storageDescriptor, items: [...items], forGood: true });
    }

    /** Folders already granted, then the way to grant another. */
    private driveDestinationItems(sd: ConnectionScope, items: ExplorerItem[]): MenuItem[] {
        const send = (destination?: DriveDestination) => () =>
            void this.sendToDrive.send(sd, items, destination);
        const remembered = this.sendToDrive.destinations.map(destination => ({
            label: destination.name, icon: 'sv-icon sv-icon-folder', command: send(destination),
        }));
        return [
            ...remembered,
            ...(remembered.length ? [{ separator: true }] : []),
            {
                label: remembered.length ? 'Choose another folder…' : 'Choose a folder…',
                icon: 'sv-icon sv-icon-plus',
                command: send(),
            },
        ];
    }

    /**
     * The menu's own name, and the one channel a greyed entry's reason has to a reader that
     * cannot hover: PrimeNG names each entry from `item.label` alone, and keyboard navigation
     * skips disabled entries entirely, so neither the label nor the focus order can carry a
     * reason. Every greyed entry in one menu holds the same one, so the first answers for all.
     */
    menuAriaLabel(items: MenuItem[]): string {
        const reason = items.find(item => item.styleClass?.split(' ').includes(DENIED_CLASS))
            ?.tooltipOptions?.tooltipLabel;
        return reason ? `Item actions. ${reason}` : 'Item actions';
    }

    /**
     * Emits once when the menu for `event` may have gained an entry it could not know of as it
     * opened: Version history waits on its bucket's versioning, asked of the storage once per
     * session. Null when nothing is waiting, so a menu redraws only when it has to.
     */
    whenEntriesKnown(event: ItemMenuEvent): Observable<unknown> | null {
        return this.history?.waitingOn(event.storageDescriptor, event.item) ?? null;
    }

    getItemActionMenuItems(event: ItemMenuEvent, showKeys = true): MenuItem[] {
        const selection = selectionAround(event);
        const entries = selection ? this.selectionEntries(event, selection) : this.itemEntries(event);
        const menuItems: MenuItem[] = [];
        entries.forEach((entry, i) => {
            if (i > 0 && entries[i - 1].group !== entry.group) {
                menuItems.push({ separator: true });
            }
            menuItems.push(this.toMenuItem(entry, showKeys));
        });
        return menuItems;
    }

    private itemEntries(event: ItemMenuEvent): MenuEntry[] {
        const isFolder = event.item.isFolder;
        const excluded = new Set(event.excludeActions ?? []);
        const connector = this.storage.for(event.storageDescriptor);
        const own = connector.itemCapabilities(event.item);
        const caps = effectiveCapabilities(connector.capabilities(), own);
        const takesWrites = writeControlsShown({ caps, writable: writableInto(own) }, connector, canWrite(levelAt(event)));
        return this.actionMenuCapabilities
            .filter(capability => {
                if (capability.action && excluded.has(capability.action)) return false;
                if (capability.writesInto && !takesWrites) return false;
                if (capability.available && !capability.available(event, caps)) return false;
                if (capability.itemType === 'all') return true;
                if (capability.itemType === 'folder') return isFolder;
                // 'object'
                return !isFolder;
            })
            .map(capability => {
                const entry = {
                    group: capability.group, label: capability.label?.(caps, event) ?? capability.name, icon: capability.icon,
                };
                if (capability.children) {
                    // A parent row issues no command, so nothing about it can be denied.
                    return { ...entry, denied: '', items: capability.children(event) };
                }
                // A write into a place no grant makes writable (GitHub) gives that place's reason.
                const denied = capability.permitted && !capability.permitted(event)
                    ? (capability.writesInto && readOnlyReasonAt(connector, event.storageDescriptor, event.item.id))
                        || (capability.reason ? capability.reason(event) : denialReason(levelAt(event), HERE))
                    : '';
                return {
                    ...entry,
                    shortcut: capability.shortcut,
                    denied,
                    command: () => capability.command
                        ? capability.command(event)
                        : this.actionsService.handleItemMenuClick({
                            action: capability.action,
                            storageDescriptor: event.storageDescriptor,
                            item: event.item,
                            ...(event.siblings && OPENS_VIEWER.has(capability.action)
                                ? { siblings: event.siblings() } : {}),
                        }),
                };
            });
    }

    /**
     * The menu for a row that is one of several selected: the entries with a `selection` form,
     * named with what they will act on, each running the view's own handler for its selection.
     * Actions that need one item (View, Edit, Rename, Properties) have no such form.
     */
    private selectionEntries(event: ItemMenuEvent, selection: SelectionMenu): MenuEntry[] {
        // Narrowed by every selected row's own, as the toolbar and the keys are: an archive's
        // entries withdraw copy, move, delete and sharing.
        const caps = rowCaps(this.storage.for(event.storageDescriptor), selection.items);
        const count = {
            all: selection.items.length,
            files: filesOf(selection.items).length,
        };
        const excluded = new Set(event.excludeActions ?? []);
        const items = selection.items;
        return this.actionMenuCapabilities
            .filter(capability => capability.selection && !excluded.has(capability.action)
                && (!capability.selection.run || !!selection.run[capability.selection.run])
                && capability.selection.available(caps, count, event))
            .map(({ group, icon, shortcut, selection: form }) => ({
                group, icon, shortcut,
                label: form.label(count, caps, event),
                denied: form.removes ? selection.deleteDenied ?? '' : '',
                items: form.children?.(event, items),
                command: form.run
                    ? () => selection.run[form.run](items)
                    : () => form.command(event, items),
            }));
    }

    private toMenuItem(entry: MenuEntry, showKeys: boolean): MenuItem {
        if (entry.items) {
            return { label: entry.label, icon: entry.icon, items: entry.items };
        }
        const denied = !!entry.denied;
        return {
            label: entry.label,
            icon: entry.icon,
            ...this.keyBadge(entry.shortcut, showKeys),
            // TieredMenu runs an item's command without consulting `disabled`, so a
            // denied entry must carry none. `disabled` stays for the aria-disabled it
            // binds; the .p-disabled it adds would silence the tooltip, which
            // styles.scss restores.
            disabled: denied,
            styleClass: classesOf(entry.group, denied),
            tooltipOptions: denied ? { tooltipLabel: entry.denied } : undefined,
            command: denied ? undefined : entry.command,
        };
    }

    /** The entry of an open menu whose key `event` is: the menu shows the key, so the key works there. */
    entryForKey(items: readonly MenuItem[], event: KeyboardEvent): MenuItem | undefined {
        return items.find(item => item[SHORTCUT_OF]
            && matchesShortcut(event, item[SHORTCUT_OF], this.platform, this.paneKeys, this.menuBar));
    }

    private keyBadge(shortcut: ShortcutAction | undefined, showKeys: boolean): MenuItem {
        return showKeys && shortcut
            ? { badge: formatShortcut(shortcut, this.platform, this.paneKeys, this.menuBar), badgeStyleClass: 'sv-menu-key',
                [SHORTCUT_OF]: shortcut }
            : { badge: undefined, badgeStyleClass: undefined };
    }
}
