# Version history — design notes

The owner of a connection sees a file's old versions, reads or downloads one, restores one by
copying it on top, brings deleted files back, deletes a version forever, and turns versioning on
or suspends it. A share recipient does the same where the owner gave the share history. "Version"
means an S3 `VersionId`, or an Azure blob's version id (`azure-connections.md`), and nothing else; an ETag names a revision of the current object. AI apps
are not built; this note holds what the code relies on.

## Rules that are load-bearing

- **History follows the share's History setting.** `connection_shares.history_access` is `NONE`
  (the default), `SEE` or `PURGE`, clamped to the level by `HistoryAccess#within`: Upload only
  holds none, and only Full holds `PURGE`. `SEE` gives `FileOperation.HISTORY` (list, read, copy
  from a version; restore and undelete also need what they do to the file), `PURGE` adds
  `FileOperation.PURGE`. Overlapping scopes take the highest history each one allows at its own
  level. Every restore, undelete and purge is recorded in the connection's activity
  (`docs/design-notes/connection-activity.md`); a purge is refused when its row cannot be written.
- **A share added from a public link and a visitor hold no history.** `toScope` gives a
  link-added share `NONE`, and `ScopedStorageGateway` refuses every version method to a visitor
  before the key is looked at.
- **A key holds history only by its own permissions.** See history gives `HISTORY`, Purge history
  gives `PURGE` (`FilePermissions#neededFor`); `mcp:full` and the four older permissions hold
  neither. On a shared connection a key reaches history only where the share's History allows it
  too.
- **A version listing shows only what the history scopes cover.** Above them, with `delimiter=/`,
  it answers just the folders on the way down; beside them it is 403.
- **Decide the caller from who is calling, not from the grant.** `S3ClientProvider` passes a
  `ScopedStorageGateway.Caller` (owner, share recipient, public link visitor) to every decorator it
  builds; the masking and the refusal wording follow from it.
- **An owner's key is decorated unless it holds every operation.** A key holding the four older
  permissions lacks `HISTORY` and `PURGE`, so it gets the decorator; one holding all six reaches the
  account as the owner does. An owner's key reaches bucket administration (and, with
  no scope, `createBucket`) only when it holds all of `onCurrentFile`, so a key with fewer
  permissions cannot change a bucket.
- **A version never travels in a key.** Versioned reads are their own gateway methods
  (`presignGetVersion`, `getObjectVersion`, `getObjectVersionMetadata`)
  and their own routes under `/api/s3/object/versions`. The current-object routes take no version,
  so no current-object read can reach an old version.
- **A copy from a version needs history at its source.** `copyObject` and `uploadPartCopy` take a
  source version id; a non-null one asks for `HISTORY` and `OPEN` at the source key. Otherwise a
  caller who may open `a/` and write `b/` could copy an old version of `a/x` into `b/` and read it.
- **Listing is one page per call.** `listVersionsPage` asks the provider for one page and hands
  back both markers. No method follows them to the end: a file saved every minute can have more
  versions than anyone could wait for.
- **The gateway rebuilds the timeline.** Both SDKs return versions and delete markers as two
  lists, dated to the second. `ObjectVersionPage#timeline` merges them per key: the latest entry
  first, then newest first, and within one second a delete marker above a version.
- **One key's history stops at the next key.** `listKeyVersionsPage` lists by `Prefix=key`, keeps
  entries of exactly that key and ends paging at the first entry of another one, because
  `Prefix=a.txt` also lists `a.txt.bak`.
- **Restore copies on top.** It copies the version with `MetadataDirective=COPY`,
  so content type and user metadata come back, and names the version's storage class, because a
  copy that names none is written `STANDARD`. Over 5 GiB it is `ServerSideMultipartCopy` with the
  version on every `UploadPartCopy`; its answer comes from the completion, and only its date from a
  best-effort read of the version made. The new version can be undone by restoring the one it
  replaced, which the answer names in `replacedVersionId`. Where the copy is itself written as the
  `"null"` version (versioning suspended or never on) over a `"null"` current, it overwrites it,
  and `replacedVersionId` is null: there is nothing to undo to. On a bucket versioning again, a
  `"null"` current survives the copy and stays the undo. The web app warns before a restore in a
  suspended bucket.
- **Restore is pinned to what the caller saw.** `expectedCurrentVersionId` is compared with a HEAD
  of the current file just before the copy; it catches a metadata-only edit and an A, B, A
  sequence, which an ETag misses. `expectedCurrentETag` rides on the copy as `If-Match`, which AWS
  and MiniStack 1.6.2 honour; where `ProviderCapabilities#honoursIfMatch` is false the HEAD
  compares it too, as `S3Service#save` does. For a deleted file the current version is the delete
  marker on top, and an ETag pin cannot hold. A lost pin is `WriteConflictException`, 412
  `WriteConflict`.
