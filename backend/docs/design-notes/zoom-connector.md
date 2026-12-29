# Zoom connector — design notes

Zoom cloud recordings as an account connection: browse, move to Zoom's trash, and archive to the
user's S3 or Azure storage on a schedule. Code: `com.streamvessel.be.zoom`; API: `ZoomController` over the shared
`RecordingController`. The archive is shared with Webex: its rules are in
`docs/design-notes/recording-archive.md`.

## Rules that are load-bearing

- **Tokens stay on the backend.** Sign-in and refresh need the client secret, and the archive runs
  with nobody signed in.
- **Refresh holds the token row `FOR UPDATE`.** Zoom refresh tokens are single-use; two refreshes
  burn the grant. No Spring oauth2-client: the worker refreshes too. The rule lives in the shared
  `OAuthTokenService` (`docs/design-notes/recording-archive.md`), which `ZoomTokenService` subclasses.
- **`invalid_grant` revokes the grant** (committed before the 409 `ZoomReauthorize`); its archive rule
  pauses until the user signs in again.
- **Company connections are an Enterprise feature** (`CompanyZoom`, implemented in `ee/`): listing the
  account's users, naming one, and walking them all for the archive. How they behave while it is off:
  `docs/design-notes/recording-archive.md`. The webhook acts on `app_deauthorized` for them either way.
- **The sign-in `state` is sealed and bound to its user** (`ZoomStateSealer`), so nobody else can
  complete it. Redirect URIs are an exact allow list.
- **Webhooks check `x-zm-signature` over the raw body** and have their own security chain
  (`ZoomWebhookSecurityConfig`). They never act on URLs in the payload.
- **The webhook stays on while `app.zoom.enabled` is off**: `app_deauthorized` must still delete a
  user's tokens, and Zoom disables a webhook that keeps failing.
- **The Zoom token goes only to `https://*.zoom.us`**; the CDN a download redirects to never gets it.
- **Meeting UUIDs are query parameters**, double-encoded for Zoom when they start with `/` or hold `//`.
- **Delete means Zoom's trash.** Only an archive rule set to `DELETE` deletes permanently
  (`action=delete`), and only a file whose copy was verified.
- **Trash reads both of Zoom's trash listings**, whole meetings and files trashed one at a time, merged
  by meeting. With only the first, a file trashed alone vanishes from the app and cannot be restored.
- **A trash query carries no `from`/`to`**: Zoom's reference says trash cannot be filtered by date. The
  whole trash (emptied after 30 days) is read and each meeting shown in the month it started in UTC.
- **A year's months are probed one a month, spaced by whether the user is licensed** (`SpacedCalls`,
  `app.recordings.month-probe.*`): a listing covers at most a month, and Zoom allows 2 a second on
  Basic, 20 on Pro; twelve at once met Basic's 429. "Get a user"'s `type` 2 is licensed; anything
  else is spaced as Basic, which also slows an unlicensed member of a paid account. After a failed
  probe none starts, and a running one is never interrupted: it may be refreshing the single-use
  token. Months are UTC ones, as Zoom's `from` and `to` are.
- **`ZoomNaming` names files and archive keys.** Changing it renames everything archived later.
- **Deploy order:** set no `app.zoom.*` client id until V034 and V035 run on every process.

## Unverified against real Zoom

Scope names; whether the CDN honours `Range`; whether a trash query without dates returns the whole
trash; which zone Zoom's `from`/`to` count in; how long a `/file/link` URL lives; whether
`trash_type=recording_file` lists only the trashed files of each meeting; whether recovering a whole
meeting also recovers its files trashed one at a time.
