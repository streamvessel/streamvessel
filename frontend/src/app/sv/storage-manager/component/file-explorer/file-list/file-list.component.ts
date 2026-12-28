import { AfterViewChecked, AfterViewInit, ChangeDetectorRef, Component, DoCheck, ElementRef, EventEmitter, HostBinding, Input, OnDestroy, Output, ViewChild, ChangeDetectionStrategy } from '@angular/core';
import { SortEvent } from 'primeng/api';
import { Table, TableColResizeEvent } from 'primeng/table';
import { ExplorerItem } from '../../../common/explorer-item';
import { CutPaths } from '../../../common/cut-paths';
import { DroppedFiles, ExistingFileDrop } from '../../../../common/directives/file-drop-area/dropped-files';
import { ConnectionScope, sameScopedStorage } from '../../../common/connection-scope';
import { compareEntries } from '../../../common/entry-sort';
import { AnalyticsService } from '../../../../../service/analytics.service';
import { ColumnWidths, naturalTableWidth, toColumnWidths, TWO_LINE_WIDTHS, UTILITY_COLUMN_REM } from './file-list-column-widths';
import { compactDate, fullDate } from '../../../common/compact-date';
import { exactBytes, sizeAndDate, sizeLabel } from '../../../common/format-bytes';
import { canWrite, permissionAt, PlacePermission, writeOnly } from '../../../common/access-level';
import { baseName } from '../../../common/file-types';
import { scopeRootLabel } from '../explorer-mappers';
import { CurrentRowDirective } from '../../../common/keyboard/current-row/current-row.directive';
import { CurrentRowHost } from '../../../common/keyboard/current-row/current-row-host';
import { LoadProblem } from '../../../common/load-problem';
import { isArchiveRootId, splitArchivePath } from '../../../common/archive/archive-path';
import { NewBucketOffers, RootListingFailure } from '../../../service/new-bucket-offers';
import { COLUMN_RESIZER } from '../../../../common/directives/resize-without-sort.directive';

const FIXED_LAYOUT: Record<string, string> = { 'table-layout': 'fixed' };

/** Shared so a row that cannot accept a drop keeps one array identity across passes. */
const NO_DROP_TARGET: readonly string[] = Object.freeze([]);

/** The frozen `...` row; the only list row that is not an item. */
interface ParentRow {
    id: string;
}

type ListRow = ExplorerItem | ParentRow;

/** What a row's Size and Modified cells, their tooltips and the phone line show. */
interface RowText {
    size: string;
    sizeTitle: string | null;
    modified: string;
    modifiedTitle: string | null;
    meta: string;
}

const NO_TEXT: RowText = { size: '', sizeTitle: null, modified: '', modifiedTitle: null, meta: '' };

/** Frames a re-measure waits for the scroller to render rows again. */
const MEASURE_RETRY_FRAMES = 10;

/** Checkbox + content columns. The action gutter is excluded. */
const CONTENT_COLUMNS = 4;
const HEADER_CELLS = CONTENT_COLUMNS + 1;

// PrimeNG puts `p-datatable-tbody` on the frozen tbody too, and emits it first, so an
// unscoped selector measures the parent row instead of the listing. PrimeNG 21 also puts
// `p-datatable-frozen-tbody` on every tbody of a table with a frozen row, so the listing
// is told apart by its rows rather than by its tbody.
const SCROLLING_ROWS = 'tbody.p-datatable-tbody > tr:not(.parent-folder-row)';

/**
 * The row in `folderId` that leads down to `leftId`, the folder just left: the next segment
 * of its path, or the archive's own file where that segment is an archive's root. An id
 * outside `folderId`, such as another connector's opaque id, is its own row there or none.
 */
function rowOnPathTo(folderId: string, leftId: string): string {
    const isPrefix = folderId === '' || folderId.endsWith('/');
    if (!isPrefix || !leftId.startsWith(folderId) || leftId === folderId) {
        return leftId;
    }
    const slash = leftId.indexOf('/', folderId.length);
    const child = slash < 0 ? leftId : leftId.slice(0, slash + 1);
    return isArchiveRootId(child) ? splitArchivePath(child).archiveKey : child;
}

