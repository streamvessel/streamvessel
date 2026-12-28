import type { Mock, MockedObject } from 'vitest';
import { ComponentFixture, discardPeriodicTasks, fakeAsync, flush, TestBed, tick } from '@angular/core/testing';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { FormsModule } from '@angular/forms';
import { DynamicDialogConfig } from 'primeng/dynamicdialog';
import { ButtonModule } from 'primeng/button';
import { InputTextModule } from 'primeng/inputtext';
import { ToggleSwitchModule } from 'primeng/toggleswitch';
import { MultiSelectModule } from 'primeng/multiselect';
import { TooltipModule } from 'primeng/tooltip';
import { ProgressBarModule } from 'primeng/progressbar';
import { SelectModule } from 'primeng/select';
import { PopoverModule } from 'primeng/popover';
import { CUSTOM_ELEMENTS_SCHEMA } from '@angular/core';
import { ScrollingModule } from '@angular/cdk/scrolling';
import { ScrollingModule as ExperimentalScrollingModule } from '@angular/cdk-experimental/scrolling';
import { Observable, of, throwError } from 'rxjs';
import { ExplorerItem } from '../../common/explorer-item';
import { DEFAULT_MAX_FILES, FOLLOW_MS, LogViewerComponent, LogViewerData } from './log-viewer.component';
import { LogSource } from './log-source.service';
import { LogEngine, LogStore } from './log-engine.service';
import { FileFailure, LoadedFile, QueryResult } from './log-database';
import { FILE, LogColumn, LogFormat } from './log-sql';
import { logFile } from './log-files';
import { LogJsonTreeComponent } from './json-tree/log-json-tree.component';
import { LogRowsComponent } from './rows/log-rows.component';
import { KeyValueStorage } from '../../../../service/runtime/key-value-storage';
import { BrowserReadBlocked } from '../../common/cors-remedy/browser-read-blocked';
import { spyObj } from '../../../../../testing/spy-obj';

/** How `fileSpansSql` starts, which is how the fake knows it. */
const SPANS_SQL = `SELECT ${FILE} AS file`;

class FakeStore implements LogStore {
    loadedFormat: LogFormat | undefined;
    schema: LogColumn[] = [];
    added: {
        format: LogFormat;
        files: LoadedFile[];
    }[] = [];
    queries: string[] = [];
    closed = false;
    rows: Record<string, string | null>[] = [{ _ts: '2026-10-19 12:00:00.000', _level: 'error', EdgeResponseStatus: '502', _row: '0' }];

    failures: FileFailure[] = [];
    span: {
        lo: string | null;
        hi: string | null;
    } = { lo: null, hi: null };
    /** The table's columns once a batch is in. */
    addSchema: LogColumn[] = [{ name: 'EdgeResponseStatus', type: 'BIGINT' }, { name: '_file', type: 'VARCHAR' }];
    buckets: Record<string, string>[] = [];
    /** Each file's first and last event, as `fileSpansSql` reads them. */
    fileSpans: Record<string, string>[] = [];

    async add(format: LogFormat, files: LoadedFile[]): Promise<FileFailure[]> {
        this.added.push({ format, files });
        this.loadedFormat = format;
        this.schema = this.addSchema;
        return this.failures;
    }

    /** Fails every read of a field's top values. */
    failValues = false;
    /** What `levelEchoSql` reads: whether each level source only repeats the level. */
    echo: Record<string, string | null> = {};

    async query(sql: string): Promise<QueryResult> {
        this.queries.push(sql);
        if (this.failValues && sql.includes(' AS value')) {
            throw new Error('values failed');
        }
        if (sql.includes('bool_and(')) {
            return { columns: Object.keys(this.echo), rows: [this.echo] };
        }
        if (sql.startsWith('SELECT count(*)')) {
            return { columns: ['n'], rows: [{ n: String(this.rows.length) }] };
        }
        if (sql.startsWith('SELECT epoch_ms(time_bucket')) {
            return { columns: [], rows: this.buckets };
        }
        if (sql.startsWith('SELECT epoch_ms(min')) {
            return { columns: ['lo', 'hi'], rows: [this.span] };
        }
        if (sql.startsWith(SPANS_SQL)) {
            return { columns: ['file', 'lo', 'hi'], rows: this.fileSpans };
        }
        return { columns: Object.keys(this.rows[0]), rows: this.rows };
    }

    async close(): Promise<void> {
        this.closed = true;
    }
}

const bytes = (text: string) => new TextEncoder().encode(text);

function file(name: string): ExplorerItem {
    return { id: `logs/${name}`, parentId: 'logs/', name, displayPath: `logs/${name}`, isFolder: false, extension: 'gz' };
}

/** A Logpush batch of five minutes, starting `minutes` into 19 Oct 2026. */
function batch(minutes: number): ExplorerItem {
    const stamp = (ms: number) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
    const start = Date.UTC(2026, 9, 19) + minutes * 60_000;
    return file(`${stamp(start)}_${stamp(start + 300_000)}_ab12.log.gz`);
}

/** The ids of the newest hour's files, as a large folder opens on. */
function selectNewest(files: ReturnType<typeof logFile>[]): string[] {
    const newest = Math.max(...files.map(f => f.end ?? 0));
    return files.filter(f => (f.end ?? 0) >= newest - 3_600_000).map(f => f.item.id);
}

const FOLDER: ExplorerItem = { id: 'logs/', parentId: '', name: 'logs', displayPath: 'logs/', isFolder: true, extension: '' };

