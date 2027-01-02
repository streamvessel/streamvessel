# Version history

Listing, reading and restoring a file's old versions.

A file on S3 or Azure (`azure-connector.md`) whose storage keeps versions has a Version history, for its owner and for a share's
recipient given history (`file-actions/version-history/`,
`backend/docs/design-notes/versioning.md`): the item menu's
entry, Properties' link beside the version id, and the dialog, which lists a page at a time
(`VersionPager`), shows one version, opens it in the viewer, downloads it, compares it with the current
file through `FileDiffComponent`, restores it with an Undo of its own, and deletes an older version for
good (Delete version). Show deleted, in both toolbars, lists the folder's deleted files beside the
others, to restore them; the Maintenance card shows the bucket's versioning and turns it on or suspends
it. Rules that are load-bearing:

- **A version is a parameter, never part of an id.** The connector's history methods are optional and
  take a `VersionRef` (`readVersion`, `versionStream`, `versionLink`, `versionHead`, `versionProperties`,
  `listVersions`, `restoreVersion`, `readVersioning`); S3 and Azure have them, and `caps.history` with them.
- **The viewer reads a version through its scope.** A scope carrying `version` (`ConnectionScope.version`)
  makes `ConnectorRegistry.for` hand out `atVersion` (`connectors/version-views.ts`): the file's
  reads and links, `saveUrl` included, go to the version methods, every change is refused, and its
  `readOnlyPlace` is the Read-only chip. Where the page cannot load a version's link (a device's plain
  http endpoint), `versionLink` answers none and the version is read here, as for the current file. A connector without a version method refuses that read rather than show today's bytes.
  `storageRef` and `scopeParams` drop the field, so it never reaches an event or a request.
- **The owner, and a recipient whose share has history.** `historyAt` gives the owner everything
  (`ownsConnection`, absent is not owned) and a recipient what the server says: the file's own `history`
  first, then the connection's (`ConnectionScope.history`), else none, as from an older backend.
  Without it, Version history is greyed with the reason (`historyRefusal`) on an account connection,
  where the owner could give it. Restore and Undo deletion also need Read and write at the file
  (`restoreRefusal`), and Delete version the purge choice (`purgeRefusal`); both stay shown, greyed
  with their reason. The Maintenance card stays the owner's. The server still decides every operation, and
  refuses visitors and keys all of them.
- **Listing is one page per call, never drained** (`listObjectVersions`); the device merges the SDK's
  two lists and stops at the next key exactly as the server does (`common/version-timeline.ts`).
- **A restore is pinned to what the dialog showed** (the current version id and ETag): a file saved
  since is `WriteConflict`, and the dialog reloads and says so. Undo restores the replaced version, and
  is withheld when that was the `null` version a suspended bucket overwrote.
- **A version is named to the second** (`versionName`), with a short id where another loaded
  version shares the second, in the confirmation, the toast, "Restored from …", the viewer's label
  and Compare's titles: saves a minute apart are common. An Undo is labelled "Restored from …" like
  any restore, since it is one. The restore's toast stays until dismissed; a Delete version's goes
  when its Undo runs out.
- **A `null` version says no more than is known.** S3 gives that id to a file written before
  versioning or while it was suspended; only a versioned save older than it tells which.
- **A bucket's state is kept two minutes** (`BucketVersioningStore`), since it can change in the
  provider's console. Its facts are kept and dropped with it: the status is read from them, so a
  status asked again from kept facts would be the old one. The item menu redraws when the first answer
  lands (`ItemMenuActionService.whenEntriesKnown`). A failed read is `UNKNOWN`, offered (the dialog's
  list then decides) and asked again after 30 s; turning versioning on calls `forget`.
- **The dialog reads the state afresh** (`refresh`) when it opens and again just before a restore. If
  it moved since the confirmation was worded, the dialog says so and asks again: a suspended bucket
  destroys a `null` current, so the promise "the current one stays in the history" must be true when
  the copy is sent. Undo needs no such check: it follows the restore's own `replacedVersionId`.
- **What a backend can do is read from its versioning answer** (`BucketVersioningStore.facts`). A
  backend from before deleted files answers the status alone; without `canChange` the facts say
  `deletedFiles: false`, and Show deleted, Delete version and Undo deletion are not offered, so no
  control calls a route it lacks. A device connection's facts come from the SDK and never offer the toggle.
  Its undelete removes each marker only while it is still the file's newest entry, as the server does.
- **Show deleted is pane state**, in `ExplorerNavStateService`: never in the URL, off when the pane
  moves to another bucket. It lists the folder through its history with a delimiter
  (`FolderPageOptions.includeDeleted`, `common/deleted-listing.ts`), one page at a time through
  `pagedFolder` like any listing; each key's latest entry is its row, so a key whose versions run onto
  the next page is listed once. A deleted row whose versions are on a later page has no size (blank, not 0). A folder holding only deleted files is dimmed too: it is missing from the
  folder's current sub-folders, read only as far as the page's last folder (`markDeletedFolders`). A
  folder past the last current folder read stays plain unless the listing reached its end: a page can
  hold no folders and still not be the last.
