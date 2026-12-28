import { Component, EventEmitter, Input, NgZone, OnChanges, OnDestroy, Output, inject, ChangeDetectionStrategy } from '@angular/core';
import { ColorSchemeService, monacoTheme } from '../../../../../service/color-scheme.service';
import type { editor, IDisposable, languages, Position } from 'monaco-editor';
import { messageOf, QueryResult } from '../log-database';
import { ExampleQuery, FILE, ident, LEVEL, LINE, LogColumn, LogFormat, TS, VIEW } from '../log-sql';

/** Rows the console keeps of a result; the table pages through them. */
export const SQL_ROW_LIMIT = 10_000;
const HISTORY = 20;

/** Words a column named like one has to be quoted as, the ones a log is likeliest to use. */
const KEYWORDS = new Set(['all', 'and', 'as', 'by', 'case', 'cast', 'check', 'column', 'default', 'desc', 'end',
    'from', 'group', 'having', 'in', 'is', 'join', 'limit', 'not', 'null', 'offset', 'on', 'or', 'order',
    'select', 'table', 'then', 'to', 'union', 'user', 'using', 'when', 'where', 'window', 'with']);

/** A name as it reads best in a query: bare when it can be, quoted when it must be. */
export function sqlName(name: string): string {
    return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && !KEYWORDS.has(name.toLowerCase()) ? name : ident(name);
}

