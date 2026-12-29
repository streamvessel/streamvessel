# Recording archive — design notes

The automatic archive that copies meeting recordings from a Zoom or Webex connection into one of
the user's own S3 or Azure connections, and moves them to the provider's trash after, and the OAuth plumbing
both providers share. Code: `com.streamvessel.be.recording` (`archive/`, `oauth/`, `token/`, `dto/`);
each provider plugs in through a `RecordingSource` (`ZoomRecordingSource`, `WebexRecordingSource`).

## Rules that are load-bearing

- A connector switched off on this server (`app.zoom.enabled`, `app.webex.enabled`) leaves its
  rules inert: `ArchiveWorker` claims none of them, and runs them again once it is switched back on.
- **A company-wide connection works only with the Enterprise features on.** `src/` keeps the word
  `company` in the grant and declares `CompanyZoom` and `CompanyWebex`; `ee/` implements them. Without
  those beans the kind is not in `availability` and cannot be signed in to, and
  `OAuthTokenService.grant`, which every use of a token passes through, refuses a stored company grant
  with 409 `<Provider>CompanyOff` (`CompanyConnectionsOffException`), never `<Provider>Reauthorize`:
  signing in again would not help. Nothing is deleted. The worker does not claim such a connection's
  rule (`:companyProviders` in `claimCandidates`); the rule can be read, with the reason as its
  `lastError`, paused and deleted, but not run or enabled. It all resumes once the switch is on.
- **What must work with the switch off:** deleting a company connection, which removes its Webex
  webhook (`OAuthTokenService.held` skips the check), and Zoom's `app_deauthorized`, which deletes data.
- **A `ResponseStatusException` reason under a `RecordingController` reaches the user**
  (`RecordingRouteExceptionHandler` puts it in `message`), so write it for them, never internal detail.
- **The routes both providers answer alike are written once, in `RecordingController`**, over
  `RecordingBrowseService`. `ZoomController` and `WebexController` add their path and the routes that
  differ: Zoom trashes and restores one file of a meeting, Webex only a whole recording.
- **The runner owns the copy; a source only lists, opens and trashes.** Resume, verification, retry
  and trash timing are written once in `ArchiveRunner`. A source names files through its own naming
  class, the one the Explorer uses, so the archive key and the Explorer name never drift.
- **A source's file id is unique across the connection.** It keys the archive item (`uq_archive_items_rule_file`).
  Zoom's ids are; Webex's are `<recording id>/<video|audio|transcript>`.
- **The rule's provider is its source grant's `provider`** (`oauth_connection_tokens`), which equals
  the connector's wire name. A rule whose grant is gone or revoked is not claimed.
- **A file is trashed only after its copy's size is re-checked** and `trashAfterDays` have passed.
- **`DELETE` removes it permanently instead, as soon as the copy is re-checked**, past the trash
  (`RecordingSource.delete`); the item becomes `DELETED`. The web app asks for an explicit
  confirmation before it saves that choice.
- **A source that trashes whole recordings (Webex) waits for all of them**: a recording moves only
  when every item of it in the rule is `COPIED` and verified, and every file the provider holds for
  it right now is one of them (`RecordingSource.currentFileIds`); then they all become `TRASHED` (or
  `DELETED`) at once. A file the rule does not copy, or one that appeared after the copy, keeps the
  recording where it is, and the items say why. A recording already gone counts as trashed; under
  `DELETE` it is still deleted, since one in the recycle bin answers as gone and must be purged.
- **Such a rule may trash or delete only when it copies every kind** (`ArchiveService.save`, 400
  otherwise).
- **Switching a rule to `DELETE` purges nothing already `TRASHED`**; the provider's trash expires it.
- **A recording listed without all its files is asked for its details** (`RecordingSource.details`)
  only while the rule has something left to copy from it: one whose items are all finished and that
  started over two days ago (`DETAILS_SETTLED`) is passed over, so a run does not re-read every
  recording in the watermark overlap.
- **A worker claims only rules of providers it has credentials for** (`RecordingSource.configured`,
  `t.provider in :providers` in `claimCandidates`); a process without them leaves those rules alone
  rather than failing them on every poll.
- **A size the listing does not know (below 0) is asked for before the copy** (`RecordingSource.size`);
  the copy is still checked against it byte for byte.
