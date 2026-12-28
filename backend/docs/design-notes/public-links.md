# Public links

An owner publishes one file or folder of an S3 or Azure connection; anyone holding the link reads it,
signed in or not. The frontend's visitor page is `/p/<token>` on the web app; it browses a folder
and opens files in the app's own viewer window.

## Rules that are load-bearing

- **A share added from a public link needs sharing and public links both on**
  (`ConnectionShareService#switchedOn`): removing it and the owner's view of who added it are
  sharing's routes. While sharing is off, `POST /api/public-links/added` answers 404 like the rest
  of sharing.
- **Only the owner of a connection publishes from it**, and only an S3 or Azure connection. Creation
  resolves the connection through `S3ConnectionService#getConnection(userId, id)`, so a recipient
  of a shared connection gets the same 404 a wrong id does: publishing a share would hand someone
  else's data to the world.
- **A visitor never reads through a wider gateway than the link.** Every visitor read goes
  through `S3ClientProvider#getVisitorGateway(c, grant)`: a `READ` grant on the link's prefix for
  a folder link, on its bucket for a file link (a grant cannot name a single key), intersected
  with the connection's own `bucketPath`. A file link only ever presigns its own key, which
  `PublicLinkService#fileLink` enforces; any other `path` is a 404.
- **A visitor reads a provider's refusal with the owner's account masked, by construction.** The
  visitor gateway is always a `ScopedStorageGateway` built with `masksOwnerAccount`: owner rules
  (`Scoping.OWN_CONNECTION`: no recipient presign ceiling, no share wording) but the recipient's
  masking, so a new visitor read is masked without doing anything. Don't hand a visitor the owner's
  `getStorageGateway`. The owner publishing a link reads refusals whole. See
  `docs/design-notes/connection-sharing.md`.
- **No dot segments in a visitor's path.** Keys are literal to S3, but a layer that resolves
  `shared/../other` would read `other`, a key the grant's string-prefix check already admitted.
  `PublicLinkService#relative` refuses `.` and `..` segments with a 400.
- **The token is stored as a SHA-256 hash for lookup** (`token_hash`, unique) and encrypted
  (`token_ciphertext`, `EncryptorService`, one fixed salt) so the owner can copy the link again.
  The fixed salt is deliberate: listing links must not derive one key per row.
- **The visitor endpoints live at `/public/links/<token>/**`, anonymous and CSRF-exempt**
  (`OAuthSecurityConfig`). None of them creates a session or changes data. They are outside
  `/api/`, whose 401 the frontend answers by sending the user to sign in, so a 401
  `password_required` there reaches the password prompt instead.
- **A password buys a stateless grant**, sent back as `X-Link-Grant`: `<expiry>.<HMAC-SHA256>`
  keyed by the link's bcrypt hash over `<linkId>|<expiry>`, valid 12 hours. The key is secret to
  the server, needs no state, works across instances, and dies with the link.
- **Wrong passwords are limited** (`UnlockLimiter`): 10 per (link, address) and 50 per link in
  15 minutes, in memory per instance. The per-link ceiling means a stranger can lock a link's
  prompt for one window; that is the price of not letting a spread of addresses guess.
- **Adding a folder link makes a READ share for the visitor** (`POST /api/public-links/added`):
  a `connection_shares` row with `public_link_id` and the link's `expires_at`, at the link's
  bucket and folder. It appears under the visitor's shared connections, so everything a shared
  connection does (the Explorer, search, MCP) works on it through `ScopedStorageGateway`, with no
  new access path. It needs **no accepted invitation**: adding it is the consent. The two
  recipient-side reads in `ConnectionShareRepository` admit it on `public_link_id` and drop it
  once `expires_at` passes; the pending listing skips it. Revoking the link deletes its shares in
  the same transaction; add and revoke both lock the link's row (`lockByIdAndUserId`), so an add that
  read the link before a revoke cannot insert its share after the revoke deleted them (there is no
  foreign key to stop it, and the share insert commits on its own). A share left by another link
  that has expired is taken over by the next link added. A **file link cannot be added** (409 `file_link`): a share covers a folder,
  and the file's would expose its neighbours. A scope the owner already granted the visitor by
  email is left alone (409 `already_shared`); an owner's later grant over a link-made share
  turns it into theirs (`public_link_id` cleared). The owner sees who added a link on their shares
  listing (`publicLinkId`), and how many on the link (`addedCount`). Having no invitation, it is
  left by deleting it: `decline` (Leave connection) deletes the recipient's link-made shares on
  the connection as well as declining any invitation, and 404s only when there was neither.
- **Revoking deletes the row.** An expired link answers 410 `expired` until it is revoked; a
  link whose connection is gone, or whose connection changed owner, answers 404.

## Endpoints

The contract, error codes and the grant header included, is `docs/openapi/public-links.json`,
generated by `OpenApiSpecTest` (see `docs/testing.md`); change it with the code.

Owner (`/api/public-links`, signed in):

| Method | Path | |
|---|---|---|
| POST | `/api/public-links` | `{connectionId, bucket, key, folder, expiresInDays?, password?}` → 201 the link with its `token` |
| GET | `/api/public-links?connectionId=` | the caller's links, newest first |
| DELETE | `/api/public-links/{id}` | 204, and every share the link made goes too; 404 for someone else's |
| POST | `/api/public-links/added` | `{token}` (+ `X-Link-Grant`) → `{connectionId, bucket, keyPrefix, owned}`; 409 `file_link` / `already_shared` |

Visitor (`/public/links/{token}`, anonymous), refusals as `{"error": code}`:

| Method | Path | |
|---|---|---|
| GET | `` | name, folder, size, lastModified, expiresAt; only `passwordRequired` and `expiresAt` until unlocked |
| POST | `/unlock` | `{password}` → `{grant}`; 401 `wrong_password`, 429 `too_many_attempts` with `Retry-After` |
| GET | `/list?path=&continuationToken=` | one page (≤1000) of the folder at `path` below the link, rows relative to it |
| GET | `/file?path=&inline=` | `{url}`, presigned for 60 minutes; `inline` gives the viewer's tab link |

Codes: 404 `not_found`, 410 `expired`, 401 `password_required`.

The file bytes go browser→bucket on the presigned link, never through the backend; a viewer that
reads them in the page (text, PDF) needs the bucket's CORS rules, as every other in-page read on
web does.