/**
 * Widest inline content in a cell. A `Range` rather than the cell's own width,
 * which under the table's pre-declaration auto layout is already stretched.
 */
function inlineContentWidth(cell: HTMLElement): number {
    const range = document.createRange();
    let left = Infinity;
    let right = -Infinity;
    for (const node of Array.from(cell.childNodes)) {
        // The resize handle is absolutely positioned at the cell's right edge, so
        // including it would measure the stretched cell rather than its content.
        if (node instanceof Element && node.matches(COLUMN_RESIZER)) {
            continue;
        }
        range.selectNode(node);
        const rect = range.getBoundingClientRect();
        if (!(rect.width > 0)) {
            continue;
        }
        left = Math.min(left, rect.left);
        right = Math.max(right, rect.right);
    }
    return right > left ? right - left : 0;
}

function cellContentWidth(cell: HTMLElement | undefined): number {
    if (!cell) {
        return 0;
    }
    const style = getComputedStyle(cell);
    const padding = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
    const wrapper = cell.querySelector('.name-cell-content') as HTMLElement;
    const label = cell.querySelector('.name-cell-label') as HTMLElement;
    if (wrapper && label) {
        // scrollWidth, not the label's rect: the label is ellipsised, so its rect
        // is only ever as wide as the column already is.
        return label.getBoundingClientRect().left - wrapper.getBoundingClientRect().left
            + label.scrollWidth + padding;
    }
    return inlineContentWidth(cell) + padding;
}