- **Large copies resume.** Above 16 MiB a file is a multipart upload whose id is saved on the item
  first; a retry continues from the parts already held, with `Range`.
- **Open uploads are always aborted** when the copy is abandoned, so no parts stay billed. Azure has no abort: it
  drops the parts within a week, or when the file is written.
- **An Azure destination works through the same gateway** (`ObjectStorageArchiveDestination`). An upload Azure
  holds no part of looks open and empty, so the copy starts at the first byte under the same id. One that was
  committed answers "no such upload", as on S3, and the file is copied again. `AzureArchiveIT` covers both.
- **An expired SAS token fails the run before any file** (`ArchiveDestinations`). Otherwise every file would use
  up its attempts, and a new token would not bring them back.
- **A folder named `.` or `..` is refused when the rule is saved** for Azure, which cannot store under one.
- **Only the archive writes to Azure.** Server-side transfers and automations stay S3's (`ConnectorGuard.requireS3`).
- **The claim is renewed after every part**; one idle for 30 minutes is taken over.
- **Changing a rule's scope clears its watermark**, so newly covered recordings are walked.
- **`@Modifying` queries are `@Transactional`**: the worker calls them outside a transaction.
- **Entity fields are neutral, columns are V034's** (`sourceUserIds` → `zoom_user_ids`,
  `sourceUserId` → `zoom_user_id`, `recordingId` → `meeting_uuid`). Renaming a column is a contract
  migration; nothing gains from it.
- **Every save checks every user of a rule with the provider, and stores each as id and email**
  (`zoom_user_ids`, and `source_user_emails` in the same order, V043). `RecordingSource.resolveUsers`
  asks the provider: Zoom's `getUser` takes an id, an email or `me`, and an unknown user is a 400,
  so a rule is never added or changed while one of its users is gone. A save that pauses the rule
  (`enabled: false`) keeps the users it already holds without a call, since a paused rule runs
  nothing; one it adds is still checked. A run skips a named user Zoom no longer has
  (`MissingSourceUsersException`, thrown once the others are walked), archives the rest and is
  `PARTIAL`, naming the user in `lastError`; the watermark still moves, since a deleted user has
  nothing new to catch up on. A user listed for an "everyone" rule who disappears mid-run is skipped
  silently. A webhook matches a rule that names users by `host_id` only. `save`
  holds no transaction across the calls. Webex names hosts by email, so an entry is its own id there.
- **An item's `sourceUserId` is the provider's user id on Zoom, not the alias `me`.** A personal
  Zoom connection lists as `me` but records the grant's `external_user_id`, which connect always
  stores; only a grant without one still records `me`. V041 backfilled the rows that held `me`.
  Webex still records `me` for the connecting user: `hostOf` reads it back.
- **`ArchiveRuleDto.userIds` is answered as `zoomUserIds` too**, and read from it when `userIds` is
  absent, for clients written for Zoom alone. Drop it only after every client sends `userIds`.
- **The OAuth plumbing is written once, in `recording/oauth/`.** `OAuthTokenService` holds the
  token rules (refresh under the row's `FOR UPDATE` in its own transaction, so a caller's rollback
  never undoes it; a provider call is never made inside a transaction, which would hold a second
  pooled connection across the HTTP call; `invalid_grant` revokes; a refresh that answers no refresh token keeps the old
  one), `OAuthApiClient` the refresh-once-on-401 loop,
  `OAuthConnectService` the sign-in itself (redirect allow list, PKCE, the reconnecting user's check,
  no provider call inside the saving transaction),
  `OAuthStateSealer` the sealed, user-bound sign-in state and `RecordingErrors` the routes' error
  answers (`<Provider>Reauthorize`, `<Provider>CompanyOff`, `<Provider>Refused`, `<Provider>Unavailable`). A provider
  subclasses each with its token endpoint, its 401 test and its reauthorize error. Each sealer keeps
  its version word and salt label (`z1`/`zoom-oauth-state`, `w1`/`webex-oauth-state`): changing
  either makes every sign-in in flight unreadable.
- **`app.archive.*` falls back to `app.zoom.archive.*`**, the names before Webex; neither is set in
  `application.properties`, so a deployment's old setting is not shadowed.
