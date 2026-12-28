/**
 * The SQL the log viewer sends to DuckDB, built as strings because DuckDB-wasm takes no bound
 * parameters for identifiers, and its prepared statements cost a worker round trip each. Every
 * name and value that reaches a statement goes through `ident` or `literal`: field names and
 * values come out of the logs themselves, so they are data, never trusted SQL.
 */

export type LogFormat = 'json' | 'text';

export type LogLevel = 'error' | 'warn' | 'info' | 'debug';

export const LOG_LEVELS: LogLevel[] = ['error', 'warn', 'info', 'debug'];

/** One column of the loaded table, as `DESCRIBE` names it. */
export interface LogColumn {
    name: string;
    type: string;
}

export type FilterOp = 'eq' | 'neq' | 'contains' | 'not_contains' | 'starts_with'
    | 'gt' | 'gte' | 'lt' | 'lte' | 'exists' | 'not_exists';

/** The operators a field filter offers, in the order the menus list them. */
export const FILTER_OPS: { value: FilterOp; label: string; takesValue: boolean }[] = [
    { value: 'eq', label: 'equals', takesValue: true },
    { value: 'neq', label: 'does not equal', takesValue: true },
    { value: 'contains', label: 'includes', takesValue: true },
    { value: 'not_contains', label: 'does not include', takesValue: true },
    { value: 'starts_with', label: 'starts with', takesValue: true },
    { value: 'gt', label: '>', takesValue: true },
    { value: 'gte', label: '>=', takesValue: true },
    { value: 'lt', label: '<', takesValue: true },
    { value: 'lte', label: '<=', takesValue: true },
    { value: 'exists', label: 'exists', takesValue: false },
    { value: 'not_exists', label: 'does not exist', takesValue: false },
];

/**
 * One condition on a field. `path` reaches inside a field that holds JSON, key by key, as the
 * row's tree shows it; an empty one reads the JSON's own value, a string without its quotes. A null `value` with `eq`/`neq` means the field is (or is not) missing.
 */
export interface FieldFilter {
    column: string;
    path?: string[];
    op: FilterOp;
    value: string | null;
}

export interface LogFilter {
    /** Case-insensitive substring of the whole row. */
    text: string;
    /** Empty keeps every level, including rows with none. */
    levels: LogLevel[];
    /** Epoch ms: `from` inclusive, `to` exclusive, so adjacent ranges neither overlap nor gap. */
    from?: number;
    to?: number;
    fields: FieldFilter[];
    /** A SQL boolean expression the user typed, ANDed in as written. */
    where: string;
}

export const EMPTY_FILTER: LogFilter = { text: '', levels: [], fields: [], where: '' };

/** The table rows are loaded into, and the view every query reads, which adds the derived columns. */
export const TABLE = 'logs';
export const VIEW = 'log';
/** Derived columns: when the row happened, its normalised level, and its order of arrival. */
export const TS = '_ts';
export const LEVEL = '_level';
export const ROW = '_row';
/** The file a row came from, and for plain-text logs the line itself. */
export const FILE = '_file';
export const LINE = '_line';
/** How `_ts` is shown, and so how a value picked from a row is compared back. */
const TIME_FORMAT = '%Y-%m-%d %H:%M:%S.%g';

export function ident(name: string): string {
    return `"${name.replace(/"/g, '""')}"`;
}

export function literal(value: string): string {
    return `'${value.replace(/'/g, "''")}'`;
}

/** Field names a row's time is read from, most specific first; matched case-insensitively. */
const TIME_FIELDS = ['EdgeStartTimestamp', 'Datetime', 'EventTimestampMs', 'Timestamp', '@timestamp',
    'timestamp', 'time', 'TimeGenerated', 'ts', 'datetime', 'asctime', 'date', 'EdgeEndTimestamp'];

const LEVEL_FIELDS = ['level', 'severity', 'lvl', 'loglevel', 'log_level', 'levelname', 'severity_text',
    'severityText'];

/**
 * Fields holding the line a console logger printed, as a collector forwards it: App Platform's
 * Spring output arrives as `{"message": "2026-10-21T14:20:50.607Z  INFO 1 --- [main] …"}`.
 */
const MESSAGE_FIELDS = ['message', 'msg', 'log'];

/**
 * The words a text log's line is searched for, in any case and anywhere: fewer than `LEVEL_WORDS`,
 * whose `alert` or `log` would read an ordinary word of the text as a level.
 */
const LINE_LEVELS = 'error|err|fatal|critical|crit|panic|warn|warning|info|notice|debug|trace';

/** The field holding a JSON log's printed line, which takes the room left in the Table view. */
export function messageColumn(columns: LogColumn[]): LogColumn | undefined {
    return findColumn(columns.filter(c => c.type.toUpperCase() === 'VARCHAR' || isJson(c.type)), MESSAGE_FIELDS);
}