@Component({
    selector: 'app-file-list',
    templateUrl: './file-list.component.html',
    styleUrls: ['./file-list.component.scss', '../../../common/entry-row.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class FileListComponent implements DoCheck, AfterViewInit, AfterViewChecked, OnDestroy {

    @ViewChild(Table) private table?: Table;
    @ViewChild(CurrentRowDirective, { static: true }) cursor?: CurrentRowDirective<ListRow>;

    private listing: ExplorerItem[] = [];

    // A new array is a row spliced in by an upload or a copy unless `listingId` says
    // otherwise: the widths stay, and grow once if the row does not fit them.
    @Input() set rows(rows: ExplorerItem[]) {
        this.listing = rows ?? [];
        this.growPending = !!this.columnWidths;
    }

    get rows(): ExplorerItem[] {
        return this.listing;
    }

    /**
     * Changes with every fresh listing of `rows`, and with nothing else; the value itself
     * says nothing. A new listing re-measures: the widths that fit the folder you left say
     * nothing about the names in the folder you opened. A row spliced into the same
     * listing keeps them: a re-measure is a forced layout, a frame on auto layout whenever
     * the scroller has not rendered yet, and columns that jump with every file of an
     * upload or a copy.
     */
    @Input({ required: true }) set listingId(_: number) {
        this.resetColumnWidths();
        this.newListing = true;
        this.moreAskedAt = -1;
    }

    @Input() loading = false;

    /** The folder has rows the list has not been given yet. */
    @Input() moreRows = false;
    /** Asks for the next page: raised as the view nears the last row, or by Load more. */
    @Output() loadMore = new EventEmitter<void>();

    /** The row count a page was last asked for at, so one scroll asks once, not every frame. */
    private moreAskedAt = -1;

    readonly scrollerOptions = {
        onScrollIndexChange: ({ last }: { first: number; last: number }) => this.nearEnd(last),
    };

    /** Within this many rows of the end the next page is shown: the reserve is already loaded. */
    private static readonly NEAR_END_ROWS = 100;

    private nearEnd(last: number): void {
        if (this.moreRows && this.moreAskedAt !== this.listing.length
            && last >= this.listing.length - FileListComponent.NEAR_END_ROWS) {
            this.onLoadMore();
        }
    }

    onLoadMore(): void {
        this.moreAskedAt = this.listing.length;
        this.loadMore.emit();
    }

    /**
     * Phone layout: Size and Modified leave their columns for a second line under the name,
     * and the columns are declared rather than measured. Rows change height, so the
     * scroller's item size is measured again.
     */
    @Input() set twoLine(twoLine: boolean) {
        if (!!twoLine === this.isTwoLine) {
            return;
        }
        this.isTwoLine = !!twoLine;
        this.resetColumnWidths();
        this.itemSizeMeasured = false;
    }

    get twoLine(): boolean {
        return this.isTwoLine;
    }

    @HostBinding('class.two-line') protected isTwoLine = false;
    // 'flex' makes the virtual-scroll table fill its (flex) container exactly,
    // rather than a fixed height that double-scrolls inside the splitter panel.
    @Input() scrollHeight = 'flex';
    /** Absolute id of the folder on screen. File rows drop into it. */
    @Input() currentFolderId = '';
    /** The current folder's chain. Drop targets compose row ids onto it. */
    @Input() set currentAncestorIds(ids: readonly string[]) {
        this.chain = ids ?? [];
        this.parentAncestorIds = this.chain.slice(0, -1);
    }

    get currentAncestorIds(): readonly string[] {
        return this.chain;
    }

    private chain: readonly string[] = [];

    /** The chain of the folder `...` opens. Derived once per listing, not per binding
     *  read: a fresh array each pass rewrites the drop directive's input every tick. */
    parentAncestorIds: readonly string[] = [];

    /** The folder `...` opens, or null at the scope root. */
    @Input() set parentFolderId(id: string | null) {
        // PrimeNG renders a falsy frozen row as a loading placeholder, and the S3
        // bucket-root id is '' — so wrap the id rather than passing it as the row.
        this.parentRows = id === null ? [] : [{ id }];
    }
    parentRows: ParentRow[] = [];
    /** The storage this listing shows; travels with a drag started here. */
    @Input() storageDescriptor: ConnectionScope | null = null;

    private rowSelection: ExplorerItem[] = [];
    private selectedIds = new Set<string>();

    // Must stay an input: as a local field the table keeps rows the parent has
    // cleared, and the next checkbox click appends to them.
    @Input() set selection(rows: ExplorerItem[]) {
        this.rowSelection = rows ?? [];
        this.selectedIds = new Set(this.rowSelection.map(r => r.id));
    }

    get selection(): ExplorerItem[] {
        return this.rowSelection;
    }

    @Input() cutPaths = CutPaths.EMPTY;
    @Input() deletingPaths = CutPaths.EMPTY;
    /** The connection maximum; a row's own level, when it has one, overrides it. */
    @Input() connectionPermission?: PlacePermission;
    /** The level held in the folder on screen. Overrides the connection maximum where known. */
    @Input() folderPermission?: PlacePermission | null;
    /** Why writing is withheld; empty while nothing is. Needs the breadcrumb's name for the
     *  folder, which this list does not have, so it stays an input. */
    @Input() denyReason = '';
    /** Set when the folder's listing failed: the empty state reports it instead of an empty folder. */
    @Input() loadError: LoadProblem | null = null;
    @Input() editConnection?: () => void;
    /** Passed through to the empty state; see `connectorNeverWrites`. */
    @Input() neverWritten = false;

    /** Whether the folder on screen accepts an upload, as the empty-state hint reports it. */
    get canWriteHere(): boolean {
        return canWrite(permissionAt(this.folderPermission, this.connectionPermission));
    }

    /** Shared as Upload only: the empty state offers a place to drop files, not an empty folder. */
    get writeOnlyHere(): boolean {
        return writeOnly(permissionAt(this.folderPermission, this.connectionPermission));
    }

    /** The folder on screen by its own name, or the root's where it is the root. */
    get placeName(): string {
        const sd = this.storageDescriptor;
        return baseName(this.currentFolderId) || (sd ? scopeRootLabel(sd) : '') || '';
    }

    @Output() openFolder = new EventEmitter<ExplorerItem>();
    @Output() openParent = new EventEmitter<string>();
    @Output() openFile = new EventEmitter<ExplorerItem>();
    @Output() selectionChange = new EventEmitter<ExplorerItem[]>();
    /** The empty state's Upload files. */
    @Output() uploadHere = new EventEmitter<void>();
    /** The failed listing's Try again, and an empty never-written folder's Refresh. */
    @Output() retry = new EventEmitter<void>();
    /** Raised by a row's kebab; the parent turns it into an ItemMenuEvent. */
    @Output() itemMenu = new EventEmitter<{ event: MouseEvent; item: ExplorerItem }>();
    @Output() uploadDrop = new EventEmitter<{ files: DroppedFiles; targetKey: string }>();
    @Output() copyMoveDrop = new EventEmitter<{ drop: ExistingFileDrop; targetKey: string }>();

    /** Frozen navigation chrome must never participate in table selection.
     *  PrimeNG applies this to its select-all payload before emitting it. */
    rowSelectable = ({ data }: { data: unknown; index: number }): boolean => data !== this.parentRows[0];

    readonly keyboardHost: CurrentRowHost<ListRow> = {
        rows: () => this.keyboardRows(),
        idOf: row => row.id,
        nameOf: row => this.isItem(row) ? row.name : '',
        frozenCount: () => this.parentRows.length,
        isTicked: row => this.isItem(row) && this.isSelected(row),
        tickRefusal: row => this.isItem(row) ? null : '',
        setTicked: (row, ticked) => {
            if (this.isItem(row)) {
                this.setTicked(row, ticked);
            }
        },
        replaceTicks: rows => {
            const next = rows.filter((row): row is ExplorerItem => this.isItem(row));
            if (next.length !== this.selection.length || !next.every(row => this.isSelected(row))) {
                this.onSelectionChange(next);
            }
        },
        hasTicks: () => this.selection.length > 0,
        clearTicks: () => this.onSelectionChange([]),
        open: row => this.isItem(row) ? this.onRowDblClick(row) : this.openParent.emit(row.id),
        up: () => {
            if (this.parentRows.length) {
                this.openParent.emit(this.parentRows[0].id);
            }
        },
        scrollToIndex: index => this.table?.scrollToVirtualIndex(index),
    };

    private keyboardList: ListRow[] = [];
    private keyboardListOf: [ParentRow[] | null, ExplorerItem[] | null] = [null, null];
    private newListing = false;
    private landing: string | null = null;
    private listedFolder: { id: string; storage: ConnectionScope | null } | null = null;

    /** Null until the first listing has rendered and been measured. */
    columnWidths: ColumnWidths | null = null;

    /** Seed only: replaced by the measured row height on the first rendered listing. */
    virtualScrollItemSize = 40;
    private itemSizeMeasured = false;

    readonly utilityColumnWidth = `${UTILITY_COLUMN_REM}rem`;

    /**
     * The host's `max-width` while the columns fit with room to spare: the list ends
     * where its columns do instead of trailing blank row across a wide window. Null
     * while uncapped.
     */
    fittedWidth: string | null = null;

    /** Width `columnWidths` was derived at; 0 while nothing is declared. */
    private measuredAtWidth = 0;
    /** The content widths `columnWidths` was derived from; null while nothing is declared. */
    private measuredContent: number[] | null = null;
    /** Set by a new rows array under declared widths; consumed by the next view check. */
    private growPending = false;

    /**
     * The widest content each column has measured in this storage. A folder's columns are
     * declared from it rather than from that folder's rows alone, so opening a folder of
     * short names no longer narrows the list and moves Size and Modified under the pointer;
     * a longer name still widens it. Cleared when the storage changes.
     */
    private widestContent: number[] | null = null;

    /**
     * Set by a divider drag, which pins every column at `!important` px.
     * Those outrank anything declared here, so a re-measure under them changes nothing.
     */
    private draggedColumns = false;

    private widthObserver: ResizeObserver | null = null;
    private pendingMeasure = 0;
    private pendingResize = 0;

    constructor(private analyticsService: AnalyticsService,
                private host: ElementRef,
                private cd: ChangeDetectorRef,
                private newBucketOffers: NewBucketOffers) {}

    /** How to create the first bucket of the connection open here, where it has none. */
    get createFirstBucket(): (() => void) | undefined {
        return this.newBucketOffers.opener(this.storageDescriptor?.connectionId);
    }

    /** The listing's Edit action, or the failed bucket list's own. */
    get editAction(): (() => void) | undefined {
        return this.loadError ? this.editConnection : this.rootFailure?.edit;
    }

    /** Why nothing is open, where the connection's bucket list failed. */
    get rootFailure(): RootListingFailure | undefined {
        return this.storageDescriptor?.rootId ? undefined : this.newBucketOffers.failure(this.storageDescriptor?.connectionId);
    }

    onRetry(): void {
        const failure = this.rootFailure;
        if (failure) {
            failure.retry();
        } else {
            this.retry.emit();
        }
    }

    get tableStyle(): Record<string, string> | null {
        return this.columnWidths ? FIXED_LAYOUT : null;
    }

    /**
     * Lands the cursor on `id` and scrolls it into view: in the rows on screen, or in the
     * listing on its way, where it outranks landing on the folder just left. Holds for one
     * check, so it never reaches a later listing.
     */
    landOn(id: string): void {
        this.landing = id;
        this.cursor?.prefer(id);
    }

    // Here rather than in the listingId setter: the folder and storage inputs of the same
    // pass may not be set yet, and the cursor must reset before it syncs to the new rows.
    ngDoCheck(): void {
        const landing = this.landing;
        this.landing = null;
        if (!this.newListing) {
            return;
        }
        this.newListing = false;
        const folder = { id: this.currentFolderId, storage: this.storageDescriptor };
        const last = this.listedFolder;
        const sameStorage = !!last && (last.storage === folder.storage || sameScopedStorage(last.storage, folder.storage));
        if (last && !sameStorage) {
            this.widestContent = null;
        }
        if (last && (last.id !== folder.id || !sameStorage)) {
            this.cursor?.reset();
            // Going up lands on the folder just left, or the one above it that holds it.
            const target = landing ?? (sameStorage ? rowOnPathTo(folder.id, last.id) : null);
            if (target !== null) {
                this.cursor?.prefer(target);
            }
        }
        this.listedFolder = folder;
    }

    ngAfterViewInit(): void {
        if (typeof ResizeObserver === 'undefined') {
            return;
        }
        // A frame later, not in the callback: re-measuring can cap the host, and a size
        // changed inside the callback is a "ResizeObserver loop" error.
        this.widthObserver = new ResizeObserver(() => {
            cancelAnimationFrame(this.pendingResize);
            this.pendingResize = requestAnimationFrame(() => this.remeasureOnWidthChange());
        });
        this.widthObserver.observe(this.host.nativeElement);
    }

    ngOnDestroy(): void {
        this.widthObserver?.disconnect();
        cancelAnimationFrame(this.pendingMeasure);
        cancelAnimationFrame(this.pendingResize);
    }

    ngAfterViewChecked(): void {
        this.measureColumnWidths();
        this.growColumnsToFit();
        this.measureItemSizeOnce();
    }

    /** The user's widths win until the listing they were dragged on is replaced. */
    onColumnDrag(event: TableColResizeEvent): void {
        // PrimeNG emits this for a click that never moved — its helper starts at the
        // press point, so the delta is a rounding fraction rather than 0 — having
        // already pinned every column at `!important` px.
        if (Math.abs(event.delta) < 1 && !this.draggedColumns) {
            this.clearPrimeResizeStyles();
        }
        this.draggedColumns = !!this.table?.styleElement;
        if (this.draggedColumns) {
            this.fitToDraggedTable();
        }
    }

    /** Expand mode resizes the table itself; the list follows it rather than scrolling. */
    private fitToDraggedTable(): void {
        if (this.isTwoLine) {
            return;
        }
        const table = (this.host.nativeElement as HTMLElement).querySelector('table.p-datatable-table');
        if (table) {
            this.capHostTo(table.getBoundingClientRect().width);
        }
    }

    private remeasureOnWidthChange(): void {
        const available = this.containerWidth();
        if (this.isTwoLine || this.draggedColumns || !(available > 0)
            || Math.abs(available - this.measuredAtWidth) <= 1) {
            return;
        }
        this.columnWidths = null;
        this.measuredAtWidth = 0;
        // Back to auto layout first: content widths cannot be read out of columns
        // that are already declared.
        this.cd.detectChanges();
        this.measureColumnWidths();
        this.retryMeasureWhileUndeclared(MEASURE_RETRY_FRAMES);
    }

    // The scroller can hold an empty tbody for a frame, and nothing declares the
    // columns again until some unrelated change-detection pass happens to run.
    private retryMeasureWhileUndeclared(framesLeft: number): void {
        if (this.columnWidths || framesLeft <= 0) {
            return;
        }
        this.pendingMeasure = requestAnimationFrame(() => {
            this.measureColumnWidths();
            this.retryMeasureWhileUndeclared(framesLeft - 1);
        });
    }

    private resetColumnWidths(): void {
        this.columnWidths = null;
        this.measuredContent = null;
        this.measuredAtWidth = 0;
        this.growPending = false;
        this.draggedColumns = false;
        this.setFittedWidth(null);
        this.clearPrimeResizeStyles();
    }

    /**
     * Expand-mode resizing pins both every column and the table itself. PrimeNG's
     * public cleanup only removes the column rules, so clear the inline table
     * width too when a new listing replaces the user's drag.
     */
    private clearPrimeResizeStyles(): void {
        this.table?.destroyStyleElement();
        const table = (this.host.nativeElement as HTMLElement)
            .querySelector('table.p-datatable-table') as HTMLElement | null;
        table?.style.removeProperty('width');
        table?.style.removeProperty('min-width');
    }

    private measureColumnWidths(): void {
        if (this.columnWidths) {
            return;
        }
        if (this.isTwoLine) {
            this.columnWidths = TWO_LINE_WIDTHS;
            this.cd.detectChanges();
            return;
        }
        const content = this.measureColumnContent();
        if (content) {
            this.declareColumns(this.remembered(content));
        }
    }

    private remembered(content: number[]): number[] {
        const widest = this.widestContent?.length === content.length
            ? content.map((width, column) => Math.max(width, this.widestContent[column]))
            : content;
        this.widestContent = widest;
        return widest;
    }

    /**
     * Declares the columns for `content`, and holds the host to the width they need when
     * that is less than the room it has. The cap comes off first, so the room read is the
     * panel's and not the last cap's: a listing of longer names, or a panel dragged wider,
     * must be able to widen the list again.
     */
    private declareColumns(content: number[]): void {
        this.setFittedWidth(null);
        const available = this.containerWidth();
        const natural = naturalTableWidth(content);
        const width = Math.min(natural ?? 0, available);
        const widths = toColumnWidths(content, width);
        if (!widths) {
            return;
        }
        if (width < available) {
            this.capHostTo(width);
        }
        this.columnWidths = widths;
        this.measuredContent = content;
        this.measuredAtWidth = width;
        this.cd.detectChanges();
    }

    /** Holds the host to a table `tableWidth` wide, plus the scrollbar and borders around it. */
    private capHostTo(tableWidth: number): void {
        const chrome = (this.host.nativeElement as HTMLElement).getBoundingClientRect().width - this.containerWidth();
        this.setFittedWidth(`${Math.ceil(tableWidth + chrome)}px`);
    }

    // Written to the element rather than bound: the cap has to be off before the room is
    // read, in the same pass, and a host binding is applied only by the parent's next check.
    private setFittedWidth(width: string | null): void {
        this.fittedWidth = width;
        (this.host.nativeElement as HTMLElement).style.maxWidth = width ?? '';
    }

    /**
     * A row spliced into a declared listing is measured once, after the scroller has
     * rendered it, and a column grows when the row asks for more than was declared: a
     * long name would otherwise sit cut beside room the list was held out of until the
     * folder is listed again. Grow only, and never back through auto layout: the widths
     * stay declared throughout, so nothing moves when the row fits, and the row that set
     * a width may have scrolled out of the measured set since.
     */
    private growColumnsToFit(): void {
        if (!this.growPending) {
            return;
        }
        this.growPending = false;
        if (!this.columnWidths || !this.measuredContent || this.draggedColumns) {
            return;
        }
        const measured = this.measureColumnContent();
        if (!measured) {
            return;
        }
        const content = measured.map((width, column) => Math.max(width, this.measuredContent[column]));
        // The room changes too, without the host resizing: rows that overflow the scroller
        // bring a scrollbar that takes its width out of the capped table.
        if (content.every((width, column) => width === this.measuredContent[column])
            && Math.abs(this.containerWidth() - this.measuredAtWidth) <= 1) {
            return;
        }
        this.declareColumns(this.remembered(content));
    }

    private measureItemSizeOnce(): void {
        if (this.itemSizeMeasured || !this.rows?.length) {
            return;
        }
        const row = (this.host.nativeElement as HTMLElement)
            .querySelector(SCROLLING_ROWS);
        // Round up: an under-estimate leaves the last rows past the scroller's clip box.
        const height = Math.ceil(row?.getBoundingClientRect().height ?? 0);
        if (!(height > 0)) {
            return;
        }
        this.itemSizeMeasured = true;
        if (height !== this.virtualScrollItemSize) {
            this.virtualScrollItemSize = height;
            this.cd.detectChanges();
        }
    }

    /** Containing block the declared percentages resolve against. */
    private containerWidth(): number {
        const table = (this.host.nativeElement as HTMLElement).querySelector('table.p-datatable-table');
        return (table?.parentElement as HTMLElement)?.clientWidth ?? 0;
    }

    // The empty-state row is a <tr> too, so rows must be non-empty; and the virtual
    // scroller renders nothing until its viewport has a size.
    private measureColumnContent(): number[] | null {
        if (!this.rows?.length) {
            return null;
        }
        const table = (this.host.nativeElement as HTMLElement).querySelector('table.p-datatable-table');
        const headers = table ? Array.from(table.querySelectorAll('thead > tr > th')) as HTMLElement[] : [];
        const rendered = table ? Array.from(table.querySelectorAll(SCROLLING_ROWS)) : [];
        // The action gutter is an output, never a measurement input. The
        // arity check keeps the content columns' index-based reads honest.
        if (headers.length !== HEADER_CELLS || !rendered.length) {
            return null;
        }
        // Column 0 is read off its header rather than measured: it is declared at
        // 3rem, and Name's width is expressed as a percentage minus that same 3rem.
        const content = [headers[0].getBoundingClientRect().width];
        for (let column = 1; column < CONTENT_COLUMNS; column++) {
            content.push(rendered.reduce((widest, row) =>
                Math.max(widest, cellContentWidth(row.children[column] as HTMLElement)),
            cellContentWidth(headers[column])));
        }

        return content;
    }

    /** Identity, typed: PrimeNG's `let-row` is `any`, and `@let r = asRow(row)` checks the block. */
    asRow(row: ExplorerItem): ExplorerItem {
        return row;
    }

    /** Blank for a folder, and for a file with no size (a decoded `.gz`). */
    sizeText(row: ExplorerItem): string {
        return this.textOf(row).size;
    }

    sizeTitle(row: ExplorerItem): string | null {
        return this.textOf(row).sizeTitle;
    }

    modified(row: ExplorerItem): string {
        return this.textOf(row).modified;
    }

    modifiedTitle(row: ExplorerItem): string | null {
        return this.textOf(row).modifiedTitle;
    }

    /** The phone row's second line: "328.75 kB · Oct 20, 18:09". */
    metaLine(row: ExplorerItem): string {
        return this.textOf(row).meta;
    }

    // Formatted once per row object rather than on every pass: the cells are bound to
    // methods, and a pointer moving over the list runs change detection per event. A new
    // listing brings new row objects, so nothing here outlives the values it was made from.
    private readonly rowText = new WeakMap<ExplorerItem, RowText>();

    private textOf(row: ExplorerItem): RowText {
        let text = this.rowText.get(row);
        if (!text) {
            const modified = row.isFolder ? '' : compactDate(row.lastModified);
            text = row.isFolder ? NO_TEXT : {
                size: sizeLabel(row.size),
                sizeTitle: exactBytes(row.size),
                modified,
                modifiedTitle: fullDate(row.lastModified) || null,
                meta: sizeAndDate(row.size, modified),
            };
            this.rowText.set(row, text);
        }
        return text;
    }

    onRowDblClick(row: ExplorerItem): void {
        if (row.isFolder) {
            this.openFolder.emit(row);
        } else {
            this.openFile.emit(row);
        }
    }

    onSelectionChange(rows: ExplorerItem[]): void {
        this.selection = rows;
        this.selectionChange.emit(rows);
    }

    /** The button sits inside the row's own double-click and drag handling. */
    onKebab(event: MouseEvent, row: ExplorerItem): void {
        event.stopPropagation();
        this.itemMenu.emit({ event, item: row });
    }

    /** The three below answer for a folder row, the only kind that accepts a drop.
     *  A file row's binding is inert — see `acceptsDrop` on the drop directive. */
    dropTargetPathFor(row: ExplorerItem): readonly string[] {
        return row.isFolder ? [...this.currentAncestorIds, row.id] : NO_DROP_TARGET;
    }

    dropTargetFor(row: ExplorerItem): string {
        return row.id;
    }

    dropPermissionFor(row: ExplorerItem): PlacePermission | null | undefined {
        return row.permission;
    }

    /** Called per rendered row per CD cycle — keep this O(1). */
    isSelected(row: ExplorerItem): boolean {
        return this.selectedIds.has(row.id);
    }

    /** The current row when it is an item; null on the `..` row. */
    currentItem(): ExplorerItem | null {
        const row = this.cursor?.currentRow() ?? null;
        return row && this.isItem(row) ? row : null;
    }

    private keyboardRows(): readonly ListRow[] {
        if (this.keyboardListOf[0] !== this.parentRows || this.keyboardListOf[1] !== this.listing) {
            this.keyboardList = [...this.parentRows, ...this.listing];
            this.keyboardListOf = [this.parentRows, this.listing];
        }
        return this.keyboardList;
    }

    private isItem(row: ListRow): row is ExplorerItem {
        return row !== this.parentRows[0];
    }

    private setTicked(row: ExplorerItem, ticked: boolean): void {
        if (ticked === this.isSelected(row)) {
            return;
        }
        this.onSelectionChange(ticked
            ? [...this.selection, row]
            : this.selection.filter(r => r.id !== row.id));
    }

    // ExplorerItem satisfies SortableEntry structurally, so rows pass straight
    // through. Sorting event.data in place is deliberate: PrimeNG re-reads the
    // same array, so no new reference is assigned back — the same reason the
    // tree-table's onSort assigns none either.
    onSort(event: SortEvent): void {
        event.data?.sort((a: ExplorerItem, b: ExplorerItem) =>
            compareEntries(event.field ?? '', a, b, event.order ?? 1));
        this.keyboardListOf = [null, null];
    }

    // Tracked from the header click, not from onSort: PrimeNG re-emits
    // sortFunction on every value change, so onSort is not a user action.
    onSortClick(field: string): void {
        this.analyticsService.trackSort(field);
    }
}
