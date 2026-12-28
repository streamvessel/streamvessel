import type { AsyncDuckDB, AsyncDuckDBConnection } from '@duckdb/duckdb-wasm';
import {
    alterTypeSql, createViewSql, FILE, ident, isJson, isNested, LINE, literal, LogColumn, LogFormat, reconcileType, renameClashes, TABLE,
    toJsonSql, VIEW,
} from './log-sql';

/**
 * The DuckDB release the bundled JSON extension was built for (`vendor/duckdb/extensions/`).
 * DuckDB fetches an extension from `<repository>/<its own version>/wasm_eh/`, so a package bump
 * that changes the version needs the matching file vendored beside it; `open` checks the two
 * agree, so a mismatch is a clear error rather than a failed fetch.
 */
export const DUCKDB_VERSION = 'v1.5.4';

/** A wasm module the page's CSP refuses fails inside the worker, and instantiate never settles. */
const OPEN_TIMEOUT_MS = 30_000;

export interface LoadedFile {
    /** Shown as the row's `_file`. Unique within one database. */
    name: string;
    bytes: Uint8Array;
}

export interface FileFailure {
    name: string;
    error: string;
}

export interface QueryResult {
    columns: string[];
    rows: Record<string, string | null>[];
}

class LogEngineError extends Error {
    override name = 'LogEngineError';
}

type Registered = LoadedFile & { path: string };

/** The column DuckDB names each row's registered path in, before `_file` replaces it. */
const SOURCE_PATH = '_sv_path';

function assetUrl(path: string): string {
    return new URL(`assets/duckdb/${path}`, document.baseURI).href;
}

export function messageOf(error: unknown): string {
    return (error as { message?: string })?.message ?? String(error);
}

function withTimeout<T>(work: Promise<T>, ms: number, message: string): Promise<T> {
    let timer: ReturnType<typeof setTimeout>;
    const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new LogEngineError(message)), ms);
    });
    return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

/**
 * One viewer's DuckDB: a worker of its own holding one table of log rows, read through the view
 * `log` that adds each row's time and level. Call from outside the Angular zone: the worker's
 * replies resolve where it was created, and a query per keystroke should not redraw the app.
 */
export class LogDatabase {

    private format?: LogFormat;
    private columns: LogColumn[] = [];
    private sequence = 0;
    /** One connection: a query run inside a load's transaction, if it fails, aborts the load. */
    private turn: Promise<unknown> = Promise.resolve();

    private constructor(private readonly db: AsyncDuckDB, private readonly conn: AsyncDuckDBConnection) {
    }

    static async open(): Promise<LogDatabase> {
        const duckdb = await import('@duckdb/duckdb-wasm');
        const worker = new Worker(assetUrl('duckdb-browser-eh.worker.js'));
        const db = new duckdb.AsyncDuckDB(new duckdb.VoidLogger(), worker);
        try {
            await withTimeout(db.instantiate(assetUrl('duckdb-eh.wasm')), OPEN_TIMEOUT_MS,
                'The log engine did not start. This build may not allow WebAssembly.');
            const conn = await db.connect();
            const version = await db.getVersion();
            if (version !== DUCKDB_VERSION) {
                throw new LogEngineError(`The log engine is DuckDB ${version}, but its JSON reader is for ${DUCKDB_VERSION}.`);
            }
            // Extensions come from the app's own files: a Chrome extension may not load remote code.
            await conn.query(`SET custom_extension_repository = ${literal(assetUrl('extensions'))}`);
            await conn.query('LOAD json');
            // The SQL tab runs what it is given: it must not point extensions elsewhere or move the zone.
            await conn.query('SET lock_configuration = true');
            return new LogDatabase(db, conn);
        } catch (error) {
            await db.terminate();
            throw error;
        }
    }

    get loadedFormat(): LogFormat | undefined {
        return this.format;
    }

    get schema(): LogColumn[] {
        return this.columns;
    }

    /**
     * Adds files of one format; the first call decides the format for the database's life. Answers
     * the files that would not load. When a batch fails, each of its files is tried alone, so one bad
     * file does not take the others with it; the retry reads what is already registered, because
     * registering transferred the bytes to the worker.
     */
    add(format: LogFormat, files: LoadedFile[]): Promise<FileFailure[]> {
        return this.inTurn(() => this.addNow(format, files));
    }

    query(sql: string): Promise<QueryResult> {
        return this.inTurn(() => this.queryNow(sql));
    }

    private inTurn<T>(work: () => Promise<T>): Promise<T> {
        const next = this.turn.then(work);
        this.turn = next.catch(() => undefined);
        return next;
    }

    private async addNow(format: LogFormat, files: LoadedFile[]): Promise<FileFailure[]> {
        if (!files.length) { return []; }
        if (this.format && this.format !== format) {
            throw new LogEngineError(`These files are ${format}, but this view already holds ${this.format} logs.`);
        }
        const registered: Registered[] = files.map(file => ({
            ...file,
            // read_text refuses a whole file over one invalid byte; this replaces it with U+FFFD.
            bytes: format === 'text' ? new TextEncoder().encode(new TextDecoder().decode(file.bytes)) : file.bytes,
            path: `f${this.sequence++}`,
        }));
        try {
            await Promise.all(registered.map(file => this.db.registerFileBuffer(file.path, file.bytes)));
            try {
                await this.insert(format, registered);
                return [];
            } catch (error) {
                if (registered.length === 1) { return [{ name: registered[0].name, error: messageOf(error) }]; }
            }
            const failures: FileFailure[] = [];
            for (const file of registered) {
                await this.insert(format, [file])
                    .catch(error => failures.push({ name: file.name, error: messageOf(error) }));
            }
            return failures;
        } finally {
            await Promise.all(registered.map(file => this.db.dropFile(file.path).catch(() => undefined)));
        }
    }