- **Undelete removes every delete marker above the newest version.** Each plain delete of a
  deleted file adds another marker, and removing only the top one leaves it deleted. They go
  newest first. With no version left under them (a lifecycle rule removed it) the file is
  `nothingToRestore` and nothing is removed; a file written again is `notDeleted`. Once one marker
  has gone the file is `restored`, even if a lower one is no longer the newest entry (a version
  written in the same second sorts below its marker). Undelete never turns into a restore.
  Every key's markers are read, and `requireMayRemoveDeleteMarker` asked for each, before any is
  removed, so a blank key, or one the scope refuses to read or write back, fails the call with
  nothing changed.
- **`removeDeleteMarker` refuses unless the marker is the key's newest entry**
  (`DeleteMarkerNotLatestException`, reported as `notDeleted`), checked in `V2StorageGateway`,
  so it can never remove content. The decorator asks HISTORY, WRITE and REPLACE at the key, and
  DELETE too for a `"null"` marker: removing one can purge a `"null"` version written since.
  On a suspended bucket that window is open for owners too, between the check and the delete. S3
  has no condition that says "only while it is still a marker" (a marker has no ETag), so it stays.
- **Undelete by prefix is one page per call.** The client passes `nextKeyMarker` back until none
  comes, as `measure_bucket` does. Each deleted key on the page is handled whole, with its own
  listing, so the cursor is the page's last key with no version marker: a version marker could
  name a delete marker the call removed. Nothing runs on the worker.
- **Purging the newest entry is not just a purge.** `NewestEntryGuard`: an older entry needs
  HISTORY and PURGE; a latest real version or any `"null"` id also needs DELETE (it rolls the file
  back, or deletes it forever); a latest delete marker also needs WRITE and REPLACE (it brings the
  file back). `V2StorageGateway#deleteObjectVersion` reads the newest entry and checks it against
  the operations it is handed, so the guard holds for an owner, who gets the raw gateway. The
  decorator hands it only what the caller holds at the key. An entry added between the read and
  the delete can only lower what the purge does.
- **The toggle is the owner's, on a whole bucket, and only where the app may change it.**
  `GET /versioning` adds `canChange`, decided on the server: owner, a connection reaching the whole
  bucket, a provider with versioning, not `managedByProvider`, no Object Lock (a locked bucket
  cannot be suspended), no MFA delete (it needs a header the app cannot send). A recipient gets the
  status alone. `managedByProvider` is Backblaze B2, whose buckets always keep versions, and a
  provider's own connection on a dedicated install, where `POST` is 403 `FederatedConnectionLocked`
  as every other change to that connection is.
- **Turning on a bucket that is already on only sets the expiry rule.** `POST /versioning` with
  `enabled: true` reads the status first; when it is `ON`, nothing is toggled and no activity row is
  written. The "turned on" event still goes out, so the open versioning requests for the bucket are
  answered: it keeps versions either way. That is how the Maintenance card adds "expire old
  versions after N days" to a bucket that keeps them for ever. The rule is ours alone
  (`EXPIRY_RULE_ID`): the bucket's configuration is read, our rule replaced, every other rule and
  the bucket-wide transition setting written back.
- **A bucket's history size is walked one bounded chunk per call.**
  `GET /api/s3/object/bucket/versions/size` lists versions with ListObjectVersions under `prefix`
  until `S3Service.HISTORY_CHUNK_ENTRIES` entries or the end, sums old versions' bytes and count and
  the delete markers, and hands back both markers; the client calls again until none comes, as with
  the size chunk. Each page is summed and dropped, so the 128 MB heap holds one page. A provider
  whose markers do not move ends the walk rather than repeating it. It is a Maintenance read, behind
  the maintenance switch, and the gateway asks history at every key it lists.
- **Facts the storage will not give read as unknown.** MFA delete and Object Lock are null when
  refused and false when the provider has no such call (501). The lifecycle reads as
  `oldVersionExpiry`: `EXPIRES` with the fewest days of any enabled rule removing old versions
  (one limited to a folder counts), `KEPT_UNTIL_DELETED`, `NOT_SUPPORTED` or `FAILED`. None of
  them fails the status.
- **The version id is the literal `"null"`** for a file written while the bucket was not
  versioning. It passes through as text, in both directions. A HEAD of such a file sends no
  version id, and the restore's pin compares it as `"null"`.
- **The current file's metadata carries its version id** (`x-amz-version-id`) for anyone who may
  open it. It grants nothing: every version read asks for history. A move recorded before the id was
  there compares without it.

## Routes

