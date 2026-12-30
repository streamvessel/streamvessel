# This PC (the disk connector)

The desktop app's own disk, browsed as a connection.

This PC (`connectors/disk/`, flag `LOCAL_DISK`, on everywhere; desktop only, where main serves the
disk, `diskEnabled`) is a
built-in connection, never stored: `DynamicS3ConnectionService.listConnections` appends it
(`thisPcConnection`, id `this-pc`), typed local by `ConnectionTypeResolver`, never editable or
deletable (`isBuiltIn`), and left out of the welcome guard, the landing route and the
`first-bucket-listed` event (`userConnections`, `notifyFirstBucketListed`). Where it is the only
connection, the Connections page opens on it (`startsWithThisPc`, `#thisPcStart`): a Browse this PC
card with Open This PC, beside Connect cloud storage (Add connection) and, on a device-only client,
Already use it elsewhere? (Import), in place of the empty state and of a lone table row. This PC is
never called "no connections"; where it is not served, the empty state is today's. Open, on the
card or This PC's row, goes to **This PC's starting view** (`/this-pc`, `ThisPcHomeComponent`,
behind `thisPcHomeGuard`), as File Explorer opens This PC: Folders (Home, the known folders, the
pins), then Devices and drives, each drive with its free space (`LocalDisk.space`, asked by drive
id once the places are drawn, so a slow drive never holds the view; a drive that does not answer
shows no space). A place opens the explorer on that root in place of the workspace
(`ExplorerPanesService.openAt`, with `connector: 'disk'` as the bucket selector emits it: a pane
that starts on a scope without it watches nothing). "All folders and drives" in the root list
leads back to it. A root is a place (`home`, `documents`, `drive-c`); an id is a forward-slash
path under it (`disk-ids.ts`), so `rootPrefix` is never set. Rules that are load-bearing:

- **The connector reads through `LocalDisk`** (`service/runtime/local-disk.ts`, bound in all three
  peers; desktop over `electronAPI.disk`, the others refusing), which reaches the main process's
  disk process (`electron/README.md` § This PC: the disk process). Bytes come from `svfile:` tokens: `readFile`,
  `readHead` and `downloadStream` a one-fetch token each, the viewers a token that answers Range.
  Main only checks a token; the disk process opens the file and streams it back over a port per
  response, so **no file of the user's is read in main**.
- **Nothing S3-related crosses to main**: S3 keys and STS credentials never leave the page; only
  `svfile:` tokens cross from the page to the disk side. A copy from This PC to S3 moves in parts
  (`FileCopyMoveService.relayInParts`): S3's `uploadParts` asks for each part as its upload reaches
  it, over the connection's own wire (the SDK in the page with a device connection's keys or STS
  credentials, or part links the server signs for an account connection), and This PC's
  `readRange` answers it with one Range fetch of a one-fetch token. At most
  `RELAY_PART_CONCURRENCY` parts of `RELAY_PART_BYTES` are held per object. The parts are planned
  on the file's size as the copy starts (`item`), and each part checks the total in `Content-Range`
  against it, so a file that grows or shrinks mid-copy fails with `SourceChangedError`; a rewrite
  at the same length is not seen. A file of one request (`MULTIPART_THRESHOLD_BYTES`) or less, a
  bucket that hides the ETag, and any other copy out of This PC take the whole-file relay over
  `downloadStream`. A failed `svfile:` read is a `DiskFailure`, never a `TypeError` the S3 write
  would take for its own host.
- **S3 to This PC fetches the source's own link in the disk process** (`Connector.saveFromUrl`,
  `FileCopyMoveService.relayByLink`): the page asks the source for `streamingUrl`, signed where the
  source signs links (in the page with a device connection's keys or STS credentials, or by the
  server for an account connection), and only that http(s) URL crosses to main. A source with no
  plain link for the object (inside an archive, a `blob:`), or one whose link the disk process is
  refused (`SourceLinkRefused`: a server's link that needs the page's own session), takes the
  whole-file relay. Its bytes reach the disk in chunks of 8 MB (`writeStream` fed by `writeChunk`,
  each sent once the last is on disk), so neither the page nor the disk process holds the file
  whole as a byte array; the editor's Save alone sends its text whole (`writeBytes`).
- **Writes go through main to the disk process**, on the user's own permissions: rows stamped
  `FULL`, and what Windows refuses fails per file with its words. Every name a write creates is
  held to Windows' rules in main (`electron/main/disk/windows-names.ts`: device names, a trailing dot
  or space, `<>:"|?*`, control characters), on every platform. A file is written to a
  `<name>.svpart-<random>` beside it and renamed over it, which is what the preflight's Replace
  means; Skip and Keep both are settled before the call. What came from another connector carries
  Windows' downloaded-file mark (`Zone.Identifier`, ZoneId 3); an upload by path and the editor's
  Save keep whatever mark the file had.
