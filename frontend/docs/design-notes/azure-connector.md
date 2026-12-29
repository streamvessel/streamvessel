# The Azure Blob connector

`connectors/azure/`, flag `AZURE_BLOB`. A connection is kept on the device or on the account: an account name, a
SAS token or an account key, and an optional endpoint. `AzureConnector` is the registered one and picks per call
which of the two serves it.

**A stored secret goes only where it was saved for.** An edit may leave the secret blank only while the account
and endpoint are unchanged, and on the device the kind of secret too (`keepsStoredSecret`).

## Sharing

- **No link carries the SAS token.** On the account, a token's links go through the backend, and the dialog says
  so (`presigned-wording.ts`). They may end sooner than asked, with the token.
- **On the device, only an account key signs links**: read-only, one blob, at most 7 days (`shareUrl`). The
  dialog says why a token gives none.
- Public links and invites need a connection on the account, as for S3 (`sharing.md`).
- Places are written `container/folder/`, never `s3://`. Automate stays S3's.
- AI apps and the assistant work on an account connection. One on the device says to add it to the account.

Every archive format S3 opens as a folder opens here too (`archiveKindOf`); how they are read is in `archives.md`.

## Version history

As for S3 (`version-history.md`), on both kinds of connection. Azure's differences are the backend's
(`backend/docs/design-notes/azure-connections.md`); `AzureBlobVersions` holds the same rules for the device.

- **The app says what an account cannot do.** With a hierarchical namespace, Version history is greyed with the
  reason. For the rest Azure does not tell (`NOT_REPORTED`), so the dialog reads it from the file: a current file
  with no version id was saved with versioning off (`unversionedNotice`), and a delete says files can come back
  *if* the account keeps versions.
- **The storage account's CORS rule must expose `x-ms-version-id`**: a version is read only if Azure's answer
  names it.
- A device connection has no link to a version, as it has none to a file: the version is read here.
- Versioning is turned on in the Azure portal only, so Maintenance has no card for it.

## On the account (web's only place)

`S3Connector` serves it; the backend speaks Azure (`backend/docs/design-notes/azure-connections.md`).

- The row uses S3's columns; `withAzureFields` adds the Azure names. The secret and its kind never come back.
- An edit keeps a folder scope the dialog does not show, or saving would widen the connection.
- Azure answers a block with no `ETag`, so the backend sends one with the link (`PresignedPart.eTag`). Without it
  every multipart upload fails and blames the CORS rule.
- An account key's links go straight to Azure, so the account needs the CORS rule.
- A copy between a device and an account connection goes through the browser (`relayCopy`).

## On the device

`AzureBlobConnector` talks to Azure itself, with the secret in `AzureSecretStore`.

- **Hand-written REST, not `@azure/storage-blob`**: the SDK uses shared async generators, which esbuild's lowering
  corrupts (`transfers.md`).
- **Every request sets `credentials: 'omit'`, `redirect: 'error'` and `cache: 'no-store'`**: a revalidation adds
  a header that SharedKey signs. It first checks the address (`assertSecureEndpoint`) and, in the extension, the
  host grant (`hostOrigins`).
- **`blobUrl` carries the SAS token**, so it is only ever Copy Blob's source.
- **A failed save never pairs a secret with another account**: keep the write order in `device-secret.store.ts`.
- A container SAS cannot list containers, so its container must be named.
- An account with a hierarchical namespace lists directories as blobs marked `hdi_isfolder`. They show as folders
  and are deleted last, deepest first.
- **A moved or renamed folder's directories are removed once its files have left** (`removeEmptiedFolders`;
  `transfers.md`), deepest first. Azure refuses one that holds anything, and that refusal is the check, not a
  listing. Only what Azure calls a directory (`x-ms-resource-type`) is deleted, with its `ETag` as `If-Match`; an
  account without a hierarchical namespace never says so, and is left alone after one request. A CORS rule that
  hides either header leaves the directories behind.
- A directory that was already empty is not copied, so a move leaves it, and the folders above it, where they are.
- A copy is polled until it succeeds under its own copy id; only then does a move delete the source.
- One refused blob does not end a folder delete; the error names what stayed.
- A path with a `.` or `..` segment is refused: a URL drops it and would reach another blob.