All take `connectionId` and `bucket`, and answer through `StorageExceptionAdvice` like the
current-object routes: a missing version keeps the provider's 404, a malformed id is 422, a
caller without history there is 403.

| Route | Answers |
|---|---|
| `GET /api/s3/object/versions` with `key`, or `prefix` (+ `delimiter`); `keyMarker`, `versionIdMarker`, `limit` (1 to 1000, default 100) | One page, newest first, with both next-markers |
| `GET /api/s3/object/versions/link` with `key`, `versionId`, `inline` | A link signed for that version alone, at the web app's internal lifetime |
| `GET /api/s3/object/versions/content` | The version's bytes, streamed |
| `GET /api/s3/object/versions/metadata` | The version's metadata, `x-amz-version-id` included |
| `POST /api/s3/object/versions/restore` with `{key, versionId, expectedCurrentVersionId?, expectedCurrentETag?}` | The new current version and the one it replaced |
| `POST /api/s3/object/versions/undelete` with `{keys[]}` or `{prefix, keyMarker?}` | `restored`, `nothingToRestore`, `notDeleted`, and with a prefix `nextKeyMarker` |
| `DELETE /api/s3/object/versions` with `key`, `versionId` | 204; the version or marker is gone forever |
| `GET /api/s3/object/bucket/versions/size` with `prefix`, `keyMarker`, `versionIdMarker` | One chunk of the bucket's history: `noncurrentBytes`, `noncurrentVersions`, `deleteMarkers`, `entries`, both next-markers |

The bucket's versioning status is `GET /api/s3/connections/{id}/versioning?bucket=` (owner or
recipient): `ON`, `SUSPENDED`, `NEVER_ON`, `NOT_SUPPORTED` or, on Azure, `NOT_REPORTED`, and for the owner `canChange`,
`managedByProvider`, `mfaDelete`, `objectLock`, `oldVersionExpiry` and
`expireOldVersionsAfterDays`. `POST` on the same route (owner-only, `{enabled,
expireOldVersionsAfterDays?}`) turns it on or suspends it; there is no way to ask for "never on".

## MCP tools

`McpVersionTools` calls the same `ObjectVersionService` as the routes above, behind no switch but
MCP's own. Each declares its operations before it reads an argument, and the gateway checks them
again per key, with the share's History on a shared connection.

| Tool | Operations |
|---|---|
| `get_bucket_versioning` | `LIST`; the status, and the most history the key holds in some folder of the bucket |
| `list_object_versions` | `LIST` + `HISTORY` |
| `read_object_version`, `create_version_download_link`, `get_object_version_metadata` | `OPEN` + `HISTORY` |
| `restore_object_version` | `OPEN` + `HISTORY` + `WRITE` + `REPLACE` |
| `undelete_objects` | `LIST` + `HISTORY` + `WRITE` + `REPLACE`; a `"null"` marker also `DELETE` |
| `delete_object_version` | `HISTORY` + `PURGE`; the newest entry also what deleting the file needs |
| `list_connection_activity` | `LIST` + `HISTORY`, the owner's whole-connection key only: the record names who the connection is shared with and what each did, so a key without history gains nothing |

Old versions are read by tools of their own, not by an argument on `read_object`, so a client
that turns a tool off cannot reach history through another. `undelete_objects` lists each key's
history to find its markers, so it needs `LIST` too. The mutations keep `destructiveHint=true`
but `undelete_objects`, which only removes delete markers: a hint cannot depend on the bucket.

## Why

History is off on a share by default because an owner who replaced or deleted a file in a shared
folder expects the recipient no longer to have it, including what was there before the share
existed. The owner turns it on per share.

A restore on a provider that does not honour `If-Match` (everyone but AWS) is pinned by a HEAD
just before the copy, for a recipient as for the owner, so a write that lands between the two is
overwritten. That is accepted, as it is for save: the overwritten write is kept as an old version,
so it can be restored in turn. Refusing a recipient's restore there was weighed and rejected,
since it would take restore away on most providers to close a very small gap. A public link shows
the file as it is now: an old version the owner replaced must not leak through it.

The guards that protect data belong in `V2StorageGateway` or the service, never only in the
decorator: the owner's unrestricted session gets the raw gateway, so a decorator check never runs
for them.

MiniStack 1.6.2 matches AWS on everything here but two: it ignores `Range` on a versioned GET, and
a copy keeps the source's storage class where AWS makes it `STANDARD`. Both are checked on the
request the gateway builds (`V2StorageGatewayVersionTest`), not against MiniStack.

The `If-Match` on the copy closes the gap only for the ETag. Between the HEAD and the copy, a
change that keeps the ETag (a metadata edit on some providers) can still slip in; the design
accepts that, as `S3Service#save` does on providers without `If-Match`.