- **A deleted row can only be restored or have its history opened** (`deletedRowCapabilities`):
  no open, download, drag, rename or delete. Restore on it is `Connector.restore`, which removes the
  delete markers on top (the server's `/object/versions/undelete`); with no trash (`capabilities().trash`) the row
  stays where it is and loses its mark, rather than leaving as a trash restore does.
- **Delete version is held for its Undo** (`DELETE_DELAY_MS`) before it is sent. Closing the dialog
  hands the time left to the app's Undo bar (`UndoService`), which sends it only when that runs out
  and drops it when the page goes; a failure then is an app toast naming the file and the version.
  A restore or Undo deletion started in the dialog sends it first, so it cannot land on the file the
  restore makes current. It is offered on an older version, never the current file or a deletion, and
  never where MFA delete is on (a device connection reads it from the bucket too). The deletion on top
  of a deleted file offers Undo deletion instead.
- **Nothing that undeletes is offered where MFA delete is on** (`undeleteOffered`): removing a
  delete marker is a versioned delete, which then needs the code too. Show deleted, Undo deletion
  and the restorable wording all go; restoring an older version by copy still works. A folder's
  Restore fails when no file in it came back, as a file's does.
- **A delete says it can be brought back only while versioning is on** (`restorableNote`), to a caller
  who can see Show deleted, with the bucket's rule named where one expires old versions; elsewhere the
  wording is as it was, suspended buckets included. Azure does not tell, so there the note says "if".
- **The viewer's History lists nothing until it is pressed** (`ViewerHistoryBarComponent`): opening
  a file costs no LIST. The bar keeps the file's own scope and row, and the shell shows what it emits:
  an older version through a scope carrying it (labelled "Older version", so the chip reads "Older
  version · read-only"), or the embedded diff in the content area. `[` and `]` step older and newer
  outside a field and the editor; in Compare both sides move, so each step shows the next change.
  Compare opens on the version before the one shown against it, and only on text. Another file, Next,
  Previous or Back closes the bar on the file as it is now. A version opened from Version history
  carries its version in its scope and offers no History. There is no "revert one change". While an
  older version is shown, Copy link and Properties are left out: both are of the file as it is now.
- **The bar's Restore is the dialog's**, pinned to the current version it listed; a file saved since
  reads the list again and says so. It offers no Undo: the dialog keeps that. As in the dialog, it
  reads the bucket's versioning again before restoring and asks again if that changed, and it is
  disabled, with the reason (`restoreRefusal`), for a recipient who may not write.
- **The bar names what the viewer shows.** The viewer tells it when it kept the file (an editor's
  unsaved edits), and the bar goes back to the version and mode it last showed.
- **A text version opens on Changes** (Version history's detail), only where the file's kind is known
  to be text (`opensInTextEditor`): an unknown kind opens on Preview and is compared when asked. This
  version is on the left, the file
  as it is now on the right, unified, under "Changed since this version". Preview shows the version
  and reads it only when chosen. Past the editor's guard (`TEXT_GUARD_BYTES`) on either side, Changes
  is withdrawn with the reason (`CHANGES_TOO_LARGE`) and the detail opens on Preview.
- **The history's size is walked one bounded chunk per call** (`MaintenanceService.measureHistory`,
  the server's `GET /object/bucket/versions/size`, the device's `ListObjectVersions`), as the Size
  card counts files: each chunk is stored (`maintenance_versioning/<connection>/<bucket>`), so Stop,
  the press ceiling or a closed tab leave a reading that Continue picks up. It counts old versions'
  bytes and number and delete markers; the current files are the Size card's. A store read that
  answers after a walk never replaces it.
- **A history needs attention at 5 GiB of old versions with no rule expiring them**
  (`HISTORY_ATTENTION_BYTES`): where it starts to show on a bill, and with nothing removing it, it only
  grows. The rule reads the stored reading, which records whether a rule expired old versions when it
  was measured; adding the rule from the card clears it at once.
- **Expire old versions on a bucket already on sends the same turn-on request**; the server then
  only writes the expiry rule beside the bucket's others and records no "turned on". The history
  stops needing attention only on an answer of `EXPIRES`: a 200 can still say the rule failed or is
  not supported, and the card then says so.

## An AI app's history

A key or an OAuth app reaches history only through two permissions of its own, See history
(`HISTORY`) and Purge history (`PURGE_HISTORY`), set apart from the four on the current file
(`backend/docs/design-notes/versioning.md`). Rules that are load-bearing:

- **One control, three choices.** `McpHistoryChoiceComponent` offers No history, See history, and See
  and delete forever, with a line saying what the choice lets the key do. `historyPermissions`
  turns the choice into permissions; the presets and the four switches never touch them
  (`onCurrentFile`, `presetOf`).
- **No history unless picked.** The token dialog and the consent page start on No history, even when
  the app asked for more. The consent page shows the control only when the app asked for history, and
  offers only the choices its request covers (`historyChoicesWithin`).
- **An older server hides it.** The token dialog shows the control only when `/api/install/config`
  reports `keyHistory` (`ServerFeatures.servesKeyHistory`), since an older server refuses a key
  holding these permissions. A consent page from such a server never asks for `files:history`.
- **Chips name them last.** `heldFilePermissionOptions` lists See history and Purge history after the
  four; the access name ("Read only") stays the name of the four.
- **No key reads as less than it holds.** Where only the name shows, as in the Share dialog's AI apps
  rows and its "will have it here too" warning, the key's history follows it in the share badges' words
  (`accessWithHistoryOf`, `historyClauseOf`): "Read only · History, delete forever".
