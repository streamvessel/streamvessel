import { AfterViewInit, Component, ElementRef, NgZone, OnDestroy, OnInit, ViewChild, ChangeDetectionStrategy } from '@angular/core';
import { DynamicDialogConfig } from 'primeng/dynamicdialog';
import { Popover } from 'primeng/popover';
import { catchError, concatMap, EMPTY, filter, from, map, mergeMap, Subscription, toArray } from 'rxjs';
import { ConnectionScope } from '../../common/connection-scope';
import { ExplorerItem } from '../../common/explorer-item';
import { formatBytes } from '../../common/format-bytes';
import {
    distrustUpload, filesSpan, isUntimed, LogFile, logFile, overlaps, selectLogFiles, sniffFormat, Span, uploadsClustered,
} from './log-files';
import { LogSource } from './log-source.service';
import { LogEngine, LogStore } from './log-engine.service';
import { FileFailure, LoadedFile, messageOf, QueryResult } from './log-database';
import {
    applied, bucketSize, DAY, HOUR, MINUTE, builderSql, countSql, defaultColumns, EMPTY_FILTER, emptyCondition, exampleQueries,
    exampleQuery, ExampleQuery, FieldFilter, fieldLabel, fieldName, FILE, FILTER_OPS, histogramSql, isComplete, isNested, offersTopValues,
    fileSpansSql, isNumeric, LEVEL, levelCountsSql, LINE, LOG_LEVELS, LogColumn, LogFilter, LogFormat, LogLevel, messageColumn, pageSql, ROW, spanSql,
    takesValue, topValuesSql, TS, userQuerySql, viewColumns, levelSourceColumns, levelEchoSql,
} from './log-sql';
import { TreePick } from './json-tree/log-json-tree.component';
import { SQL_ROW_LIMIT } from './sql/log-sql-console.component';
import { LogRow, LogRowSource, ROWS_PAGE } from './rows/log-rows.component';
import { KeyValueStorage } from '../../../../service/runtime/key-value-storage';
import { BrowserReadBlocked, browserReadBlocked } from '../../common/cors-remedy/browser-read-blocked';

export interface LogViewerData {
    scope: ConnectionScope;
    /** A log file, or a folder whose log files to load. */
    item: ExplorerItem;
}

/**
 * A folder holding at most this many files loads all of them; one holding more opens on its newest
 * hour, at most this many files of it, and loads more when a wider time range asks for them.
 */
export const DEFAULT_MAX_FILES = 200;
/** How often Follow lists the folder again. */
export const FOLLOW_MS = 60_000;
const READ_CONCURRENCY = 6;
/** Files handed to DuckDB per insert. */
const BATCH_FILES = 8;
/** Batches read ahead of the one inserting: what bounds the bytes held in the page. */
const BATCHES_IN_FLIGHT = 2;
/** Values a summary line in the Events view shows at most. */
const SUMMARY_FIELDS = 6;
const TOP_VALUES = 10;
/** More than bucketSize draws, so a bucket the query's rounding adds still fits. */
const MAX_BARS = 100;
/** Where the last view picked is kept, so the viewer opens on it next time. */
const VIEW_KEY = 'log_viewer_view';
/** Redraw the table at most this often while files are still loading. */
const LOADING_REFRESH_MS = 1500;
/** Where the Table view's layout is kept: its query in one bar, or in a side panel. */
const TABLE_LAYOUT_KEY = 'log_viewer_table_layout';
/** The viewer's width from which the side panel is offered, and below which the bar packs tighter. */
const WIDE_MIN_PX = 1500;
/**
 * The window is the whole screen below 768px of screen (`sv-sheet-window`, styles.scss), and a
 * sheet is never wider than that: so a sheet always gets the phone layout.
 */
const NARROW_MAX_PX = 768;

type Phase = 'scanning' | 'loading' | 'ready' | 'failed';

export type LogView = 'events' | 'table' | 'sql';

export type TableLayout = 'bar' | 'side';


/** The time presets, as Cloudflare offers them, counted back from the newest event loaded. */
const TIME_PRESETS = [
    { label: 'Last 15 minutes', ms: 15 * MINUTE },
    { label: 'Last hour', ms: HOUR },
    { label: 'Last 6 hours', ms: 6 * HOUR },
    { label: 'Last 24 hours', ms: DAY },
    { label: 'Last 7 days', ms: 7 * DAY },
];
/** What a folder with more files than load without asking opens on. */
const NEWEST_PRESET = TIME_PRESETS[1];

/** A file as it is read: its bytes, and which file of the folder it was. */
type ReadFile = LoadedFile & { id: string };

/** What a time range covers of the folder: its files, and how many of them are not loaded yet. */
interface Coverage {
    files: number;
    needs: number;
}

/** The part of the folder not loaded, as the histogram shows it beside the loaded part. */
interface Unloaded {
    files: number;
    from: string;
    /** Its share of the timeline's width, in percent. */
    width: number;
}

interface Bar {
    bucket: number;
    total: number;
    errors: number;
    warnings: number;
}

interface FieldValues {
    column: string;
    values: { value: string | null; n: number }[];
    loading: boolean;
}


/** A field as the sidebar lists it, worked out once per schema rather than per redraw. */
interface SidebarField {
    name: string;
    label: string;
    /** The type at a glance: `#`, `Aa`, `T`, `{}`. */
    kind: string;
    /** Holds only objects, whose top values would be whole objects: filtered inside a row instead. */
    nested: boolean;
}

function fieldKind(type: string): string {
    const t = type.toUpperCase();
    if (isNested(t)) { return '{}'; }
    if (t.startsWith('TIMESTAMP') || t === 'DATE' || t === 'TIME') { return 'T'; }
    if (isNumeric(t)) { return '#'; }
    if (t === 'BOOLEAN') { return 'B'; }
    return 'Aa';
}

/**
 * A JSON.parse reviver that keeps an integer too big for a double as its digits, so a filter picked
 * from the tree compares what the log holds: Cloudflare writes nanosecond times. `source` is the
 * value's own text, which Chrome passes revivers.
 */
function keepDigits(_key: string, value: unknown, context?: { source?: string }): unknown {
    return typeof value === 'number' && !Number.isSafeInteger(value) && /^-?\d+$/.test(context?.source ?? '')
        ? context.source : value;
}

function batches<T>(items: T[], size: number): T[][] {
    return Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));
}

function utc(ms: number): string {
    return new Date(ms).toISOString().replace('T', ' ').replace(/\.\d+Z$/, '');
}

/** A moment as `HH:MM` UTC, as the header says when the folder was listed. */
function clock(ms: number): string {
    return new Date(ms).toISOString().slice(11, 16);
}

/** `datetime-local` holds no zone; the viewer reads and writes it as UTC, as it shows every time. */
function toInputValue(ms: number | undefined): string {
    return ms === undefined ? '' : new Date(ms).toISOString().slice(0, 16);
}

/** The input holds minutes, so "to 12:05" means through 12:05:59.999, newest files included. */
function endOfMinute(ms: number | undefined): number | undefined {
    return ms === undefined ? undefined : ms + 59_999;
}

function fromInputValue(value: string): number | undefined {
    const ms = value ? Date.parse(`${value}:00Z`) : NaN;
    return isNaN(ms) ? undefined : ms;
}

