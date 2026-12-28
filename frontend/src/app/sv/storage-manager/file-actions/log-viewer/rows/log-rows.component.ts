import {
  AfterViewInit, Component, ElementRef, Input, NgZone, OnChanges, OnDestroy, SimpleChanges, TemplateRef, ViewChild,
  ChangeDetectionStrategy
} from '@angular/core';
import { CollectionViewer, DataSource, ListRange } from '@angular/cdk/collections';
import { CdkVirtualScrollViewport } from '@angular/cdk/scrolling';
import { BehaviorSubject, Observable, Subscription } from 'rxjs';
import { ROW } from '../log-sql';

export type LogRow = Record<string, string | null>;

/** One query's rows as the list reads them: how many, the first page, and a reader for the rest. */
export interface LogRowSource {
    count: number;
    /** The rows from the first, read with the count. */
    first: LogRow[];
    read: (offset: number, limit: number) => Promise<LogRow[]>;
    /** Rows were added to the same query: stay where the reader is rather than go back to the top. */
    keepPosition: boolean;
}

/** Rows read per request, the first page included. */
export const ROWS_PAGE = 100;

/** A column's width in characters, as the first rows give it: the list keeps each width once set. */
const MIN_CHARS = 6;
const MAX_CHARS = 48;
/** Monospace 12px, and a cell's padding on both sides. */
const CHAR_PX = 7.3;
const CELL_PADDING_PX = 20;
/** Toggle, time and level, in pixels. */
const FIXED_TRACKS = [28, 188, 72];
/** The least a column that takes the room left gets: the summary, a text log's line, a message. */
const LINE_MIN_PX = 320;

/** A width in pixels, or 0 for a column that takes the room left. */
function track(width: number): string {
    return width ? `${width}px` : `minmax(${LINE_MIN_PX}px, 1fr)`;
}

/**
 * Every row of a query, of which only those in view are drawn. Rows unfold in place, so their
 * heights differ: the CDK's autosize strategy measures them, where the fixed-size scrollers the
 * explorer uses would misplace every row after an unfolded one. Rows load a page at a time as
 * they scroll into view; one not read yet shows as a placeholder of the same height.
 */