- **A picked or dropped file is copied by its path**, which the preload reads itself
  (`webUtils.getPathForFile`, `copyFromFile`): the page hands over the `File`, never a path, and
  `copyFromPath` is not on the page's generic channel. Main still refuses a path that is not a plain
  drive path (on Windows: no UNC, `\\?\` or `\\.\`) or that holds `..`. So its bytes never pass the page.
  The preload answers `isOnDisk` by the same rule, so a file dropped from a share goes as bytes
  instead of failing.
- **Rename tells two entries apart by device and inode**, not by their names: a change of case
  finds the same file on NTFS, but a folder that keeps case (WSL's, a case-sensitive APFS volume)
  can hold `report.txt` and `Report.txt`, and the other one is never replaced.
- **Root ids are words on screen**: `home` is Home, `drive-c` is Drive C: (the connection type's
  `rootLabel`, `diskRootLabel`), in the picker, the tree and the breadcrumb, and a root shows a
  folder's icon, not a bucket's (`rootsAreFolders`). Show in folder and Open with default app are
  optional `Connector` methods, so the item menu offers them wherever a connector has them.
- **Pins are main's** (`electron/README.md`, This PC): "Add a folder…" in the root list asks main to
  show its own folder picker, and the page is told an id (`pin-…`) and the folder's name, never a
  path, so a page cannot pin a path it chose. A pin is listed after the drives, with a pin before its
  name and Unpin at the row's end (`BucketSelectorComponent`, in the breadcrumb's root list and the
  picker's). Its name is remembered as the roots are listed (`rememberPinNames`), since a root's
  label is a function of its id (`diskRootLabel`); before then it reads "Pinned folder". Unpin moves a
  pane on it to the first root and leaves the folder as it is.
- **A pane's folder is watched** (`Connector.watchFolder`, `FileExplorerComponent`): the one folder
  each pane of the two-pane view shows, never the tree's nodes or the tree-table, and never one on a
  network drive. Main tells the page 500 ms after the last change of a burst, and the pane re-lists
  quietly, as a transfer's reloads do (`reloadRequest$`). A write of the app's own is seen too, which
  costs one more quiet listing. On Windows the folder is polled, never held open: an open watch
  stops Windows renaming any folder above it, in the app or in Explorer (`electron/README.md`).
- **Dragging a This PC row copies it, always.** The OS drags it (`Connector.dragOut`,
  `FileDropAreaDirective`), so Explorer, the desktop or another program can take it, and the page's
  own drag is cancelled. A drop back into the app, onto This PC or any other pane, arrives as the
  OS's files and lands as an upload does: a copy, by path onto This PC (`copyFromFile`), with
  `WritePreflightService` asking about a name already there. A drag never moves a This PC item:
  Cut and Paste, or the item menu, does. The page names the rows by root and id; main finds the
  paths and starts the drag (`disk:dragOut`). A row inside an archive has no path of its own, so a
  drag holding one stays the page's own (a copy too: an archive is read-only), and a place itself
  (Home, a drive, a pin) is never dragged out. Every other connection keeps the page's own drag.
- **A move within This PC is the disk process's** (a rename on one drive). A folder moves whole by
  one rename first (`Connector.moveFolder`, consulted by `FileCopyMoveService` before the walk, as
  Rename consults `rename`): the disk process answers `moved: false`, having changed nothing, where
  something is already at the target (a merge is the walk's, with the preflight's answers), on
  another drive, or where Windows refuses the rename (a file held open inside), and then the folder
  is walked file by file. The folders a walk empties
  are removed on `releaseBatch`, deepest first, and only if empty (`removeEmptied`), so a file
  skipped or failed keeps its folder. `FileCopyMoveService` releases a batch before it publishes the
  source side, and This PC's listings wait for that removal, so the re-list never draws a moved
  folder again (`emptyFoldersVanish` false).
- **Roots overlap**: Documents lies under Home, Home under drive C. A folder copied from one root
  into a place under another that it holds would list its own output, so the copy guard asks the
  connector (`Connector.holds`, answered in main by absolute path, case folded on Windows) both
  ways: the source holding where it lands is a copy into itself, and each holding the other is the
  same place (refused, or a move would delete what it moved). A check that fails refuses: the guard
  fails closed. A file copied onto itself through two roots is refused in the disk process too
  (same device and inode).
- **Delete is to the Recycle Bin on Windows, the Trash elsewhere** (`trash`; main names it by
  platform and the preload hands it to the page, `Connector.trashName`). Before Undo is offered the page asks main which items the bin will take
  (`Connector.trashTakes`, `disk:trashable`, which refuses what `disk:trash` refuses: a root, a name the shell would misread): only those are held for Undo and shown as moved; the
  rest are sent at once, so nothing is called moved that may not be. The deletes of one turn go to
  main as one `disk:trash`, which checks each against its volume's bin (`recycle-bin.ts`:
  `MaxCapacity` and `NukeOnDelete` read with `mountvol` and `reg query`, once per volume per batch).
  `NukeOnDelete` is read even where Group Policy sets the size. A size set by Group Policy, or an
  unread `MaxCapacity`, leaves the limit unknown, and then only files under 16 MB go: it fails
  closed. A Group Policy key that cannot be read may turn the bin off, so it is taken as off:
  every item goes to the dialog. A path through a link or a mount point is refused, and so is any volume whose bin is off,
  unread or has no drive letter. Off Windows nothing is held back by size: `shell.trashItem` there
  moves or refuses, never deletes. The check exists because on Windows it deletes a file too big
  for the bin for good and calls it trashed. What the check or the bin refuses is named in one
  native dialog, Delete permanently or Keep (the default); only its yes deletes anything for good,
  each item answered on its own, and no channel lets the page do so without it. Keep is a choice,
  not a failure: the page says "Kept …" in an info toast. A name Windows' shell would read as
  another file (a trailing dot or space) is refused before the shell sees it, here and by Show in
  folder and Open.
- **Delete permanently is an entry of its own** (`Connector.deleteForGood`, Shift+Delete), beside Move
  to Recycle Bin. It is the same `disk:trash` with `forGood`, which skips the bin and always asks in
  the same native dialog, so the page still has no way to delete for good without it. The page adds
  no prompt of its own and offers no Undo. Each kind goes in calls of its own: one dialog never asks
  about both.
- **The log viewer opens files here.** The connector has no Download, as its files are on the computer
  already, so whatever only reads bytes asks for `view` or `download`, never `download` alone.
- **Show in folder and Open with default app** are item-menu entries for This PC alone. Open asks in
  a native dialog first for anything not a plain document or medium (`disk-shell.ts`), since a
  program would run as the user. Inside an archive Open is not offered, and Show in folder shows the
  archive.
- **A zip or tar opens as a read-only folder**, read in place as S3 reads one (`archives.md`): main
  is asked only for the archive file, through one-fetch tokens with a `Range`, and an id inside one
  (`a.zip!/x`) never reaches main (`onDisk` refuses it), so every write into it fails in the page.
- **The walk (`listPaged`) never descends into a link, a junction or a mount point** (the disk
  process marks each from its `Dirent`, which on Windows calls every reparse point a link, and then
  `lstat`, which calls only those three one: a OneDrive placeholder folder is walked like any folder) and
  emits a zero-size `<name>/` entry per folder, so a copy makes empty folders too; a folder's
  `downloadStream` is an empty stream. With no second route to a folder it has **no cap and no
  `visited` set**: a depth-first stack, so memory follows depth, and Stop is the brake. It keeps its
  place in `WalkResumePoints` (`common/walk-resume-points.ts`); WebDAV's `MAX_COLLECTIONS` stays WebDAV's.
- **`desktop.ini` and `Thumbs.db` are hidden in the views only**, never in the walk.
- **Hidden items are hidden in the views only, until Show hidden items** (`HiddenItemsSetting`,
  `KeyValueStorage` key `show_hidden_items`, a pressed toggle in the toolbar where the connector says
  `hiddenItems`). The disk process marks an entry `hidden`: a dot-name everywhere, and on Windows
  what is marked hidden or system, which Node's `readdir` cannot see. That is read once per folder
  listed, beside `opendir` (`disk-hidden.ts`: `dir /a:h` and `dir /a:s` in one `cmd /u`, UTF-16 so
  any script reads back; a path with `%` or `"` is not asked about, and any failure lists the folder
  in full). A walk never leaves them out, so a copy or move of a folder takes them along;
  `desktop.ini` and `Thumbs.db` stay out of view with the toggle on. A change re-lists every pane and
  the tree of This PC. `electron-disk-windows.spec.ts` sets the attribute with `attrib` and records
  the call's cost.
- **The primary control is Add files** on This PC (`addFilesLabel`), not Upload: nothing goes up.
- **`caseInsensitiveNames`** (`ConnectorCapabilities`, read through `common/name-fold.ts`): the write
  preflight and the rename check compare names as the connector does, so `Report.txt` onto
  `report.txt` is a conflict and a rename that changes only case is not.
- **Main serves the disk only behind its own switch** (`electron/main/disk/disk-switch.ts`): on for
  Windows alone, which the page cannot reach. Main tells the preload by a launch argument, and the
  preload offers `electronAPI.disk` only then (`LocalDisk.available`), so macOS and Linux list no
  This PC; the flag only shows the row where the disk is served.