@Component({
    selector: 'app-log-viewer',
    templateUrl: './log-viewer.component.html',
    styleUrls: ['./log-controls.scss', './log-table-query.scss', './log-viewer.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false,
})
export class LogViewerComponent implements OnInit, AfterViewInit, OnDestroy {

    readonly levels = LOG_LEVELS;
    readonly ts = TS;
    readonly level = LEVEL;
    /** The column that takes the room left in the Table view: a text log's line, a JSON log's message. */
    line = LINE;
    readonly ops = FILTER_OPS;
    readonly fieldLabel = fieldLabel;
    readonly fieldName = fieldName;
    readonly takesValue = takesValue;
    readonly presets = TIME_PRESETS;
    readonly views: { label: string; value: LogView; icon: string; hint: string }[] = [
        { label: 'Events', value: 'events', icon: 'pi pi-list', hint: 'Browse events, with fields to filter on' },
        { label: 'Table', value: 'table', icon: 'pi pi-table', hint: 'Build a query, pick the columns' },
        { label: 'SQL', value: 'sql', icon: 'pi pi-code', hint: 'Query the logs in SQL' },
    ];
    readonly orders = [{ label: 'Newest first', value: true }, { label: 'Oldest first', value: false }];

    @ViewChild('filterPanel') filterPanel?: Popover;
    @ViewChild('timePanel') timePanel?: Popover;
    @ViewChild('root') root?: ElementRef<HTMLElement>;

    phase: Phase = 'scanning';
    failure = '';
    view: LogView = 'events';
    /** The viewer is wide enough for the Table view's side panel, or narrow enough to pack tighter. */
    wide = false;
    narrow = false;
    /** On a narrow viewer the Events sidebar is shown in place of the rows, and only when asked for. */
    fieldsOpen = false;
    /** A refresh came while the sidebar was out of sight: its open field's values are read when it shows. */
    private valuesStale = false;
    tableLayout: TableLayout = 'bar';

    // The folder's files, and which of them are loaded
    found: LogFile[] = [];
    /** Files a check of the folder found since it was listed, not loaded yet. */
    newFiles: LogFile[] = [];
    checking = false;
    /** When the folder was last listed, as `HH:MM` UTC. */
    listedAt = '';
    following = false;
    /** Each time range's share of the folder, by preset label (`all` for every file); kept, not derived per redraw. */
    coverage: Record<string, Coverage> = {};
    unloaded?: Unloaded;
    /** Files nothing places in time until they load, so every range may hold their events. */
    untimed = 0;
    /** How many of those the ranges read in all, as many as the open reads: the rest wait for Everything here. */
    readonly untimedCap = DEFAULT_MAX_FILES;
    /** The untimed files handed to a load and not handed back by Stop or Retry, of `untimedCap`. */
    private untimedRead = new Set<string>();
    /** The folder was uploaded in one go, so its upload times are no clue to its events. */
    private uploadsClustered = false;
    /** Files inserted since their spans were last read from their rows, by name, to their ids. */
    private unplaced = new Map<string, string>();

    // Loading; the counts run across every load into the one database
    total = 0;
    done = 0;
    loadedBytes = 0;
    skipped: string[] = [];
    failed: { name: string; error: string }[] = [];
    /** The first read the browser refused: one remedy covers the folder, whose files share a bucket. */
    blocked?: BrowserReadBlocked;
    private refusedCount = 0;
    stopping = false;

    // What every view queries
    format: LogFormat = 'json';
    schema: LogColumn[] = [];
    columns: string[] = [];
    shownColumns: string[] = [];
    filter: LogFilter = { ...EMPTY_FILTER };
    newestFirst = true;
    /** The time preset in force, or 'custom' for a range picked by hand or from the histogram. */
    timePreset = 'all';
    customFrom = '';
    customTo = '';
    /** The loaded events' span, unfiltered: what the presets count back from. */
    dataSpan?: { lo: number; hi: number };

    // Results
    /** The current query's rows, which the list reads a page at a time as they scroll into view. */
    rowSource?: LogRowSource;
    count = 0;
    queryError = '';
    /** A failed "Check for new files", kept apart from query errors so a query that runs does not hide it. */
    listError = '';
    bars: Bar[] = [];
    barSize = 0;
    barMax = 0;
    levelCounts: Partial<Record<LogLevel, number>> = {};

    /** Every field a condition can name, the derived ones first; kept, since dropdowns take it. */
    fieldOptions: { label: string; value: string }[] = [];
    // Events: the fields sidebar and the filter being added or edited
    fieldSearch = '';
    /** The sidebar's fields: kept, so a redraw does not rebuild the list under the pointer. */
    sidebarFields: SidebarField[] = [];
    private allFields: SidebarField[] = [];
    fieldValues?: FieldValues;
    draft: FieldFilter = emptyCondition();
    draftSuggestions: string[] = [];
    /** The panel's SQL condition, while it is in that mode rather than a field's. */
    draftSql?: string;
    private editing?: FieldFilter;
    private editingWhere = false;

    // Table: the query builder's rows, applied by Run
    builder: FieldFilter[] = [];
    showBuilderSql = false;
    copied = false;

    // SQL
    sql = '';
    examples: ExampleQuery[] = [];
    /** The SQL view is made on its first visit, then only hidden, so its result and recent queries
     *  survive a look at the events; Monaco loads only for a viewer that opens it. */
    sqlOpened = false;

    private readonly scope: ConnectionScope;
    private readonly item: ExplorerItem;
    private store?: LogStore;
    private opening?: Promise<LogStore>;
    /** The loads in progress: a wider range or new files may start one while another runs. */
    private loads = new Subscription();
    private running = 0;
    /** `done` when the loads in progress began, so their progress reads from zero. */
    private progressBase = 0;
    /** Files handed to a load, by id; one that cannot be read is taken out, so a later load tries it again. */
    private requested = new Set<string>();
    /** Files of the loads in progress not yet read and inserted, by id: Stop hands them back. */
    private inFlight = new Set<string>();
    /** Files that could not be read or inserted, by id: left out of later ranges until Retry. */
    private setAside = new Map<string, LogFile>();
    /** Files in another format than the first loaded, by id: never loadable into this database. */
    private skippedIds = new Set<string>();
    /** Loads asked for while Stop settles, started once it has. */
    private queued: LogFile[] = [];
    private followTimer?: ReturnType<typeof setInterval>;
    private listing?: Subscription;
    private scanning?: Subscription;
    private queryToken = 0;
    private valuesToken = 0;
    /** A query was asked for that no refresh has shown yet. */
    private newQuery = false;
    /** The SQL condition of the query last run; the side panel edits `filter.where` before Run. */
    private whereInForce = '';
    private copiedTimer?: ReturnType<typeof setTimeout>;
    private resizes?: ResizeObserver;
    /** Rows were added since the loaded span was last read. */
    private spanStale = true;
    /** The loaded span's read, shared by refreshes that overlap it. */
    private loadedSpan?: Promise<{ lo: number; hi: number } | undefined>;
    /** The insert in flight, which Stop waits for before deciding what was loaded. */
    private inserting: Promise<unknown> = Promise.resolve();
    /** Bumped by whatever abandons a load (Choose files, Stop before the engine is up), so work
     *  still in flight for the abandoned one cannot write into the next. */
    private generation = 0;
    private lastLoadingRefresh = 0;
    private destroyed = false;
    /** The user picked a view before the stored one was read, which then must not replace it. */
    private viewPicked = false;
    /** Whether the user has picked the Table's columns, which `hideLevelEcho` then leaves alone. */
    private columnsPicked = false;
    /** The view's columns that hold objects or lists, which the page reads as JSON. */
    private nested = new Set<string>();
    /** The fields the level is read from, which the Events line leaves out where they only repeat it. */
    private levelSources = new Set<string>();
    /** Conditions whose value the user typed or pasted, as against picked from the data. */
    private typed = new WeakSet<FieldFilter>();
    /** Each row's tree, kept so a redraw hands the tree the same object and it keeps its folds. */
    private trees = new WeakMap<LogRow, object>();

    constructor(config: DynamicDialogConfig<LogViewerData>,
                private source: LogSource,
                private engine: LogEngine,
                private zone: NgZone,
                private storage: KeyValueStorage) {
        this.scope = config.data.scope;
        this.item = config.data.item;
    }

    ngOnInit(): void {
        void this.storage.get<LogView>(VIEW_KEY).then(view => {
            if (!this.viewPicked && view && this.views.some(v => v.value === view)) { this.show(view); }
        }).catch(() => undefined);
        void this.storage.get<TableLayout>(TABLE_LAYOUT_KEY).then(layout => {
            if (layout === 'side') { this.tableLayout = layout; }
        }).catch(() => undefined);
        if (!this.item.isFolder) {
            void this.load([logFile(this.item)]);
            return;
        }
        this.scanning = this.source.find(this.scope, this.item).subscribe({
            next: listed => {
                this.setFound(listed);
                const files = this.found;
                this.listedAt = clock(Date.now());
                if (!files.length) {
                    this.fail('No log files here. Files ending in .log, .jsonl or .ndjson, compressed or not (.gz, .zst), '
                        + 'and Datadog log archives are read, in this folder and two levels below it, and Azure Monitor archives at any depth.');
                    return;
                }
                if (files.length <= DEFAULT_MAX_FILES) {
                    void this.load(files);
                    return;
                }
                // The newest hour opens at once; a wider range loads the rest when it asks for them.
                const from = this.presetFrom(NEWEST_PRESET.ms);
                this.timePreset = from === undefined ? 'all' : NEWEST_PRESET.label;
                void this.load(selectLogFiles(files, DEFAULT_MAX_FILES, from));
            },
            error: error => this.fail(`Could not list this folder: ${messageOf(error)}`),
        });
    }

    ngAfterViewInit(): void {
        const root = this.root?.nativeElement;
        if (!root) { return; }
        this.zone.runOutsideAngular(() => {
            this.resizes = new ResizeObserver(() => {
                const width = root.clientWidth;
                const wide = width >= WIDE_MIN_PX;
                const narrow = width > 0 && width < NARROW_MAX_PX;
                if (wide !== this.wide || narrow !== this.narrow) {
                    this.ui(() => {
                        this.wide = wide;
                        this.narrow = narrow;
                        // Wide, the sidebar sits beside the rows; narrow again, the rows come first.
                        if (!narrow) { this.fieldsOpen = false; }
                        this.readValuesIfStale();
                    });
                }
            });
            this.resizes.observe(root);
        });
    }

    ngOnDestroy(): void {
        clearTimeout(this.copiedTimer);
        clearInterval(this.followTimer);
        this.listing?.unsubscribe();
        this.resizes?.disconnect();
        this.destroyed = true;
        this.scanning?.unsubscribe();
        this.loads.unsubscribe();
        void this.store?.close().catch(() => undefined);
    }

    selectView(view: LogView): void {
        this.viewPicked = true;
        this.show(view);
        void this.storage.set(VIEW_KEY, view).catch(() => undefined);
    }

    private show(view: LogView): void {
        this.view = view;
        if (view === 'sql') { this.sqlOpened = true; }
        this.readValuesIfStale();
    }

    /** Opens or closes the Events sidebar on a narrow viewer. */
    toggleFields(): void {
        this.fieldsOpen = !this.fieldsOpen;
        this.readValuesIfStale();
    }

    /** The Events sidebar is on screen: in the Events view, beside the rows or opened in their place. */
    private get fieldsShown(): boolean {
        return this.view === 'events' && (!this.narrow || this.fieldsOpen);
    }

    /** An open field's values are read only while the sidebar shows them; a refresh meanwhile waits. */
    private refreshValues(): void {
        if (!this.fieldValues) { return; }
        if (this.fieldsShown) {
            this.valuesStale = false;
            void this.loadFieldValues(this.fieldValues.column);
        } else {
            this.valuesStale = true;
        }
    }

    /** Set only while a field is open, which only the sidebar on screen can change. */
    private readValuesIfStale(): void {
        if (!this.valuesStale || !this.fieldsShown) { return; }
        this.fieldValues = { ...this.fieldValues, loading: true };
        this.refreshValues();
    }

    // ---- Loading

    /**
     * Reads `files` into the database, which the first load opens and later ones add to: a wider time
     * range or new files load only what is missing. Files already asked for are left out.
     */
    private async load(files: LogFile[]): Promise<void> {
        // Loads queued while Stop settles arrive together and may name a file twice.
        const ids = new Set(this.requested);
        const fresh = files.filter(file => !ids.has(file.item.id) && ids.add(file.item.id));
        if (!fresh.length) { return; }
        // Stop takes back what is in flight once its insert settles; a load now would be taken apart with it.
        if (this.stopping) {
            this.queued.push(...fresh);
            return;
        }
        const run = this.generation;
        if (!this.running) { this.progressBase = this.done; }
        this.running++;
        this.phase = 'loading';
        this.total += fresh.length;
        for (const file of fresh) {
            this.requested.add(file.item.id);
            this.inFlight.add(file.item.id);
            if (isUntimed(file)) { this.untimedRead.add(file.item.id); }
        }
        this.updateCoverage();
        let store: LogStore;
        this.opening ??= this.zone.runOutsideAngular(() => this.engine.open());
        const opening = this.opening;
        try {
            store = await opening;
        } catch (error) {
            // Not kept: a later load opens the engine afresh.
            if (this.opening === opening) { this.opening = undefined; }
            if (run === this.generation) { this.ui(() => this.fail(messageOf(error))); }
            return;
        }
        if (this.destroyed || run !== this.generation) {
            if (this.opening === opening) { this.opening = undefined; }
            void store.close().catch(() => undefined);
            return;
        }
        // Stopped while the engine opened: Stop hands these files back as it settles.
        if (this.stopping) { return; }
        this.store = store;
        this.zone.runOutsideAngular(() => {
            // Inserts take turns on the one connection; a batch's reads start only once a slot is
            // free, so downloads that outrun DuckDB wait rather than piling up in memory.
            const insertInTurn = (batch: ReadFile[]) => {
                // A batch already read but still waiting its turn is dropped once Stop is pressed:
                // unsubscribing does not reach batches already queued here, and Stop waits for this chain.
                const next = this.inserting.then(() => this.stopping ? undefined : this.insert(store, run, batch));
                this.inserting = next.catch(() => undefined);
                return next;
            };
            this.loads.add(from(batches(fresh, BATCH_FILES)).pipe(
                mergeMap(batch => from(batch).pipe(
                    mergeMap(file => this.read(run, file), READ_CONCURRENCY),
                    toArray(),
                    filter(read => read.length > 0),
                    concatMap(insertInTurn),
                ), BATCHES_IN_FLIGHT),
            ).subscribe({
                complete: () => this.uiFor(run, () => this.loadDone()),
            }));
        });
    }

    private loadDone(): void {
        this.running--;
        if (!this.running) { this.loaded(); }
    }

    /** One file's bytes, or nothing when it cannot be read, counted as failed. */
    private read(run: number, file: LogFile) {
        return this.source.read(this.scope, file.item).pipe(
            map((bytes): ReadFile => ({ id: file.item.id, name: file.item.displayPath || file.item.name, bytes })),
            catchError(error => {
                this.uiFor(run, () => {
                    this.done++;
                    this.failed.push({ name: file.item.name, error: messageOf(error) });
                    const refused = browserReadBlocked(error);
                    this.blocked ??= refused;
                    if (refused) { this.refusedCount++; }
                    this.inFlight.delete(file.item.id);
                    this.setAside.set(file.item.id, file);
                    this.updateCoverage();
                });
                return EMPTY;
            }),
        );
    }

    /** Stops reading and keeps what is loaded; before the engine is up, abandons the load. */
    cancelLoading(): void {
        // Stop stays on screen while the insert in flight settles; a second press must not count twice.
        if (this.stopping) { return; }
        this.stopping = true;
        this.loads.unsubscribe();
        this.loads = new Subscription();
        this.running = 0;
        if (!this.store) {
            this.generation++;
            this.settleStop();
            return;
        }
        // An insert already handed to DuckDB cannot be called back: settle on what it loads.
        const run = this.generation;
        void this.inserting.then(() => this.uiFor(run, () => this.settleStop()));
    }

    /**
     * The files Stop left unread go back to the folder's unloaded ones, for a later load to take,
     * and a load asked for meanwhile starts.
     */
    private settleStop(): void {
        for (const id of this.inFlight) {
            this.requested.delete(id);
            this.untimedRead.delete(id);
        }
        this.inFlight.clear();
        this.total = this.done;
        this.stopping = false;
        this.loaded(true);
        const queued = this.queued;
        this.queued = [];
        if (queued.length && this.phase !== 'failed') { void this.load(queued); }
    }

    /** Reads again the files that could not be read or inserted. */
    retryFailed(): void {
        const files = [...this.setAside.values()];
        const names = new Set(files.flatMap(f => [f.item.name, f.item.displayPath || f.item.name]));
        this.failed = this.failed.filter(f => !names.has(f.name));
        this.blocked = undefined;
        this.refusedCount = 0;
        for (const file of files) {
            this.requested.delete(file.item.id);
            this.untimedRead.delete(file.item.id);
        }
        this.setAside.clear();
        void this.load(files);
    }

    get canRetry(): boolean {
        return this.setAside.size > 0 && !this.stopping;
    }

    private loaded(stopped = false): void {
        if (!this.store?.loadedFormat) {
            // The newest files may all be empty, as a rotated log's current one often is: older ones next.
            // Not when every failure was a refused read: the bucket refuses them all the same.
            const refusedAll = !!this.blocked && this.refusedCount === this.failed.length;
            const older = stopped || !this.store || refusedAll ? [] : selectLogFiles(this.missing(), DEFAULT_MAX_FILES);
            if (older.length) {
                void this.load(older);
                return;
            }
            this.fail(this.failed.length
                ? `No file could be read. ${this.failed[0].name}: ${this.failed[0].error}`
                : 'Nothing was loaded.');
            return;
        }
        this.phase = 'ready';
        this.updateCoverage();
        void this.refresh(true);
        void this.placeLoaded();
    }

    private async insert(store: LogStore, run: number, batch: ReadFile[]): Promise<void> {
        // An empty file says nothing about the format, and a rotated log's current file often is.
        const sniffed = batch.map(file => ({ file, format: sniffFormat(file.bytes) }));
        const format = store.loadedFormat ?? sniffed.find(s => s.format)?.format;
        const fits: ReadFile[] = [];
        const skipped: ReadFile[] = [];
        for (const { file, format: own } of sniffed) {
            if (own === format) {
                fits.push(file);
            } else if (own) {
                skipped.push(file);
            }
        }
        // Read before add(): registering hands the bytes to the worker.
        const sizes = new Map(fits.map(file => [file.name, file.bytes.length]));
        let failures: FileFailure[] = [];
        try {
            if (format) { failures = await store.add(format, fits); }
        } catch (error) {
            failures = fits.map(file => ({ name: file.name, error: messageOf(error) }));
        }
        const failedNames = new Set(failures.map(f => f.name));
        const firstRows = !this.columns.length && !!store.loadedFormat;
        this.spanStale = true;
        this.uiFor(run, () => {
            this.done += batch.length;
            for (const file of batch) { this.inFlight.delete(file.id); }
            this.skipped.push(...skipped.map(f => f.name));
            for (const file of skipped) { this.skippedIds.add(file.id); }
            this.failed.push(...failures);
            for (const file of fits) {
                if (this.isFolder && !failedNames.has(file.name)) { this.unplaced.set(file.name, file.id); }
                const listed = failedNames.has(file.name) && this.fileById(file.id);
                if (listed) { this.setAside.set(file.id, listed); }
            }
            for (const [name, size] of sizes) {
                if (!failedNames.has(name)) { this.loadedBytes += size; }
            }
            this.updateSchema();
        });
        if (firstRows) { await this.hideLevelEcho(store, run); }
        const now = Date.now();
        if (run === this.generation && (firstRows || now - this.lastLoadingRefresh > LOADING_REFRESH_MS)) {
            this.lastLoadingRefresh = now;
            await this.refresh(true);
        }
    }

    /**
     * Takes a level source out of the Table's first columns where the rows first loaded show it only
     * repeats the Level column (`levelEchoSql`). Decided by the values, never by the field's name or
     * type: an HTTP status beside the level it implies says more. Only while the columns are still
     * the defaults: a column the user picked stays.
     */
    private async hideLevelEcho(store: LogStore, run: number): Promise<void> {
        const echo = levelEchoSql(this.format, viewColumns(store.schema), this.shownColumns);
        if (!echo) { return; }
        try {
            const { rows } = await this.run(store, echo.sql);
            // A BOOLEAN arrives as true, though the rows are typed as text.
            const repeats = echo.columns.filter((_, i) => String(rows[0]?.[`e${i}`]) === 'true');
            if (!repeats.length) { return; }
            this.uiFor(run, () => {
                if (!this.columnsPicked) { this.shownColumns = this.shownColumns.filter(c => !repeats.includes(c)); }
            });
        } catch {
            // The column only stays shown.
        }
    }

    /**
     * Places the files a load inserted by their own first and last event. Once per load, not per
     * batch: `_file` has no index, so each query scans every row loaded so far.
     */
    private async placeLoaded(): Promise<void> {
        const store = this.store;
        if (!this.isFolder || !store?.loadedFormat || !this.unplaced.size) { return; }
        const run = this.generation;
        const ids = this.unplaced;
        this.unplaced = new Map();
        const spans = new Map<string, Span>();
        try {
            const { rows } = await this.run(store, fileSpansSql([...ids.keys()]));
            for (const row of rows) {
                const [start, end] = [Number(row['lo']), Number(row['hi'])];
                const id = ids.get(row['file']);
                if (id !== undefined && Number.isFinite(start) && Number.isFinite(end)) { spans.set(id, { start, end }); }
            }
        } catch {
            // Placing a file is a refinement: its name or upload time still stands.
        }
        this.uiFor(run, () => this.placeByContents(spans));
    }

    /** Files that loaded are placed by the events they hold, which no name or upload time beats. */
    private placeByContents(spans: Map<string, Span>): void {
        if (!spans.size) { return; }
        this.found = this.found.map(file => {
            const span = spans.get(file.item.id);
            return span ? { ...file, ...span, placedBy: 'contents' } : file;
        });
        this.updateCoverage();
    }

    private updateSchema(): void {
        if (!this.store?.loadedFormat) { return; }
        const firstTime = !this.columns.length;
        this.format = this.store.loadedFormat;
        // The view's names: a log's own `_ts` is `_ts_field` there, and every query reads the view.
        const view = viewColumns(this.store.schema);
        this.schema = view.filter(c => c.name !== LINE && c.name !== FILE);
        this.line = this.format === 'text' ? LINE : messageColumn(view)?.name ?? '';
        this.columns = [...new Set([...view.map(c => c.name).filter(name => name !== LINE), FILE])];
        this.examples = exampleQueries(this.format, view);
        this.fieldOptions = [TS, LEVEL, FILE, ...this.columns.filter(c => c !== FILE)]
            .map(c => ({ label: this.columnLabel(c), value: c }));
        this.nested = new Set(view.filter(c => isNested(c.type)).map(c => c.name));
        this.levelSources = new Set(levelSourceColumns(view).map(c => c.name));
        // A batch can widen a field to JSON after a condition on it was made, as text: from then on
        // its strings read quoted, and the condition reads the field as JSON or matches nothing.
        if (this.filter.fields.some(f => this.asJson(f) !== f)) {
            this.filter = { ...this.filter, fields: this.filter.fields.map(f => this.asJson(f)) };
        }
        this.allFields = [{ name: FILE, type: 'VARCHAR' }, ...this.schema].map(c => ({
            name: c.name, label: this.columnLabel(c.name), kind: fieldKind(c.type), nested: !offersTopValues(c.type),
        }));
        this.filterFields();
        if (firstTime) {
            this.shownColumns = defaultColumns(this.format, view);
            this.sql = exampleQuery(this.format, view);
        }
    }

    get loadingPercent(): number {
        const total = this.total - this.progressBase;
        return total ? Math.round(100 * (this.done - this.progressBase) / total) : 0;
    }

    /** The loads in progress, as `read of total` files. */
    get loadingProgress(): string {
        return `${this.done - this.progressBase} of ${this.total - this.progressBase}`;
    }

    /** How many files are loaded, and of how many when the folder holds more. */
    get filesLabel(): string {
        const loaded = this.requested.size - this.setAside.size - this.skippedIds.size;
        return loaded < this.found.length ? `${loaded} of ${this.found.length} files` : `${loaded} ${loaded === 1 ? 'file' : 'files'}`;
    }

    /** The folder's files not loaded: never asked for, or handed back by Stop. Failed files wait for Retry. */
    get notLoaded(): number {
        return this.found.length ? this.found.length - this.requested.size : 0;
    }

    // ---- The folder: what is loaded of it, and what arrived since it was listed

    get isFolder(): boolean {
        return !!this.item.isFolder;
    }

    /** Lists the folder again; files new to it are offered, or loaded at once while following. */
    checkForNew(): void {
        if (!this.isFolder || this.checking) { return; }
        this.checking = true;
        this.listing = this.source.find(this.scope, this.item).subscribe({
            next: files => {
                const known = new Set(this.found.map(f => f.item.id));
                // A bulk copy can arrive after the folder was opened; once copied, a folder stays so.
                this.setFound([...this.found, ...files.filter(f => !known.has(f.item.id))]);
                const arrived = this.found.filter(f => !known.has(f.item.id));
                this.listedAt = clock(Date.now());
                this.checking = false;
                this.listError = '';
                if (this.following) {
                    void this.load([...this.newFiles, ...arrived]);
                    this.newFiles = [];
                } else {
                    this.newFiles = [...this.newFiles, ...arrived];
                }
                this.updateCoverage();
            },
            error: error => {
                this.checking = false;
                this.listError = `Could not list this folder again: ${messageOf(error)}`;
            },
        });
    }

    loadNewFiles(): void {
        void this.load(this.newFiles);
        this.newFiles = [];
    }

    /** Following lists the folder every minute and loads what arrived, as `tail -f` follows a file. */
    setFollow(following: boolean): void {
        this.following = following;
        clearInterval(this.followTimer);
        if (!following) { return; }
        this.loadNewFiles();
        this.checkForNew();
        // A tick outside the zone; the listing, which may be a backend call, goes back in.
        this.zone.runOutsideAngular(() => {
            this.followTimer = setInterval(() => this.ui(() => this.checkForNew()), FOLLOW_MS);
        });
    }

    /** Loads every file of the folder not loaded yet, and shows all of them: All time, as the time panel has it. */
    loadUnloaded(): void {
        this.applyPreset(null);
    }

    /** A file of the folder by id, or the file the viewer opened. */
    private fileById(id: string): LogFile | undefined {
        return this.found.find(f => f.item.id === id) ?? (this.item.id === id ? logFile(this.item) : undefined);
    }

    /** Where a range counted back `ms` from the folder's newest file starts; undefined when no file says when. */
    private presetFrom(ms: number, span = filesSpan(this.found)): number | undefined {
        const newest = span?.to;
        // A span ends on its last millisecond: counting back from it would reach one into the bucket before.
        return newest === undefined ? undefined : newest + 1 - ms;
    }

    /** The files a range covers that are not loaded; an end left open is unbounded. */
    private missing(from?: number, to?: number): LogFile[] {
        return this.found.filter(f => !this.requested.has(f.item.id) && overlaps(f, from, to));
    }

    /**
     * The files a range reads: every placed one it covers, and of the untimed ones what is left of
     * `untimedCap`. A folder copied in one go places none of them, and each click of "Last 15
     * minutes" would otherwise read another slice of it; Everything here reads the rest.
     */
    private needed(from?: number, to?: number): LogFile[] {
        const files = this.missing(from, to);
        const kept = new Set(selectLogFiles(files.filter(isUntimed), this.untimedLeft));
        return files.filter(f => !isUntimed(f) || kept.has(f));
    }

    private get untimedLeft(): number {
        return Math.max(0, this.untimedCap - this.untimedRead.size);
    }

    /** The folder as listed, without the upload times of a copy: once copied, a folder stays so. */
    private setFound(files: LogFile[]): void {
        this.uploadsClustered ||= uploadsClustered(files);
        this.found = this.uploadsClustered ? files.map(distrustUpload) : files;
    }

    /** What each preset covers of the folder, and the part not loaded, worked out once per change. */
    private updateCoverage(): void {
        if (!this.isFolder) { return; }
        // A new file a wider range loaded is not new any more.
        this.newFiles = this.newFiles.filter(f => !this.requested.has(f.item.id));
        const loaded: LogFile[] = [];
        const unloaded: LogFile[] = [];
        let untimed = 0;
        let untimedAll = 0;
        for (const file of this.found) {
            const requested = this.requested.has(file.item.id);
            (requested ? loaded : unloaded).push(file);
            if (isUntimed(file)) {
                untimedAll++;
                if (!requested) { untimed++; }
            }
        }
        this.untimed = untimed;
        const span = filesSpan(this.found);
        // A range covers the placed files in it and every untimed one, and reads what `needed` reads.
        const timed = (files: LogFile[], from?: number) => files.filter(f => !isUntimed(f) && overlaps(f, from)).length;
        const cover = (from?: number): Coverage => ({
            files: timed(this.found, from) + untimedAll,
            needs: timed(unloaded, from) + Math.min(untimed, this.untimedLeft),
        });
        this.coverage = { all: { files: this.found.length, needs: unloaded.length } };
        for (const preset of TIME_PRESETS) {
            this.coverage[preset.label] = cover(this.presetFrom(preset.ms, span));
        }
        if (!unloaded.length) {
            this.unloaded = undefined;
            return;
        }
        const requestedSpan = filesSpan(loaded);
        const unloadedSpan = filesSpan(unloaded);
        const share = span && requestedSpan && span.to > span.from ? (requestedSpan.from - span.from) / (span.to - span.from) : 0.5;
        this.unloaded = {
            files: unloaded.length,
            from: unloadedSpan ? utc(unloadedSpan.from) : '',
            width: Math.round(100 * Math.min(0.7, Math.max(0.15, share))),
        };
    }

    get loadedSize(): string {
        return formatBytes(this.loadedBytes);
    }

    // ---- Querying

    /** Re-runs the current filter from its first row. */
    applyFilter(): void {
        this.whereInForce = this.filter.where.trim();
        // Until a refresh shows the new query, a refresh that rows being added start must not keep
        // the reader's place in the old one.
        this.newQuery = true;
        void this.refresh();
    }

    private setFilter(patch: Partial<LogFilter>): void {
        this.filter = { ...this.filter, ...patch };
        // The builder shows the conditions; a row still being filled in survives any other change.
        if (patch.fields) { this.builder = this.filter.fields.map(f => ({ ...f })); }
        this.applyFilter();
    }

    /**
     * Count, histogram and the first rows, dropped if a newer refresh overtook it. `keepPosition`
     * is for rows being added to the same query, where the reader stays where they are.
     */
    private async refresh(keepPosition = false): Promise<void> {
        const store = this.store;
        if (!store?.loadedFormat) { return; }
        const token = ++this.queryToken;
        const format = store.loadedFormat;
        // Captured with the format: rows added mid-refresh can make a field nested, which changes the
        // search, and the count and the pages scrolled later must all read the same WHERE.
        const columns = this.schema;
        try {
            // The loaded span only moves when rows are added, and is a scan of every row: read it then.
            if (this.spanStale || this.loadedSpan === undefined) {
                this.spanStale = false;
                this.loadedSpan = this.span(store, format, EMPTY_FILTER, columns).catch(error => {
                    this.spanStale = true;
                    throw error;
                });
            }
            const span = await this.loadedSpan;
            // A copy: ngModel edits the text and condition in place while these queries run. A preset
            // is resolved now, so "the last hour" follows the newest event while files still load.
            const current: LogFilter = { ...this.filter, ...this.presetRange(span) };
            const newestFirst = this.newestFirst;
            const read = (offset: number, limit: number) => this.readRows(store, token, format, current, columns, newestFirst,
                offset, limit);
            const count = (await this.run(store, countSql(format, current, columns))).rows[0]?.['n'];
            const first = await read(0, ROWS_PAGE);
            const bars = await this.histogram(store, format, current, columns);
            const levels = await this.run(store, levelCountsSql(format, current, columns));
            this.ui(() => {
                if (token !== this.queryToken) { return; }
                this.dataSpan = span;
                this.queryError = '';
                this.filter.from = current.from;
                this.filter.to = current.to;
                this.count = Number(count ?? 0);
                this.rowSource = { count: this.count, first, read, keepPosition: keepPosition && !this.newQuery };
                this.newQuery = false;
                this.bars = bars.bars;
                this.barSize = bars.size;
                this.barMax = Math.max(1, ...bars.bars.map(b => b.total));
                this.levelCounts = Object.fromEntries(levels.rows.map(r => [r['level'], Number(r['n'])]));
            });
            this.refreshValues();
        } catch (error) {
            if (token === this.queryToken) {
                this.ui(() => this.queryError = messageOf(error));
            }
        }
    }

    /** One page of a query's rows; a failure is shown, and the list asks again when scrolled. */
    private async readRows(store: LogStore, token: number, format: LogFormat, current: LogFilter, columns: LogColumn[],
                           newestFirst: boolean, offset: number, limit: number): Promise<LogRow[]> {
        try {
            const { rows } = await this.run(store, pageSql(format, current, newestFirst, limit, offset, columns));
            if (offset && this.queryError && token === this.queryToken) { this.ui(() => this.queryError = ''); }
            return rows;
        } catch (error) {
            // Not for a query since replaced, or a store since closed: its error belongs to nothing on screen.
            if (offset && token === this.queryToken) { this.ui(() => this.queryError = messageOf(error)); }
            throw error;
        }
    }

    private async span(store: LogStore, format: LogFormat, current: LogFilter,
                       columns: LogColumn[]): Promise<{ lo: number; hi: number } | undefined> {
        const span = (await this.run(store, spanSql(format, current, columns))).rows[0];
        const lo = Number(span?.['lo']);
        const hi = Number(span?.['hi']);
        return !span?.['lo'] || isNaN(lo) || isNaN(hi) ? undefined : { lo, hi };
    }

    private async histogram(store: LogStore, format: LogFormat, current: LogFilter,
                            columns: LogColumn[]): Promise<{ bars: Bar[]; size: number }> {
        const span = await this.span(store, format, current, columns);
        if (!span) { return { bars: [], size: 0 }; }
        const size = bucketSize(span.hi - span.lo);
        const { rows } = await this.run(store, histogramSql(format, current, columns, size));
        const found = new Map(rows.map(row => [Number(row['bucket']), {
            bucket: Number(row['bucket']), total: Number(row['total']),
            errors: Number(row['errors']), warnings: Number(row['warnings']),
        }]));
        if (!found.size) { return { bars: [], size }; }
        // The query answers only the buckets that hold rows; the gaps are drawn, so the axis keeps time.
        // Unless they would not fit: one stray time decades off (a `time` of 0) stretches the span past
        // the largest bucket, and the bars found are then drawn as they are rather than cut off.
        const first = Math.min(...found.keys());
        const last = Math.max(...found.keys());
        if ((last - first) / size >= MAX_BARS) { return { size, bars: [...found.values()] }; }
        const bars: Bar[] = [];
        for (let bucket = first; bucket <= last; bucket += size) {
            bars.push(found.get(bucket) ?? { bucket, total: 0, errors: 0, warnings: 0 });
        }
        return { size, bars };
    }

    /** Every query leaves the zone: the worker answers where it was created, outside it. */
    private run(store: LogStore, sql: string) {
        return this.zone.runOutsideAngular(() => store.query(sql));
    }

    private ui(work: () => void): void {
        if (!this.destroyed) { this.zone.run(work); }
    }

    /** As `ui`, for a load that may have been abandoned since. */
    private uiFor(run: number, work: () => void): void {
        if (run === this.generation) { this.ui(work); }
    }

    // ---- Filters, shared by the Events and Table views

    toggleLevel(level: LogLevel): void {
        const levels = this.filter.levels.includes(level)
            ? this.filter.levels.filter(l => l !== level)
            : [...this.filter.levels, level];
        this.setFilter({ levels });
    }

    setOrder(newestFirst: boolean): void {
        this.newestFirst = newestFirst;
        this.applyFilter();
    }

    /** Adds a condition, replacing one on the same field and value. */
    addField(picked: FieldFilter): void {
        // A null value is the field's absence: said so, in a form the filter panel can edit.
        const field: FieldFilter = this.asJson(picked.value !== null || !['eq', 'neq'].includes(picked.op) ? picked
            : { ...picked, op: picked.op === 'eq' ? 'not_exists' : 'exists' });
        const same = (f: FieldFilter) => f.column === field.column && f.value === field.value
            && (f.path ?? []).join('\u0000') === (field.path ?? []).join('\u0000');
        this.setFilter({ fields: [...this.filter.fields.filter(f => !same(f)), field] });
    }

    /** A leaf of a row's tree: the first key is the column, any after it a path into its JSON. */
    onPick(pick: TreePick): void {
        const [column, ...path] = pick.path;
        const json = this.holdsJson(column);
        this.addField({ column, op: pick.op, value: pick.value, ...(json ? { path } : {}) });
    }

    removeField(field: FieldFilter): void {
        this.setFilter({ fields: this.filter.fields.filter(f => f !== field) });
    }

    /** Clearing the time range is All time, which loads every file not loaded yet. */
    clearFilters(): void {
        void this.load(this.missing());
        this.timePreset = 'all';
        this.setFilter({ ...EMPTY_FILTER });
    }

    opLabel(op: FieldFilter['op']): string {
        return FILTER_OPS.find(o => o.value === op)?.label ?? op;
    }

    /** The SQL condition in force, which reads on a chip of its own: not one typed in the side panel and not run. */
    get appliedWhere(): string {
        return this.whereInForce;
    }

    removeWhere(): void {
        this.setFilter({ where: '' });
    }

    allLevels(): void {
        this.setFilter({ levels: [] });
    }

    get levelLabel(): string {
        return this.filter.levels.length ? this.filter.levels.join(', ') : 'All';
    }

    get hasFilters(): boolean {
        const f = this.filter;
        return !!(f.text.trim() || f.levels.length || f.fields.length || f.where.trim() || f.from !== undefined || f.to !== undefined);
    }

    /** Opens the Add filter panel, empty, or on a chip to change it. */
    openFilter(event: Event, field?: FieldFilter): void {
        this.editing = field;
        this.editingWhere = false;
        this.draftSql = undefined;
        this.draft = field ? { ...field } : emptyCondition();
        this.draftSuggestions = [];
        if (this.draft.column) { void this.suggest(this.draft.column); }
        // Toggled on another chip, PrimeNG moves the panel there rather than closing it.
        this.filterPanel?.toggle(event);
    }

    /** Opens the panel on the SQL condition's chip, to change it. */
    openWhere(event: Event): void {
        this.editing = undefined;
        this.editingWhere = true;
        this.draftSql = this.filter.where;
        this.filterPanel?.toggle(event);
    }

    /** A new filter may be a field's or a SQL condition; a chip being edited stays what it is. */
    get canSwitchDraft(): boolean {
        return !this.editing && !this.editingWhere;
    }

    switchDraft(): void {
        this.draftSql = this.draftSql === undefined ? '' : undefined;
    }

    onDraftColumn(column: string): void {
        this.draft = { column, op: this.draft.op, value: '' };
        void this.suggest(column);
    }

    /**
     * Marks a condition whose value the user typed or pasted, as against picked from the data. The
     * last edit decides: a suggestion chosen from the list replaces whatever was typed to narrow it,
     * so it clears the mark. It arrives as `insertReplacementText`, as does a spell-check fix, so the
     * text must also be one of `suggestions`; the query builder's box has none.
     */
    markTyped(field: FieldFilter, event: Event, suggestions: string[] = []): void {
        const chosen = (event as InputEvent).inputType === 'insertReplacementText'
            && suggestions.includes((event.target as HTMLInputElement).value);
        if (chosen) {
            this.typed.delete(field);
        } else {
            this.typed.add(field);
        }
    }

    /**
     * A typed `equals` or `does not equal` value without the spaces around it, decided when the
     * condition is applied, so against its final operator: a value pasted from a cell often brings a
     * space or a line break, and would then match no row. An `includes` may mean its spaces, and a
     * value picked from the data stays as the data has it.
     */
    private typedTrimmed(field: FieldFilter): FieldFilter {
        return this.typed.has(field) && (field.op === 'eq' || field.op === 'neq') && field.value
            ? { ...field, value: field.value.trim() }
            : field;
    }

    get draftValid(): boolean {
        if (this.draftSql !== undefined) { return !!this.draftSql.trim() || this.editingWhere; }
        return isComplete(this.typedTrimmed(this.draft));
    }

    saveDraft(): void {
        if (!this.draftValid) { return; }
        if (this.draftSql !== undefined) {
            const added = this.draftSql.trim();
            // A new condition joins the one in force; the chip being edited replaces it.
            // On lines of their own, so a `--` comment ending the first cannot swallow the second.
            const where = this.editingWhere || !this.appliedWhere ? added : `(${this.appliedWhere}\n) AND (\n${added}\n)`;
            this.filterPanel?.hide();
            this.draftSql = undefined;
            this.editingWhere = false;
            this.setFilter({ where });
            return;
        }
        const field = this.asJson(applied(this.typedTrimmed(this.draft)));
        const fields = this.editing
            ? this.filter.fields.map(f => f === this.editing ? field : f)
            : [...this.filter.fields, field];
        this.filterPanel?.hide();
        this.editing = undefined;
        this.setFilter({ fields });
    }

    /** The value box's suggestions: the field's commonest values under the filter. */
    private async suggest(column: string): Promise<void> {
        const store = this.store;
        // Not for a field holding only objects: its top values are whole objects, not worth suggesting.
        if (!store?.loadedFormat || this.draft.path || !this.offersValues(column)) { return; }
        try {
            // Not under the chip being edited, which would suggest only the value it already holds.
            const others = { ...this.filter, fields: this.filter.fields.filter(f => f !== this.editing) };
            const { rows } = await this.run(store, topValuesSql(store.loadedFormat, others, this.schema, column, 20));
            this.ui(() => {
                if (this.draft.column === column) {
                    this.draftSuggestions = rows.map(r => r['value']).filter((v): v is string => v !== null);
                }
            });
        } catch {
            // Suggestions are a convenience: the value can still be typed.
        }
    }

    // ---- Time range

    get timeLabel(): string {
        // The preset's own name, even before the query that resolves it has answered.
        if (TIME_PRESETS.some(p => p.label === this.timePreset)) { return this.timePreset; }
        const { from, to } = this.filter;
        if (this.timePreset === 'all' || (from === undefined && to === undefined)) { return 'All time'; }
        // A hand-picked range may be open at either end.
        return `${from === undefined ? '…' : utc(from)} – ${to === undefined ? '…' : utc(to)} UTC`;
    }

    get anchorLabel(): string {
        return this.dataSpan ? `${utc(this.dataSpan.hi)} UTC` : '';
    }

    openTime(event: Event): void {
        this.customFrom = toInputValue(this.filter.from ?? this.dataSpan?.lo);
        // `to` is exclusive: the minute shown is the one the range ends in, which Apply turns back.
        this.customTo = toInputValue(this.filter.to !== undefined ? this.filter.to - 1 : this.dataSpan?.hi);
        this.timePanel?.toggle(event);
    }

    /**
     * A preset counts back from the newest event loaded, not from now: logs are often days old. In a
     * folder it also loads the files its range covers that are not loaded, counted back from the
     * newest file; All time loads every file.
     */
    applyPreset(preset: { label: string; ms: number } | null): void {
        this.timePanel?.hide();
        const from = preset ? this.presetFrom(preset.ms) : undefined;
        void this.load(preset ? this.needed(from) : this.missing());
        this.timePreset = preset && this.dataSpan ? preset.label : 'all';
        this.setFilter({ from: undefined, to: undefined });
    }

    /** The range the preset in force covers over `span`; nothing for a range picked by hand. */
    private presetRange(span: { lo: number; hi: number } | undefined): Partial<LogFilter> {
        if (this.timePreset === 'all') { return { from: undefined, to: undefined }; }
        const preset = TIME_PRESETS.find(p => p.label === this.timePreset);
        // `to` is exclusive: one past the newest event keeps it.
        return preset && span ? { from: span.hi - preset.ms, to: span.hi + 1 } : {};
    }

    applyCustomTime(): void {
        const from = fromInputValue(this.customFrom);
        const to = endOfMinute(fromInputValue(this.customTo));
        this.timePanel?.hide();
        const everything = from === undefined && to === undefined;
        void this.load(everything ? this.missing() : this.needed(from, to));
        this.timePreset = everything ? 'all' : 'custom';
        this.setFilter({ from, to: to === undefined ? undefined : to + 1 });
    }

    zoomTo(bar: Bar): void {
        // `needed` takes its end as reached, the query below does not: the bar's last millisecond.
        void this.load(this.needed(bar.bucket, bar.bucket + this.barSize - 1));
        this.timePreset = 'custom';
        this.setFilter({ from: bar.bucket, to: bar.bucket + this.barSize });
    }

    barLabel(bar: Bar): string {
        return `${utc(bar.bucket)} UTC: ${bar.total} rows, ${bar.errors} errors, ${bar.warnings} warnings. Click to zoom in.`;
    }

    barHeight(n: number): number {
        return 100 * n / this.barMax;
    }

    /** A level's share of its bar, in percent of the bar's own height. */
    barPart(bar: Bar, n: number): number {
        return bar.total ? 100 * n / bar.total : 0;
    }

    get axisStart(): string {
        return this.bars.length ? utc(this.bars[0].bucket) : '';
    }

    get axisEnd(): string {
        return this.bars.length ? utc(this.bars[this.bars.length - 1].bucket + this.barSize) : '';
    }

    // ---- Events view: fields sidebar and rows

    filterFields(): void {
        const needle = this.fieldSearch.trim().toLowerCase();
        this.sidebarFields = needle ? this.allFields.filter(f => f.name.toLowerCase().includes(needle)) : this.allFields;
    }

    toggleFieldValues(column: string): void {
        if (this.fieldValues?.column === column) {
            this.fieldValues = undefined;
            return;
        }
        this.fieldValues = { column, values: [], loading: true };
        void this.loadFieldValues(column);
    }

    /** Every way out ends the field's spinner: a read that fails or cannot start keeps what it showed. */
    private async loadFieldValues(column: string): Promise<void> {
        const store = this.store;
        const settle = () => {
            if (this.fieldValues?.column === column) { this.fieldValues = { ...this.fieldValues, loading: false }; }
        };
        if (!store?.loadedFormat || !this.offersValues(column)) {
            this.ui(settle);
            return;
        }
        const token = ++this.valuesToken;
        try {
            const { rows } = await this.run(store, topValuesSql(store.loadedFormat, this.filter, this.schema, column, TOP_VALUES));
            this.ui(() => {
                if (token !== this.valuesToken || this.fieldValues?.column !== column) { return; }
                this.fieldValues = { column, loading: false, values: rows.map(r => ({ value: r['value'], n: Number(r['n']) })) };
            });
        } catch (error) {
            this.ui(() => {
                this.queryError = messageOf(error);
                if (token === this.valuesToken) { settle(); }
            });
        }
    }

    share(n: number): number {
        return this.count ? Math.round(100 * n / this.count) : 0;
    }

    isShown(column: string): boolean {
        return this.shownColumns.includes(column);
    }

    /** The user chose the Table's columns: `hideLevelEcho` leaves them as they are. */
    pickColumns(): void {
        this.columnsPicked = true;
    }

    toggleColumn(column: string): void {
        this.pickColumns();
        this.shownColumns = this.isShown(column)
            ? this.shownColumns.filter(c => c !== column)
            : [...this.shownColumns, column];
    }

    /** One line per event: the shown fields' values, as Workers Logs leads with the message. */
    readonly summary = (row: LogRow): string => {
        if (this.format === 'text') { return row[LINE] ?? ''; }
        // With every field hidden, the row's own first values rather than a blank line.
        const columns = this.shownColumns.length ? this.shownColumns
            : Object.keys(row).filter(c => !c.startsWith('_') && !this.holdsJson(c));
        // A level field or status that only says the row's level again (`info` beside its info
        // badge) is left out; one that says more (`critical`, `ok`, `502`) stays.
        const repeatsLevel = (c: string, v: string) => this.levelSources.has(c) && v.toLowerCase() === row[LEVEL];
        return columns.map(c => [c, this.cellText(row, c)] as const)
            .filter(([c, v]) => v !== null && v !== undefined && v !== '' && !repeatsLevel(c, String(v)))
            .map(([, v]) => v)
            .slice(0, SUMMARY_FIELDS).join('  ');
    };

    /**
     * A field as one line of text. A JSON field holding a string, as one that is an object in other
     * batches does, shows the string as it is rather than its JSON, quoted and escaped.
     */
    readonly cellText = (row: LogRow, column: string): string | null => {
        const value = (this.rowTree(row) as Record<string, unknown>)[column];
        return typeof value === 'string' ? value : row[column];
    };

    /**
     * A condition on a whole object reads it as the JSON the page shows (an empty path), not as
     * DuckDB's STRUCT notation, which `equals` and `includes` would never match.
     */
    private asJson(field: FieldFilter): FieldFilter {
        return !field.path && this.holdsJson(field.column) ? { ...field, path: [] } : field;
    }

    private offersValues(column: string): boolean {
        const type = this.schema.find(c => c.name === column)?.type;
        return !type || offersTopValues(type);
    }

    private holdsJson(column: string): boolean {
        return this.nested.has(column);
    }

    /** The row as a tree: its fields, with those holding JSON parsed so they unfold. */
    rowTree(row: LogRow): object {
        let tree = this.trees.get(row);
        if (!tree) {
            tree = Object.fromEntries(Object.entries(row).filter(([column]) => column !== ROW).map(([column, value]) => {
                if (value !== null && this.holdsJson(column)) {
                    try { return [column, JSON.parse(value, keepDigits)]; } catch { /* shown as the text it is */ }
                }
                return [column, value];
            }));
            this.trees.set(row, tree);
        }
        return tree;
    }

    readonly columnLabel = (column: string): string => {
        switch (column) {
            case TS: return 'Time (UTC)';
            case LEVEL: return 'Level';
            case FILE: return 'File';
            case LINE: return 'Line';
            default: return column;
        }
    };

    // ---- Table view: the query builder

    addBuilderRow(): void {
        this.builder = [...this.builder, emptyCondition()];
    }

    removeBuilderRow(index: number): void {
        this.builder = this.builder.filter((_, i) => i !== index);
    }

    /** Applies the builder's complete rows; one without a field, or a value it needs, is left out. */
    runBuilder(): void {
        const fields = this.builder
            .map(f => this.typedTrimmed(f)).filter(isComplete).map(f => this.asJson(applied(f)));
        this.setFilter({ fields });
    }

    get builderSqlText(): string {
        return builderSql(this.format, this.filter, this.schema, this.format === 'text' ? [FILE, LINE] : this.shownColumns,
            this.newestFirst, ROWS_PAGE);
    }

    /** A query on one line, as the bar shows it under itself. */
    oneLine(sql: string): string {
        return sql.replace(/\s+/g, ' ');
    }

    copySql(): void {
        void navigator.clipboard.writeText(this.builderSqlText).then(() => this.ui(() => {
            this.copied = true;
            clearTimeout(this.copiedTimer);
            this.copiedTimer = setTimeout(() => this.copied = false, 1500);
        })).catch(() => undefined);
    }

    /** The side panel, offered only where the viewer is wide enough for it beside the rows. */
    get sidePanel(): boolean {
        return this.wide && this.tableLayout === 'side';
    }

    setTableLayout(layout: TableLayout): void {
        this.tableLayout = layout;
        void this.storage.set(TABLE_LAYOUT_KEY, layout).catch(() => undefined);
    }

    openInSql(): void {
        this.sql = this.builderSqlText;
        this.selectView('sql');
    }

    // ---- SQL

    /** For the SQL console, which caps what it keeps: every query leaves the zone, as above. */
    readonly execute = (sql: string): Promise<QueryResult> => {
        const store = this.store;
        if (!store?.loadedFormat) { return Promise.reject(new Error('Nothing is loaded yet.')); }
        return this.run(store, userQuerySql(sql, SQL_ROW_LIMIT));
    };

    private fail(reason: string): void {
        this.failure = reason;
        this.phase = 'failed';
        this.setFollow(false);
    }
}
