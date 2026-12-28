# Reading the audit log

Every MCP tool call, and each trusted redirect URI added or removed, writes an `audit_log` row
(see `mcp-server.md` for the writing side). This note covers reading it: the web app's Activity
log page and its CSV download. The backend calls it the audit log; every word the user reads says
"Activity log".

## Rules that are load-bearing

- **Every read is scoped to the signed-in user inside `AuditLogFilter#toSpecification`.** The user
  id is its first predicate and is not a field of the filter, so no caller can leave it out. A
  token or connection id of another account in a filter matches nothing.
- **Pages continue from the last row read, never from an offset, and have no total.** The cursor
  is the row's `(created_at, id)`; the order is `created_at DESC, id DESC`, and the keyset
  predicate `created_at <= t AND (created_at < t OR id < i)` keeps the scan on
  `idx_audit_log_user_time`. An offset would skip or repeat rows written while someone reads, and
  a count is an unbounded scan of a table that only grows. Build a cursor only with
  `AuditLogCursor.after`, from a row read back from the database: Postgres keeps microseconds.
- **An export reads a slice at a time, each in its own transaction, and stops at
  `app.mcp.audit-log.export-max-rows`.** The pool has 5 connections and the heap is 128 MB, so an
  export must neither hold a connection for its length nor more than one slice of rows.
  `AuditLogReader#slice` is called through the bean, so each slice is its own transaction.
- **The export is written in the request's own thread**, not a `StreamingResponseBody`: virtual
  threads make the blocking cheap, no async timeout cuts a long file, and the one-export-per-user
  claim is released in a `finally`. A second export while one runs is 429. The claim comes before
  any query, the truncation check included, so a refused request costs nothing. The claim is held
  in memory, which is one per user only while the app runs as one instance.
- **Every text cell of the CSV passes `AuditLogCsv#text`**: quoted, quotes doubled, and a leading
  `'` before `= + - @`, tab or CR. Keys, targets and names come from AI apps and users; a
  spreadsheet would otherwise run them as formulas.
- **A packaged client's token may read and export the log** (as it may list tokens); switching the
  log off still needs the web session. An MCP token never reaches `/api/**`, so no agent reads
  what it did.
- **Names are resolved, never stored.** `AuditLogNames` names a row's token from the reader's own
  tokens (revoked ones too: tokens are never deleted) and its connection from the reader's owned
  and shared connections. A deleted connection, or one no longer shared, has no name; the web app
  says so.
- **`target` is text.** It holds `bucket/key` for a copy or move, `automation <id> [-> url]`, or a
  URL. Nothing parses it.

## Routes

All under `/api/mcp/audit-log`, so `app.mcp.enabled=false` answers 404 with the rest of MCP.

- `GET /` — `{items, nextCursor}`, newest first. `size` defaults to 50, at most 200.
- `GET /actions` — the distinct actions recorded in the range, sorted, for the Action filter.
- `GET /export` — `text/csv`, named `activity-log_<from>_<to>.csv` (UTC dates).
  `X-Audit-Log-Truncated: true` when the cap cut it; the header is exposed to the extension's CORS
  origin.

The filter parameters are shared: `from` (inclusive) and `to` (exclusive), ISO instants between
1970 and 9999 (outside them the database fails, so they are a 400); `from` absent means 30 days
before `to`, or before now; repeatable `action`, `outcome` (`OK`, `ERROR`, `REFUSED`), `tokenId`
(`none` for rows no token wrote) and `connectionId`, at most 50 values each; `bucket` (exact);
`q`, up to 200 characters, matched without case in the object key and the target, with `%` and `_`
taken literally. A malformed value is 400.

## What is left out

- Retention: nothing deletes rows yet. The default 30-day range and the export cap bound the
  common reads, not the table.
- The free-text search has no index of its own; it scans the user's rows in the range.
- Rows hold no error text, so a failed call says only that it failed.