/**
 * A level near the start of such a line, within its first 80 characters, where a header puts it:
 * an upper-case word, as Spring, logback, log4j and Python's logging print it, or a bracketed one,
 * as the JVM's own `[0.306s][warning][aot]`. A lower-case word is no level; an upper-case one in a
 * short message is read as one, which a log with a level field of its own never reaches.
 */
function levelFromHeader(expression: string): string {
    // One regex: the view runs it on every row a query reads. The match keeps a bracketed word's brackets.
    // Every word the lookup knows: upper case or bracketed, `LOG` and `FINE` are a header's.
    const words = Object.values(LEVEL_WORDS).flat().join('|');
    const word = `regexp_extract(left(${expression}, 80), '\\b(${words.toUpperCase()})\\b|(?i:\\[(${words})\\])')`;
    return levelFromWord(`trim(${word}, '[]')`);
}

/** HTTP status fields, read as a level when a log has no level of its own: Cloudflare's first. */
const STATUS_FIELDS = ['EdgeResponseStatus', 'OriginResponseStatus', 'status', 'status_code', 'statusCode',
    'ResponseStatus', 'http_status'];

const NUMERIC = /^(TINYINT|SMALLINT|INTEGER|BIGINT|HUGEINT|UTINYINT|USMALLINT|UINTEGER|UBIGINT|FLOAT|DOUBLE|DECIMAL)/;

export function isNumeric(type: string): boolean {
    return NUMERIC.test(type.toUpperCase());
}

/**
 * A column holding objects or lists: JSON, and the MAP, STRUCT and LIST types DuckDB infers for
 * nested fields that fit them, as Cloudflare's header maps do. The page shows these as JSON.
 */
export function isNested(type: string): boolean {
    const t = type.toUpperCase();
    return t === 'JSON' || t.endsWith(']') || /^(STRUCT|MAP|UNION)\b/.test(t);
}

export function isJson(type: string): boolean {
    return type.toUpperCase() === 'JSON';
}

/**
 * Whether a field's commonest values are worth listing. Not a STRUCT, MAP or LIST, whose every
 * value is an object; a JSON field yes, since one that is a string in some batches and an object in
 * others holds both, and its strings are what a person filters on.
 */
export function offersTopValues(type: string): boolean {
    return !isNested(type) || isJson(type);
}

/**
 * A column's value as text. A JSON column reads through `json_extract_string`, which gives a JSON
 * string without its quotes and anything else as its JSON, where `::VARCHAR` keeps the quotes:
 * `"error"` is no level and `"2026-10-19T12:00:00Z"` no time. `bare` leaves any other column as it is.
 */
function textOf(column: LogColumn, bare = false): string {
    if (isJson(column.type)) { return `json_extract_string(${ident(column.name)}, '$')`; }
    return bare ? ident(column.name) : `${ident(column.name)}::VARCHAR`;
}

function isInteger(type: string): boolean {
    return /^U?(TINYINT|SMALLINT|INTEGER|BIGINT|HUGEINT)$/.test(type.toUpperCase());
}

function findColumn(columns: LogColumn[], candidates: string[]): LogColumn | undefined {
    for (const candidate of candidates) {
        const found = columns.find(c => c.name === candidate)
            ?? columns.find(c => c.name.toLowerCase() === candidate.toLowerCase());
        if (found) { return found; }
    }
    return undefined;
}

/**
 * A numeric time read by its magnitude: Cloudflare writes nanoseconds by default, and other
 * exporters write micro-, milli- or plain seconds. Anything before 1973 in milliseconds reads as
 * seconds, which no log of interest predates.
 */
function epochToTimestamp(column: string): string {
    const c = `${column}::DOUBLE`;
    // try_cast: one value too large for a BIGINT would otherwise fail every query, not just its row.
    const micros = (expression: string) => `make_timestamp(try_cast(${expression} AS BIGINT))`;
    return `CASE WHEN abs(${c}) >= 1e17 THEN ${micros(`${c} / 1000`)}`
        + ` WHEN abs(${c}) >= 1e14 THEN ${micros(c)}`
        + ` WHEN abs(${c}) >= 1e11 THEN ${micros(`${c} * 1000`)}`
        + ` ELSE ${micros(`${c} * 1000000`)} END`;
}

/**
 * Through TIMESTAMPTZ, so an offset converts to UTC; a plain TIMESTAMP cast would drop it. The comma
 * becomes a point first: Python's logging writes `2026-10-19 12:00:00,123`.
 */
function textToTimestamp(expression: string): string {
    return `try_cast(replace(${expression}, ',', '.') AS TIMESTAMPTZ)::TIMESTAMP`;
}

