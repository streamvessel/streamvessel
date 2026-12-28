# Azure Blob connections — design notes

A storage account as an account connection: `s3_connections.connector = 'azure'`, with the account name
in `access_key`, a SAS token or an account key in `secret_key` (encrypted like every other secret) and
the blob endpoint in `service_endpoint`. A container is a bucket and a blob an object, so the file routes
under `/api/s3` serve it through `AzureStorageGateway`. Code: `com.streamvessel.be.service.storage.azure`.

## Secrets and links

- **No link ever carries the SAS token.** Whoever holds the token holds the whole connection. With an
  account key, a link is a SAS signed for one blob (`AzureSignatures.blobSas`). A SAS token can sign
  nothing narrower, so its links lead to this server.
- **A relayed link is its sealed ticket** (`AzureRelayLinks`, `/azure/blob/{token}`): one action on one
  blob until one time, and the connection's id, encrypted and authenticated by `EncryptorService` under a
  salt of its own. It is the whole authorization, so its security chain is anonymous and CSRF-exempt. The
  caller's scope is checked when the link is made, not when it is used. Deleting the connection ends its
  links, and so does pointing it at another account or endpoint. A new secret for the same account does
  not. A refused link answers 403, 404 or 410, never 401, which the web app reads as its own session
  ending.
- **A relayed link's path stays out of the logs.** The app logs `[link]` in its place, and a proxy in
  front must not log it either.
- **A relayed file is served from the app's own origin**, so it always goes with `nosniff` and
  `Content-Security-Policy: sandbox`. Otherwise an HTML or SVG file would run as the signed-in user. Only
  an exact `application/pdf` goes without the sandbox, because browsers refuse to show a PDF in one.
- **A relayed upload passes on an allow list of headers**: the blob's HTTP headers and its metadata.
  Anything else a caller adds, such as a tier or a lease, is dropped.
- **A stored secret is only sent to the account and endpoint it was saved with.** Testing or saving
  another address without entering the secret again is refused (`SecretRequired`). Otherwise naming a
  server of one's own would read the SAS token back.
- **Error messages never repeat the secret**, nor a decoder's message, which would quote it.
- **Every call goes through `GuardedHttp`** under the storage endpoint policy. The endpoint is https,
  except on a loopback or private address, which only a deployment that allows private endpoints reaches.
- **The stored endpoint is never blank.** Everywhere else a blank `service_endpoint` means AWS.

## Sharing

Invites, public links and pre-signed links follow the rules of `connection-sharing.md` and `public-links.md`.
What Azure adds:

- **A link made for a recipient or a visitor outlives a revoke by up to 60 minutes**, as on S3: a relayed
  link is not checked against the share again. A link the owner makes lasts at most 7 days. Neither outlives
  the SAS token.
- **A path with a `.` or `..` segment is refused** (`AzureAccount.pathOf`, `InvalidBlobName`). A URL drops
  the segment, so `shared/../private/a` would pass the scope check and reach another folder.
- **An upload-only recipient's part links are relayed, even with an account key**
  (`StorageGateway.presignPartOfNewFile`). A block cannot be signed for a new blob only: the same SAS would
  let the recipient replace the file with Put Blob.
- **A refusal passed to a recipient or a visitor names neither the account nor its host.** `AzureBlobClient`
  attaches both to the refusal and `OwnerAccountMask` removes them. The connection's description leaves out
  the endpoint. With an account key a signed link still shows the account's name in its host, as an S3 link
  shows the access key's id.
- **A public folder's page offers no MCP** (`PublicLinkInfoDto.mcp`), since MCP serves S3 connections only.

## Requests

- **Metadata names are lowercased**, since a signature covers lowercase `x-ms-*` names. Azure takes only
  identifiers, so any other character becomes `_`. Two names that would meet are refused, not merged.
- **An upload link always comes with a header map.** Azure refuses Put Blob without `x-ms-blob-type`.
- **A create-only link is signed with the create permission alone**, which cannot overwrite.
- **A copy is done only when Azure says so.** It may answer a copy it has just started, and a move deletes
  the source next, so `awaitCopy` waits for success and checks that the copy id is still its own.
- **CORS rules belong to the account.** They are read and written once for all containers
  (`S3ConnectionService.corsOfEach`). A SAS token cannot set them and does not need them, since the
  browser then never talks to Azure: the answer is `NOT_SUPPORTED`.

## Uploads in parts

Azure has no upload to open. The upload id is the record itself (`AzureUpload`): a nonce and the attributes
to store at the commit. A block's id is the nonce and the part's number, so two uploads to one blob never
mix their blocks. A commit drops the blob's other uncommitted blocks, so of two uploads at once the first to
finish wins and the other fails.

Put Block answers no `ETag`, so the block's id stands in: `StorageGateway.partETag` sends it with the part's
URL. Azure drops uncommitted blocks after a week, so aborting does nothing.

## Folders

A folder is an empty `name/` blob, as on S3. An account with a hierarchical namespace has real directories,
listed as empty blobs marked `hdi_isfolder`. They show as folders, never as files. `deleteEmptyFolders`
removes them deepest first once their files are gone, because Azure refuses to delete a directory that holds
anything. Each request takes one listing page, so a large tree fits the heap; a directory whose contents may
run on to the next page waits for it. The folder's own blob is deleted only if it carries the mark: `logs` may be a file beside `logs/`.

Resuming a folder's deletion compares names in the order the account lists them, which differs between the
two kinds of account. The wrong order skips files; see `listPageAfter`.

Not done: moving or renaming a folder on such an account moves its files and leaves the empty directories.

## The proxy in front

It must take a body of any size on `/be/azure/blob/`, buffer neither way and keep the path out of its log, as
`proxy/nginx.conf` does. Otherwise a large upload answers 413. Every byte of a connection with a SAS token
passes through this server; an account key avoids that.

Relayed links start with `app.front-end.base-url`, so that address must serve `/be`. The web app may be open
on another origin: the relay answers any, since the link is the only credential. Relayed transfers have a
connection pool of their own, so slow ones cannot hold up listings. Nothing limits how many one user runs.

## What it does not do

- Versions, automations, the archive's destinations, log agents, MCP, the assistant
  and server-side transfers are for S3 connections, and refuse this one by name.
- Signing in with Entra ID.
- Showing a SAS token's own narrower permissions ahead of time. Azure's refusal is passed on.
