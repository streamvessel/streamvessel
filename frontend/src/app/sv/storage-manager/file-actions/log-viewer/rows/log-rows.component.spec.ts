import { NgZone, SimpleChange } from '@angular/core';
import { ComponentFixture, fakeAsync, flush, TestBed, tick } from '@angular/core/testing';
import { ListRange } from '@angular/cdk/collections';
import { ScrollingModule } from '@angular/cdk/scrolling';
import { ScrollingModule as ExperimentalScrollingModule } from '@angular/cdk-experimental/scrolling';
import { Subject } from 'rxjs';
import { LogRow, LogRowData, LogRowsComponent, LogRowSource, ROWS_PAGE } from './log-rows.component';

function rows(from: number, count: number): LogRow[] {
    return Array.from({ length: count }, (_, i) => ({
        _row: String(from + i), _ts: `2026-10-19 12:00:${String((from + i) % 60).padStart(2, '0')}.000`, _level: 'info',
        Path: `/p/${from + i}`,
    }));
}

function source(count: number, keepPosition = false): LogRowSource & {
    reads: [
        number,
        number
    ][];
} {
    const reads: [
        number,
        number
    ][] = [];
    return {
        count, keepPosition, reads,
        first: rows(0, Math.min(count, ROWS_PAGE)),
        read: (offset, limit) => {
            reads.push([offset, limit]);
            return Promise.resolve(rows(offset, Math.min(limit, count - offset)));
        },
    };
}

describe('LogRowData', () => {
    const zone = { run: (work: () => void) => work() } as NgZone;
    let data: LogRowData;
    let view: Subject<ListRange>;
    let latest: (LogRow | undefined)[];

    beforeEach(() => {
        data = new LogRowData();
        view = new Subject<ListRange>();
        data.connect({ viewChange: view }).subscribe(list => latest = list);
    });

    it('holds a slot per row, the first page filled, and reads only the pages a range reaches', fakeAsync(() => {
        const rows250 = source(250);
        data.reset(rows250, zone);
        expect(latest.length).toBe(250);
        expect(latest[99]?.['_row']).toBe('99');
        expect(latest[100]).toBeUndefined();

        view.next({ start: 0, end: 60 });
        expect(rows250.reads).toEqual([]);

        view.next({ start: 150, end: 220 });
        flush();
        expect(rows250.reads).toEqual([[100, 100], [200, 100]]);
        expect(latest[249]?.['_row']).toBe('249');

        // Scrolled back over them: read once, kept.
        view.next({ start: 120, end: 180 });
        flush();
        expect(rows250.reads.length).toBe(2);
    }));

    it('asks for a page once while it is on its way', fakeAsync(() => {
        const rows300 = source(300);
        data.reset(rows300, zone);
        view.next({ start: 100, end: 150 });
        view.next({ start: 110, end: 160 });
        flush();

        expect(rows300.reads).toEqual([[100, 100]]);
    }));

    // A page of the query before a new filter must not land in the new one's slots.
    it('drops a page read for a query since replaced', fakeAsync(() => {
        let answer: (rows: LogRow[]) => void;
        const old = { ...source(300), read: () => new Promise<LogRow[]>(resolve => answer = resolve) };
        data.reset(old, zone);
        view.next({ start: 200, end: 250 });

        data.reset(source(300), zone);
        answer(rows(1000, 100));
        flush();

        expect(latest[200]?.['_row']).not.toBe('1000');
    }));

    // Rows added while files load: the rows read stay on screen until their pages are read again.
    it('keeps the rows already read for the same query, and reads their pages again', fakeAsync(() => {
        data.reset(source(300), zone);
        view.next({ start: 150, end: 220 });
        flush();
        const more = source(320, true);
        more.read = (offset, limit) => {
            more.reads.push([offset, limit]);
            return new Promise(() => undefined);
        };

        data.reset(more, zone);

        expect(latest.length).toBe(320);
        expect(latest[150]?.['_row']).toBe('150');
        expect(more.reads).toEqual([[100, 100], [200, 100]]);
    }));

    it('asks again for a page whose read failed', fakeAsync(() => {
        let fail = true;
        const flaky = source(300);
        const read = flaky.read;
        flaky.read = (offset, limit) => fail ? Promise.reject(new Error('busy')) : read(offset, limit);
        data.reset(flaky, zone);
        view.next({ start: 200, end: 250 });
        flush();
        expect(latest[200]).toBeUndefined();

        fail = false;
        view.next({ start: 201, end: 251 });
        flush();
        expect(latest[200]?.['_row']).toBe('200');
    }));
});

describe('LogRowsComponent', () => {
    let fixture: ComponentFixture<LogRowsComponent>;
    let component: LogRowsComponent;

    beforeEach(() => {
        TestBed.configureTestingModule({
            declarations: [LogRowsComponent],
            imports: [ScrollingModule, ExperimentalScrollingModule],
        });
        fixture = TestBed.createComponent(LogRowsComponent);
        component = fixture.componentInstance;
        fixture.nativeElement.style.height = '400px';
        component.ts = '_ts';
        component.level = '_level';
    });

    function show(next: LogRowSource): void {
        component.source = next;
        component.ngOnChanges({ source: { currentValue: next, previousValue: undefined, firstChange: false, isFirstChange: () => false } });
        fixture.detectChanges();
        tick(50);
        fixture.detectChanges();
    }

    it('draws only the rows that fit, not every row of the query', fakeAsync(() => {
        component.columns = ['Path'];
        fixture.detectChanges();
        show(source(5000));

        const drawn = fixture.nativeElement.querySelectorAll('[data-testid="log-viewer-row"]').length;
        expect(drawn).toBeGreaterThan(5);
        expect(drawn).toBeLessThan(ROWS_PAGE);
        flush();
    }));

    // Columns that jumped to each page's longest value would move under the reader while scrolling.
    it('sizes a column from the first rows of a query and keeps that width', fakeAsync(() => {
        component.columns = ['Path'];
        fixture.detectChanges();
        show(source(10));
        const grid = component.grid;

        show({ ...source(10), first: [{ _row: '0', _ts: '', _level: '', Path: '/a/much/longer/path/than/before/' }] });

        expect(component.grid).toBe(grid);
        flush();
    }));

    // A forwarded console line was cut at 48 characters with half the row empty.
    it('lets the line column take the room left wherever it is shown', fakeAsync(() => {
        component.columns = ['message', 'Path'];
        component.line = 'message';
        fixture.detectChanges();
        show(source(10));

        expect(component.grid).toMatch(/ minmax\(\d+px, 1fr\) \d+px$/);
        flush();
    }));

    // A later batch can bring the message field, which then takes the room from the column that had it.
    it('lays the columns out again when the line column changes', fakeAsync(() => {
        component.columns = ['message', 'Path'];
        fixture.detectChanges();
        show(source(10));

        component.line = 'message';
        component.ngOnChanges({ line: new SimpleChange('', 'message', false) });

        expect(component.grid).toMatch(/ minmax\(\d+px, 1fr\) \d+px$/);
        flush();
    }));

    it('folds the open rows of a query away when a new one starts, and keeps them while rows are added', fakeAsync(() => {
        component.columns = ['Path'];
        fixture.detectChanges();
        show(source(10));
        const first = component.source.first[0];
        component.toggle(first);
        expect(component.isOpen(first)).toBe(true);

        show(source(12, true));
        expect(component.isOpen(first)).toBe(true);

        show(source(3));
        expect(component.isOpen(first)).toBe(false);
        flush();
    }));
});
