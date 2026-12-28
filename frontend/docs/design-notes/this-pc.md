# This PC (the disk connector)

The desktop app's own disk, browsed as a connection.

This PC (`connectors/disk/`, flag `LOCAL_DISK`, off everywhere; desktop only, `diskEnabled`) is a
built-in connection, never stored: `DynamicS3ConnectionService.listConnections` appends it
(`thisPcConnection`, id `this-pc`), typed local by `ConnectionTypeResolver`, never editable or
deletable (`isBuiltIn`), and left out of the empty state, the welcome guard and the landing route
(`userConnections`). A root is a place (`home`, `documents`, `drive-c`); an id is a forward-slash
path under it (`disk-ids.ts`), so `rootPrefix` is never set. Rules that are load-bearing:

- **The connector reads through `LocalDisk`** (`service/runtime/local-disk.ts`, bound in all three
  peers; desktop over `electronAPI.disk`, the others refusing), which reaches the main process's
  disk process (`electron/README.md` § This PC: the disk process). Bytes come from `svfile:` tokens: `readFile`,
  `readHead` and `downloadStream` a one-fetch token each, the viewers a token that answers Range.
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
- **Read only in this build.** Every write refuses (`UnsupportedByConnector`), `write: false`, rows
  stamped `READ` as GitHub's are.
- **The walk (`listPaged`) never descends into a link, a junction or a mount point** (main marks each
  from its `Dirent`, which Node reports as a link for all three on Windows, never by `stat`) and
  emits a zero-size `<name>/` entry per folder, so a copy makes empty folders too; a folder's
  `downloadStream` is an empty stream. With no second route to a folder it has **no cap and no
  `visited` set**: a depth-first stack, so memory follows depth, and Stop is the brake. It keeps its
  place in `WalkResumePoints` (`common/walk-resume-points.ts`); WebDAV's `MAX_COLLECTIONS` stays WebDAV's.
- **`desktop.ini` and `Thumbs.db` are hidden in the views only**, never in the walk.
- **`caseInsensitiveNames`** (`ConnectorCapabilities`, read through `common/name-fold.ts`): the write
  preflight and the rename check compare names as the connector does, so `Report.txt` onto
  `report.txt` is a conflict and a rename that changes only case is not.
- **Main serves the disk only behind its own switch** (`electron/main/disk/disk-switch.ts`), which
  the page cannot reach; the flag only shows the row.