/** The row's time in UTC, from the first time-like field, or NULL when the log has none. */
export function timeExpression(format: LogFormat, columns: LogColumn[]): string {
    if (format === 'text') {
        const iso = `regexp_extract(${LINE}, '\\d{4}-\\d{2}-\\d{2}[T ]\\d{2}:\\d{2}:\\d{2}(\\.\\d+)?(Z|[+-]\\d{2}:?\\d{2})?')`;
        // nginx and Apache access logs: [19/Oct/2026:12:00:00 +0000]
        const clf = `try_strptime(regexp_extract(${LINE}, '\\[(\\d{2}/\\w{3}/\\d{4}:\\d{2}:\\d{2}:\\d{2} [+-]\\d{4})\\]', 1),`
            + ` '%d/%b/%Y:%H:%M:%S %z')::TIMESTAMP`;
        return `coalesce(${textToTimestamp(`nullif(${iso}, '')`)}, ${clf})`;
    }
    const column = findColumn(columns, TIME_FIELDS);
    if (!column) { return 'NULL::TIMESTAMP'; }
    const type = column.type.toUpperCase();
    const name = ident(column.name);
    if (type.startsWith('TIMESTAMP') || type === 'DATE') { return `${name}::TIMESTAMP`; }
    if (isNumeric(type)) { return epochToTimestamp(name); }
    return textToTimestamp(textOf(column));
}

/** Each word a log names its level with, and the level it reads as. */
const LEVEL_WORDS: Record<LogLevel, string[]> = {
    error: ['error', 'err', 'fatal', 'critical', 'crit', 'panic', 'alert', 'emerg', 'emergency', 'severe'],
    warn: ['warn', 'warning'],
    info: ['info', 'information', 'informational', 'notice', 'log'],
    debug: ['debug', 'trace', 'verbose', 'fine', 'finer', 'finest'],
};

/** A DuckDB MAP literal from each word to the level it reads as. */
function levelMap(words: Record<LogLevel, string[]>): string {
    return `MAP {${LOG_LEVELS.flatMap(level => words[level].map(word => `'${word}': '${level}'`)).join(', ')}}`;
}

const LEVEL_MAP = levelMap(LEVEL_WORDS);

/**
 * A status field that holds a word rather than a code: Datadog's `status` is the event's level
 * (`error`, `warn`, `info`), and `ok` is its name for a success. Only there: as a level word, the
 * `OK` of an HTTP status line in a message's header would read as one.
 */
const STATUS_WORD_MAP = levelMap({ ...LEVEL_WORDS, info: [...LEVEL_WORDS.info, 'ok'] });

/**
 * A map lookup rather than a CASE, which would repeat the expression in each branch: a filter on
 * `_level` evaluates it per branch, and a regex read from a line three times slower for it.
 */
function levelFromWord(expression: string, map = LEVEL_MAP): string {
    return `${map}[lower(${expression})]`;
}

function levelFromStatus(expression: string): string {
    const s = `try_cast(${expression} AS INTEGER)`;
    return `CASE WHEN ${s} >= 500 THEN 'error' WHEN ${s} >= 400 THEN 'warn' WHEN ${s} >= 100 THEN 'info' END`;
}

/**
 * The fields a row's level may be read from (`levelExpression`): a level field and an HTTP or word
 * status, whichever the log has. The Events line leaves one out where it only repeats the level.
 */
export function levelSourceColumns(columns: LogColumn[]): LogColumn[] {
    return [findColumn(columns, LEVEL_FIELDS), findColumn(columns, STATUS_FIELDS)].filter(c => c);
}

/** How many rows `levelEchoSql` reads: enough to see a status say more, without scanning a whole first load. */
const LEVEL_ECHO_ROWS = 10_000;

/**
 * Which of `shown` are level sources that only repeat the level on the first rows loaded: every value the
 * row's own level word, as a Datadog `status` of `info` on an info row. Such a column is the Level
 * column again. One that says more stays: an HTTP `502`, a `warning` or `critical`, an `ok`, a row
 * whose level came from elsewhere. One row back, `e0`, `e1`, … true for each of `columns` that only
 * repeats it; undefined when no shown column could.
 */
export function levelEchoSql(format: LogFormat, columns: LogColumn[], shown: string[]): { columns: string[], sql: string } | undefined {
    if (format !== 'json') { return undefined; }
    const sources = levelSourceColumns(columns).filter(c => shown.includes(c.name));
    if (!sources.length) { return undefined; }
    const tests = sources.map((c, i) =>
        `count(${ident(c.name)}) > 0 AND bool_and(lower(${textOf(c)}) IS NOT DISTINCT FROM ${LEVEL}) AS e${i}`);
    return { columns: sources.map(c => c.name), sql: `SELECT ${tests.join(', ')} FROM (SELECT * FROM ${VIEW} LIMIT ${LEVEL_ECHO_ROWS})` };
}

/**
 * The row's level, one of LOG_LEVELS or NULL: the log's own level field when it has one, else the
 * HTTP status, which is all a request log such as Cloudflare's carries, else the level in the header
 * of a forwarded console line. The status before the line: a request's path can hold a level word.
 */