describe('LogViewerComponent', () => {
    let fixture: ComponentFixture<LogViewerComponent>;
    let component: LogViewerComponent;
    let store: FakeStore;
    let source: MockedObject<LogSource>;
    let engine: MockedObject<LogEngine>;
    let storage: MockedObject<KeyValueStorage>;

    function create(item: ExplorerItem): void {
        const data: LogViewerData = { scope: { connectionId: 'c', rootId: 'b' }, item };
        TestBed.configureTestingModule({
            declarations: [LogViewerComponent, LogJsonTreeComponent, LogRowsComponent],
            imports: [NoopAnimationsModule, FormsModule, ButtonModule, InputTextModule,
                ToggleSwitchModule, MultiSelectModule, TooltipModule, ProgressBarModule,
                SelectModule, PopoverModule, ScrollingModule, ExperimentalScrollingModule],
            // The SQL console, whose Monaco editor has a spec of its own.
            schemas: [CUSTOM_ELEMENTS_SCHEMA],
            providers: [
                { provide: KeyValueStorage, useValue: storage },
                { provide: DynamicDialogConfig, useValue: { data } },
                { provide: LogSource, useValue: source },
                { provide: LogEngine, useValue: engine },
            ],
        });
        fixture = TestBed.createComponent(LogViewerComponent);
        component = fixture.componentInstance;
        // The row list draws the rows that fit: it needs a height to draw any.
        fixture.nativeElement.style.height = '800px';
    }

    /** Lets reads, the batch timer and the queries after it all settle. */
    function settle(): void {
        tick(2000);
        flush();
        fixture.detectChanges();
        discardPeriodicTasks();
    }

    beforeEach(() => {
        store = new FakeStore();
        source = spyObj<LogSource>('LogSource', ['find', 'read']);
        source.read.mockReturnValue(of(bytes('{"EdgeResponseStatus":502}\n')));
        engine = spyObj<LogEngine>('LogEngine', ['open']);
        engine.open.mockResolvedValue(store);
        storage = spyObj<KeyValueStorage>('KeyValueStorage', ['get', 'set']);
        storage.get.mockResolvedValue(undefined);
        storage.set.mockResolvedValue(undefined);
    });

    it('loads a single file and shows its rows', fakeAsync(() => {
        const log = file('a.log.gz');
        create(log);
        fixture.detectChanges();
        settle();

        expect(source.read).toHaveBeenCalledWith({ connectionId: 'c', rootId: 'b' }, log);
        expect(store.added.length).toBe(1);
        expect(store.added[0].format).toBe('json');
        expect(store.added[0].files[0].name).toBe('logs/a.log.gz');
        expect(component.phase).toBe('ready');
        const rows = fixture.nativeElement.querySelectorAll('[data-testid="log-viewer-row"]');
        expect(rows.length).toBe(1);
        expect(rows[0].textContent).toContain('502');
    }));

    // Forwarded console lines arrive as {timestamp, message}: the message gets the row's room.
    it('gives a JSON log\'s message the room left in the Table view', fakeAsync(() => {
        store.addSchema = [{ name: 'timestamp', type: 'VARCHAR' }, { name: 'message', type: 'VARCHAR' }, { name: '_file', type: 'VARCHAR' }];
        create(file('a.log.gz'));
        fixture.detectChanges();
        settle();

        expect(component.line).toBe('message');
    }));

    it('loads every log file a folder holds when there are few', fakeAsync(() => {
        source.find.mockReturnValue(of([file('a.log'), file('b.log')].map(logFile)));
        create(FOLDER);
        fixture.detectChanges();
        settle();

        expect(source.read).toHaveBeenCalledTimes(2);
        expect(component.phase).toBe('ready');
        expect(component.total).toBe(2);
    }));

    it('says so when a folder holds no log files', fakeAsync(() => {
        source.find.mockReturnValue(of([]));
        create(FOLDER);
        fixture.detectChanges();

        expect(component.phase).toBe('failed');
        expect(fixture.nativeElement.textContent).toContain('No log files here');
        expect(engine.open).not.toHaveBeenCalled();
    }));

    it('counts a file it could not read and loads the rest', fakeAsync(() => {
        source.find.mockReturnValue(of([file('bad.log'), file('good.log')].map(logFile)));
        source.read.mockImplementation((_, item) => item.name === 'bad.log'
            ? throwError(() => new Error('Access denied'))
            : of(bytes('{"a":1}')) as Observable<Uint8Array>);
        create(FOLDER);
        fixture.detectChanges();
        settle();

        expect(component.phase).toBe('ready');
        expect(component.failed).toEqual([{ name: 'bad.log', error: 'Access denied' }]);
        expect(store.added[0].files.map(f => f.name)).toEqual(['logs/good.log']);
    }));

    // One rule per bucket answers for every file in the folder.
    it('offers one remedy when the browser refused every read, and reloads them all once fixed', fakeAsync(() => {
        source.find.mockReturnValue(of([file('a.log'), file('b.log')].map(logFile)));
        const refused = (item: ExplorerItem) => new BrowserReadBlocked({ connectionId: 'c', rootId: 'b' }, item.id, 'https://signed/' + item.id);
        source.read.mockImplementation((_, item) => throwError(() => refused(item)));
        create(FOLDER);
        fixture.detectChanges();
        settle();

        expect(component.phase).toBe('failed');
        expect(component.blocked?.bucket).toBe('b');
        expect(fixture.nativeElement.querySelector('[data-testid="log-viewer-blocked"] app-cors-remedy')).not.toBeNull();
        expect(fixture.nativeElement.querySelector('[data-testid="log-viewer-failure"]')).toBeNull();

        source.read.mockReturnValue(of(bytes('{"a":1}')));
        component.retryFailed();
        settle();

        expect(component.blocked).toBeUndefined();
        expect(component.phase).toBe('ready');
        expect(store.added.flatMap(added => added.files.map(f => f.name)).sort()).toEqual(['logs/a.log', 'logs/b.log']);
    }));

    // The first file decides; a text file among JSON lines would load as nonsense rows.
    it('skips files in another format than the first', fakeAsync(() => {
        source.find.mockReturnValue(of([file('a.log'), file('b.log')].map(logFile)));
        source.read.mockImplementation((_, item) => of(bytes(item.name === 'a.log' ? '{"a":1}' : 'plain text')));
        create(FOLDER);
        fixture.detectChanges();
        settle();

        expect(component.skipped).toEqual(['logs/b.log']);
        expect(store.added[0].files.map(f => f.name)).toEqual(['logs/a.log']);
    }));

    it('reports the files the store would not load, and counts only the rest as loaded', fakeAsync(() => {
        source.find.mockReturnValue(of([file('a.log'), file('b.log')].map(logFile)));
        store.failures = [{ name: 'logs/b.log', error: 'Invalid Input Error' }];
        create(FOLDER);
        fixture.detectChanges();
        settle();

        expect(component.failed).toEqual([{ name: 'logs/b.log', error: 'Invalid Input Error' }]);
        expect(component.loadedBytes).toBe(bytes('{"EdgeResponseStatus":502}\n').length);
        expect(component.phase).toBe('ready');
    }));

    // The Stop button shows while the engine starts; the reads must not start after it.
    it('abandons the load when stopped before the engine is up', fakeAsync(() => {
        let started: (store: LogStore) => void;
        engine.open.mockReturnValue(new Promise(resolve => started = resolve));
        create(file('a.log'));
        fixture.detectChanges();

        component.cancelLoading();
        started(store);
        settle();

        expect(source.read).not.toHaveBeenCalled();
        expect(store.closed).toBe(true);
        expect(component.phase).toBe('failed');
    }));

    it('takes the format from the first file with something in it', fakeAsync(() => {
        source.find.mockReturnValue(of([file('current.log'), file('a.log')].map(logFile)));
        source.read.mockImplementation((_, item) => of(bytes(item.name === 'current.log' ? '' : '{"a":1}')));
        create(FOLDER);
        fixture.detectChanges();
        settle();

        expect(store.added[0].format).toBe('json');
        expect(store.added[0].files.map(f => f.name)).toEqual(['logs/a.log']);
        expect(component.skipped).toEqual([]);
    }));

    // The batch is already in DuckDB: Stop must settle on it, not declare nothing loaded.
    it('waits for the insert in flight when stopped', fakeAsync(() => {
        let finish: () => void;
        vi.spyOn(store, 'add').mockImplementation(async (format: LogFormat, files: LoadedFile[]) => {
            await new Promise<void>(resolve => finish = resolve);
            store.added.push({ format, files });
            store.loadedFormat = format;
            return [];
        });
        create(file('a.log'));
        fixture.detectChanges();
        tick(100);

        component.cancelLoading();
        expect(component.phase).toBe('loading');
        finish();
        settle();

        expect(component.phase).toBe('ready');
    }));

    it('counts the files left unread once, however often Stop is pressed', fakeAsync(() => {
        let finish: () => void;
        vi.spyOn(store, 'add').mockImplementation(async (format: LogFormat) => {
            await new Promise<void>(resolve => finish = resolve);
            store.loadedFormat = format;
            return [];
        });
        source.find.mockReturnValue(of(Array.from({ length: 20 }, (_, i) => file(`${i}.log`)).map(logFile)));
        create(FOLDER);
        fixture.detectChanges();
        tick(100);

        component.cancelLoading();
        component.cancelLoading();
        finish();
        settle();

        expect(component.done).toBeGreaterThan(0);
        expect(component.notLoaded).toBe(20 - component.done);
    }));

    it('fails with the reason when the engine will not start', fakeAsync(() => {
        engine.open.mockRejectedValue(new Error('The log engine did not start.'));
        create(file('a.log'));
        fixture.detectChanges();
        settle();

        expect(component.phase).toBe('failed');
        expect(component.failure).toBe('The log engine did not start.');
    }));

    it('filters on a value picked from a row', fakeAsync(() => {
        create(file('a.log'));
        fixture.detectChanges();
        settle();
        store.queries = [];

        component.addField({ column: 'EdgeResponseStatus', value: '502', op: 'neq' });
        settle();

        expect(store.queries.some(q => q.includes(`"EdgeResponseStatus"::VARCHAR <> '502'`))).toBe(true);
        expect(fixture.nativeElement.querySelector('[data-testid="log-viewer-chip"]').textContent)
            .toContain('EdgeResponseStatus does not equal 502');
    }));

    // A leaf inside a field holding JSON filters on its path, not on the field's whole text.
    it('filters on a value picked inside a JSON field of an expanded row', fakeAsync(() => {
        store.addSchema = [{ name: 'Event', type: 'JSON' }];
        create(file('a.log'));
        fixture.detectChanges();
        settle();
        store.queries = [];

        component.onPick({ path: ['Event', 'Request', 'Method'], value: 'POST', op: 'eq' });
        settle();

        expect(component.filter.fields).toEqual([{ column: 'Event', path: ['Request', 'Method'], op: 'eq', value: 'POST' }]);
        expect(store.queries.some(q => q.includes(`json_extract_string(to_json("Event"), '/Request/Method') = 'POST'`))).toBe(true);
    }));

    it('expands a row into its fields', fakeAsync(() => {
        create(file('a.log'));
        fixture.detectChanges();
        settle();

        fixture.nativeElement.querySelector('[data-testid="log-viewer-row"]').click();
        fixture.detectChanges();

        const detail = fixture.nativeElement.querySelector('[data-testid="log-viewer-detail"]');
        expect(detail.textContent).toContain('EdgeResponseStatus');
        expect(detail.textContent).not.toContain('_row');
    }));

    // Logs are often days old: "the last hour" of them is the hour before the newest event.
    it('counts a time preset back from the newest event loaded', fakeAsync(() => {
        const newest = Date.UTC(2026, 9, 19, 12, 0);
        store.span = { lo: String(newest - 86_400_000), hi: String(newest) };
        create(file('a.log'));
        fixture.detectChanges();
        settle();

        component.applyPreset(component.presets.find(p => p.label === 'Last hour'));
        settle();

        expect(component.filter.from).toBe(newest - 3_600_000);
        expect(component.filter.to).toBe(newest + 1);
        expect(component.timeLabel).toBe('Last hour');
    }));

    // Only buckets holding rows come back; drawn without the gaps, two bursts an hour apart would touch.
    it('draws the empty buckets between the ones the histogram query answers', fakeAsync(() => {
        const start = Date.UTC(2026, 9, 19, 12, 0);
        store.span = { lo: String(start), hi: String(start + 3_600_000) };
        const bucket = (ms: number) => ({ bucket: String(ms), total: '2', errors: '1', warnings: '0' });
        store.buckets = [bucket(start), bucket(start + 3_600_000)];
        create(file('a.log'));
        fixture.detectChanges();
        settle();

        // An hour in at most 80 bars: one per minute, both ends included.
        expect(component.barSize).toBe(60_000);
        expect(component.bars.length).toBe(61);
        expect(component.bars[1]).toEqual({ bucket: start + 60_000, total: 0, errors: 0, warnings: 0 });
        expect(component.bars[60].total).toBe(2);
    }));

    it('follows the newest event with a preset while files still load', fakeAsync(() => {
        const newest = Date.UTC(2026, 9, 19, 12, 0);
        store.span = { lo: String(newest - 86_400_000), hi: String(newest) };
        create(file('a.log'));
        fixture.detectChanges();
        settle();
        component.applyPreset(component.presets.find(p => p.label === 'Last hour'));
        settle();

        // A later batch holds newer events; what an insert does to the span.
        store.span = { lo: String(newest - 86_400_000), hi: String(newest + 600_000) };
        component['spanStale'] = true;
        component.applyFilter();
        settle();

        expect(component.filter.from).toBe(newest + 600_000 - 3_600_000);
        expect(component.timeLabel).toBe('Last hour');
    }));

    // The span is a scan of every row, and only rows being added move it.
    it('does not read the loaded span again for a filter change', fakeAsync(() => {
        create(file('a.log'));
        fixture.detectChanges();
        settle();
        store.queries = [];

        component.toggleLevel('error');
        settle();

        expect(store.queries.filter(q => q.startsWith('SELECT epoch_ms(min') && q.endsWith('WHERE TRUE'))).toEqual([]);
    }));

    it('keeps a builder row still being filled in when another filter changes', fakeAsync(() => {
        create(file('a.log'));
        fixture.detectChanges();
        settle();
        component.addBuilderRow();

        component.toggleLevel('error');
        settle();

        expect(component.builder.length).toBe(1);
    }));

    // "equals null" could not be edited: the panel wants a value. Absence is what it means.
    it('turns a picked null into does not exist', fakeAsync(() => {
        create(file('a.log'));
        fixture.detectChanges();
        settle();

        component.addField({ column: 'ClientCountry', value: null, op: 'eq' });
        component.addField({ column: 'RayID', value: null, op: 'neq' });
        settle();

        expect(component.filter.fields).toEqual([
            { column: 'ClientCountry', value: null, op: 'not_exists' },
            { column: 'RayID', value: null, op: 'exists' },
        ]);
    }));

    // A nanosecond time inside an object would round as a double, and the filter compare other digits.
    it('keeps the digits of an integer too big for a double in a row\'s tree', fakeAsync(() => {
        store.addSchema = [{ name: 'Event', type: 'JSON' }];
        create(file('a.log'));
        fixture.detectChanges();
        settle();

        const tree = component.rowTree({ Event: '{"t":1792411502000000123,"n":5}', _row: '0' }) as {
            Event: {
                t: unknown;
                n: unknown;
            };
        };

        expect(tree.Event.t).toBe('1792411502000000123');
        expect(tree.Event.n).toBe(5);
    }));

    // A field that is an object in some batches and a string in others loads as JSON.
    it('shows a JSON field\'s string without its quotes, and an object as its JSON', fakeAsync(() => {
        store.addSchema = [{ name: 'error', type: 'JSON' }, { name: 'msg', type: 'VARCHAR' }];
        create(file('a.log'));
        fixture.detectChanges();
        settle();

        expect(component.cellText({ error: '"plain \\"failure\\""' }, 'error')).toBe('plain "failure"');
        expect(component.cellText({ error: '{"code":"E1"}' }, 'error')).toBe('{"code":"E1"}');
        expect(component.cellText({ error: null }, 'error')).toBeNull();
        expect(component.cellText({ msg: '"quoted"' }, 'msg')).toBe('"quoted"');
    }));

    // Datadog's level is its `status`: `info` beside an info badge says nothing twice; `ok`,
    // `critical` or a code say more than the badge, so they stay.
    it('leaves the level\'s own field out of the Events line where it only repeats the level', fakeAsync(() => {
        store.addSchema = [{ name: 'message', type: 'VARCHAR' }, { name: 'status', type: 'VARCHAR' },
            { name: 'service', type: 'VARCHAR' }];
        create(file('a.log'));
        fixture.detectChanges();
        settle();
        component.shownColumns = ['message', 'status', 'service'];

        expect(component.summary({ message: 'order placed', status: 'INFO', service: 'checkout', _level: 'info' }))
            .toBe('order placed  checkout');
        expect(component.summary({ message: 'health check', status: 'ok', service: 'checkout', _level: 'info' }))
            .toBe('health check  ok  checkout');
        expect(component.summary({ message: 'bad gateway', status: '502', service: 'edge', _level: 'error' }))
            .toBe('bad gateway  502  edge');
        // Not a level's field: kept, even when it reads like one.
        expect(component.summary({ message: 'x', status: 'ok', service: 'info', _level: 'info' })).toBe('x  ok  info');
    }));

    // The Table's twin of the line above, decided once from the rows first loaded: a Datadog `status`
    // that only ever says the level leaves the first columns, an HTTP status beside it stays.
    it('leaves a level source out of the first Table columns where the rows show it only repeats the level', fakeAsync(() => {
        store.addSchema = [{ name: 'message', type: 'VARCHAR' }, { name: 'status', type: 'VARCHAR' },
            { name: 'service', type: 'VARCHAR' }];
        store.echo = { e0: true as unknown as string };
        create(file('a.log'));
        fixture.detectChanges();
        settle();

        expect(component.shownColumns).toEqual(['message', 'service']);
        expect(store.queries.find(q => q.includes('bool_and('))).toContain('"status"');
    }));

    it('leaves the first Table columns alone once the user has picked them', fakeAsync(() => {
        store.addSchema = [{ name: 'message', type: 'VARCHAR' }, { name: 'status', type: 'VARCHAR' }];
        store.echo = { e0: true as unknown as string };
        create(file('a.log'));
        component.pickColumns();
        fixture.detectChanges();
        settle();

        expect(component.shownColumns).toEqual(['message', 'status']);
    }));

    it('keeps a level source among the first Table columns where it says more than the level', fakeAsync(() => {
        store.addSchema = [{ name: 'message', type: 'VARCHAR' }, { name: 'status', type: 'BIGINT' }];
        store.echo = { e0: false as unknown as string };
        create(file('a.log'));
        fixture.detectChanges();
        settle();

        expect(component.shownColumns).toEqual(['message', 'status']);
    }));

    it('offers no top values for a field holding objects', fakeAsync(() => {
        store.addSchema = [{ name: 'RequestHeaders', type: 'STRUCT("x-batch" JSON)' }];
        create(file('a.log'));
        fixture.detectChanges();
        settle();
        store.queries = [];

        component.toggleFieldValues('RequestHeaders');
        settle();

        expect(store.queries).toEqual([]);
    }));

    // A field that is a string in some batches and an object in others loads as JSON: its strings
    // are listed without their quotes, and a value picked there filters through the same read.
    it('lists a JSON field\'s top values unquoted, and filters on one through its JSON', fakeAsync(() => {
        store.addSchema = [{ name: 'error', type: 'JSON' }];
        create(file('a.log'));
        fixture.detectChanges();
        settle();
        store.queries = [];

        component.toggleFieldValues('error');
        settle();
        component.addField({ column: 'error', op: 'eq', value: 'plain failure' });
        settle();

        expect(store.queries.some(q => q.startsWith(`SELECT json_extract_string("error", '$') AS value`))).toBe(true);
        expect(component.filter.fields[0].path).toEqual([]);
    }));

    // An open field's top values are read again on a refresh only while the sidebar shows them; a
    // refresh while it is out of sight is caught up the moment it shows again.
    it('reads a field\'s top values again only while the sidebar is on screen', fakeAsync(() => {
        store.addSchema = [{ name: 'status', type: 'BIGINT' }];
        create(file('a.log'));
        fixture.detectChanges();
        settle();
        component.toggleFieldValues('status');
        settle();
        const valueReads = () => store.queries.filter(q => q.includes(' AS value')).length;

        // On a phone with the sidebar closed, then in another view: nothing reads them.
        component.narrow = true;
        store.queries = [];
        component.applyFilter();
        settle();
        component.selectView('table');
        component.applyFilter();
        settle();
        expect(valueReads()).toBe(0);

        // Back in Events, still closed: still nothing. Opened: read once.
        component.selectView('events');
        settle();
        expect(valueReads()).toBe(0);
        component.toggleFields();
        settle();
        expect(valueReads()).toBe(1);

        // On screen, a refresh reads them at once.
        component.applyFilter();
        settle();
        expect(valueReads()).toBe(2);
    }));

    // A field's spinner ends whatever the read does: a failure says why and keeps what was shown.
    it('stops a field\'s spinner when its top values cannot be read', fakeAsync(() => {
        store.addSchema = [{ name: 'status', type: 'BIGINT' }];
        create(file('a.log'));
        fixture.detectChanges();
        settle();
        store.failValues = true;

        component.toggleFieldValues('status');
        settle();

        expect(component.fieldValues).toEqual(expect.objectContaining({ column: 'status', loading: false }));
        expect(component.queryError).toContain('values failed');
    }));

    it('keeps the view the user picked over the stored one that arrives later', fakeAsync(() => {
        let stored: (view: string) => void;
        storage.get.mockReturnValue(new Promise(resolve => stored = resolve));
        create(file('a.log'));
        fixture.detectChanges();

        component.selectView('sql');
        stored('table');
        settle();

        expect(component.view).toBe('sql');
    }));

    // A `time` of 0 among 2026 rows: filling 56 years of gaps would cut the real bars off.
    it('draws the buckets found as they are when the gaps would not fit', fakeAsync(() => {
        const now = Date.UTC(2026, 9, 19, 12, 0);
        store.span = { lo: '0', hi: String(now) };
        store.buckets = [{ bucket: '0', total: '1', errors: '0', warnings: '0' },
            { bucket: String(now), total: '6', errors: '1', warnings: '0' }];
        create(file('a.log'));
        fixture.detectChanges();
        settle();

        expect(component.bars.map(b => b.total)).toEqual([1, 6]);
    }));

    // `to` is exclusive: shown as is, every Apply would push the range a minute later.
    it('shows a picked range\'s end as the minute it ends in', fakeAsync(() => {
        store.span = { lo: String(Date.UTC(2026, 9, 19, 11, 0)), hi: String(Date.UTC(2026, 9, 19, 13, 0)) };
        create(file('a.log'));
        fixture.detectChanges();
        settle();
        component.customFrom = '2026-10-19T12:00';
        component.customTo = '2026-10-19T12:05';
        component.applyCustomTime();
        settle();

        fixture.nativeElement.querySelector('[data-testid="log-viewer-time-range"]').click();
        component.applyCustomTime();
        settle();

        expect(component.customTo).toBe('2026-10-19T12:05');
        expect(component.filter.to).toBe(Date.UTC(2026, 9, 19, 12, 6));
    }));

    it('suggests values for a chip being edited without that chip', fakeAsync(() => {
        create(file('a.log'));
        fixture.detectChanges();
        settle();
        component.addField({ column: 'ClientCountry', op: 'eq', value: 'de' });
        settle();
        store.queries = [];

        fixture.nativeElement.querySelector('[data-testid="log-viewer-chip"] .log-chip-label').click();
        settle();

        const suggest = store.queries.find(q => q.includes('AS value'));
        expect(suggest).toBeDefined();
        expect(suggest).not.toContain(`'de'`);
    }));

    it('reads a condition on a whole object as its JSON', fakeAsync(() => {
        store.addSchema = [{ name: 'RequestHeaders', type: 'STRUCT("x-batch" JSON)' }];
        create(file('a.log'));
        fixture.detectChanges();
        settle();

        component.builder = [{ column: 'RequestHeaders', op: 'contains', value: '"x-batch":"5"' }];
        component.runBuilder();
        settle();

        expect(component.filter.fields[0].path).toEqual([]);
    }));

    // Made while the field loaded as text, a condition must keep matching once a batch widens it.
    it('reads a condition as JSON once a later batch widens its field to JSON', fakeAsync(() => {
        store.addSchema = [{ name: 'error', type: 'VARCHAR' }];
        create(file('a.log'));
        fixture.detectChanges();
        settle();
        component.addField({ column: 'error', op: 'eq', value: 'plain failure' });
        settle();
        expect(component.filter.fields[0].path).toBeUndefined();

        store.schema = [{ name: 'error', type: 'JSON' }];
        component['updateSchema']();

        expect(component.filter.fields[0].path).toEqual([]);
    }));

    it('offers Clear for a range with only an end', fakeAsync(() => {
        create(file('a.log'));
        fixture.detectChanges();
        settle();
        component.customFrom = '';
        component.customTo = '2026-10-19T12:05';

        component.applyCustomTime();

        expect(component.hasFilters).toBe(true);
        expect(component.timeLabel).toBe('… – 2026-10-19 12:06:00 UTC');
    }));

    // Its top values are STRUCT text, and the condition reads JSON: a suggestion would match nothing.
    it('suggests no values for a field holding objects', fakeAsync(() => {
        store.addSchema = [{ name: 'RequestHeaders', type: 'STRUCT("x-batch" JSON)' }];
        create(file('a.log'));
        fixture.detectChanges();
        settle();
        fixture.nativeElement.querySelector('[data-testid="log-viewer-add-filter"]').click();
        settle();
        store.queries = [];

        component.onDraftColumn('RequestHeaders');
        settle();

        expect(store.queries).toEqual([]);
    }));

    // Cloudflare keeps the last result on screen; a look at the events must not throw it away.
    it('keeps the SQL view once opened, only hiding it in another view', fakeAsync(() => {
        create(file('a.log'));
        fixture.detectChanges();
        settle();
        const sqlConsole = () => fixture.nativeElement.querySelector('app-log-sql-console') as HTMLElement | null;
        expect(sqlConsole()).toBeNull();

        component.selectView('sql');
        fixture.detectChanges();
        const opened = sqlConsole();
        component.selectView('events');
        fixture.detectChanges();

        expect(sqlConsole()).toBe(opened);
        expect(opened.hidden).toBe(true);
    }));

    // A value pasted from a cell brings a space or a line break, and `does not equal` then kept every row.
    it('trims a typed equals value when the query runs, against its final operator', fakeAsync(() => {
        create(file('a.log'));
        fixture.detectChanges();
        settle();
        component.selectView('table');
        component.wide = true;
        component.tableLayout = 'side';
        component.builder = [
            { column: 'ClientIP', op: 'neq', value: '' },
            { column: 'Message', op: 'contains', value: '' },
            { column: 'Host', op: 'eq', value: '' },
            { column: 'Path', op: 'contains', value: '' },
        ];
        fixture.detectChanges();
        const inputs = Array.from(fixture.nativeElement.querySelectorAll('.log-builder-value')) as HTMLInputElement[];
        [' 2a03:fc82::1\n', ' error', ' kept ', ' /api '].forEach((value, i) => {
            inputs[i].value = value;
            inputs[i].dispatchEvent(new Event('input'));
        });
        // The operator changes after the value is typed, both ways.
        component.builder[2].op = 'contains';
        component.builder[3].op = 'eq';

        component.runBuilder();
        settle();

        expect(component.filter.fields.map(f => f.value)).toEqual(['2a03:fc82::1', ' error', ' kept ', '/api']);
    }));

    // A suggestion comes from the data, though choosing it fires an input event as typing does.
    it('keeps a suggestion chosen from the list exact', fakeAsync(() => {
        create(file('a.log'));
        fixture.detectChanges();
        settle();
        const box = document.createElement('input');
        const edit = (value: string, inputType: string) => {
            box.value = value;
            const event = new InputEvent('input', { inputType });
            Object.defineProperty(event, 'target', { value: box });
            return event;
        };
        component.draft = { column: 'Message', op: 'eq', value: ' padded ' };

        // A few letters typed to narrow the list, then the suggestion chosen.
        component.markTyped(component.draft, edit(' pa', 'insertText'), [' padded ']);
        component.markTyped(component.draft, edit(' padded ', 'insertReplacementText'), [' padded ']);
        component.saveDraft();
        settle();
        expect(component.filter.fields[0].value).toBe(' padded ');

        // A spell-check fix is a replacement too, but no suggestion: the typed value is still trimmed.
        const typed = { column: 'Host', op: 'eq' as const, value: ' exmaple.com ' };
        component.markTyped(typed, edit(' exmaple.com ', 'insertText'), []);
        component.markTyped(typed, edit(' example.com ', 'insertReplacementText'), []);
        typed.value = ' example.com ';
        component.draft = typed;
        component.saveDraft();
        settle();
        expect(component.filter.fields.map(f => f.value)).toContain('example.com');
    }));

    // A chip picked from the data is copied into the builder: neither leaving its box nor running it again changes it.
    it('keeps a picked value exact when the builder runs again', fakeAsync(() => {
        create(file('a.log'));
        fixture.detectChanges();
        settle();
        component.addField({ column: 'Message', op: 'eq', value: ' padded ' });
        settle();
        component.selectView('table');
        component.wide = true;
        component.tableLayout = 'side';
        fixture.detectChanges();

        // Clicked into and left without an edit, then run again.
        const input = fixture.nativeElement.querySelector('.log-builder-value') as HTMLInputElement;
        input.dispatchEvent(new Event('focus'));
        input.dispatchEvent(new Event('blur'));
        component.runBuilder();
        settle();

        expect(component.filter.fields[0].value).toBe(' padded ');
    }));

    it('applies only the query builder\'s complete conditions', fakeAsync(() => {
        create(file('a.log'));
        fixture.detectChanges();
        settle();

        component.builder = [
            { column: 'EdgeResponseStatus', op: 'gte', value: '500' },
            { column: '', op: 'eq', value: 'x' },
            { column: 'ClientCountry', op: 'eq', value: '' },
            { column: 'RayID', op: 'exists', value: 'ignored' },
        ];
        component.runBuilder();
        settle();

        expect(component.filter.fields).toEqual([
            { column: 'EdgeResponseStatus', op: 'gte', value: '500' },
            { column: 'RayID', op: 'exists', value: null },
        ]);
        expect(component.builderSqlText).toContain('try_cast("EdgeResponseStatus" AS DOUBLE) >= 500');
    }));

    it('opens the query builder\'s query in the SQL view', fakeAsync(() => {
        create(file('a.log'));
        fixture.detectChanges();
        settle();

        component.openInSql();

        expect(component.view).toBe('sql');
        expect(component.sql).toContain('FROM log');
        expect(storage.set).toHaveBeenCalledWith('log_viewer_view', 'sql');
    }));

    it('opens on the view picked last time', fakeAsync(() => {
        storage.get.mockResolvedValue('table');
        create(file('a.log'));
        fixture.detectChanges();
        settle();

        expect(component.view).toBe('table');
        expect(fixture.nativeElement.querySelector('[data-testid="log-viewer-builder"]')).not.toBeNull();
    }));

    it('runs the SQL view\'s query capped, outside the Angular zone', fakeAsync(() => {
        create(file('a.log'));
        fixture.detectChanges();
        settle();
        store.queries = [];

        void component.execute('SELECT 1;');
        settle();

        expect(store.queries).toEqual([expect.stringMatching(/^SELECT COLUMNS\(\*\)::VARCHAR FROM \(\nSELECT 1\n\) LIMIT 10000$/)]);
    }));

    it('closes the database with the dialog', fakeAsync(() => {
        create(file('a.log'));
        fixture.detectChanges();
        settle();

        fixture.destroy();
        flush();

        expect(store.closed).toBe(true);
    }));
    // The side panel takes room beside the rows; on a narrower viewer the bar stays whatever was chosen.
    it('offers the side panel only on a wide viewer, and keeps the choice', fakeAsync(() => {
        storage.get.mockImplementation((key: string) => Promise.resolve((key === 'log_viewer_view' ? 'table' : undefined) as never));
        create(file('a.log'));
        fixture.detectChanges();
        settle();
        const sideButton = () => fixture.nativeElement.querySelector('[data-testid="log-viewer-side-layout"]') as HTMLElement | null;
        const panel = () => fixture.nativeElement.querySelector('[data-testid="log-viewer-side-panel"]');
        expect(sideButton()).toBeNull();

        component.wide = true;
        fixture.detectChanges();
        sideButton().click();
        fixture.detectChanges();

        expect(panel()).not.toBeNull();
        expect(storage.set).toHaveBeenCalledWith('log_viewer_table_layout', 'side');
        component.wide = false;
        fixture.detectChanges();
        expect(panel()).toBeNull();
        expect(fixture.nativeElement.querySelector('[data-testid="log-viewer-add-filter"]')).not.toBeNull();
    }));

    // A phone has no room for the sidebar beside the rows: it takes their place, and only when asked
    // for. The rows stay laid out, out of sight, so they keep their place and the pages they read.
    it('shows the Events sidebar in place of the rows on a narrow viewer, behind a button', fakeAsync(() => {
        create(file('a.log'));
        fixture.detectChanges();
        settle();
        const query = (id: string) => fixture.nativeElement.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
        const rowsShown = () => getComputedStyle(fixture.nativeElement.querySelector('app-log-rows')).visibility !== 'hidden';
        expect(query('log-viewer-fields')).not.toBeNull();
        expect(rowsShown()).toBe(true);
        expect(query('log-viewer-fields-toggle')).toBeNull();

        component.narrow = true;
        fixture.detectChanges();
        expect(query('log-viewer-fields')).toBeNull();
        expect(rowsShown()).toBe(true);

        query('log-viewer-fields-toggle').click();
        fixture.detectChanges();
        expect(query('log-viewer-fields')).not.toBeNull();
        expect(rowsShown()).toBe(false);
        expect(query('log-viewer-table')).not.toBeNull();
        expect(query('log-viewer-fields-toggle').getAttribute('aria-expanded')).toBe('true');

        // Wide again, both sit side by side whatever the button was left at.
        component.narrow = false;
        fixture.detectChanges();
        expect(query('log-viewer-fields')).not.toBeNull();
        expect(rowsShown()).toBe(true);
    }));

    it('opens on the side panel chosen last time, where there is room for it', fakeAsync(() => {
        storage.get.mockImplementation((key: string) => Promise.resolve((key === 'log_viewer_view' ? 'table' : 'side') as never));
        create(file('a.log'));
        fixture.detectChanges();
        settle();
        component.wide = true;
        fixture.detectChanges();

        expect(fixture.nativeElement.querySelector('[data-testid="log-viewer-side-panel"]')).not.toBeNull();
    }));

    // The bar has no SQL box of its own: a SQL condition is a chip, added and edited in the filter panel.
    it('adds a SQL condition from the filter panel, joins a second to it, and edits it as a chip', fakeAsync(() => {
        create(file('a.log'));
        fixture.detectChanges();
        settle();
        const event = new MouseEvent('click');

        component.openFilter(event);
        component.switchDraft();
        component.draftSql = ' EdgeResponseStatus >= 500 ';
        component.saveDraft();
        settle();
        expect(component.filter.where).toBe('EdgeResponseStatus >= 500');
        const chips = () => Array.from(fixture.nativeElement.querySelectorAll('[data-testid="log-viewer-chip"]'))
            .map((chip: HTMLElement) => chip.textContent.trim());
        expect(chips()).toEqual([expect.stringContaining('SQL EdgeResponseStatus >= 500')]);

        component.openFilter(event);
        component.switchDraft();
        component.draftSql = `ClientCountry = 'de'`;
        component.saveDraft();
        settle();
        // On lines of their own, so a `--` comment ending the first cannot swallow the second.
        const joined = `(EdgeResponseStatus >= 500\n) AND (\nClientCountry = 'de'\n)`;
        expect(component.filter.where).toBe(joined);
        expect(store.queries.some(q => q.includes(joined))).toBe(true);

        component.openWhere(event);
        expect(component.canSwitchDraft).toBe(false);
        component.draftSql = 'EdgeResponseStatus = 404';
        component.saveDraft();
        settle();
        expect(component.filter.where).toBe('EdgeResponseStatus = 404');

        component.removeWhere();
        settle();
        expect(component.filter.where).toBe('');
        expect(chips()).toEqual([]);
    }));

    it('picks levels from the Level menu, and clears them back to all', fakeAsync(() => {
        storage.get.mockResolvedValue('table');
        create(file('a.log'));
        fixture.detectChanges();
        settle();
        const levelButton = fixture.nativeElement.querySelector('[data-testid="log-viewer-levels"]') as HTMLElement;
        expect(levelButton.textContent).toContain('All');

        component.toggleLevel('error');
        component.toggleLevel('warn');
        settle();
        expect(levelButton.textContent).toContain('error, warn');

        component.allLevels();
        settle();
        expect(component.filter.levels).toEqual([]);
        expect(levelButton.textContent).toContain('All');
    }));

    // Rows still being added must not throw the reader back to the top; a new query must.
    it('keeps the reader\'s place while files load, and starts a new query from the top', fakeAsync(() => {
        create(file('a.log'));
        fixture.detectChanges();
        settle();
        expect(component.rowSource.keepPosition).toBe(true);

        component.toggleLevel('error');
        settle();

        expect(component.rowSource.keepPosition).toBe(false);
        expect(component.rowSource.first).toEqual(store.rows);
    }));
    // A batch landing between a filter change and its answer must not carry the old place into the new query.
    it('starts a new query from the top even when a loading refresh answers it', fakeAsync(() => {
        create(file('a.log'));
        fixture.detectChanges();
        settle();

        component.toggleLevel('error');
        void component['refresh'](true);
        settle();

        expect(component.rowSource.keepPosition).toBe(false);
        void component['refresh'](true);
        settle();
        expect(component.rowSource.keepPosition).toBe(true);
    }));

    // A page read for a query since replaced reports nothing; a later read that works clears the report.
    it('shows a failed page read only for the query on screen, and clears it once a read works', fakeAsync(() => {
        create(file('a.log'));
        fixture.detectChanges();
        settle();
        const old = component.rowSource;
        const query = vi.spyOn(store, 'query').mockRejectedValue(new Error('busy'));

        old.read(100, 100).catch(() => undefined);
        settle();
        expect(component.queryError).toBe('busy');

        query.mockReset();
        void old.read(200, 100);
        settle();
        expect(component.queryError).toBe('');

        component.toggleLevel('error');
        settle();
        query.mockRejectedValue(new Error('late'));
        old.read(300, 100).catch(() => undefined);
        settle();
        expect(component.queryError).toBe('');
    }));

    // The side panel edits the condition in place; until Run it is not the one in force.
    it('shows a SQL condition as a chip only once it runs', fakeAsync(() => {
        create(file('a.log'));
        fixture.detectChanges();
        settle();

        component.filter.where = 'EdgeResponseStatus >= 500';
        expect(component.appliedWhere).toBe('');

        component.runBuilder();
        settle();
        expect(component.appliedWhere).toBe('EdgeResponseStatus >= 500');
    }));
    // A folder of many files opens on its newest hour; a wider range reads only the files it adds.
    it('opens a large folder on its newest hour and loads more for a wider range', fakeAsync(() => {
        const batches = Array.from({ length: DEFAULT_MAX_FILES + 5 }, (_, i) => batch(i * 5)).map(logFile);
        source.find.mockReturnValue(of(batches));
        create(FOLDER);
        fixture.detectChanges();
        settle();

        const first = vi.mocked(source.read).mock.calls.length;
        expect(first).toBeGreaterThanOrEqual(12);
        expect(first).toBeLessThanOrEqual(13);
        expect(component.timeLabel).toBe('Last hour');
        expect(component.notLoaded).toBe(batches.length - first);
        expect(component.coverage['Last hour']).toEqual({ files: first, needs: 0 });
        expect(component.coverage['Last 24 hours'].needs).toBe(batches.length - first);
        expect(component.unloaded.files).toBe(batches.length - first);

        component.applyPreset(component.presets.find(p => p.label === 'Last 24 hours'));
        settle();

        expect(vi.mocked(source.read).mock.calls.length).toBe(batches.length);
        expect(new Set(vi.mocked(source.read).mock.calls.map(([, item]) => item.id)).size).toBe(batches.length);
        expect(component.notLoaded).toBe(0);
        expect(component.unloaded).toBeUndefined();
        expect(store.added.length).toBeGreaterThan(1);
        expect(component.filesLabel).toBe(`${batches.length} files`);
    }));

    // The open read the cap's worth of files nothing places: a preset reads no more, Everything here the rest.
    it('reads no more untimed files for a preset once the open read the cap', fakeAsync(() => {
        const files = Array.from({ length: DEFAULT_MAX_FILES + 5 }, (_, i) => logFile(file(`app-${i}.log`)));
        source.find.mockReturnValue(of(files));
        create(FOLDER);
        fixture.detectChanges();
        settle();
        expect(component.notLoaded).toBe(5);

        component.applyPreset(component.presets.find(p => p.label === 'Last hour'));
        settle();
        expect(component.notLoaded).toBe(5);

        component.applyPreset(null);
        settle();
        expect(component.notLoaded).toBe(0);
        expect(vi.mocked(source.read).mock.calls.length).toBe(files.length);
    }));

    // Copied in one go, a folder's upload times say nothing of its events: it opens on everything, says so,
    // and of what it cannot place reads the current file of each rotation first.
    it('opens a folder uploaded in one go on everything, and says its files carry no time', fakeAsync(() => {
        const uploaded = new Date(Date.UTC(2026, 9, 20, 9)).toISOString();
        const items = Array.from({ length: 103 }, (_, i) => [`s${i}.log`, `s${i}.log.1`]).flat()
            .map(name => ({ ...file(name), lastModified: uploaded }));
        source.find.mockReturnValue(of(items.map(logFile)));
        store.span = { lo: String(Date.UTC(2026, 9, 1)), hi: String(Date.UTC(2026, 9, 2)) };
        create(FOLDER);
        fixture.detectChanges();
        settle();

        expect(component.timeLabel).toBe('All time');
        const read = vi.mocked(source.read).mock.calls.map(([, item]) => item.name);
        expect(read.length).toBe(DEFAULT_MAX_FILES);
        expect(read.filter(name => name.endsWith('.log')).length).toBe(103);
        expect(component.untimed).toBe(items.length - DEFAULT_MAX_FILES);

        fixture.nativeElement.querySelector('[data-testid="log-viewer-time-range"]').click();
        fixture.detectChanges();
        tick(500);
        expect(document.querySelector('[data-testid="log-viewer-untimed"]')?.textContent).toContain('6 files have no time until loaded');
        flush();
    }));

    // A dated file's span ends on its last millisecond, so "Last hour" counted back from it must not reach the hour before.
    it('counts a preset back from just after the newest file', fakeAsync(() => {
        source.find.mockReturnValue(of(['app-2026-10-20T13.log', 'app-2026-10-20T14.log'].map(name => logFile(file(name)))));
        create(FOLDER);
        fixture.detectChanges();
        settle();

        expect(component.coverage['Last hour'].files).toBe(1);
        expect(component.coverage['Last 6 hours'].files).toBe(2);
    }));

    // A bulk copy that arrives after the folder opened says as little by its upload times as one there from the start.
    it('distrusts the upload times of a bulk copy that arrives later', fakeAsync(() => {
        const at = (name: string, hour: number) => ({ ...file(name), lastModified: new Date(Date.UTC(2026, 9, 20, hour)).toISOString() });
        const old = [at('a.log', 1), at('b.log', 5), at('c.log', 9)];
        const copied = Array.from({ length: 20 }, (_, i) => at(`copy-${i}.log`, 12));
        const later = at('later.log', 20);
        source.find.mockReturnValueOnce(of(old.map(logFile))).mockReturnValueOnce(of([...old, ...copied].map(logFile))).mockReturnValueOnce(of([...old, ...copied, later].map(logFile)));
        create(FOLDER);
        fixture.detectChanges();
        settle();
        expect(component.untimed).toBe(0);

        component.checkForNew();
        settle();
        expect(component.newFiles.length).toBe(20);
        expect(component.untimed).toBe(20);

        // Once copied, a folder stays so: a file that arrives alone later is no clue either.
        component.checkForNew();
        settle();
        expect(component.untimed).toBe(21);
    }));

    // A range reads the placed files it covers and at most 200 of those nothing places, as the open does:
    // in a folder copied in one go, "Last hour" would otherwise read every file.
    it('reads untimed files for ranges up to the cap in all, not per click', fakeAsync(() => {
        const timed = Array.from({ length: 250 }, (_, i) => logFile(batch(i * 5)));
        const untimed = Array.from({ length: 250 }, (_, i) => logFile(file(`app-${i}.log`)));
        source.find.mockReturnValue(of([...timed, ...untimed]));
        store.span = { lo: String(Date.UTC(2026, 9, 19)), hi: String(Date.UTC(2026, 9, 20)) };
        create(FOLDER);
        fixture.detectChanges();
        settle();
        const readUntimed = () => vi.mocked(source.read).mock.calls.filter(([, item]) => item.name.startsWith('app-')).length;
        expect(readUntimed()).toBeLessThan(DEFAULT_MAX_FILES);

        component.applyPreset(component.presets.find(p => p.label === 'Last 6 hours'));
        settle();
        expect(readUntimed()).toBe(DEFAULT_MAX_FILES);

        component.applyPreset(component.presets.find(p => p.label === 'Last 24 hours'));
        settle();
        expect(readUntimed()).toBe(DEFAULT_MAX_FILES);
        expect(component.coverage['Last 24 hours'].needs).toBe(0);

        component.applyPreset(null);
        settle();
        expect(readUntimed()).toBe(untimed.length);
        expect(component.notLoaded).toBe(0);
    }));

    // Once a file loads, its own rows say when it was; ranges count it by them.
    it('places loaded files by the events they hold', fakeAsync(() => {
        source.find.mockReturnValue(of([file('a.log'), file('b.log')].map(logFile)));
        store.fileSpans = [
            { file: 'logs/a.log', lo: String(Date.UTC(2026, 9, 20, 10)), hi: String(Date.UTC(2026, 9, 20, 10, 30)) },
            { file: 'logs/b.log', lo: String(Date.UTC(2026, 9, 20, 12)), hi: String(Date.UTC(2026, 9, 20, 12, 30)) },
        ];
        create(FOLDER);
        fixture.detectChanges();
        settle();

        expect(component.found.map(f => f.placedBy)).toEqual(['contents', 'contents']);
        expect(component.coverage['Last hour']).toEqual({ files: 1, needs: 0 });
        expect(component.coverage['Last 6 hours']).toEqual({ files: 2, needs: 0 });
        expect(component.untimed).toBe(0);
    }));

    // `_file` has no index: a span query per batch would rescan every row loaded so far.
    it('reads the loaded files\' spans once per load, not once per batch', fakeAsync(() => {
        source.find.mockReturnValue(of(Array.from({ length: 20 }, (_, i) => logFile(file(`app-${i}.log`)))));
        create(FOLDER);
        fixture.detectChanges();
        settle();

        expect(store.added.length).toBeGreaterThan(1);
        const spanQueries = store.queries.filter(sql => sql.startsWith(SPANS_SQL));
        expect(spanQueries.length).toBe(1);
        expect(spanQueries[0]).toContain(`'logs/app-19.log'`);
    }));

    it('clears a failed listing once the folder lists again', fakeAsync(() => {
        const files = [batch(0)].map(logFile);
        source.find.mockReturnValueOnce(of(files)).mockReturnValueOnce(throwError(() => new Error('offline'))).mockReturnValueOnce(of(files));
        create(FOLDER);
        fixture.detectChanges();
        settle();

        component.checkForNew();
        settle();
        expect(component.listError).toContain('offline');
        component.removeWhere();
        settle();
        expect(component.listError).toContain('offline');

        component.checkForNew();
        settle();
        expect(component.listError).toBe('');
    }));

    it('loads every file when the filters are cleared', fakeAsync(() => {
        const batches = Array.from({ length: DEFAULT_MAX_FILES + 5 }, (_, i) => batch(i * 5)).map(logFile);
        source.find.mockReturnValue(of(batches));
        create(FOLDER);
        fixture.detectChanges();
        settle();
        expect(component.notLoaded).toBeGreaterThan(0);

        component.clearFilters();
        settle();

        expect(component.timeLabel).toBe('All time');
        expect(component.notLoaded).toBe(0);
        expect(vi.mocked(source.read).mock.calls.length).toBe(batches.length);
    }));

    it('offers the files a new listing finds, and reads only those', fakeAsync(() => {
        const old = [batch(0), batch(5), batch(10)].map(logFile);
        const arrived = [batch(15), batch(20)].map(logFile);
        source.find.mockReturnValueOnce(of(old)).mockReturnValueOnce(of([...old, ...arrived]));
        create(FOLDER);
        fixture.detectChanges();
        settle();
        expect(source.read).toHaveBeenCalledTimes(3);

        component.checkForNew();
        settle();
        expect(component.newFiles).toEqual(arrived);
        expect(fixture.nativeElement.querySelector('[data-testid="log-viewer-new-files"]').textContent).toContain('2 new files');
        expect(source.read).toHaveBeenCalledTimes(3);

        component.loadNewFiles();
        settle();
        expect(source.read).toHaveBeenCalledTimes(5);
        expect(vi.mocked(source.read).mock.calls.slice(3).map(([, item]) => item.id)).toEqual(arrived.map(f => f.item.id));
        expect(component.newFiles).toEqual([]);
        expect(component.filesLabel).toBe('5 files');
    }));

    // Follow is `tail -f` for a folder: it lists the folder every minute and loads what arrived.
    it('follows a folder, loading new files every minute until switched off', fakeAsync(() => {
        const listings = [[batch(0)], [batch(0), batch(5)], [batch(0), batch(5), batch(10)], [batch(0), batch(5), batch(10), batch(15)]]
            .map(items => items.map(logFile));
        listings.forEach(listing => source.find.mockReturnValueOnce(of(listing)));
        create(FOLDER);
        fixture.detectChanges();
        settle();

        // Not settle(), which would discard the minute's timer this is about.
        const step = (ms: number) => {
            tick(ms);
            fixture.detectChanges();
        };
        component.setFollow(true);
        step(2000);
        expect(source.find).toHaveBeenCalledTimes(2);
        expect(source.read).toHaveBeenCalledTimes(2);

        step(FOLLOW_MS);
        expect(source.find).toHaveBeenCalledTimes(3);
        expect(source.read).toHaveBeenCalledTimes(3);
        expect(component.newFiles).toEqual([]);

        component.setFollow(false);
        step(FOLLOW_MS);
        expect(source.find).toHaveBeenCalledTimes(3);
        discardPeriodicTasks();
    }));

    // New files a check found and a wider range then loaded are no longer offered as new.
    it('stops offering new files once another load has read them', fakeAsync(() => {
        const old = [batch(0), batch(5)].map(logFile);
        const arrived = [batch(10)].map(logFile);
        source.find.mockReturnValueOnce(of(old)).mockReturnValueOnce(of([...old, ...arrived]));
        create(FOLDER);
        fixture.detectChanges();
        settle();
        component.checkForNew();
        settle();
        expect(component.newFiles.length).toBe(1);

        component.loadUnloaded();
        settle();
        expect(component.newFiles).toEqual([]);
        component.loadNewFiles();
        settle();
        expect(source.read).toHaveBeenCalledTimes(3);
    }));

    // Stop keeps what is loaded; the files it left unread are loaded by the next range that covers them.
    it('hands the files Stop left unread back, for a later load to read', fakeAsync(() => {
        let finish: () => void;
        vi.spyOn(store, 'add').mockImplementation(async (format: LogFormat) => {
            await new Promise<void>(resolve => finish = resolve);
            store.loadedFormat = format;
            store.schema = store.addSchema;
            return [];
        });
        source.find.mockReturnValue(of(Array.from({ length: 20 }, (_, i) => batch(i * 5)).map(logFile)));
        create(FOLDER);
        fixture.detectChanges();
        tick(100);

        component.cancelLoading();
        finish();
        settle();
        const kept = component.done;
        expect(component.notLoaded).toBe(20 - kept);

        (store.add as Mock).mockImplementation(async () => []);
        component.loadUnloaded();
        settle();
        expect(component.notLoaded).toBe(0);
    }));

    // Files Stop hands back give back their share of the untimed cap, or no range could read them again.
    it('gives Stop\'s unread untimed files back to the ranges', fakeAsync(() => {
        let finish: () => void;
        vi.spyOn(store, 'add').mockImplementation(async (format: LogFormat) => {
            await new Promise<void>(resolve => finish = resolve);
            store.loadedFormat = format;
            store.schema = store.addSchema;
            return [];
        });
        source.find.mockReturnValue(of(Array.from({ length: DEFAULT_MAX_FILES + 5 }, (_, i) => logFile(file(`app-${i}.log`)))));
        create(FOLDER);
        fixture.detectChanges();
        tick(100);

        component.cancelLoading();
        finish();
        settle();
        expect(component.notLoaded).toBeGreaterThan(5);

        (store.add as Mock).mockImplementation(async () => []);
        component.applyPreset(component.presets.find(p => p.label === 'Last hour'));
        settle();
        expect(component.notLoaded).toBe(5);
    }));

    // A broken file is set aside, not read again by every wider range; Retry reads it again.
    it('sets a file that failed aside until Retry reads it again', fakeAsync(() => {
        let fail = true;
        source.find.mockReturnValue(of([batch(0), batch(5)].map(logFile)));
        source.read.mockImplementation((_, item) => fail && item.name.startsWith('20261019T000000Z')
            ? throwError(() => new Error('Slow down'))
            : of(bytes('{"a":1}')) as Observable<Uint8Array>);
        create(FOLDER);
        fixture.detectChanges();
        settle();
        expect(component.filesLabel).toBe('1 of 2 files');
        expect(component.unloaded).toBeUndefined();
        expect(component.canRetry).toBe(true);

        component.loadUnloaded();
        settle();
        expect(source.read).toHaveBeenCalledTimes(2);
        expect(component.failed.length).toBe(1);

        fail = false;
        fixture.nativeElement.querySelector('[data-testid="log-viewer-retry"]').click();
        settle();
        expect(source.read).toHaveBeenCalledTimes(3);
        expect(component.failed).toEqual([]);
        expect(component.filesLabel).toBe('2 files');
        expect(component.canRetry).toBe(false);
    }));

    // A Follow tick or a wider range while Stop settles must not be taken apart by it.
    it('starts a load asked for while Stop settles once it has', fakeAsync(() => {
        let finish: () => void;
        const add = vi.spyOn(store, 'add').mockImplementation(async (format: LogFormat) => {
            await new Promise<void>(resolve => finish = resolve);
            store.loadedFormat = format;
            store.schema = store.addSchema;
            return [];
        });
        const files = Array.from({ length: 20 }, (_, i) => batch(i * 5)).map(logFile);
        const arrived = [batch(100)].map(logFile);
        source.find.mockReturnValueOnce(of(files)).mockReturnValueOnce(of([...files, ...arrived]));
        create(FOLDER);
        fixture.detectChanges();
        tick(100);

        component.cancelLoading();
        component.checkForNew();
        component.loadNewFiles();
        component.applyPreset(null);
        add.mockImplementation(async (format: LogFormat) => {
            store.loadedFormat = format;
            return [];
        });
        finish();
        settle();

        const reads = vi.mocked(source.read).mock.calls.map(([, item]) => item.id);
        expect(reads).toContain(arrived[0].item.id);
        expect(new Set(reads).size).toBe(reads.length);
        expect(component.phase).toBe('ready');
        expect(component.notLoaded).toBe(files.length + 1 - component.done);
    }));

    it('stops following when the viewer fails', fakeAsync(() => {
        engine.open.mockRejectedValue(new Error('The log engine did not start.'));
        source.find.mockReturnValue(of([batch(0)].map(logFile)));
        create(FOLDER);
        fixture.detectChanges();
        component.setFollow(true);
        settle();

        expect(component.phase).toBe('failed');
        expect(component.following).toBe(false);
        const listings = vi.mocked(source.find).mock.calls.length;
        tick(FOLLOW_MS);
        expect(vi.mocked(source.find).mock.calls.length).toBe(listings);
        discardPeriodicTasks();
    }));

    // A rotated log's current file is often empty: the newest hour may hold nothing to load.
    it('loads older files when the newest ones hold nothing', fakeAsync(() => {
        const files = Array.from({ length: DEFAULT_MAX_FILES + 30 }, (_, i) => batch(i * 5)).map(logFile);
        const newest = new Set(selectNewest(files));
        source.find.mockReturnValue(of(files));
        source.read.mockImplementation((_, item) => of(bytes(newest.has(item.id) ? '' : '{"a":1}')));
        create(FOLDER);
        fixture.detectChanges();
        settle();

        expect(component.phase).toBe('ready');
        expect(vi.mocked(source.read).mock.calls.length).toBeGreaterThan(newest.size);
    }));

    it('offers Retry when every file failed', fakeAsync(() => {
        let fail = true;
        source.find.mockReturnValue(of([batch(0), batch(5)].map(logFile)));
        source.read.mockImplementation(() => fail ? throwError(() => new Error('Slow down')) : of(bytes('{"a":1}')) as Observable<Uint8Array>);
        create(FOLDER);
        fixture.detectChanges();
        settle();
        expect(component.phase).toBe('failed');

        fail = false;
        fixture.nativeElement.querySelector('[data-testid="log-viewer-retry"]').click();
        settle();
        expect(component.phase).toBe('ready');
        expect(component.filesLabel).toBe('2 files');
    }));

    it('counts a single file once after a retry', fakeAsync(() => {
        let fail = true;
        source.read.mockImplementation(() => fail ? throwError(() => new Error('Slow down')) : of(bytes('{"a":1}')) as Observable<Uint8Array>);
        create(file('a.log'));
        fixture.detectChanges();
        settle();
        expect(component.phase).toBe('failed');

        fail = false;
        component.retryFailed();
        settle();
        expect(component.phase).toBe('ready');
        expect(component.filesLabel).toBe('1 file');
    }));

    it('loads the files a histogram bar covers before zooming in', fakeAsync(() => {
        const batches = Array.from({ length: DEFAULT_MAX_FILES + 5 }, (_, i) => batch(i * 5)).map(logFile);
        source.find.mockReturnValue(of(batches));
        create(FOLDER);
        fixture.detectChanges();
        settle();
        const reads = vi.mocked(source.read).mock.calls.length;
        component.barSize = 300_000;

        component.zoomTo({ bucket: Date.UTC(2026, 9, 19), total: 1, errors: 0, warnings: 0 } as never);
        settle();
        expect(vi.mocked(source.read).mock.calls.length).toBeGreaterThan(reads);
        const read = vi.mocked(source.read).mock.calls.map(([, item]) => item.id);
        expect(read).toContain(batches[0].item.id);
        expect(read).not.toContain(batches[1].item.id);
    }));

    it('sets aside a file the database would not take, for Retry', fakeAsync(() => {
        source.find.mockReturnValue(of([file('a.log'), file('b.log')].map(logFile)));
        store.failures = [{ name: 'logs/b.log', error: 'Invalid Input Error' }];
        create(FOLDER);
        fixture.detectChanges();
        settle();

        expect(component.filesLabel).toBe('1 of 2 files');
        store.failures = [];
        component.retryFailed();
        settle();
        expect(vi.mocked(source.read).mock.calls.map(([, item]) => item.name)).toEqual(['a.log', 'b.log', 'b.log']);
        expect(component.filesLabel).toBe('2 files');
    }));
});
