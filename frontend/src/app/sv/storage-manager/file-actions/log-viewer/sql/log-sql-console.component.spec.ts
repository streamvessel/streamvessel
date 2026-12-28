import { NgZone } from '@angular/core';
import { fakeAsync, flush, TestBed } from '@angular/core/testing';
import { KeyValueStorage } from '../../../../../service/runtime/key-value-storage';
import { FakeKeyValueStorage } from '../../../../../service/runtime/testing/fake-key-value-storage';
import { LogSqlConsoleComponent, sqlName, SQL_ROW_LIMIT, toCsv } from './log-sql-console.component';

// The class alone: its template is a Monaco editor, which the e2e suite drives for real.
describe('LogSqlConsoleComponent', () => {
    let sqlConsole: LogSqlConsoleComponent;

    beforeEach(() => {
        // In an injection context: the editor's first theme is the app's scheme.
        TestBed.configureTestingModule({ providers: [{ provide: KeyValueStorage, useValue: new FakeKeyValueStorage() }] });
        sqlConsole = TestBed.runInInjectionContext(() => new LogSqlConsoleComponent(new NgZone({ enableLongStackTrace: false })));
    });

    it('runs the query and keeps it in the recent list, newest first and once', fakeAsync(() => {
        sqlConsole.execute = vi.fn().mockResolvedValue({ columns: ['n'], rows: [{ n: '1' }] });
        sqlConsole.sql = 'select 1';
        void sqlConsole.run();
        flush();
        sqlConsole.sql = 'select 2';
        void sqlConsole.run();
        flush();
        sqlConsole.sql = 'select 1';
        void sqlConsole.run();
        flush();

        expect(sqlConsole.result.rows).toEqual([{ n: '1' }]);
        expect(sqlConsole.history).toEqual(['select 1', 'select 2']);
        expect(sqlConsole.running).toBe(false);
    }));

    it('shows the error instead of the result', fakeAsync(() => {
        sqlConsole.execute = vi.fn().mockRejectedValue(new Error('Binder Error: no such column'));
        sqlConsole.sql = 'select nope from log';
        void sqlConsole.run();
        flush();

        expect(sqlConsole.error).toContain('no such column');
        expect(sqlConsole.running).toBe(false);
    }));

    it('runs an example as soon as it is picked', fakeAsync(() => {
        const execute = vi.fn().mockResolvedValue({ columns: [], rows: [] });
        sqlConsole.execute = execute;
        const emitted: string[] = [];
        sqlConsole.sqlChange.subscribe(sql => emitted.push(sql));

        sqlConsole.useQuery('SELECT 2');
        flush();

        expect(emitted).toEqual(['SELECT 2']);
        expect(execute).toHaveBeenCalledWith('SELECT 2');
    }));

    it('says when the result was cut at the limit', () => {
        sqlConsole.result = { columns: ['n'], rows: Array.from({ length: SQL_ROW_LIMIT }, () => ({ n: '1' })) };

        expect(sqlConsole.limitReached).toBe(true);
    });

    it('appends a column name to the query while the editor is not up', () => {
        sqlConsole.sql = 'SELECT';
        sqlConsole.insertColumn('Client IP');

        expect(sqlConsole.sql).toBe('SELECT "Client IP"');
    });

    // A text log has no columns of its own but the line, which the schema handed in leaves out.
    it('lists the line among the derived columns of a text log only', () => {
        sqlConsole.format = 'text';
        sqlConsole.ngOnChanges();
        expect(sqlConsole.derived.map(d => d.name)).toEqual(['_line', '_ts', '_level', '_file']);

        sqlConsole.format = 'json';
        sqlConsole.ngOnChanges();
        expect(sqlConsole.derived.map(d => d.name)).not.toContain('_line');
    });

    it('leaves plain names bare and quotes the rest', () => {
        expect(sqlName('EdgeResponseStatus')).toBe('EdgeResponseStatus');
        expect(sqlName('order')).toBe('"order"');
        expect(sqlName('a"b')).toBe('"a""b"');
    });

    it('writes CSV with quotes only where a value needs them', () => {
        expect(toCsv(['a', 'b'], [{ a: 'x,y', b: null }, { a: 'say "hi"', b: '2' }]))
            .toBe('a,b\r\n"x,y",\r\n"say ""hi""",2');
    });
});