export function levelExpression(format: LogFormat, columns: LogColumn[]): string {
    if (format === 'text') {
        const word = `nullif(regexp_extract(${LINE}, '(?i)\\b(${LINE_LEVELS})\\b', 1), '')`;
        // An access log line: "GET / HTTP/1.1" 502 ...
        const status = `nullif(regexp_extract(${LINE}, '" (\\d{3}) ', 1), '')`;
        return `coalesce(${levelFromWord(word)}, ${levelFromStatus(status)})`;
    }
    const level = findColumn(columns, LEVEL_FIELDS);
    const message = messageColumn(columns);
    const status = findColumn(columns, STATUS_FIELDS);
    const parts = [
        ...(level ? [levelFromWord(textOf(level))] : []),
        // The code first, which most request logs hold: a word (Datadog's) fails its cast and falls through.
        ...(status ? [levelFromStatus(textOf(status, true))] : []),
        ...(status && !isNumeric(status.type) ? [levelFromWord(textOf(status), STATUS_WORD_MAP)] : []),
        ...(message ? [levelFromHeader(textOf(message))] : []),
    ];
    if (!parts.length) { return 'NULL::VARCHAR'; }
    return parts.length === 1 ? parts[0] : `coalesce(${parts.join(', ')})`;
}

/**
 * The `RENAME` clause that moves a log's own fields out of the way of names the viewer adds, `_ts`
 * to `_ts_field`, or `''` when nothing clashes. Left as they are, DuckDB would suffix the added
 * column instead (`_ts_1`) and every query would read the log's field. Names are matched
 * case-insensitively, as DuckDB matches them, and a target the log already uses gets a number.
 */
export function renameClashes(columns: LogColumn[], reserved: string[]): string {
    const renames = [...clashRenames(columns, reserved)].map(([name, target]) => `${ident(name)} AS ${ident(target)}`);
    return renames.length ? ` RENAME (${renames.join(', ')})` : '';
}

/** Each clashing name and what it is renamed to, as `renameClashes` writes it. */
function clashRenames(columns: LogColumn[], reserved: string[]): Map<string, string> {
    const taken = new Set(columns.map(c => c.name.toLowerCase()));
    const renames = new Map<string, string>();
    for (const name of columns.map(c => c.name).filter(n => reserved.includes(n.toLowerCase()))) {
        let target = `${name}_field`;
        for (let n = 1; taken.has(target.toLowerCase()); n++) { target = `${name}_field_${n}`; }
        taken.add(target.toLowerCase());
        renames.set(name, target);
    }
    return renames;
}

/** Names the view adds over the table's columns, which a log's own field of that name gives way to. */
const VIEW_NAMES = [TS, LEVEL, ROW];

/**
 * The table's columns under the names the view `log` gives them: a log's own `_ts` reads there as
 * `_ts_field`. What every query, list and menu names, since they all read the view.
 */
export function viewColumns(columns: LogColumn[]): LogColumn[] {
    const renames = clashRenames(columns, VIEW_NAMES);
    return columns.map(c => renames.has(c.name) ? { ...c, name: renames.get(c.name) } : c);
}

export function createViewSql(format: LogFormat, columns: LogColumn[]): string {
    const rename = renameClashes(columns, VIEW_NAMES);
    return `CREATE OR REPLACE VIEW ${VIEW} AS SELECT *${rename}, ${timeExpression(format, columns)} AS ${TS},`
        + ` ${levelExpression(format, columns)} AS ${LEVEL}, rowid AS ${ROW} FROM ${TABLE}`;
}

/** Year 1 and year 10000, between which an ISO string reads as a DuckDB TIMESTAMP literal. */
// Not Date.UTC, which reads years 0 to 99 as 1900 to 1999.
const LITERAL_RANGE = [Date.parse('0001-01-01T00:00:00Z'), Date.parse('+010000-01-01T00:00:00Z')];

/**
 * Readable, since the query builder shows its SQL: `TIMESTAMP '2026-10-19 12:00:00.000'`. A log
 * can hold a time outside the four-digit years ISO writes plainly, which goes in as microseconds.
 */
function timestampLiteral(ms: number): string {
    const rounded = Math.round(ms);
    if (rounded < LITERAL_RANGE[0] || rounded >= LITERAL_RANGE[1]) { return `make_timestamp(${rounded * 1000})`; }
    return `TIMESTAMP '${new Date(rounded).toISOString().replace('T', ' ').replace('Z', '')}'`;
}

/** A column as the page shows it, as text, so a value picked from the page compares back equal. */
function asShown(column: string): string {
    return column === TS ? `strftime(${TS}, ${literal(TIME_FORMAT)})` : `${ident(column)}::VARCHAR`;
}

