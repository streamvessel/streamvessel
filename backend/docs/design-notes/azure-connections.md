# Azure Blob connections — design notes

An `s3_connections` row with `connector = 'azure'`: the account name in `access_key`, a SAS token or an account
key in `secret_key`, the blob endpoint in `service_endpoint`. A container is a bucket and a blob an object, so
the `/api/s3` routes serve it through `AzureStorageGateway` (`service.storage.azure`).

## Secrets and links

- **No link carries the SAS token**: it opens the whole connection. An account key signs a SAS for one blob
  (`AzureSignatures.blobSas`); a connection with a token gets relayed links, which lead to this server.
- **A relayed link is a sealed ticket** (`AzureRelayLinks`, `/azure/blob/{token}`) for one action on one blob
  until one time. It is the whole authorization: the chain is anonymous and CSRF-exempt, and the caller's scope
  is checked when the link is made. It ends when the connection is deleted or moved to another account or
  endpoint. A refusal is 403, 404 or 410, never 401, which the web app reads as its own session ending.
- **The link's path stays out of the logs.** The app logs `[link]`.
- **A relayed file comes from the app's own origin**, so it goes with `nosniff` and a CSP `sandbox`, or HTML and
  SVG would run as the signed-in user. Only `application/pdf` goes without: browsers show no PDF in a sandbox.
- **A relayed upload may set the blob's HTTP headers and metadata**, never a tier or a lease.
- **A stored secret goes only to the account and endpoint it was saved with.** Changing either needs the secret
  again (`SecretRequired`), or a caller's own server could read it.
- **Errors never repeat the secret**, nor a decoder's message, which quotes it.
- **Every call uses `GuardedHttp`**: https, or http to a private address where the deployment allows those.
- **The stored endpoint is never blank**, which elsewhere means AWS.

## Sharing

As for S3 (`connection-sharing.md`, `public-links.md`), and:

- **A recipient's or visitor's link outlives a revoke by up to 60 minutes**, an owner's lasts at most 7 days.
  Neither outlives the SAS token.
- **A path with a `.` or `..` segment is refused** (`AzureAccount.pathOf`): a URL drops the segment, so
  `shared/../private/a` would pass the scope check and reach another folder.
- **An upload-only recipient's part links are always relayed** (`presignPartOfNewFile`): a SAS that writes a
  block can also replace the file.
- **Others are not told the owner's account or host** in a refusal (`OwnerAccountMask`), the connection's
  description or `list_connections`. A link signed with an account key does show the account, as an S3 link shows the access key's id.

## AI apps and the assistant

The MCP tools and the assistant work here as on S3; `mcp-server.md` (§ Azure connections) lists what each
tool does. They get the same links as any caller, so an account key's link names the account.

## Requests

- **Metadata names are lowercased**, and characters Azure does not take become `_`. Two names that would then be
  the same are refused.
- **An upload link comes with headers to send**: Azure refuses Put Blob without `x-ms-blob-type`.
- **A create-only link has the create permission alone**, which cannot overwrite.
- **A copy is done only when Azure says so** (`awaitCopy`), because a move deletes the source next.
- **CORS rules belong to the account**, so they are written once for all containers. A SAS token cannot set them
  and needs none: `NOT_SUPPORTED`.

## Uploads in parts

Azure opens no upload, so the upload id is the record itself (`AzureUpload`): a nonce and the attributes to store
at the commit. Block ids hold the nonce, so two uploads never mix; the first to commit wins and the other fails.
A block has no `ETag`, so its id stands in (`StorageGateway.partETag`). Azure drops uncommitted blocks after a
week, so aborting does nothing, and Azure may bill for them until then.

## Folders

A folder is an empty `name/` blob, as on S3. An account with a hierarchical namespace has real directories, listed
as blobs marked `hdi_isfolder` and shown as folders. Azure deletes only empty ones, so `deleteEmptyFolders`
removes them deepest first after their files, a listing page per request. Only a blob with the mark is taken for
a directory: `logs` may be a file beside `logs/`.

The two kinds of account list names in different orders. `listPageAfter` must use the right one, or a resumed
delete skips files.

**A moved or renamed folder's directories are removed once its files have left** (`deleteEmptiedFolders`,
`POST /api/s3/object/folder/emptied`). The web app moves file by file, so it names the directories afterwards.

- **Azure's refusal keeps a directory that holds anything**, not a listing, which a new file could slip past.
- **Only what Azure calls a directory is deleted** (`x-ms-resource-type`, sent only by an account with a
  hierarchical namespace). The mark is not enough: some tools leave it on a flat account, where Azure refuses
  nothing. `If-Match` keeps a file written under the directory's name since.
- The caller needs full permission on each directory. The answer names those still there.
- A directory that was already empty is not copied, so it is not removed either, and keeps the folders above it.

## The proxy in front

On `/be/azure/blob/` it must take a body of any size, not buffer, and not log the path, as `proxy/nginx.conf`
does. `app.front-end.base-url` must serve `/be`: relayed links start with it.

Every byte of a connection with a SAS token passes through this server, on a connection pool of its own. Nothing
limits how much one user transfers. An account key avoids the relay.

## Versions

`AzureBlobVersions` tells blob versions as S3's, so `ObjectVersionService`, the routes and a share's history work
the same (`versioning.md`). Where Azure differs:

- **Azure does not say whether an account keeps versions**, and only its management API can change it. The status
  is `NOT_REPORTED`, and the app says what a file's own history shows. An account with a hierarchical namespace
  can keep none: `NOT_SUPPORTED`.
- **A deletion is made up.** Azure keeps no record of one, only versions with no current one. Its id is `deleted`
  and it has no date. Undelete copies the newest version back with `If-None-Match: *`, so a file made again since
  is never replaced.
- **An archived version cannot be copied.** A file whose newest version is in the Archive tier stays deleted; the
  answer names it (`archived`) and the rest of the folder comes back.
- **Tiers.** A copy over a file takes that file's tier unless it names one, so a restore names the version's own. An
  undelete names one only if it was chosen: the account's default must not become a choice.
- **A restored file loses its blob index tags**: a copy does not carry them, and reading them needs a permission
  (`t`) of its own.
- **Azure lists oldest first.** One file's history is read whole and its newest versions kept. A folder's page can end between two
  versions of one file, so the cursor (`keyMarker`, opaque to the client) carries that file over.
- **Every answer for a version must name that version** (`requireVersion`). A server that does not know versions
  ignores `versionid` and answers with the current file, which would then be shown, or deleted, as an old one.
  A delete asks with a HEAD first.
- **A link to a version opens that version of that blob only.** An account key signs a SAS for one version
  (`sr=bv`); a SAS token gets a relayed link whose ticket names the version, under an action of its own
  (`GET_VERSION`). A file with no version id is always relayed, since nothing in a signed link could pin it.
- **Only an old version can be deleted for good.** The current file and a deletion are refused
  (`NotAnOldVersion`). A SAS token needs the Delete version permission (`x`); one without it is refused before
  the call. With blob soft delete on, Azure still keeps the version for the days set there.
- **A blob saved with versioning off has no version id** and is called `"null"`, as on S3.
- Microsoft does not say whether a link signed for a blob also opens its old versions to someone who adds a
  `versionid`. That needs the version's id, which only a reader of the file at that time or of its history has.

## Not supported

Turning versioning on or off, old versions for AI apps and the assistant, automations, log agents, server-side
transfers and Entra ID.
