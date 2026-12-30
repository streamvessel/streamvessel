# Webex connector — design notes

Webex meeting recordings as an account connection: browse, move to Webex's recycle bin and back,
and archive to the user's S3 or Azure storage on a schedule (docs/design-notes/recording-archive.md). Code:
`com.streamvessel.be.webex`; API: `WebexController`, over the same
`RecordingController` as `/api/zoom`, so one client serves both.

## Rules that are load-bearing

- **The webhook stays on while `app.webex.enabled` is off**: Webex disables a webhook that keeps
  failing. An event only marks a rule due, and the archive worker runs no Webex rule while the
  connector is off.
- **Tokens stay on the backend**, encrypted in `oauth_connection_tokens` (provider `webex`): the
  archive runs with nobody signed in.
- **One integration for both kinds, unlike Zoom**. It is registered with the admin scopes,
  and each sign-in asks for exactly its kind's scopes (`WebexConnectService.scopes`): `personal` the user
  scopes only, so Webex's consent screen shows a personal user just those three, `company` the admin
  scopes too. The kind lives on in the stored grant and decides the scopes and the webhook's
  `ownedBy`, never the credentials: the exchange, every refresh and webhook handling use the one
  client id and secret. `company` needs an admin or compliance officer signing in. (Zoom keeps an app
  per kind because a user-managed and an admin-managed Zoom app are different app types.)
- **Company connections are an Enterprise feature** (`CompanyWebex`, implemented in `ee/`): the admin
  scopes, listing the organization's people, and naming another host. How they behave while it is off:
  `docs/design-notes/recording-archive.md`.
- **The sign-in `state` is sealed and bound to its user** (`WebexStateSealer` over the shared
  `OAuthStateSealer`, version `w1`), with PKCE. Redirect URIs are an exact allow list.
- **The Webex token goes only to `https://webexapis.com`**, next-page `Link`s included
  (`WebexHosts`). A temporary download link is its own credential and never gets the token.
- **A refresh keeps the old refresh token when Webex sends none.** Webex's refresh tokens live 90
  days and are not single-use; the row is still refreshed under `FOR UPDATE`.
- **`invalid_grant` (or a bare 401) at refresh revokes the grant**, answered as 409 `WebexReauthorize`;
  its archive rule pauses until the user signs in again.
- **A listing never spans more than 30 days**, which Webex refuses: windows are
  `WebexApi.MAX_WINDOW_DAYS` (29, leaving room for a daylight-saving hour), a month is two of them
  (`WebexBrowseService.windows`) and the page token carries the window and Webex's next link.
- **A year's month probes, two windows a month, go through `SpacedCalls`** at
  `app.recordings.month-probe.webex-interval`, 0 for now: all at once, as before.
- **Another host is named by email** (`hostEmail`), on a company connection only.
- **Delete means the recycle bin, and only for a whole recording.** `POST /recordings/softDelete`;
  `DELETE /api/webex/{id}/file` is always 400. Restore is `POST /recordings/restore` with
  `restoreAll: false`. Only an archive rule set to `DELETE` purges: the recycle bin first, then
  `POST /recordings/purge`, which Webex allows only from there.
- **A folder's files come from the recording's details** (`GET /api/webex/{id}/meeting`): only those
  carry the temporary links, so a listing names the video alone. Audio and transcript have no listed
  size; the archive asks for one byte and reads the size off `Content-Range`.
- **Links are reused while fresh and fetched again otherwise.** The details the runner asks for carry
  every file's link; a recording's files use them for an hour (`LINKS_FRESH`), and a link the
  download host refuses is fetched once more.
- **A temporary link is opened outside `WebexClient`**, with no token: a refusal from the download
  host is the link's, never a lost grant, so it cannot answer 409 `WebexReauthorize` or spend a refresh.
- **Page tokens are sealed** (`WebexPageTokens`, bound to the connection), and a next link is followed
  only on the API host and the listing it continues (`WebexHosts.requireNextLink`), so a client cannot
  have the backend send a connection's token to an endpoint of its choosing.
- **Webhooks are per connection, and so are their secrets.** Webex webhooks belong to a token, so a
  connection registers its own (`resource=recordings`, `event=created`, `ownedBy=org` on company) with
  `?c=<connection id>` in the target, replacing any earlier one. Its secret is HMAC-SHA256 of the
  connection id under `app.webex.webhook-secret` (`WebexWebhookSignature.connectionSecret`): Webex
  shows a webhook's secret to its owner, and one shared secret would let them sign events for anyone.
- **Deleting a connection removes its webhook after the delete commits.** `WebexConnectionListener`
  reads the tokens inside the delete, before the archive's listener deletes the row, and makes every
  Webex call afterwards, so a failed refresh can neither roll the delete back nor hold its locks.
  Best effort.
- **Webhooks check `X-Spark-Signature`** (HMAC-SHA1 of the raw body) on their own security chain, and
  act only when the event's `createdBy` or `orgId` is the connection's. Webex signs no timestamp, so
  an event can be replayed: all it can do is make the rule due early.
- **`WebexNaming` names files and archive keys.** Changing it renames everything archived later.
- **Deploy order:** set no `app.webex.*` client id until V039 runs on every process.

## Unverified against real Webex

Scopes follow the Webex Meetings scope table (`meeting:recordings_*`, `meeting:admin_recordings_*`), not
Webex Calling's `spark:recordings_*`, which belong to the converged recordings API. Webex lists no
scope for webhooks; whether creating one needs anything beyond the resource's read scope is
unconfirmed.

Whether `/recordings?hostEmail=` reaches other hosts with the admin scopes or `/admin/recordings` is
needed; the exact paths and bodies of `softDelete`, `restore` and `purge` outside `convergedRecordings`; the
audio link's format (named `.mp3`); whether the download host honours `Range`; whether `/people/me`
has a `timezone`; the `createdBy`/`orgId` of a recordings webhook event.