/** A JSON pointer: unlike a JSONPath, it escapes every key a log can hold (`~0` and `~1`). */
function jsonPointer(path: string[]): string {
    return path.length ? path.map(key => '/' + key.replace(/~/g, '~0').replace(/\//g, '~1')).join('') : '$';
}

/** The field as text: the value as the page shows it, or the string at a path inside its JSON. */
function fieldText(field: FieldFilter): string {
    // to_json: a MAP or STRUCT field reads as the JSON the page showed it as.
    return field.path
        ? `json_extract_string(to_json(${ident(field.column)}), ${literal(jsonPointer(field.path))})`
        : asShown(field.column);
}

const NUMBER = /^-?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;

/** `>` and friends: numbers compare as numbers, the row's time as a time, anything else as text. */
function comparison(field: FieldFilter, operator: string): string {
    const value = (field.value ?? '').trim();
    const raw = field.path ? fieldText(field) : ident(field.column);
    // An integer past 2^53 (a nanosecond time) as a double would equal its neighbours: compared
    // exactly instead, and HUGEINT holds 38 digits. BigInt has parsed it, so it reaches SQL as digits.
    if (/^-?\d{1,38}$/.test(value) && !Number.isSafeInteger(Number(value))) {
        return `try_cast(${raw} AS HUGEINT) ${operator} ${BigInt(value).toString()}`;
    }
    if (NUMBER.test(value) && isFinite(Number(value))) {
        return `try_cast(${raw} AS DOUBLE) ${operator} ${Number(value)}`;
    }
    if (field.column === TS && !field.path) {
        return `${TS} ${operator} try_cast(${literal(value)} AS TIMESTAMP)`;
    }
    return `${fieldText(field)} ${operator} ${literal(value)}`;
}

/**
 * A number picked inside JSON: DuckDB writes a double as `1.0` and `1000.0` where the browser
 * writes the `1` and `1000` the tree shows, so it is compared as a number.
 */
function numberInJson(field: FieldFilter): boolean {
    const value = (field.value ?? '').trim();
    return !!field.path && NUMBER.test(value) && isFinite(Number(value));
}

/** One condition. A row without the field does not hold the value, so negations keep it. */
export function fieldSql(field: FieldFilter): string {
    const text = fieldText(field);
    const present = field.path ? text : ident(field.column);
    const value = literal(field.value ?? '');
    const lower = literal((field.value ?? '').toLowerCase());
    switch (field.op) {
        case 'eq':
            if (field.value === null) { return `${present} IS NULL`; }
            return numberInJson(field) ? comparison(field, '=') : `${text} = ${value}`;
        case 'neq':
            if (field.value === null) { return `${present} IS NOT NULL`; }
            return numberInJson(field)
                ? `(${text} IS NULL OR NOT coalesce(${comparison(field, '=')}, FALSE))`
                : `(${text} IS NULL OR ${text} <> ${value})`;
        case 'contains': return `contains(lower(${text}), ${lower})`;
        case 'not_contains': return `(${text} IS NULL OR NOT contains(lower(${text}), ${lower}))`;
        case 'starts_with': return `starts_with(${text}, ${value})`;
        case 'gt': return comparison(field, '>');
        case 'gte': return comparison(field, '>=');
        case 'lt': return comparison(field, '<');
        case 'lte': return comparison(field, '<=');
        case 'exists': return `${present} IS NOT NULL`;
        case 'not_exists': return `${present} IS NULL`;
    }
}

export function takesValue(op: FilterOp): boolean {
    return FILTER_OPS.find(o => o.value === op)?.takesValue ?? true;
}

/** A blank condition, as the Add filter panel and the query builder start one. */
export function emptyCondition(): FieldFilter {
    return { column: '', op: 'eq', value: '' };
}

/** Whether a condition names a field and, when its operator needs one, a value. */
export function isComplete(field: FieldFilter): boolean {
    return !!field.column && (!takesValue(field.op) || (field.value ?? '') !== '');
}

/** The condition as it is applied: an operator that takes no value carries none. */
export function applied(field: FieldFilter): FieldFilter {
    return { ...field, value: takesValue(field.op) ? field.value : null };
}

/** The field a condition names, with its path inside JSON: `RequestHeaders.x-batch`. */
export function fieldName(field: FieldFilter): string {
    return [field.column, ...(field.path ?? [])].join('.');
}

/** How a condition reads on a chip: `ClientCountry equals de`. */
export function fieldLabel(field: FieldFilter): string {
    const op = FILTER_OPS.find(o => o.value === field.op);
    if (!op.takesValue) { return `${fieldName(field)} ${op.label}`; }
    return `${fieldName(field)} ${op.label} ${field.value ?? 'null'}`;
}

/**
 * A key and its colon in the JSON text DuckDB writes, which has no whitespace. A string can hold
 * only escaped quotes, so the match cannot begin inside one: from a string value's quotes it runs
 * to the value's end, where a comma or bracket follows, never a colon.
 */
const JSON_KEY = String.raw`"(?:[^"\\]|\\.)*":`;

/**
 * A nested field searched by its values, not its keys: in its JSON text with every key removed,
 * so that "accept" does not match every Cloudflare row through the header map. The text keeps
 * JSON's escaping, so it is searched for the needle escaped the same way, whose quotes then match
 * only quotes inside a value. The plain `contains` first is a cheap filter: the regex runs only
 * on the rows whose JSON holds the needle somewhere.
 */
function nestedValueMatch(column: string, needle: string): string {
    const json = `to_json(${ident(column)})::VARCHAR`;
    const escaped = literal(JSON.stringify(needle).slice(1, -1));
    return `(contains(lower(${json}), ${escaped})`
        + ` AND contains(lower(regexp_replace(${json}, ${literal(JSON_KEY)}, '', 'g')), ${escaped}))`;
}

/** The search box: every value of the row, the values inside nested fields included. */
function searchSql(format: LogFormat, text: string, columns: LogColumn[]): string {
    const needle = text.toLowerCase();
    if (format === 'text') { return `contains(lower(${LINE}), ${literal(needle)})`; }
    // Every value; not the row cast whole, whose text carries the field names too, so that "edge"
    // would match every Cloudflare row. Not the file either, whose `.log` every row would match.
    const nested = columns.filter(c => isNested(c.type)).map(c => c.name);
    const flat = `concat_ws(chr(31), *COLUMNS(* EXCLUDE (${[ROW, FILE, ...nested.map(ident)].join(', ')})))`;
    const conditions = [`contains(lower(${flat}), ${literal(needle)})`, ...nested.map(c => nestedValueMatch(c, needle))];
    return conditions.length > 1 ? `(${conditions.join(' OR ')})` : conditions[0];
}

/** `columns` are the view's (`viewColumns`), which say which fields hold nested values. */
function whereClauses(format: LogFormat, filter: LogFilter, columns: LogColumn[]): string[] {
    const clauses: string[] = [];
    const text = filter.text.trim();
    if (text) { clauses.push(searchSql(format, text, columns)); }
    if (filter.levels.length) {
        clauses.push(`${LEVEL} IN (${filter.levels.map(literal).join(', ')})`);
    }
    if (filter.from !== undefined) { clauses.push(`${TS} >= ${timestampLiteral(filter.from)}`); }
    if (filter.to !== undefined) { clauses.push(`${TS} < ${timestampLiteral(filter.to)}`); }
    clauses.push(...filter.fields.map(fieldSql));
    // On lines of its own, so a trailing `-- comment` cannot swallow the closing parenthesis.
    if (filter.where.trim()) { clauses.push(`(\n${filter.where.trim()}\n)`); }
    return clauses;
}

/** The WHERE clause for a filter, `TRUE` when it keeps everything. */
export function whereSql(format: LogFormat, filter: LogFilter, columns: LogColumn[]): string {
    const clauses = whereClauses(format, filter, columns);
    return clauses.length ? clauses.join(' AND ') : 'TRUE';
}

/** The query builder's query as a person would write it, for the SQL tab to start from. */
export function builderSql(format: LogFormat, filter: LogFilter, columns: LogColumn[], shown: string[],
                           newestFirst: boolean, limit: number): string {
    const selected = [TS, LEVEL, ...shown.filter(c => c !== TS && c !== LEVEL)];
    const clauses = whereClauses(format, filter, columns);
    return `SELECT ${selected.map(c => [TS, LEVEL, FILE, LINE].includes(c) ? c : ident(c)).join(', ')}\nFROM ${VIEW}`
        + (clauses.length ? `\nWHERE ${clauses.join('\n  AND ')}` : '')
        + `\nORDER BY ${TS} ${newestFirst ? 'DESC' : 'ASC'}\nLIMIT ${limit}`;
}

/** Rows per level under the filter, its own level choice left out so every level keeps a count. */
export function levelCountsSql(format: LogFormat, filter: LogFilter, columns: LogColumn[]): string {
    return `SELECT ${LEVEL} AS level, count(*)::INTEGER AS n FROM ${VIEW}`
        + ` WHERE ${whereSql(format, { ...filter, levels: [] }, columns)} GROUP BY 1`;
}

/**
 * Every value as text, the time formatted and nested values as JSON, so nothing reaches the page as
 * an Arrow type. `columns` is the view's (`viewColumns`), which says which hold nested values.
 */
export function pageSql(format: LogFormat, filter: LogFilter, newestFirst: boolean,
                        limit: number, offset: number, columns: LogColumn[]): string {
    const direction = newestFirst ? 'DESC' : 'ASC';
    const nested = toJsonColumns(columns.filter(c => isNested(c.type)).map(c => c.name));
    return `SELECT COLUMNS(*)::VARCHAR FROM (SELECT * REPLACE (${[`strftime(${TS}, ${literal(TIME_FORMAT)}) AS ${TS}`, ...nested].join(', ')})`
        + ` FROM ${VIEW} WHERE ${whereSql(format, filter, columns)}`
        + ` ORDER BY ${TS} ${direction} NULLS LAST, ${ROW} ${direction} LIMIT ${limit} OFFSET ${offset})`;
}

export function countSql(format: LogFormat, filter: LogFilter, columns: LogColumn[]): string {
    return `SELECT count(*)::INTEGER AS n FROM ${VIEW} WHERE ${whereSql(format, filter, columns)}`;
}

/** Each named file's first and last event, which places it in time better than its name or upload can. */
export function fileSpansSql(names: string[]): string {
    return `SELECT ${FILE} AS file, epoch_ms(min(${TS}))::DOUBLE AS lo, epoch_ms(max(${TS}))::DOUBLE AS hi FROM ${VIEW}`
        + ` WHERE ${TS} IS NOT NULL AND ${FILE} IN (${names.map(literal).join(', ')}) GROUP BY 1`;
}

export function spanSql(format: LogFormat, filter: LogFilter, columns: LogColumn[]): string {
    return `SELECT epoch_ms(min(${TS}))::DOUBLE AS lo, epoch_ms(max(${TS}))::DOUBLE AS hi`
        + ` FROM ${VIEW} WHERE ${whereSql(format, filter, columns)}`;
}

export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
const BUCKETS = [SECOND, 5 * SECOND, 10 * SECOND, 30 * SECOND, MINUTE, 5 * MINUTE, 10 * MINUTE,
    15 * MINUTE, 30 * MINUTE, HOUR, 3 * HOUR, 6 * HOUR, 12 * HOUR, DAY, 7 * DAY, 30 * DAY];

/** The smallest round bucket that draws the span in at most `maxBars` bars. */
export function bucketSize(spanMs: number, maxBars = 80): number {
    return BUCKETS.find(size => spanMs / size <= maxBars) ?? BUCKETS[BUCKETS.length - 1];
}

/** Rows per bucket, split by level. `bucket` is the bucket's start in epoch ms. */
export function histogramSql(format: LogFormat, filter: LogFilter, columns: LogColumn[], bucketMs: number): string {
    const bucket = `time_bucket(to_microseconds(${Math.round(bucketMs) * 1000}), ${TS})`;
    return `SELECT epoch_ms(${bucket})::DOUBLE AS bucket, count(*)::INTEGER AS total,`
        + ` (count(*) FILTER (WHERE ${LEVEL} = 'error'))::INTEGER AS errors,`
        + ` (count(*) FILTER (WHERE ${LEVEL} = 'warn'))::INTEGER AS warnings`
        + ` FROM ${VIEW} WHERE ${TS} IS NOT NULL AND ${whereSql(format, filter, columns)} GROUP BY 1 ORDER BY 1`;
}

/** The most frequent values of one field under the current filter. */
export function topValuesSql(format: LogFormat, filter: LogFilter, columns: LogColumn[], column: string,
                             limit = 10): string {
    // A JSON field's strings without their quotes, as the page shows them and its condition reads them.
    const json = column !== TS ? columns.find(c => c.name === column && isJson(c.type)) : undefined;
    return `SELECT ${json ? textOf(json) : asShown(column)} AS value, count(*)::INTEGER AS n FROM ${VIEW}`
        + ` WHERE ${whereSql(format, filter, columns)} GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT ${limit}`;
}

/** A query the user typed, its result cast to text and capped, so a `SELECT *` cannot flood the page. */
export function userQuerySql(sql: string, limit: number): string {
    const body = sql.trim().replace(/;+\s*$/, '');
    return `SELECT COLUMNS(*)::VARCHAR FROM (\n${body}\n) LIMIT ${limit}`;
}

/**
 * What a column already loaded must become to take a later batch's values, or undefined when it
 * takes them as it is. Numbers widen to DOUBLE; an object or list on either side widens to JSON,
 * which holds the other side's strings and numbers as JSON values too, as DuckDB itself types a
 * field that is an object in one file and a string in another of the same batch. Anything else
 * that disagrees falls back to text, which every value casts to.
 */
export function reconcileType(tableType: string, batchType: string): string | undefined {
    const table = tableType.toUpperCase();
    const batch = batchType.toUpperCase();
    if (table === batch || batch === 'NULL') { return undefined; }
    if (table === 'NULL') { return batchType; }
    // An object as text would be DuckDB's own STRUCT notation, which the row's tree cannot open:
    // Cloudflare's header maps with other keys than the last batch's, or an `error` that is
    // sometimes an object and sometimes a string.
    if (isNested(table) || isNested(batch)) {
        return table === 'JSON' ? undefined : 'JSON';
    }
    if (table === 'VARCHAR') { return undefined; }
    if (isInteger(table) && isInteger(batch)) {
        // HUGEINT holds every other integer type, UBIGINT included; BIGINT holds all but those two.
        if (table === 'HUGEINT') { return undefined; }
        if ([table, batch].some(t => t === 'HUGEINT' || t === 'UBIGINT')) { return 'HUGEINT'; }
        return table === 'BIGINT' ? undefined : 'BIGINT';
    }
    if (isNumeric(table) && isNumeric(batch)) {
        return table === 'DOUBLE' ? undefined : 'DOUBLE';
    }
    return 'VARCHAR';
}

/**
 * Changes a loaded column's type. Into JSON through `to_json`, since a plain cast reads the
 * strings already loaded as JSON text and refuses them.
 */
export function alterTypeSql(column: string, type: string): string {
    const using = isJson(type) ? ` USING to_json(${ident(column)})` : '';
    return `ALTER TABLE ${TABLE} ALTER ${ident(column)} SET DATA TYPE ${type}${using}`;
}

/** A batch's rows with the named columns turned to JSON values, for plain values bound for a JSON column. */
export function toJsonSql(source: string, columns: string[]): string {
    if (!columns.length) { return source; }
    return `SELECT * REPLACE (${toJsonColumns(columns).join(', ')}) FROM (${source})`;
}

/** `REPLACE` items that read each named column as JSON. */
function toJsonColumns(columns: string[]): string[] {
    return columns.map(name => `to_json(${ident(name)}) AS ${ident(name)}`);
}

/** Columns worth a glance in the well-known Cloudflare datasets, in the order they read best. */
const PREFERRED_COLUMNS = [
    // http_requests
    'ClientRequestMethod', 'EdgeResponseStatus', 'ClientRequestHost', 'ClientRequestPath', 'ClientCountry',
    'ClientIP', 'CacheCacheStatus', 'EdgeColoCode',
    // firewall_events
    'Action', 'Source', 'RuleID',
    // workers_trace_events
    'ScriptName', 'Outcome', 'EventType',
    // Generic structured logs
    'msg', 'message', 'event', 'logger', 'error',
];

const MAX_DEFAULT_COLUMNS = 8;

/** The columns shown before the user picks: the line for text, else the familiar fields first. */
export function defaultColumns(format: LogFormat, columns: LogColumn[]): string[] {
    if (format === 'text') { return [LINE]; }
    const names = columns.map(c => c.name);
    const preferred = PREFERRED_COLUMNS.filter(name => names.includes(name));
    // Not the time, which has its own column, nor objects, which read better unfolded in the row.
    const time = findColumn(columns, TIME_FIELDS)?.name;
    const rest = columns.filter(c => !c.name.startsWith('_') && c.name !== time && !isNested(c.type))
        .map(c => c.name).filter(name => !preferred.includes(name));
    return [...preferred, ...rest].slice(0, MAX_DEFAULT_COLUMNS);
}

/** A starting query for the SQL tab that says something about these logs: one of the examples. */
export function exampleQuery(format: LogFormat, columns: LogColumn[]): string {
    const examples = exampleQueries(format, columns);
    // The last starter: the general one comes first, a dataset's own question after it.
    return examples.filter(q => q.starter).pop().sql;
}

export interface ExampleQuery {
    label: string;
    sql: string;
    /** A query `exampleQuery` may open the SQL tab with; the last one present wins. */
    starter?: boolean;
}

/** Starting points for the SQL tab: the general ones, then those for the Cloudflare fields present. */
export function exampleQueries(format: LogFormat, columns: LogColumn[]): ExampleQuery[] {
    const names = new Set(columns.map(c => c.name));
    const has = (...fields: string[]) => format === 'json' && fields.every(f => names.has(f));
    const countBy = (label: string, ...fields: string[]): ExampleQuery => ({
        label,
        sql: `SELECT ${fields.join(', ')}, count(*) AS n\nFROM ${VIEW}\nGROUP BY ALL\nORDER BY n DESC\nLIMIT 50`,
    });
    return [
        { label: 'Latest errors', sql: `SELECT *\nFROM ${VIEW}\nWHERE ${LEVEL} = 'error'\nORDER BY ${TS} DESC\nLIMIT 100` },
        { ...countBy('Rows by level', LEVEL), starter: true },
        {
            label: 'Rows per minute',
            sql: `SELECT time_bucket(INTERVAL 1 MINUTE, ${TS}) AS minute, count(*) AS n,\n`
                + `       count(*) FILTER (WHERE ${LEVEL} = 'error') AS errors\nFROM ${VIEW}\nGROUP BY 1\nORDER BY 1`,
        },
        countBy('Rows per file', FILE),
        ...(has('EdgeResponseStatus', 'ClientRequestPath') ? [{
            label: 'Top 5xx paths',
            starter: true,
            sql: `SELECT ClientRequestPath, count(*) AS requests\nFROM ${VIEW}\nWHERE EdgeResponseStatus >= 500\n`
                + 'GROUP BY 1\nORDER BY 2 DESC\nLIMIT 20',
        }] : []),
        ...(has('EdgeResponseStatus') ? [countBy('Requests by status', 'EdgeResponseStatus')] : []),
        ...(has('ClientCountry') ? [countBy('Requests by country', 'ClientCountry')] : []),
        ...(has('CacheCacheStatus') ? [countBy('Cache status', 'CacheCacheStatus')] : []),
        ...(has('ClientIP') ? [countBy('Top client IPs', 'ClientIP')] : []),
        ...(has('ScriptName', 'Outcome') ? [countBy('Outcomes by script', 'ScriptName', 'Outcome')] : []),
        ...(has('Action', 'RuleID') ? [countBy('Firewall actions by rule', 'Action', 'RuleID')] : []),
    ];
}
