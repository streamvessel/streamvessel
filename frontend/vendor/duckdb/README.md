# Vendored DuckDB extensions

The log viewer runs DuckDB-wasm (`@duckdb/duckdb-wasm`), whose JSON reader is an extension
rather than part of the core module. Left to itself, DuckDB downloads it from
`extensions.duckdb.org` on first use, and a Chrome extension may not load remotely hosted code.
So the file is shipped with the app and DuckDB is pointed at it
(`custom_extension_repository`, set in `log-database.ts`).

`angular.json` copies `extensions/**/*.wasm` to `assets/duckdb/extensions/` in the web and
extension builds. DuckDB looks for `<repository>/<its version>/wasm_eh/<name>.duckdb_extension.wasm`,
which is why the path carries the version.

| File | Source | SHA-256 |
|---|---|---|
| `extensions/v1.5.4/wasm_eh/json.duckdb_extension.wasm` | `https://extensions.duckdb.org/v1.5.4/wasm_eh/json.duckdb_extension.wasm` | `993b19f7929cc305b2529c548f2842e8e7a5b112d1c88f31c84798b51901ca16` |

The file is signed by DuckDB, and DuckDB verifies the signature when it loads it, so serving it
from our origin changes nothing about its trust.

## Upgrading `@duckdb/duckdb-wasm`

A package version that moves the DuckDB release (`SELECT version()`) needs the matching file:

1. Download `https://extensions.duckdb.org/<version>/wasm_eh/json.duckdb_extension.wasm` into
   `extensions/<version>/wasm_eh/` and delete the old version's folder.
2. Set `DUCKDB_VERSION` in `src/app/sv/storage-manager/file-actions/log-viewer/log-database.ts`.
3. Update the table above.

Skipping a step is caught: the viewer refuses to start when `DUCKDB_VERSION` disagrees with
the engine, and `e2e/specs/log-viewer.spec.ts` fails when the JSON reader is missing.
