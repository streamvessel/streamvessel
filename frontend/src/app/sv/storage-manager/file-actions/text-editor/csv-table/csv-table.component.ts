import { ChangeDetectionStrategy, Component, Input, OnChanges } from '@angular/core';
import { delimiterOf, MAX_TABLE_COLUMNS, MAX_TABLE_ROWS, parseDelimited, TableFormat } from './delimited-text';

/** A CSV or TSV file as a table, its first row the header. Read-only. */
@Component({
    selector: 'app-csv-table',
    templateUrl: './csv-table.component.html',
    styleUrls: ['./csv-table.component.scss'],
    // Thousands of cells: checked only when an input changes.
    changeDetection: ChangeDetectionStrategy.OnPush,
    standalone: false,
})
export class CsvTableComponent implements OnChanges {
    @Input() text: string | undefined;
    @Input() format: TableFormat = 'csv';

    /** Padded to the widest row, so every column gets a header cell. */
    header: string[] = [];
    body: string[][] = [];
    truncated = false;
    readonly maxRows = MAX_TABLE_ROWS;
    readonly maxColumns = MAX_TABLE_COLUMNS;

    ngOnChanges(): void {
        const text = this.text ?? '';
        const table = parseDelimited(text, delimiterOf(this.format, text));
        const [first = [], ...body] = table.rows;
        this.header = Array.from({ length: table.columns }, (_, column) => first[column] ?? '');
        this.body = body;
        this.truncated = table.truncated;
    }

    /** By position, so drawing the table again after an edit reuses its cells. */
    byIndex(index: number): number {
        return index;
    }
}