    private async queryNow(sql: string): Promise<QueryResult> {
        const table = await this.conn.query(sql);
        const columns = table.schema.fields.map(field => field.name);
        const rows = table.toArray().map(row => row.toJSON() as Record<string, string | null>);
        return { columns, rows };
    }

    async close(): Promise<void> {
        await this.conn.close().catch(() => undefined);
        await this.db.terminate();
    }

    /** The row's source file by the name it was given, not the registered path. */
    private fileColumn(files: Registered[], pathColumn: string): string {
        return `CASE ${pathColumn} ${files.map(f => `WHEN ${literal(f.path)} THEN ${literal(f.name)}`).join(' ')} END AS ${FILE}`;
    }

    /**
     * Nested objects stay JSON (`maximum_depth = 2`: the row is depth 1, its fields 2): Cloudflare's
     * header and cookie maps hold different keys in every batch, and a STRUCT inferred from one batch
     * refuses the next. The source path gets a name of its own, since `filename = true` refuses a log
     * that has a `filename` field, as Python's JSON loggers write.
     */
    private readJson(files: Registered[]): string {
        const paths = files.map(f => literal(f.path)).join(', ');
        return `read_json([${paths}], format = 'newline_delimited', union_by_name = true,`
            + ` filename = ${literal(SOURCE_PATH)}, maximum_depth = 2, ignore_errors = true)`;
    }

    /** `raw` is the batch's own columns, read first so a log's `_file` field can be moved aside. */
    private jsonSource(files: Registered[], raw: LogColumn[]): string {
        return `SELECT * EXCLUDE (${SOURCE_PATH})${renameClashes(raw, [FILE])}, ${this.fileColumn(files, SOURCE_PATH)}`
            + ` FROM ${this.readJson(files)}`;
    }

    private textSource(files: Registered[]): string {
        const paths = files.map(f => literal(f.path)).join(', ');
        return `SELECT ${LINE}, ${FILE} FROM (SELECT rtrim(unnest(string_split(content, chr(10))), chr(13)) AS ${LINE},`
            + ` ${this.fileColumn(files, 'filename')} FROM read_text([${paths}])) WHERE ${LINE} <> ''`;
    }

    /**
     * Adds the columns a batch brings and widens the ones whose values it would not fit. Answers the
     * batch's columns that must go in through `to_json`: plain values bound for a JSON column, which
     * DuckDB would otherwise parse as JSON text, refusing a plain string.
     */
    private async widenFor(source: string): Promise<string[]> {
        const toJson: string[] = [];
        for (const column of await this.describe(source)) {
            // DuckDB names are case-insensitive: `Level` in one batch is `level` in the next.
            const existing = this.columns.find(c => c.name.toLowerCase() === column.name.toLowerCase());
            if (!existing) {
                await this.conn.query(`ALTER TABLE ${TABLE} ADD COLUMN ${ident(column.name)} ${column.type}`);
                continue;
            }
            const widened = reconcileType(
                await this.typeUnlessAllNull(existing, TABLE, column.type),
                await this.typeUnlessAllNull(column, `(${source})`, existing.type));
            if (widened) {
                // The view reads the column, and DuckDB refuses to alter what a view depends on.
                await this.conn.query(`DROP VIEW IF EXISTS ${VIEW}`);
                await this.conn.query(alterTypeSql(column.name, widened));
            }
            if (isJson(widened ?? existing.type) && !isNested(column.type)) {
                toJson.push(column.name);
            }
        }
        return toJson;
    }

    /**
     * `NULL` for a column DuckDB typed JSON only because every value was null, as a field null
     * throughout one batch is (`OriginResponseStatus` over a batch of cache hits): reconciled as
     * JSON against the other side's BIGINT it would turn the column to JSON. Counted only then.
     */
    private async typeUnlessAllNull(column: LogColumn, relation: string, other: string): Promise<string> {
        if (!isJson(column.type) || isNested(other)) { return column.type; }
        const { rows } = await this.queryNow(`SELECT count(${ident(column.name)})::INTEGER AS n FROM ${relation}`);
        return Number(rows[0]?.['n']) === 0 ? 'NULL' : column.type;
    }

    /**
     * In one transaction: a failure part-way, after a column was added or the view dropped to widen
     * one, would otherwise leave the table out of step with `schema` and break every batch after it.
     */
    private async insert(format: LogFormat, files: Registered[]): Promise<void> {
        let source: string;
        if (format === 'json') {
            // A round trip of its own, before the transaction: the batch's columns as the log has them.
            const raw = await this.describe(`SELECT * FROM ${this.readJson(files)}`);
            source = this.jsonSource(files, raw);
        } else {
            source = this.textSource(files);
        }
        await this.conn.query('BEGIN TRANSACTION');
        try {
            if (!this.format) {
                await this.conn.query(`CREATE TABLE ${TABLE} AS ${source}`);
            } else {
                const toJson = await this.widenFor(source);
                await this.conn.query(`INSERT INTO ${TABLE} BY NAME ${toJsonSql(source, toJson)}`);
            }
            const columns = await this.describe(`SELECT * FROM ${TABLE}`);
            await this.conn.query(createViewSql(format, columns));
            await this.conn.query('COMMIT');
            this.format = format;
            this.columns = columns;
        } catch (error) {
            await this.conn.query('ROLLBACK');
            throw error;
        }
    }

    private async describe(source: string): Promise<LogColumn[]> {
        const { rows } = await this.queryNow(`DESCRIBE ${source}`);
        return rows.map(row => ({ name: row['column_name'], type: row['column_type'] }));
    }
}
