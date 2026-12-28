# The Azure Blob connector

Azure Blob Storage (`connectors/azure/`, flag `AZURE_BLOB`) is kept on the device or on the account, like
S3: an account name, a SAS token (account or container) or an account key, and an optional endpoint for
Azurite or a sovereign cloud. `AzureConnector` is the registered one and asks `ConnectionTypeResolver` per
call which of the two serves it. Both offer the device connector's `capabilities()`.

**A stored secret goes only where it was saved for.** An edit may leave the secret blank only while the
account and endpoint are unchanged, and on the device the kind of secret too (`keepsStoredSecret`).

## Sharing

An account connection shares in all three ways, as S3 does (`sharing.md`). A device connection signs links only.

- **No link carries the SAS token.** On the account, a token's links go through the backend (`/be/azure/blob/`),
  and the dialog says so (`presigned-wording.ts`). They may end sooner than asked, with the token itself.
- **On the device, only an account key signs links**: read-only, for one blob, at most 7 days
  (`readOnlyBlobSas`, `shareUrl`). A token can sign nothing narrower and there is no server to relay, so the
  Share dialog gives that reason.
- A device connection cannot be moved to the account, so the dialog says to add it there as well.
- Places are written `container/folder/`, never `s3://`. Containers Azure names itself (`$web`) can be shared.
- MCP, AI apps and Automate stay S3's.

## On the account (web's only place)

The backend speaks Azure behind its S3 routes (the backend's `docs/design-notes/azure-connections.md`), so
`S3Connector` serves it:

- The row comes and goes in S3's columns; `withAzureFields` adds the Azure names. The secret never comes
  back, nor which kind it is.
- The dialog's fields scroll; the test's result and the buttons never do (`.sv-azure-dialog`), so Save
  cannot end up below the window.
- An edit keeps a folder scope the dialog does not show, or saving would widen the connection.
- Azure answers a block's PUT with no `ETag`, so the backend sends one with the link (`PresignedPart.eTag`).
  Without it every multipart upload fails and blames the CORS rule.
- With an account key, links go straight to Azure and need the account's CORS rule. With a SAS token they
  lead to the backend, because a link must never carry the token.
- A copy between a device and an account connection goes through the browser (`relayCopy`).

## On the device

`AzureBlobConnector` talks to Azure itself, with the secret in `AzureSecretStore`:

- **The client is hand-written REST, not `@azure/storage-blob`** (`AzureBlobClientService`): the SDK pages
  through shared async generators, which esbuild's lowering corrupts (see `transfers.md`).
- **Every request sets `credentials: 'omit'`, `redirect: 'error'` and `cache: 'no-store'`** (a revalidation
  adds a header SharedKey signs, and Azure refuses it). It first checks the address (`assertSecureEndpoint`:
  plain http only to a loopback or private address) and, in the extension, the host grant (`azureOrigins`).
- **The SAS token goes to Azure alone.** `blobUrl` carries it, so it is only ever Copy Blob's source.
- **A failed save never pairs a secret with another account**: see the write order in
  `connectors/device-secret.store.ts`.
- Roots are containers. A container SAS cannot list them, so its container must be named.
- A new folder is an empty `name/` blob. An account with a hierarchical namespace lists its directories as
  blobs marked `hdi_isfolder` (read through `include=metadata`): they show as folders and are deleted last,
  deepest first, since Azure refuses to delete one that holds anything.
- Large writes are Blob slices sent as blocks and then committed (`azure-block-upload.ts`). There is no upload
  to open or abort, so they do not use S3's pipeline.
- A copy within one connection is a server-side Copy Blob. It is polled until it succeeds under its own copy
  id, and only then does a move delete the source. Renames copy and delete.
- One refused blob does not end a folder delete: the rest go on, and the error names what stayed.
- A blob with a `.` or `..` in its path is refused: a URL drops the segment and would reach another blob.
- Not done, here or on the account: moving or renaming a folder of an account with a hierarchical namespace
  leaves its emptied directories behind.
