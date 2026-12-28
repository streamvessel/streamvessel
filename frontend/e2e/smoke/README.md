# Transfer UX smoke test

`transfer-ux.spec.ts` checks what the user sees while files and folders move, copy, delete,
rename, drag and save, in both explorer views, against the rules below. Each scenario runs the
extension build in Chrome against MiniStack (an S3 emulator in Docker), with every storage write
delayed 250 ms so a transfer can be watched, and records a video.

It has its own config, `playwright.smoke.config.ts`, so CI's suite never runs it (CI still
type-checks and lints it). It waits through quiet periods on purpose (`holdQuiet` holds the only
`waitForTimeout`) and takes about six minutes.

**It can fail.** Each scenario asserts with labelled `expect.soft` checks ("the emptied subfolder
goes"). `run.ts` exits with Playwright's status, so a broken check fails the command and the
workflow, and the summary marks the scenario ❌ with the checks it broke. Videos are kept either way.

**Drags are real mouse drags** (`mouseDrag` in `e2e/helpers/dnd.ts`), not `dragRowToRow`'s
synthetic events, which skip the browser's decision whether a drag starts at all.

## Run it

```bash
pnpm run e2e:smoke
```

From GitHub: Actions › **Transfer UX smoke test** › Run workflow
(`.github/workflows/transfer-ux-smoke.yml`), optionally naming scenarios. The run's summary page
shows the results table; its `transfer-ux-smoke` artifact holds everything listed under Results.

`run.ts` starts this checkout's MiniStack, builds the extension and runs the spec, on any OS
with Docker. Options, as environment variables:

- `SMOKE_GREP="E1 |D7 "`: only some scenarios (the id, then a space, so `D1 ` doesn't match `D10`).
- `NO_BUILD=1`: reuse `dist/extension`. Rebuild after any change under `src/`.
- `OUT=<dir>`: where results go (default `smoke-results/`). A non-empty folder that no earlier
  run wrote is refused, not emptied.

Results:

- `summary.md`: the results table, with each scenario's readings and the checks it broke
  (written by `summary.ts`).
- `results.json`: Playwright's own results. Each scenario's readings are attachments on it,
  `reading:<id>` and `reading:<id>-undo`, for example
  `{"masks":0,"counts":[12,9,7,6,3,0],"lists":3}`.
- `videos/<id>.webm`: 1280×800, one per scenario, about 0.5 MB each (L2 is about 2.4 MB).

Videos are recorded only when `E2E_VIDEO_DIR` is set (read by `launchExtensionContext` in
`e2e/fixtures/extension.ts`).

## The rules under test

1. **Nothing blinks.** No view shows its loading mask for a change it can show in place, or for
   a change it doesn't show at all. Navigating to another folder is a load and may show one.
2. **What leaves, leaves the screen as it leaves.** A moved or deleted file's row goes at once,
   wherever it is visible. A moved folder goes after its last file. A folder the move emptied
   (an S3 folder exists only while something sits under it) goes once the move ends, from the
   file list, the folder tree and the tree-table.
3. **Nothing comes back.** A row that left stays gone, also on a page the user scrolls to later
   (a folder over 1,000 entries fetches its next page ahead).
4. **What arrives shows up** where it is visible.
5. **Quiet on the wire.** A move doesn't re-list folders once per file.
6. **Undo puts it all back, the same way.** Where the app offers Undo (a move within one
   connection, a rename, a delete), pressing it restores storage exactly, and the screen follows
   by the same rules: what returns shows where it is visible, one by one, with no mask.

## Reading the results

- **masks**: loading overlays (table, tree-table or folder tree) that appeared while the transfer
  ran. **Must be 0.** Every scenario asserts it.
- **counts**: the watched rows' count, sampled every 100 ms, repeats dropped. Steps between start
  and end (`[12,9,7,6,3,0]`) mean rows left as their files did; after an Undo they climb back
  (`[0,3,6,7,9,12]`). A jump from full to empty means they left only at the end (breaks rule 2).
  Empty where the scenario watches no rows.
- **lists**: listing requests sent to storage from the paste or drop to the end of the quiet
  period, including the transfer's own listing of the folders it moves. Expect 0–8. A count that
  grows with the number of files moved means something re-lists per object (rule 5). E1, E2, E4
  and T1 assert a bound below the number of objects they move.

A failed scenario names its broken check in the output and in `summary.md` (such as
`d1 left the folder tree`). Watch its video before changing code: most first-run failures were
the harness (a selector, a timeout), not the app.

## Scenarios

Every scenario that moves within one connection, or renames, ends with **Undo**
(`undoAndWatch`): the Undo bar must appear, and pressing it must restore both buckets exactly,
with no mask, and show what came back where it is visible (see "What each Undo must show").
Copies offer no Undo. A delete's Undo is part of the scenario (E6, T4).

Each scenario seeds its own buckets: `e2e-default-bucket`, plus `e2e-second-bucket` where it says
"bucket 2". "Left" and "right" are the Explorer's two panes.

### Explorer view, cut and paste

| ID | Scenario | Setup and steps | Expected |
|---|---|---|---|
| E1 | Folders moved to another bucket while their parent is on screen | Left at `logs/cf/` (4 folders × 6 files, `readme.txt`); right at bucket 2 `in/`. Select the 4 folders, Cut, Paste on the right. | The folders leave the left list one by one and leave its folder tree; they arrive on the right; `readme.txt` stays; no mask. |
| E2 | A pane inside a folder being moved | Left inside `logs/d1/` (12 files). Cut `d1` from the folder tree, Paste on the right (bucket 2). | The files leave the open folder one by one; the pane ends empty; no mask. |
| E3 | Everything moved out empties the folders above | Left at `sv/7c/cf/`, which holds only `d1/` and `d2/`. Move both to bucket 2, then go up to `sv/` by the breadcrumb. | No mask during the move. `sv/` shows empty, and the folder tree no longer has `7c` or `cf`. |
| E4 | Files leave a subfolder of the folder on screen | Left at `logs/` (`big/` with 10 files, `other.txt`); right inside `logs/big/`: select all, Cut, go to `archive/`, Paste. | The left pane shows no mask while files move; `big` leaves once empty; `other.txt` stays. |
| E5 | A folder copied to the other pane | Copy `logs/d1/` (8 files) to bucket 2 `in/`. | The source stays; the copy shows on the right; no mask. |
| E6 | A folder deleted, then Undo | Select `d1`, Delete, confirm, Undo. | The row and its tree node leave at once; Undo brings the row back; nothing was deleted; no mask. |
| E7 | A moved row on a page not shown yet | Both panes in `big/` (1,100 files; page one holds 1,000). The right pane scrolls to the end, Cuts `f1099.txt`, Pastes into `out/`. The left pane, which fetched page two ahead, scrolls to the end. | `f1099.txt` doesn't appear on the left; no mask. |

### Tree-table view, menu cut, copy and delete

| ID | Scenario | Setup and steps | Expected |
|---|---|---|---|
| T1 | A folder moved within the bucket | Expand `src/d1/` (10 files). Cut `src/d1`, Paste on `dst`. | Its files leave one by one; `src/d1` leaves; `src`, now empty, leaves; no mask. |
| T2 | A folder copied within the bucket | Copy `src/d1` (6 files), Paste on `dst`. | The source stays; no mask. |
| T3 | Files moved out of a nested folder | Expand `a/b/` (8 files), select all, Cut, Paste on `out`. | Rows leave one by one; `a/b` and then `a` leave once empty; no mask. |
| T4 | A folder deleted, then Undo | Delete `logs/d1` from its menu, confirm, Undo. | The row leaves at once; Undo brings it back; no mask. |

### Drag and drop

| ID | Scenario | Setup and steps | Expected |
|---|---|---|---|
| D1 | List → other pane's list, other bucket | Drag folder `logs/d1` (10 files) from the left list onto the right list (bucket 2 `in/`). | `d1` leaves the left list and folder tree, shows on the right; no mask. |
| D2 | Ctrl+drag list → other pane's list | As D1, with Ctrl. | A copy: `d1` stays on the left and shows on the right; no mask. |
| D3 | Several files → a folder in the same list | Select 6 files in `logs/`, drag one onto `archive`. | All 6 move; rows leave one by one; `archive` stays; no mask. |
| D4 | A file → a folder in the same pane's tree | Drag `logs/a.log` onto the tree node `archive`. | It moves; its row leaves; `b.log` stays; no mask. |
| D5 | Tree-table: a folder → another folder | Expand `src/d1/` (8 files), drag `src/d1` onto `dst`. | Rows leave one by one; `src/d1` and the emptied `src` leave; no mask. |
| D6 | Tree-table: Ctrl+drag a file → a folder | Ctrl+drag `a.log` onto `dst`. | A copy: `a.log` stays; no mask. |
| D7 | Tree → list, same pane | Drag the tree node `logs/d1` onto the list row `archive`. | `d1` moves; it leaves the list and the tree; `keep.txt` stays; no mask. |
| D8 | List → tree, same pane | Drag the list row `d1` onto the tree node `logs/archive`. | As D7. |
| D9 | Tree → tree, same pane | Drag the tree node `logs/d1` onto the tree node `logs/archive`. | As D7. |
| D10 | Tree → other pane's list | Drag the left tree node `logs/d1` onto the right list (bucket 2 `in/`). | `d1` moves to bucket 2 and shows on the right; it leaves the left list and tree; no mask. |
| D11 | List → other pane's tree | Drag the left list row `d1` onto the right tree node `in`. | As D10. |
| D12 | Tree → other pane's tree | Drag the left tree node `logs/d1` onto the right tree node `in`. | As D10. |

D7–D12 share one setup: `logs/` holds `d1/` (8 files), `archive/` and `keep.txt`; bucket 2 holds `in/`.

### Rename

| ID | Scenario | Setup and steps | Expected |
|---|---|---|---|
| R1 | A folder renamed in the Explorer | `logs/d1/` (8 files) and `keep.txt`. Select `d1`, toolbar Rename, `d1-renamed`. | The new name shows in the list and the tree, the old one is gone; no mask. Undo brings the old name back in both. |
| R2 | A folder renamed in the tree-table | As R1, from the row menu of `logs/d1`. | As R1, in the tree-table. |

### A change during a listing that fails

| ID | Scenario | Setup and steps | Expected |
|---|---|---|---|
| F1 | A subfolder emptied while the folder's listing fails | Left at `logs/` (`big/` with 6 files, `other.txt`); right inside `logs/big/`: select all, Cut, go to `archive/`. The next listing of `logs/` is held 5 s, then refused with a 400 (the SDK does not retry it); later ones go through. Refresh the left pane, then Paste on the right, so the re-list for the emptied `big` waits on the held listing. | No error before the moves settle (the re-list really waited). After the failure the pane still re-lists: `big` goes, `other.txt` stays, no mask. |

### What each Undo must show

| ID | After Undo |
|---|---|
| E1 | The 4 folders are back on the left (list and tree) and gone from the right. |
| E2 | The 12 files are back in the open folder, arriving one by one. |
| E3 | `7c` is back in `sv/`, in the list and the tree. |
| E4 | `big` is back on the left; the files left `archive/` on the right. |
| E7 | `f1099.txt` is back at the end of the left pane. |
| T1, D5 | `src` is back. |
| T3 | `a` is back. |
| D1 | `d1` is back on the left and gone from the right. |
| D3 | All 6 files are back in `logs/`. |
| D4 | `a.log` is back. |
| D7–D12 | `d1` is back in the left list and tree. |
| L1 | `big/f0005.txt` is back in place. |
| L2 | `big` is back. |
| R1, R2 | The old name is back, the new one gone. |

### Tree-table over 1,000 rows

| ID | Scenario | Setup and steps | Expected |
|---|---|---|---|
| L1 | A row moved out of a paged folder | Expand `big/` (1,100 files: 1,000 and a Load more row). Cut `big/f0005.txt`, Paste on `aout`. Then scroll down and press Load more. | The row leaves in place; no mask; Load more loads the rest and goes away; `f1099.txt` shows at the end. |
| L2 | A 1,100-file folder moved while expanded | Expand `big/`, Cut it, Paste on `aout`. Writes run at full speed. | Rows leave as they move; at the end `big` is gone with no Load more row left behind; no mask. |

## Not covered

- **The web build** (account connections): transfers go through the backend. The change
  handling is shared; the web wire isn't exercised.
- **WebDAV, Drive and GitHub.** WebDAV and Drive folders outlive their contents, so a moved
  folder there gets one quiet re-list instead of being removed.
- **The desktop app** (same renderer bundle).
- **A moved row on a tree-table page not shown yet.** The tree-table can only act on loaded rows;
  a unit spec (`explorer.service.spec.ts`) covers it.

## Adding a scenario

Put it in the section for its view and gesture, with that section's next id, and start its title
with the id and a space: the video and readings are named after it, and `SMOKE_GREP` matches it.
Follow the shape of the others:

1. Seed its buckets (`seedBucket`) and call `slowStorage(context)`.
2. Open the view: `openSeeded()`, or `openSeededExplorerView()` and `twoPanes(page)` for the
   Explorer.
3. Get to the starting state.
4. `startWatching(page, rows, paneIndex, storage)`.
5. Make the change.
6. Wait on storage (`listKeys`) for it to finish, then `settle(page, storage)`, which holds a
   quiet period and files the readings.
7. Assert with `expect.soft` and a label naming the expectation, so one run reports every
   broken one.
8. Where the app offers Undo, end with `undoAndWatch`.

Add its row to the tables above, and an "After Undo" row where the app offers Undo. Add any
route through `routeStorage`, which removes it after the scenario.
