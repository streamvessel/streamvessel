---
name: transfer-ux-smoke
description: Use when the user asks for a smoke test, a UX check or videos of moving, copying, deleting or dragging files and folders in the explorer — in the two-pane Explorer view, the tree-table view, between the folder tree and the file list, or between panes — or after changing how a view reacts to transfers (ExplorerChange, the folder tree, the file list, the tree-table, FileCopyMoveService). Runs 28 scripted scenarios, with Undo where the app offers it, against the extension build and MiniStack, records a video of each, and reports loading masks, row counts and listings per scenario. Also runs from GitHub Actions (Transfer UX smoke test, run by hand).
---

# Transfer UX smoke test

The smoke test lives in **`e2e/smoke/`**, outside CI's suite. `e2e/smoke/README.md` has the
rules under test, every scenario (setup, steps, expectation, what its Undo must show), how to
read the readings, what is not covered and how to add a scenario. This skill covers running it
and reporting on it.

## Run it

```bash
pnpm run e2e:smoke                          # everything, about six minutes
SMOKE_GREP="E1 |D7 " pnpm run e2e:smoke     # some scenarios: the id, then a space
NO_BUILD=1 pnpm run e2e:smoke               # reuse dist/extension (rebuild after any src/ change)
```

It starts MiniStack, builds the extension and writes to `smoke-results/` (`OUT=` to change
it): `summary.md`, `results.json` (readings are its `reading:<id>` attachments) and
`videos/<id>.webm`. It exits non-zero when a scenario fails.

In the cloud sandbox, start Docker if it isn't running
(`nohup dockerd >/tmp/dockerd.log 2>&1 &`). If Playwright reports its Chromium build missing,
link the installed one under the name it expects (for example
`ln -s /opt/pw-browsers/chromium-1243 /opt/pw-browsers/chromium-1234`; the numbers come from the
error and from `ls /opt/pw-browsers`).

Or ask the user to run it from GitHub: Actions › **Transfer UX smoke test** › Run workflow.

## When a scenario fails

The output and `summary.md` name each broken check by its label. Watch the scenario's video
before changing code: most first-run failures have been the harness (a selector, a timeout, the
SDK retrying a refused request), not the app. To prove a new scenario catches a bug, it must fail
on a build without the fix: revert the fix, `pnpm run build-extension`, run with `NO_BUILD=1`,
then restore and rebuild.

## Reporting

Publish the results as an artifact page: the run's date and commit, one table per section with
each scenario's expectation, readings and result, the "After Undo" readings beside it, and each
scenario's video in its row. Publish the videos as `files` next to the page (`videos/E1.webm` …)
and play them with `<video controls muted preload="none">`. All 28 come to about 21 MB, within
the 16 MB per-file and 64 MB per-publish limits. Say what failed and why, and what was found and
fixed.
