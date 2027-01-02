# The explorer

The two browsing views, the action layer they share, and what the URL may hold.

## Explorer views and the action layer

Two interchangeable browsing views share one action layer: the tree-table (`S3ExplorerComponent`) and the two-pane Explorer (`FileExplorerComponent`), swapped by `ExplorerShellComponent`.

**`ExplorerItem` (`src/app/sv/storage-manager/common/explorer-item.ts`) is the contract between them.** Every file action, the item menu, and drag-and-drop speak it — never a view's own row type. Its `key` is the full object key for files and a trailing-slashed prefix for folders, and is **always scope-relative**: `toAbsoluteKey(sd, key)` is applied at the action-layer boundary, `toRelativeKey` when reading listings back. `containingPrefix(item)` is the one definition of "the folder this item lives in", which is what Create folder and Upload target.

The tree-table adapts at its boundary via `toExplorerItem(node, sd)`. That adapter needs the descriptor because a tree node carries two conventions at once: node names are scope-relative, while `data.id` is the absolute address the listing gave it.

**Operations take a `ConnectionScope`; results and change events carry a bare `StorageRef`.**
Both live in `common/connection-scope.ts`, and `storageRef(sd)` is the one narrowing — stamp every
event through it. It keeps `rootPrefix`: `sameScopedStorage` compares scope roots, so a stamp that
drops it makes a scoped connection ignore its own change events.

**Do not reintroduce `TreeNode` into `src/app/sv/storage-manager/file-actions/` or the drop directive** — that coupling is what kept the Explorer read-only, and it grew a new leak every time a feature touched those services.

## Pane widths

**A list fills its pane** whatever border the user moves, so no gap opens beside it: Name takes the
room the other columns leave, and a dragged column divider is declared as shares of the pane, never
as the px widths PrimeNG pins. A pane's share goes to flex scaled up (`growOf`), as grow factors that
sum to less than 1 leave part of the row empty.

**A new pane takes the room the last one has to spare**, and the last keeps the width of its folder
tree and the width its list's columns need (`data-needed-width` on the list). An equal split narrowed
the tree. The shell measures the room (`ExplorerPanesService.roomForNewPane`,
`widthsWithNewPane`); where it holds no pane of `MIN_PANE_WIDTH`, the new pane takes an equal share.
The folder tree's size is a percentage, so keeping its width raises it; `folderPaneSizeAlone` is what
it goes back to once the pane after it closes, unless the user has resized it since.

## The item menu's keys

**A key the open menu shows works while it is open**, on the menu's own item. The explorer leaves
every key to an open popup, so `ItemMenuComponent` handles them itself, on the document in the capture
phase: focus enters the menu only once it has faded in, and PrimeNG would take Alt+Enter as Enter. A
plain Enter stays the highlighted entry's.

**The menu never opens over its own button** while there is room beside it (`moveOffTarget`). Where it
fits neither above nor below, PrimeNG lays it over the button, which put the pointer on Delete.

## The URL

**Storage owns the screen; the URL is mail.** The persisted workspace (`explorer_workspace`)
is the only description of what the explorer shows. The URL is read at two moments and written
at three; anything else that reads or writes it is a bug, and anything *durable*
that starts living there is the bug class this rule exists to prevent. The four routing
defects found so far, each destroying a saved workspace, came from the URL and the workspace
both claiming to own which connection is open, with the tie-break left implicit.

Read: (1) at shell mount, `?open=<connectionId>`, a one-shot "start here"; (2) on popstate at
one pane, `?path=`, a folder move for the storage that entry's `state.storage` token names.
Written: (1) the `?path=` record, at one pane only; (2) the erasure of a consumed `?open=`;
(3) the erasure of a `?path=` left ownerless when a second pane opens.

On a phone the assistant pushes history entries of its own (`AssistantSheet`, see
`assistant.md`), so Back closes it; each keeps the URL as it stands, `?path=` included, and adds only
a marker to `history.state`. It neither reads nor writes the URL.

`?open=` is captured synchronously in `ngOnInit` but applied **after `whenHydrated` settles** —
applying it earlier lets the restored workspace overwrite the connection the user just clicked
— and then erased, because otherwise the next reload re-consumes it and discards the workspace.

**Erase a consumed `?open=` through the Router, never `Location.replaceState`.** `replaceState`
moves the address bar without updating `Router.currentUrlTree`, and `writePathToUrl` navigates
`relativeTo` that stale tree — which resurrects the *previous* connection id and destroys the
workspace on the next reload. Opening a second pane does drop the ownerless `?path=` with
`replaceState`, and is safe only because path writes are already off above one pane. A third
use has to make that argument again.

**Keep the connection in the query, not a path segment.** `s3-explorer` and
`s3-explorer/:connectionId` are separate route entries, so moving between them destroys and
recreates the shell and re-runs `isRegistrationCompletedGuard` (an uncached backend call on
web). A query-only navigation on one entry costs neither: Angular's default
`runGuardsAndResolvers` is `paramsChange`, which excludes query params, and the default reuse
strategy keys on `routeConfig`. The `:connectionId` entry survives only as
`openConnectionRedirectGuard`, a `UrlTree` redirect for old links.

**Back/Forward is a single-document mechanism, and the workspace opts out.** At one pane in the
Explorer view, folder moves push entries and Back walks them. Above one pane nothing
reads or writes the URL — `writePathToUrl` going inert there is the rule, not an unfinished
edge — so Back leaves the explorer. The tree-table has no folder history. Per-pane history, if
ever wanted, is an in-app Back button over a pane-local stack, never browser history: desktop
has no browser chrome, and N panes cannot share one linear history.

**Nothing customer-meaningful belongs in the URL.** ng-ga4 reports `urlAfterRedirects` verbatim
as `page_location`, so `?path=` shipped customer folder names to Google until it was stripped.
`RedactingGa4Service` (in `cloud/`, so it travels with the GA4 wiring) now strips the whole query, but that is a backstop, not a licence — the
URL is still visible, shareable and bookmarkable. For the same reason the storage token lives in
`history.state` rather than the query; it also *must* stay there, because a link shared from
another install would otherwise carry a foreign token and have its path discarded.
