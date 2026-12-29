# A connection's activity — design notes

The owner of a connection reads what happened to its history and who may see it
(`GET /api/s3/activity`, `connection_activity`): every restore, undelete and permanent delete,
versioning turned on or suspended, and a share's History setting changed.

## Rules that are load-bearing

- **A purge is recorded before it is sent, and only one the caller may make.** The gateway's
  `requireMayPurge` refuses first, so a refused purge leaves no row. `ConnectionActivityRecorder#startPurge` commits the
  row as `ATTEMPTED` in a transaction of its own; when that fails the purge is refused with 503 and
  nothing is deleted. `finishPurge` then marks it `COMPLETED` or `FAILED`. A row left `ATTEMPTED`
  says the outcome was never learned, not that nothing happened.
- **Everything else is recorded after it is done.** A restore, each file an undelete brings back,
  and the versioning toggle are written once the change has happened; a failure to write is logged
  and never undoes the change. A share's History change is written after its transaction commits,
  so a rolled-back grant leaves no row.
- **Always on.** The recorder ignores the actor's own audit setting, the MCP switch and every
  other feature switch: this is the owner's record of their data, not the actor's log.
- **Only the owner reads it.** `ConnectionActivityService#page` resolves the connection by
  `(userId, connectionId)`, so a recipient or a stranger gets the 404 a missing connection gives.
- **The actor is decided where the gateway is built.** `AuthService#getActingS3Client` resolves
  access once and hands back the gateway with a `ConnectionActor`: owner or recipient, web or an
  AI app's key. A new writer takes its actor from there, never from the request.
- **A version is named by when it was written, read as the row is written.** A restore takes
  `versionLastModified` from the HEAD it already makes; a purge reads it just before the purge,
  since nothing can read it after. It is null where the provider gives none (a delete marker), and
  the web app then shows the id. A key that may purge but not open reads no date, so its row
  has none either.
- **An MCP tool builds its own actor.** `McpVersionTools#actorOf` names the channel `MCP` and the
  key by id and name, since a tool call carries no web session. `list_connection_activity` reads
  the same page as `GET /api/s3/activity`, for the owner's key only, only for a key that reaches
  the whole connection (the record covers every bucket and folder), and only with See history
  as well as List: the record names the people the connection is shared with, so a key made
  before history existed never reads it.
- **Kept until the connection is deleted.** `ConnectionActivityConnectionListener` deletes the rows
  in the delete's own transaction, matched on the owner as well as the connection id, because the
  event also follows a delete that found nothing of the caller's.

## Reading

`GET /api/s3/activity?connectionId=&before=&limit=` answers `{entries, nextBefore}`, newest
first, at most 50 rows (`limit` 1 to 50, default 50). `before` is the `nextBefore` of the page
before; it is null on the last page. The id is an identity column, so it orders the rows.

Each entry carries `action`, `outcome`, `actorKind` (`OWNER`, `RECIPIENT`), `channel` (`WEB`,
`MCP`), `bucket`, `key`, `versionId` and `versionLastModified`, the actor's current name and email (null for an account
that is gone), the key's name as it was then on an AI app's change, and on a share's History
change `recipientEmail` and the new `history`. For that change `key` holds the share's prefix.

## Why

The account's Activity log (`docs/design-notes/audit-log.md`) is the signed-in user's own MCP
calls: filed under the caller, skipped when they switch it off, behind the MCP switch, and a failed
write is swallowed. A recipient's purge would land only in the recipient's log, which cannot be the
owner's record of what happened to their data. The table is shaped for more than history: a
recipient's ordinary uploads, overwrites and deletes could join it later.