function csvCell(value: string | null): string {
    if (value === null) { return ''; }
    return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

export function toCsv(columns: string[], rows: Record<string, string | null>[]): string {
    return [columns.map(csvCell).join(','), ...rows.map(row => columns.map(c => csvCell(row[c])).join(','))].join('\r\n');
}

/** The Monaco global the editor module loads; only its key codes and language registry are used. */
interface MonacoGlobal {
    KeyMod: { CtrlCmd: number };
    KeyCode: { Enter: number };
    languages: {
        registerCompletionItemProvider(language: string, provider: languages.CompletionItemProvider): IDisposable;
        CompletionItemKind: { Field: number; Class: number; Snippet: number };
    };
}

/**
 * The SQL tab: an editor over the loaded logs with the table's columns beside it, example queries,
 * the queries run so far, and a result that pages and downloads as CSV.
 */
@Component({
    selector: 'app-log-sql-console',
    templateUrl: './log-sql-console.component.html',
    styleUrls: ['./log-sql-console.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false,
})
export class LogSqlConsoleComponent implements OnChanges, OnDestroy {

    @Input() schema: LogColumn[] = [];
    /** A text log's one column of its own is the line, which the schema leaves out. */
    @Input() format: LogFormat = 'json';
    @Input() examples: ExampleQuery[] = [];
    @Input() sql = '';
    @Output() sqlChange = new EventEmitter<string>();
    /** Runs a statement on the logs; the console caps and pages what comes back. */
    @Input() execute: (sql: string) => Promise<QueryResult>;
    /** A phone's console: the editor across, the schema above it only when asked for. */
    @Input() compact = false;
    schemaOpen = false;

    /** The selects in the bar: the viewer's compact size on a phone. */
    get selectClass(): string {
        return this.compact ? 'log-ctl' : 'p-inputtext-sm';
    }

    readonly view = VIEW;
    private readonly colorScheme = inject(ColorSchemeService);
    readonly editorOptions: editor.IStandaloneEditorConstructionOptions = {
        language: 'sql',
        theme: monacoTheme(this.colorScheme.dark),
        automaticLayout: true,
        minimap: { enabled: false },
        lineNumbers: 'on',
        scrollBeyondLastLine: false,
        wordWrap: 'on',
        fontSize: 13,
        renderLineHighlight: 'none',
        fixedOverflowWidgets: true,
    };

    /** The columns the view adds, described for the panel: the line too, for a text log. */
    derived: { name: string; note: string }[] = [];
    columnFilter = '';
    running = false;
    error = '';
    result?: QueryResult;
    elapsedMs = 0;
    history: string[] = [];

    private editor?: editor.IStandaloneCodeEditor;
    private completions?: IDisposable;

    constructor(private zone: NgZone) {
    }

    ngOnDestroy(): void {
        this.completions?.dispose();
    }

    get columns(): LogColumn[] {
        const needle = this.columnFilter.trim().toLowerCase();
        return needle ? this.schema.filter(c => c.name.toLowerCase().includes(needle)) : this.schema;
    }

    ngOnChanges(): void {
        this.derived = [
            ...(this.format === 'text' ? [{ name: LINE, note: 'the log line' }] : []),
            { name: TS, note: 'time, UTC' },
            { name: LEVEL, note: 'error, warn, info, debug' },
            { name: FILE, note: 'source file' },
        ];
    }

    onEditorInit(instance: editor.IStandaloneCodeEditor): void {
        this.editor = instance;
        this.colorScheme.applyToMonaco();
        const monaco = (window as unknown as { monaco?: MonacoGlobal }).monaco;
        if (!monaco) { return; }
        instance.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => this.zone.run(() => void this.run()));
        // Registered per language, so it answers only in this console's own editor.
        this.completions?.dispose();
        this.completions = monaco.languages.registerCompletionItemProvider('sql', {
            provideCompletionItems: (model: editor.ITextModel, position: Position) => {
                if (model !== instance.getModel()) { return { suggestions: [] }; }
                const word = model.getWordUntilPosition(position);
                const range = {
                    startLineNumber: position.lineNumber, endLineNumber: position.lineNumber,
                    startColumn: word.startColumn, endColumn: word.endColumn,
                };
                const kinds = monaco.languages.CompletionItemKind;
                const names = [...new Set([...this.schema.map(c => c.name), ...this.derived.map(d => d.name)])];
                return {
                    suggestions: [
                        { label: VIEW, kind: kinds.Class, insertText: VIEW, range, detail: 'the loaded logs' },
                        ...names.map(name => ({
                            label: name, kind: kinds.Field, insertText: sqlName(name), range,
                            detail: this.schema.find(c => c.name === name)?.type ?? '',
                        })),
                    ],
                };
            },
        });
    }

    onSqlChange(sql: string): void {
        this.sql = sql;
        this.sqlChange.emit(sql);
    }

    /** At the cursor, as the editor would have it typed; appended when the editor is not up. */
    insert(text: string): void {
        const selection = this.editor?.getSelection();
        if (!this.editor || !selection) {
            this.onSqlChange(this.sql ? `${this.sql} ${text}` : text);
            return;
        }
        this.editor.executeEdits('log-columns', [{ range: selection, text, forceMoveMarkers: true }]);
        this.editor.focus();
    }

    insertColumn(name: string): void {
        this.insert(sqlName(name));
    }

    useQuery(sql: string | null): void {
        if (!sql) { return; }
        this.onSqlChange(sql);
        void this.run();
    }

    async run(): Promise<void> {
        const sql = this.sql.trim();
        if (!sql || this.running || !this.execute) { return; }
        this.running = true;
        const started = performance.now();
        try {
            const result = await this.execute(sql);
            this.zone.run(() => {
                this.error = '';
                this.result = result;
                this.elapsedMs = Math.round(performance.now() - started);
                this.history = [sql, ...this.history.filter(q => q !== sql)].slice(0, HISTORY);
            });
        } catch (error) {
            this.zone.run(() => this.error = messageOf(error));
        } finally {
            this.zone.run(() => this.running = false);
        }
    }

    get limitReached(): boolean {
        return (this.result?.rows.length ?? 0) >= SQL_ROW_LIMIT;
    }

    historyLabel(sql: string): string {
        return sql.replace(/\s+/g, ' ').slice(0, 80);
    }

    download(): void {
        if (!this.result) { return; }
        const blob = new Blob([toCsv(this.result.columns, this.result.rows)], { type: 'text/csv' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = 'log-query.csv';
        link.click();
        setTimeout(() => URL.revokeObjectURL(url));
    }
}
