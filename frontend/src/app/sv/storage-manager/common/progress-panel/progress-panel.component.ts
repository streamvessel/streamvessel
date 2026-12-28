import { ChangeDetectionStrategy, ChangeDetectorRef, Component, EventEmitter, Input, Output } from '@angular/core';
import { GroupableFolder, GroupableItem, ProgressGroup, ProgressGroupKey, ProgressRow } from '../progress-groups';
import { compactBytes, compactBytesOf } from '../format-bytes';

/** What the panel reads from a file row. Upload and transfer rows both have these. */
export interface PanelFile extends GroupableItem {
    name: string;
    errorMessage: string;
    readonly pending: boolean;
    /** Bytes moved by this attempt, and the size; a zero total means the size is unknown. */
    loaded: number;
    total: number;
    /** True once this attempt reports bytes. A copy the storage makes itself never does. */
    measured: boolean;
    readonly percentage: number | null;
    readonly bytesPerSecond: number | null;
    /** Sent again by Retry and not yet settled. */
    retrying?: boolean;
    /** A free name to send it under instead, when the name it had was already taken. */
    renameTo?: string | null;
    /** Where it goes, "photos/": shown when a panel's rows go to several places. */
    readonly destination?: string;
}

export interface PanelFolder extends GroupableFolder<PanelFile> {
    name: string;
    /** False while the folder is still being listed, so its total is still growing. */
    listed?: boolean;
    listingFailed?: boolean;
    errorMessage?: string;
    readonly completedChildren: number;
    readonly destination?: string;
}

/** The header block, worded by the panel that owns it. */
export interface PanelOverall {
    /** Null while the total is still unknown: the bar moves without claiming a share. */
    percentage: number | null;
    /** The failed share, inside `percentage`, painted red. */
    failedPercentage: number;
    /** "3 of 9", set in bold. */
    lead: string;
    /** "objects copied, 1 skipped, 2 failed". */
    rest: string;
    /** "36 MB of 60 MB", "152 MB copied", or null. */
    bytes: string | null;
    /** "2.1 MB/s · about 1 min left", or null. */
    speed: string | null;
    /** The bar's accessible name: "Copy progress". */
    label: string;
    /** "Copy complete", in place of the bar once everything landed; null until then. */
    complete: string | null;
}

type Group = ProgressGroup<PanelFile, PanelFolder>;
type Row = ProgressRow<PanelFile, PanelFolder>;

/** How many rows a group or a folder shows before "Show more". */
export const PANEL_PAGE = 50;

/** Up to this much of a name's end, its extension included, stays whole when the name is cut. */
const NAME_TAIL = 10;

/**
 * The progress panel uploads and transfers share. It draws what its host hands it and owns
 * nothing but what is on screen: collapsed groups and folders, how many rows each shows, and
 * whether a phone's panel is folded away.
 *
 * Rows are the hosts' own mutable objects, so an input reference does not change when a byte
 * count does. The host bumps `frame` on every redraw instead, which is what has this OnPush
 * view checked; see PanelRedraw for when that happens.
 */
@Component({
    selector: 'app-progress-panel',
    templateUrl: './progress-panel.component.html',
    styleUrls: ['./progress-panel.component.scss'],
    changeDetection: ChangeDetectionStrategy.OnPush,
    standalone: false,
})
export class ProgressPanelComponent {
    /** Bumped by the host on every redraw. */
    @Input() frame = 0;
    /** Null hides the header block: a panel holding only folder deletes has nothing to count. */
    @Input() overall: PanelOverall | null = null;
    @Input() groups: Group[] = [];
    /** False for a lone object, whose header already says everything its row would. */
    @Input() showList = true;
    /** Prefix of the row test ids: `transfer-failed-<name>`, `upload-failed-<name>`. */
    @Input({ required: true }) prefix!: string;
    /** Beside a skipped row's name: why it was left alone. */
    @Input() skippedText = '';
    @Input() closeLabel = 'Close';
    @Input() retryableCount = 0;
    /** On a phone the panel covers the explorer, so it can fold to its header, and starts folded. */
    @Input() set collapsible(value: boolean) {
        this.foldable = value;
        this.collapsed = value;
    }
    /** Read out politely when it changes: completion, failure, stop. Never a byte count. */
    @Input() announcement = '';
    /** False where nothing moves bytes, as in a rename: rows then speak only of objects. */
    @Input() showBytes = true;
    /** The rows go to several places, so each says where, on a line of its own: "to photos/". */
    @Input() showDestinations = false;
    /** What a folder's count counts: "2 of 6 objects", "2 of 6 files". */
    @Input() noun = 'objects';

    @Output() readonly retry = new EventEmitter<void>();
    /** "Upload as <renameTo>" on a row whose name was taken. */
    @Output() readonly sendAs = new EventEmitter<PanelFile>();
    @Output() readonly closeRequest = new EventEmitter<void>();

    foldable = false;
    collapsed = false;

    // Not folded into `groups`: a toggle would produce no new input and the panel would freeze.
    private readonly collapsedGroups = new Set<ProgressGroupKey>(['uploaded']);
    private readonly expandedFolders = new Set<string>();
    private readonly shown = new Map<string, number>();

    constructor(private readonly changes: ChangeDetectorRef) {
    }

    isCollapsed(key: ProgressGroupKey): boolean {
        return this.collapsedGroups.has(key);
    }

    toggleGroup(key: ProgressGroupKey): void {
        this.collapsedGroups.has(key) ? this.collapsedGroups.delete(key) : this.collapsedGroups.add(key);
        this.redrawn();
    }