@Component({
    selector: 'app-log-rows',
    templateUrl: './log-rows.component.html',
    styleUrls: ['./log-rows.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false,
})
export class LogRowsComponent implements OnChanges, AfterViewInit, OnDestroy {

    @Input() source?: LogRowSource;
    /** Events sums each row up in one cell; Table gives each shown field a column. */
    @Input() events = false;
    /** Events on a narrow viewer: each row's summary on a line of its own under its time and level. */
    @Input() stacked = false;
    @Input() columns: string[] = [];
    @Input() ts = '';
    @Input() level = '';
    /** A text log's line, or a JSON log's message, which takes the room left rather than a width of its own. */
    @Input() line = '';
    @Input() label: (column: string) => string = column => column;
    @Input() summary: (row: LogRow) => string = () => '';
    /** A shown column's value as text. */
    @Input() cell: (row: LogRow, column: string) => string | null = (row, column) => row[column];
    @Input() detail?: TemplateRef<{ $implicit: LogRow }>;
    @Input() emptyText = 'No rows match.';

    @ViewChild(CdkVirtualScrollViewport) viewport?: CdkVirtualScrollViewport;
    @ViewChild('head') head?: ElementRef<HTMLElement>;

    readonly data = new LogRowData();
    count = 0;
    grid = '';
    minWidth = '';

    /** Unfolded rows, by their `_row`, which stays the same while files are added. */
    private open = new Set<string>();
    private widths = new Map<string, number>();
    private subscriptions = new Subscription();
    private resizes?: ResizeObserver;

    constructor(private zone: NgZone) {
    }

    ngOnChanges(changes: SimpleChanges): void {
        if (changes['source']) { this.load(); }
        if (changes['source'] || changes['columns'] || changes['events'] || changes['line']) { this.layout(); }
    }

    ngAfterViewInit(): void {
        const viewport = this.viewport;
        if (!viewport) { return; }
        // The header sits outside the scrolled rows, so it follows them across by hand.
        this.subscriptions.add(viewport.elementScrolled().subscribe(() => {
            if (this.head) { this.head.nativeElement.scrollLeft = viewport.measureScrollOffset('start'); }
        }));
        // The viewport measures itself only on a window resize; the dialog also maximizes and resizes.
        this.zone.runOutsideAngular(() => {
            this.resizes = new ResizeObserver(() => viewport.checkViewportSize());
            this.resizes.observe(viewport.elementRef.nativeElement);
        });
    }

    ngOnDestroy(): void {
        this.subscriptions.unsubscribe();
        this.resizes?.disconnect();
        this.data.disconnect();
    }

    isOpen(row: LogRow): boolean {
        return this.open.has(row[ROW]);
    }

    toggle(row: LogRow): void {
        if (!this.open.delete(row[ROW])) { this.open.add(row[ROW]); }
    }

    readonly byIndex = (index: number) => index;

    private load(): void {
        const source = this.source;
        this.count = source?.count ?? 0;
        if (!source?.keepPosition) {
            this.open.clear();
            this.viewport?.scrollToOffset(0);
        }
        this.data.reset(source, this.zone);
    }

    /** The grid every row shares: toggle, time and level, then the summary or the shown columns. */
    private layout(): void {
        if (this.events) {
            this.grid = [...FIXED_TRACKS.map(track), 'minmax(0, 1fr)'].join(' ');
            this.minWidth = '';
            return;
        }
        const first = this.source?.first ?? [];
        const widths = this.columns.map(column => {
            if (column === this.line) { return 0; }
            let width = this.widths.get(column);
            if (width === undefined) {
                const chars = Math.max(this.label(column).length, ...first.map(row => (row[column] ?? '').length));
                width = Math.round(Math.min(MAX_CHARS, Math.max(MIN_CHARS, chars)) * CHAR_PX + CELL_PADDING_PX);
                // Kept only once rows have given it, so the first rows of a query set it, not its header.
                if (first.length) { this.widths.set(column, width); }
            }
            return width;
        });
        const tracks = [...FIXED_TRACKS, ...widths];
        this.grid = tracks.map(track).join(' ');
        this.minWidth = `${tracks.reduce((sum, width) => sum + (width || LINE_MIN_PX), 0)}px`;
    }
}

/**
 * The rows for the viewport: as many slots as the query has rows, filled a page at a time as the
 * viewport asks for a range. One array is kept and emitted again as pages land, so a page costs
 * its own rows rather than a copy of the whole list. Rows added to the same query keep the rows
 * already read on screen until their pages are read again, rather than blanking them.
 */
export class LogRowData extends DataSource<LogRow | undefined> {

    private rows: (LogRow | undefined)[] = [];
    private readonly stream = new BehaviorSubject<(LogRow | undefined)[]>([]);
    private source?: LogRowSource;
    private zone?: NgZone;
    private reading = new Set<number>();
    /** The pages read for the current source: a kept row from the one before is read again. */
    private loaded = new Set<number>();
    private range: ListRange = { start: 0, end: 0 };
    private viewing?: Subscription;

    connect(viewer: CollectionViewer): Observable<(LogRow | undefined)[]> {
        this.viewing = viewer.viewChange.subscribe(range => {
            this.range = range;
            this.fetch();
        });
        return this.stream;
    }

    disconnect(): void {
        this.viewing?.unsubscribe();
    }

    reset(source: LogRowSource | undefined, zone: NgZone): void {
        const count = source?.count ?? 0;
        if (source?.keepPosition) {
            this.rows.length = count;
        } else {
            this.rows = new Array<LogRow | undefined>(count);
            // The viewport goes back to the top: the old range would read pages nobody will see.
            this.range = { start: 0, end: 0 };
        }
        this.source = source;
        this.zone = zone;
        this.reading = new Set();
        this.loaded = new Set([0]);
        source?.first.forEach((row, i) => this.rows[i] = row);
        this.stream.next(this.rows);
        this.fetch();
    }

    /** Reads every page the viewport's range touches that is neither read nor on its way. */
    private fetch(): void {
        const source = this.source;
        if (!source || !source.count) { return; }
        const last = Math.min(this.range.end, source.count) - 1;
        for (let page = Math.floor(this.range.start / ROWS_PAGE); page * ROWS_PAGE <= last; page++) {
            const offset = page * ROWS_PAGE;
            if (this.reading.has(page) || this.loaded.has(page)) { continue; }
            this.reading.add(page);
            const reading = this.reading;
            source.read(offset, ROWS_PAGE).then(rows => this.zone.run(() => {
                // A newer query replaced this one while the page was read.
                if (source !== this.source) { return; }
                rows.forEach((row, i) => this.rows[offset + i] = row);
                reading.delete(page);
                this.loaded.add(page);
                this.stream.next(this.rows);
            }), () => reading.delete(page));
        }
    }
}
