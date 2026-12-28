# The log viewer runs DuckDB-wasm

How logs are read, loaded, queried and drawn in the browser.

"View as log" (a file named like a log: `.log`, `.jsonl`, `.ndjson`, rotated `.log.1`, any of
them `.gz` or `.zst`, Cloudflare Logpush's `<start>_<end>_<hash>.log.gz` and Datadog's log archives,
`archive_<HHmmss>.<n>.<id>.json.zst` or `.json.gz`, and Azure Monitor's `PT1H.json` and `PT05M.json`,
never any other `.json`; zstd is decoded by
`fzstd`, `import()`ed on first use, since no browser's `DecompressionStream` reads it) and "View logs" (a folder, read two
levels down, which is where a Logpush dataset keeps its `YYYYMMDD/` batches and a Datadog archive
its `dt=…/hour=…/` files; it lists at most 400 folders, depth first and last-named first, so a long dated layout loads its newest days;
an Azure Monitor archive is the exception, below) open
`LogViewerComponent` (`file-actions/log-viewer/`). It reads each file through the connector
(`downloadStream`, on `viewAs` for a `.gz` or `.zst`, so it gets the same decompression and
`Content-Encoding` handling as View), loads the bytes into DuckDB-wasm in a worker of its own, and
answers three views from there, laid out after Cloudflare's: **Events** (Workers Logs: a fields
sidebar with each field's top values, filter chips, time presets, a histogram, rows that unfold
into a tree), **Table** (Log Explorer: one bar of search, condition chips, Level, Columns, Order,
time and a one-line view of its SQL; on a viewer at least 1500px wide the query can move to a side
panel of field/operator/value rows instead, kept in `log_viewer_table_layout`; its first columns
leave out a level or status field that the rows first loaded show only repeats Level, `levelEchoSql`,
decided by the values and never by the field's name) and **SQL** (a
Monaco console with the schema beside it, examples, recent queries, CSV). Events and Table edit one
`LogFilter`, whose SQL condition is a chip like any other; the view last picked is kept in
`KeyValueStorage` (`log_viewer_view`). There is no step before the logs: a folder of at most 200 log
files loads all of them, and a larger one opens on its newest hour (at most 200 files). Each file is
one request, and at six connections per host the request count, not the engine, is what a busy
folder costs. The database is added to, never rebuilt: a wider time preset or a custom range loads
the files it covers that are not loaded yet (counted back from the newest file), the histogram's
hatched block loads every file not loaded, "Check for new files" lists the folder again and offers
the files that arrived, and Follow lists it every minute and loads them. `requested` holds the files
handed to a load; the files Stop leaves unread are taken out of it, so a later load reads them. A
file whose read or insert failed stays in it and is set aside (`setAside`): no range reads it again
until the user presses Retry (`retryFailed`), which is what keeps a broken file from being re-read by
every wider range.

