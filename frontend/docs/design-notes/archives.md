# Archives browse as folders

How a zip, a tar or a lone compressed file opens in the explorer.

On the S3 and Azure connectors (web, extension and desktop alike), and on This PC, a `.zip`/`.jar`/… or `.tar`/`.tar.gz`/`.tar.zst`
opens as a folder: `openAsFolder` gives `FileExplorerComponent.onOpenFile` the
archive's root id, `<key>!/` (see `common/archive/archive-path.ts`), and every connector call on
an id that splits there is answered by `ArchiveFolders`
(`connectors/archive/archive-folders.ts`), which S3 and Azure share, from `ArchiveReaderService`. A zip is read in
place with ranged GETs (`S3Service.getObjectRange`; "On Azure" below): one suffix read for its end records and
central directory, then a local header and the data per entry, inflated with the browser's
`DecompressionStream`. A tar has no index, so listing one streams it (capped at 1 GiB). A lone
`.gz` or `.zst` holds one file named after the archive (`loneFileName`, as `gunzip` and `unzstd`
name it; a stored name is ignored), listed from a `.gz`'s header (time) and 4-byte trailer (size),
or with no read at all for a `.zst`, and is never entered as a folder: `openAsFolder` declines it,
and a double-click, like "View", shows that file decompressed. zstd is decoded by fzstd
(`common/archive/zstd-format.ts`, `import()`ed on first use), since no browser's
`DecompressionStream` reads it. It decodes on the page at 160–190 MiB/s, a fifth of the
browser's gunzip, in 64 KiB slices with a turn every 10 ms (`TURN_MS`, through a `MessageChannel`,
which `setTimeout`'s nested 4 ms clamp would slow by a third), so no task runs past 50 ms: a Blob's
stream can hand over a whole file in one chunk. The rule for which file is a lone `.gz` or `.zst`
and which id names the file inside it is `common/archive/lone-file.ts`, which the S3 connector and `withLoneFileViews` (below) share. **Gzip- and zstd-wrapped formats (`.gz`, `.tar.gz`, `.zst`,
`.tar.zst`) are read with a plain GET, never a Range, and decoded only if the bytes still start
with the format's magic** (`decodeIfCompressed`, `common/archive/compression.ts`, which the log
viewer's reads go through too): an object stored with `Content-Encoding: gzip` (or `zstd`)
is decoded by the browser, which also fails any ranged read of it outright
(`e2e/specs/web/content-encoding.spec.ts`). Listed as a folder, which only a path saved
before `.gz` opened as its file can still reach, such a `.gz` shows its file with no size.
`Connector.viewAs` names that file, `ActionsService.view` (the menu's View and the explorer's
double-click) opens it instead with a `readOnlyReason`, and the text editor never offers to save
it. A lone `.gz` or `.zst` views the same way on every other connector (WebDAV, GitHub, Drive, a
public link): `ConnectorRegistry.for` wraps a connector with no `viewAs` of its own in
`withLoneFileViews` (`connectors/lone-file-views.ts`), which answers that one id from a whole read
and `decodeIfCompressed`, outside the zone, and leaves an optional read the connector lacks
(`readHead`, the links) absent; it reads no head of the file inside either, which would cost the
whole archive. A view of a row whose id does not name its file (a one-file public link reads it at
`''`) is remembered as it is handed out, since `!/app.log` cannot be split back. Browsing a zip or
tar is S3's, Azure's and This PC's. **This PC** (`DiskConnector`) answers the same ids from the same reader,
its ranges read through one-fetch `svfile:` tokens of the archive file with a `Range` header
(`withBytes`; a 200 to a ranged read fails rather than be read as the span). Main is only ever
asked for the archive file: an id that splits at `!/` never reaches it (`onDisk` refuses it), so a
write into an archive fails closed in the page. A lone `.gz` or `.zst` there is still
`withLoneFileViews`'s, as `DiskConnector` has no `viewAs`. The shared pieces, the entries'
capabilities and the refusal, are `connectors/archive/archive-entries.ts`. On web every archive read goes from the page straight to the bucket, so it needs the bucket's
CORS rules; a refused read is a `userFacing` error that says to press Apply CORS. Rows
inside carry `permission: 'READ'` and `itemCapabilities` withdraws every change, so the existing
gates grey out writes; the connector also refuses them, and `share: false` withdraws both kinds of
sharing. Its `write: false`, asked of the folder on screen (`placeCapsMemo`, `action-refusal.ts`), is
what makes both views and the item menu leave Upload, New folder, Import, Paste, Rename, Cut and
Delete out rather than grey them — no grant would make them work. The place says so instead: a
Read-only chip on the archive's breadcrumb segment and on an opened archive row, the archive's node
in the folder tree, and "Inside a.zip · read-only" on a file; the New folder, Paste and pane-transfer
keys answer with the chip's own text. An id reaches the screen through `archiveDisplayPath`
(`a.zip › inner/path`), never as `a.zip!/`, and a message names a folder through
`folderDisplayName`, which takes it before its slash is stripped. An archive inside an archive
opens as a file.

The tree-table browses the same archives in place, through the same connector calls. Its archive
row stays a file (`data.folder` false, so download, copy and delete act on the archive) and carries
`data.contentsId`, the `openAsFolder` answer, which makes it a branch (`isBranch`, `s3-object-node.ts`).
**A node's children hang under its `listingId`, never under its own key**: the id it lists, is
remembered open under, extends into its children's ids (`childFileId`, and `toExplorerItem`'s
`parentId`, which is where Upload, New folder, Paste and a drop resolve), and is found by
(`childByListingId`). Read a row's key instead and a write meant for the archive lands in a real
`a.zip/` prefix. Its two levels are kept apart as well: `permission` is the archive's own, and
the listing's read-only level goes to `contentsPermission`, read through `insidePermission`. A
reload restores before it lists the root, so the restore grafts the archive as the folder of its
contents, and `mergeRow` turns that node into the archive's row when the listing brings it.

## On Azure

`AzureBlobConnector` reads a device's archives and `S3Connector` an account's or a shared one, both through
`readRevision`.

- **Azure documents no suffix range** (`bytes=-N`), so the end of a zip is asked for by position, after a
  request for the size.
- **Every read of one archive names one `ETag`** (`If-Match`), the first read's, which the cached index keeps.
  A blob replaced midway answers 412 (`ObjectChanged`): the index is dropped and the read starts over, once.
  S3's reads carry no condition.
- **`ETag` and `Content-Range` must be readable by the page**, or a changed blob goes unnoticed. The CORS rule
  this app applies and the relay both expose them.

## Limits everywhere

- Files are not copied out of an archive, only downloaded (`copy: false`).
- `!/` after an archive's name always means "inside it", so a real folder named `a.zip!` cannot be opened. A
  real folder `a.zip/` is an ordinary folder.
