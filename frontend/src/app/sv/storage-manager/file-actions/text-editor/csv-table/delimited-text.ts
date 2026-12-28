export type TableFormat = 'csv' | 'tsv';

/** Rows and columns drawn at most; Text shows the whole file. */
export const MAX_TABLE_ROWS = 2000;
export const MAX_TABLE_COLUMNS = 100;

export interface ParsedTable {
    rows: string[][];
    columns: number;
    truncated: boolean;
}

/** Comma, unless the first record has more semicolons or tabs (European spreadsheets use `;`). */
export function delimiterOf(format: TableFormat, text: string): string {
    if (format === 'tsv') {
        return '\t';
    }
    const counts = new Map([[',', 0], [';', 0], ['\t', 0]]);
    let quoted = false;
    // To the first line break outside quotes: a header may hold one inside.
    for (const char of text) {
        if (char === '"') {
            quoted = !quoted;
        } else if (quoted) {
            continue;
        } else if (char === '\n' || char === '\r') {
            break;
        } else if (counts.has(char)) {
            counts.set(char, counts.get(char) + 1);
        }
    }
    let best = ',';
    for (const [delimiter, count] of counts) {
        if (count > counts.get(best)) {
            best = delimiter;
        }
    }
    return best;
}

/** Splits RFC 4180 text into rows. An unclosed quote runs to the end; a final line break adds no row. */
export function parseDelimited(text: string, delimiter: string,
                               maxRows = MAX_TABLE_ROWS, maxColumns = MAX_TABLE_COLUMNS): ParsedTable {
    const rows: string[][] = [];
    let row: string[] = [];
    let field = '';
    let quoted = false;
    let truncated = false;
    let columns = 0;
    /** A character was read since the last row ended. */
    let rowOpen = false;
    const endRow = () => {
        row.push(field);
        field = '';
        if (row.length > maxColumns) {
            truncated = true;
            row = row.slice(0, maxColumns);
        }
        columns = Math.max(columns, row.length);
        rows.push(row);
        row = [];
        rowOpen = false;
    };
    let i = text.charCodeAt(0) === 0xFEFF ? 1 : 0;
    for (; i < text.length && rows.length < maxRows; i++) {
        const char = text[i];
        rowOpen = true;
        if (quoted) {
            if (char !== '"') {
                field += char;
            } else if (text[i + 1] === '"') {
                field += '"';
                i++;
            } else {
                quoted = false;
            }
        } else if (char === '"' && field === '') {
            quoted = true;
        } else if (char === delimiter) {
            row.push(field);
            field = '';
        } else if (char === '\n' || char === '\r') {
            if (char === '\r' && text[i + 1] === '\n') {
                i++;
            }
            endRow();
        } else {
            field += char;
        }
    }
    if (rows.length === maxRows) {
        truncated ||= i < text.length;
    } else if (rowOpen) {
        endRow();
    }
    return { rows, columns, truncated };
}