An Azure Monitor archive (`resourceId=/…/y=/m=/d=/h=/m=/PT1H.json`, or a Log Analytics or Sentinel
export's `WorkspaceResourceId=/…/PT05M.json`) sits a dozen folders down, so the walk follows it to the
end instead of stopping two levels in (`inAzureArchive`). One container holds a path per resource, so
those folders are taken newest first across all of them (`walkRank`): depth first, the last-named
resource would take the whole budget. Its files are JSON lines, except a flow log's, one
`{"records": [...]}` document, which `azureRecordLines` turns into lines.

Which files a range covers comes from each file's span (`logFileBelow`, `log-files.ts`), in order
of trust:

1. A Logpush name's window.
2. A date in the name, read as UTC (`2026-10-20`, `20261020T1430Z`; the most precise wins, then the
   last). A day or an hour is a stretch of its own. A minute or second only marks an edge of the
   file (logback stamps its start, ALB its end), so it counts as the hour on either side. A lone
   `-12` after a dashed day is logback's index, not an hour.
3. Folders laid out by date (`2026/10/20/14/`, `y=2026/m=10/d=20/h=14/`,
   `dt=2026-10-20/hour=14/`, `20261020/`). The deepest
   date wins across layouts, ties going to the plainer one. A date that ends above the folder the
   viewer opened is when it was put away (`backups/2023-05-01/logs/`) and is ignored; one that runs
   into it, as `2026/` opened over `10/20/`, counts.
4. The upload time.

A span ends on its last millisecond (`bucket`), because `overlaps` counts an end as reached.

A folder can be copied in one go. That shows as at least ten upload times with a quarter of them
within ten minutes of the newest (`uploadsClustered`). Its upload times then say nothing, and those
files count as untimed: the time panel says how many, and a large folder opens on its first 200 files
of everything rather than its newest hour. Every listing re-checks, and once copied a folder stays
so. A range reads every placed file it covers, but the untimed ones only up to 200 in all, the open
included (`needed`, `untimedRead`), so clicking ranges never reads a whole copied folder.
"Everything here" and the hatched block read the rest. Once a file loads, it is placed by its own rows (`placeLoaded`, `placedBy: 'contents'`),
which beats all four. Among files nothing places, the current file of a rotation is read before `.1`.

Rules that are load-bearing:

- **The engine is lazy.** `log-database.ts` imports `@duckdb/duckdb-wasm` by `import()` only, and
  the wasm (36 MB) and worker are assets under `assets/duckdb/`, fetched when a viewer opens. A
  static import puts the package in the SvModule chunk.
- **No remote code.** DuckDB's JSON reader is an extension it would download from
  `extensions.duckdb.org`, which a Chrome extension may not do. It is vendored in
  `vendor/duckdb/extensions/` and DuckDB is pointed at it; see `vendor/duckdb/README.md` before
  bumping the package, because the path is tied to the DuckDB version and `DUCKDB_VERSION`
  checks the two agree.
- **The extension CSP carries `'wasm-unsafe-eval'`**, which is what lets Chrome compile any
  WebAssembly. Without it the compile fails inside the worker, and `open` gives up after 30 s with
  "did not start" rather than hanging the dialog.
- **Desktop runs it from `file://`.** The electron configurations inherit the same assets, and
  Electron's `file://` renderer starts the worker and fetches the wasm and the JSON reader from
  disk (`e2e/specs/electron-log-viewer.spec.ts`; see `targets-and-runtime.md` § The desktop app for why the renderer stays
  on `file://`).
- **Every name and value that reaches SQL goes through `ident`/`literal`** (`log-sql.ts`). Field
  names and values come out of the logs, and the filter bar builds statements from them. A
  comparison's number is the only bare value, and only after `Number()` parses it (`fieldSql`).
- **The search box reads a nested field's values, never its keys** (`searchSql`), or "accept"
  matches every Cloudflare row through its header map. A nested column is searched in its
  `to_json` text with every `"key":` removed by a regex, for the needle JSON-escaped the same way,
  behind a plain `contains` on that text so the regex runs only on candidate rows. That is why the
  WHERE builders take the view's columns (`viewColumns`). Leaf extraction with `json_extract(…,
  '$..*')` and a lambda measured 2–3× slower per column than the regex on 300k rows.
- **Nested objects stay objects (`maximum_depth = 2`).** Depth 1 is the row itself, so `1` turns
  every field into JSON; at 2 a header map loads as a STRUCT of JSON values. Cloudflare's header and
  cookie maps hold different keys in every batch, so `reconcileType` widens a nested type against
  anything else, a nested type or a plain one, to `JSON`, never to `VARCHAR`, whose STRUCT notation
  the row's tree cannot open (`log-viewer.spec.ts` § "across batches" and § "a string there" load
  more files than one insert takes). That is how DuckDB itself types a field that is an object in
  one file and a string in another of the same batch. Plain values meet a JSON column through
  `to_json` on both sides: the `ALTER … USING to_json(col)` that widens it (`alterTypeSql`), and the
  later batch's `SELECT * REPLACE (to_json(col) …)` (`widenFor`, `toJsonSql`), because a plain cast
  parses a string as JSON text and refuses it. Text derived from a JSON column (the level, the time,
  its top values, a table cell) reads its strings without their quotes, through
  `json_extract_string(col, '$')` (`textOf`) or the row's parsed tree (`cellText`): `"error"` with
  its quotes is no level. A condition on a JSON column reads it the same way (`asJson`, applied when
  a condition is made and again when a batch widens its field). A field null throughout a batch is
  typed `JSON` too, and counts as no type at all (`typeUnlessAllNull`), or a numeric column would
  widen to JSON. The page reads every nested column through `to_json` (`pageSql`, `isNested`), and
  a path filter from the tree reads `json_extract_string(to_json(col), <JSON pointer>)`: a pointer
  escapes every key, a JSONPath does not.
- **Rows are one virtual list, never pages** (`rows/log-rows.component.ts`). Only the rows in
  view are drawn and each 100-row page is read when it scrolls in (`LogRowSource.read`, an
  `OFFSET` query), so the scrollbar spans the whole query. Rows unfold in place, so they differ in
  height: the list uses the CDK's `autosize` strategy (`@angular/cdk-experimental`), not the
  fixed-size scrollers the explorer uses (PrimeNG `virtualScroll`, CDK `itemSize`), which would
  misplace every row after an unfolded one. `@angular/cdk-experimental` is published against one exact `@angular/cdk`, so `package.json`
  pins both to the same version: bump them together. A refresh while files load keeps the reader's place
  (`keepPosition`); a new query goes back to the top and folds the open rows.
- **Queries run outside the Angular zone** (the worker answers where it was created) and the
  component re-enters with `zone.run` only to assign results, as with the byte pumps in `transfers.md`.
- **A batch loads in one transaction** (`LogDatabase.insert`). `ADD COLUMN`, the view dropped to
  widen a type and the `INSERT` commit together or not at all; a half-applied batch left the table
  out of step with `schema` and broke every batch after it. A failed batch is retried one file at a
  time from what is still registered, since `registerFileBuffer` transfers the bytes to the worker.
- **Lists and queries name the view's columns, not the table's** (`viewColumns`). The view renames
  a log's own `_ts`, `_level` or `_row` to `_ts_field` and so on; `store.schema` still says `_ts`,
  which in the view is the derived time.
- **The source path has a column of its own (`_sv_path`)**, never `filename = true`, which DuckDB
  refuses for a log with a `filename` field, as Python's JSON loggers write. Text logs are decoded
  leniently before `read_text`, which refuses a whole file over one invalid byte.
- **Time presets count back from the newest event loaded**, never from now: logs are usually read
  days after they were written, and "the last hour" of a week-old export would be empty.
- **Times are UTC because the browser build has no ICU — keep it that way.** Core DuckDB treats
  `TIMESTAMPTZ` as UTC, so the casts in `log-sql.ts` convert an offset to UTC whatever the viewer's
  zone (checked with the browser in Europe/Berlin). With ICU loaded, as in the Node build, the same
  casts shift by the session zone, which DuckDB-wasm takes from the browser. `SET TimeZone` is no
  fix either: in the browser it autoloads ICU from the vendored folder, which does not hold it, and
  the engine fails to start. Do not vendor ICU without re-checking every cast under a non-UTC zone.
- **The configuration is locked after setup** (`lock_configuration`), so a query in the SQL tab
  cannot point `custom_extension_repository` at a remote host. `LogDatabase` also runs queries and
  inserts one at a time on its one connection: a query that failed inside a load's transaction
  aborted the load.

The unit specs fake the engine (`LogStore`); `e2e/specs/log-viewer.spec.ts` is what runs the real
one against MiniStack, under the extension CSP, with the vendored JSON reader. A pull request runs it only
when it touches a path in the `log-viewer` filter of `ci.yml`'s `install` job (about 70 s saved
otherwise); every push to master runs it. When the viewer gains a dependency outside its folder,
add that path to the filter.