    /** Keyed on the row id: two batches can hold folders with the same name. */
    isFolderExpanded(rowId: string): boolean {
        return this.expandedFolders.has(rowId);
    }

    toggleFolder(rowId: string): void {
        this.expandedFolders.has(rowId) ? this.expandedFolders.delete(rowId) : this.expandedFolders.add(rowId);
        this.redrawn();
    }

    /**
     * Folded only while there is a header to unfold it from: a panel holding nothing but folder
     * deletes has no header, and folded it would show nothing at all.
     */
    get folded(): boolean {
        return this.collapsed && this.overall !== null;
    }

    toggleCollapsed(): void {
        this.collapsed = !this.collapsed;
        this.redrawn();
    }

    /** The first rows of a group or folder; the rest wait behind "Show more". */
    visible<T>(key: string, items: T[]): T[] {
        return items.slice(0, this.shown.get(key) ?? PANEL_PAGE);
    }

    hidden(key: string, items: unknown[]): number {
        return Math.max(0, items.length - (this.shown.get(key) ?? PANEL_PAGE));
    }

    showMore(key: string): void {
        this.shown.set(key, (this.shown.get(key) ?? PANEL_PAGE) + PANEL_PAGE);
        this.redrawn();
    }

    /**
     * A control drawn from an out-of-zone redraw listens outside the zone, where a click starts
     * no change detection, so what the panel alone changes it draws itself.
     */
    private redrawn(): void {
        this.changes.detectChanges();
    }

    /**
     * A name in two parts, so a cut falls in the middle: the head takes the ellipsis, and the
     * tail, the extension or the last few characters, always shows. "IMG_4222.he…" told nothing
     * apart; "IMG_42….heic" does.
     */
    nameParts(name: string): [string, string] {
        if (name.length <= NAME_TAIL) {
            return [name, ''];
        }
        const dot = name.lastIndexOf('.');
        const cut = dot > 0 && name.length - dot <= NAME_TAIL ? dot : name.length - 6;
        return [name.slice(0, cut), name.slice(cut)];
    }

    /** The muted words beside a row's name; empty where the row's state says it all. */
    fileMeta(file: PanelFile): string {
        if (file.failed) {
            return '';
        }
        if (file.skipped) {
            return this.skippedText;
        }
        if (file.complete) {
            return '';
        }
        if (file.retrying && !file.started) {
            return 'Retrying';
        }
        if (!file.started) {
            return file.total > 0 && this.showBytes ? compactBytes(file.total) : '';
        }
        if (!file.measured || !this.showBytes) {
            return file.retrying ? 'Retrying' : '';
        }
        const bytes = file.total > 0
            ? compactBytesOf(file.loaded, file.total)
            : `${compactBytes(file.loaded)} so far`;
        const rate = file.bytesPerSecond ? ` · ${compactBytes(file.bytesPerSecond)}/s` : '';
        return `${file.retrying ? 'Retrying · ' : ''}${bytes}${rate}`;
    }

    folderMeta(folder: PanelFolder): string {
        // The error line under the row says what happened; "0 of 0" would only add noise.
        if (folder.listingFailed) {
            return '';
        }
        if (folder.listed === false) {
            return `${folder.completedChildren} done · ${folder.children.length} found so far`;
        }
        const count = `${folder.completedChildren} of ${folder.children.length} ${this.noun}`;
        const bytes = folder.pending && this.showBytes ? this.folderBytes(folder) : null;
        if (!bytes) {
            return count;
        }
        // Not started: its size alone, not "0 B of 15.7 MB".
        return `${count} · ${bytes.loaded > 0 ? compactBytesOf(bytes.loaded, bytes.total) : compactBytes(bytes.total)}`;
    }

    /** A folder shows a bar once one of its objects starts, or while it lists: before that it waits. */
    folderBarShown(folder: PanelFolder): boolean {
        return folder.pending && (folder.listed === false || folder.children.some(child => child.started));
    }

    /** By bytes where every size is known, by count otherwise; null while still listing. */
    folderPercentage(folder: PanelFolder): number | null {
        if (folder.listed === false) {
            return null;
        }
        const bytes = this.folderBytes(folder);
        if (bytes) {
            return Math.min(100, Math.floor(100 * bytes.loaded / bytes.total));
        }
        const settled = folder.children.filter(child => !child.pending).length;
        return folder.children.length ? Math.floor(100 * settled / folder.children.length) : 0;
    }

    /**
     * Bytes written and to write, in one pass, by the header's rule: a failed object wrote
     * nothing, a skipped one is not to be written. Null where a child's size is unknown.
     */
    private folderBytes(folder: PanelFolder): { loaded: number; total: number } | null {
        let loaded = 0;
        let total = 0;
        for (const child of folder.children) {
            if (child.total <= 0) {
                return null;
            }
            if (child.skipped) {
                continue;
            }
            total += child.total;
            loaded += child.failed ? 0 : child.pending ? Math.min(child.loaded, child.total) : child.total;
        }
        return total > 0 ? { loaded, total } : null;
    }

    /** The fill inside the bar: what settled or moved, less the red failed share. */
    fillWidth(overall: PanelOverall): number {
        return Math.max(0, (overall.percentage ?? 0) - overall.failedPercentage);
    }

    trackGroup = (_: number, group: Group) => group.key;
    trackRow = (_: number, row: Row) => row.id;
    trackChild = (_: number, child: PanelFile) => child.identity;
}
