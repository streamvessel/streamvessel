# Connection sharing — design notes

An owner grants another user scoped access to a connection (`/api/s3/shares`, `connection_shares`).
The grant is an invitation the recipient is told about and accepts or declines, gating access on an accepted
`share_invitations` row rather than on the grant simply existing.

Rules first — what a change must not break. The sections after them carry the argument.

## Rules that are load-bearing

- Enforcement is the `ScopedStorageGateway` decorator, not per-call-site checks. Add new storage
  operations there; it fails closed by construction.
- `S3ClientProvider` is the only place that constructs a `ScopedStorageGateway`. A caller carrying a
  second restriction goes through `getStorageGateway(ConnectionAccess, Grant, String)` — REST passes
  `Grant.UNRESTRICTED`, MCP the token's scope; an owner-only caller with none (the CORS writes) keeps
  the two-argument overload. Whether to wrap is asked of the caller and the extra grant, never of the composed one: a
  whole-connection FULL share composes to exactly `UNRESTRICTED`, so a value test would hand a
  recipient the unwrapped gateway.
- A scope refusal is `ScopeDeniedException`, carrying the `Scoping` it came from. Match it by type,
  never by its wording. The reason strings themselves are REST wire format — `OUT_OF_SCOPE` is read
  by clients and must not change.
- Recipients never receive credentials.
- A recipient reads a provider's refusal with the owner's account masked. Every storage call the
  decorator makes goes through `relay`, which under `Scoping.SHARE` (and for a public link's
  visitor, `masksOwnerAccount`) rethrows a `StorageException` as `withOwnerAccountMasked()`; the
  owner, scoped connection or not, reads it whole. Guarded per operation by `ScopedStorageGatewayTest`.
- A recipient may read a bucket's CORS (`GET /connections/{id}/cors?bucket=`) on any bucket their
  grant reaches, so they know whether to ask the owner; writing it stays owner-only.
- A non-empty scope prefix is normalised to end with `/` — that slash is what keeps a grant on
  `projects/alpha` out of `projects/alpha-secret/`.
- Presign TTL is capped at 60 min for recipients, part URLs included.
- Clients read `bucketPath` and `S3ObjectBrief.permission`; `scopes[]` is for display only.
- A `mode=children` listing also returns a row for the folder being listed, on its first page,
  keyed by the listed prefix — empty at a bucket root, which can hold no marker object. It is what
  lets a client gate the current folder's own actions instead of falling back to the connection's
  widest level. `mode=folders` and `mode=all` deliberately do not.
- Shared connections are opt-in via `?include=shared`.
- A share that names a bucket or prefix must name one the connection's own `bucketPath` reaches;
  outside it is a 400, refused rather than silently narrowed. A share that names nothing ("the
  whole connection") is always allowed — that claim stays true however the connection is scoped.
- A recipient's `Grant` is intersected with the connection's `bucketPath` where it is built
  (`toGrant`), so a share made before the connection was narrowed reports the reachable scope
  rather than the one on the row. Refusing at `share()` alone would only hold at creation time.
- A share left granting nothing by that intersection is inert, and reads exactly like no share at
  all: 404 from `resolveAccess`, dropped from the received listing — the same rule as a share
  whose connection was deleted.
- A grant creates a pending invitation, not access. Only an `ACCEPTED` row in `share_invitations`
  grants anything; a `PENDING` or `DECLINED` one reads exactly like no share at all — the same 404
  from `resolveAccess` and the same drop from `findReceived` that an inert or orphaned share gets.
- The one exception to the invitation gate is a share a visitor made by adding a public link
  (`public_link_id` set): adding it was the consent, so it needs no invitation, and it ends with
  the link — deleted on revoke, dropped by both recipient-side reads once its `expires_at` passes,
  never in the pending listing. See `docs/design-notes/public-links.md`.
- A switched-off feature's shares read like no share at all on the recipient's side
  (`ConnectionShareService#switchedOn`): every share while `app.share.enabled` is off, and one added
  from a public link also while `app.public-links.enabled` is off. The rows stay and grant again
  once switched back on.
- `POST /api/s3/shares` must report no fact about whether the recipient has an account.
- The levels are not a line: `WRITE_ONLY` sits beside `READ`. Compare levels with `covers`,
  `SharePermission.lower`, `higher` or `holds`, which go through `FileOperation.allowedBy`; never by
  declaration order.
- A share's `history_access` (`NONE`, `SEE`, `PURGE`) is clamped to its level by
  `HistoryAccess#within`, so lowering a level narrows history and Upload only holds none. Asking
  for history the level cannot hold is a 400; a re-grant or update that leaves the field out keeps
  the current value. A link-added share always holds `NONE`. A change to a share's History is recorded in the
  connection's activity once it commits. Every share DTO echoes `history`, and
  `GET /api/install/config` reports `features.shareHistory`, so a client offers the control on a
  connection's first invite and hides it for an older backend. See `docs/design-notes/versioning.md`.
- A listing is answered only from scopes that allow listing (`Grant#listing`), so a `WRITE_ONLY`
  folder shows on the way down but never its contents; opened, it lists as empty, not refused.
  A new listing operation uses it too. Unfinished multipart uploads follow the same rule: an
  Upload only share lists none, so its holder never sees another uploader's keys or upload ids.
- Every web route that signs a write for a caller who may not replace refuses a taken name with
  409 `NameTaken` (`S3Service#requireRoomForNewFile`): the upload links, the multipart create and
  the relay links. The create-only link holds only where the provider honours `If-None-Match`.
- That caller's small-file links are the create-only form, so `upload-links` and `GET
  /object?upload=true` answer the `headers` the PUT must send. The unconditional form needs
  Replace (`UploadOnlyShareE2ETest`).
- Only what an Upload only recipient sends is recorded (`share_uploads`), and only where Upload
  only is all they hold at that key: never for the owner, a Read and write share, or a person who
  can also read the folder. Recording never fails an upload. See "What an Upload only person sent".
- Owner-only operations 404 for anyone else (not 403 — that would confirm the row exists).
- Deleting a connection does not delete its shares; listings must skip shares whose connection no
  longer resolves.

## The model

**One row is one share is one scope** — a bucket (empty = all buckets) and a key prefix (empty =
whole bucket) at one level (`READ` / `WRITE` / `FULL` / `WRITE_ONLY`); a second path for the same
person is a second row, and overlapping scopes resolve most-permissive-wins.

`WRITE_ONLY` (Upload only in the app and emails) adds new files without seeing any: no listing, no
download, no replacing. Where it and `READ` both cover a key the person holds `WRITE`.

Recipients are matched by **lower-cased email**, not user id, so a share to an address with no
account yet still creates the row and its invitation; both simply activate on signup, with no
binding step. Whether that invitation has been accepted is a separate question — see below.

## What an Upload only person sent

An Upload only person sees nothing in the folder, so the owner is the one who needs to know what
arrived. `share_uploads` (`V066`, `service/share/upload/`) holds one row per share and key: share
id, bucket, key, size and when it arrived. One row per key is enough, because the person cannot
replace a file; a key signed again after the owner removed the file resets its row.

**How a completion is known.** A multipart upload is completed by the backend
(`POST /object/multipart/complete`), so it is recorded there, its size read with the owner's
credentials. A single PUT goes from the browser to the storage and never passes through the
backend, so it is learned in two steps:

1. When the backend signs the person's link (`upload-links`, `GET /object?upload=true`,
   `upload-link`, the relay links), it writes a waiting row: `signed_at`, `link_expires_at`. The
   upload links answer `confirmUpload: true` for those keys.
2. The row is settled when the object is seen with the owner's own credentials (a HEAD). The web
   app asks for this after a successful PUT (`POST /object/uploaded`), so the owner sees the file at
   once. If it never asks (a closed tab, a copy through the relay links), the owner's next read of
   the share's uploads settles up to 20 waiting rows.

Only a key with a waiting row can be settled, and only by an object written after its link was
signed (5 minutes of clock skew allowed), so a person cannot claim the owner's own file. The
confirm call answers 204 whatever it found: it says nothing about the keys. A waiting row whose
object never appears is dropped once its link has expired and an hour has passed, since a PUT may
still be running when its link expires. A share with 1000 rows waiting signs further links without
recording them, which bounds what one person can make the backend store.

A HEAD rather than a confirmed ETag is the accepted trade: the owner writing the same key between
the signing and the person's PUT would be attributed to the person, but the create-only link would
then refuse the person's PUT, so it takes a race against oneself.

**Reading it.** `GET /api/s3/shares/{shareId}/uploads` is owner-only (404 otherwise): the time of
the newest file and the 20 newest files, newest first. The share listing's `lastUploadAt` carries
the same time from settled rows alone, with no storage call, for every Upload only share.

**Revoking drops the records.** They describe what the person sent through that grant, and the
owner can still open the folder. Changing the share to another level drops them too: what was
recorded was what the owner could not see, and the person's later uploads are no longer recorded.
A recipient's decline keeps the share row, so it keeps its records.

No notification is sent when files arrive: the owner reads it in the people list. A digest or a
badge is a separate change.

MCP tools that write on a shared connection are not recorded yet; only the web routes above are.

## Enforcement is a decorator, not per-call-site checks

`AuthService.getS3Client` returns the raw gateway to the owner and a `ScopedStorageGateway` to a
recipient. Every `StorageGateway` method must be implemented there to compile, so a new storage
operation cannot silently bypass the grant — it fails closed by construction. Don't add ACL checks in
controllers; add them to the decorator. Guarded by `ScopedStorageGatewayTest` +
`ConnectionSharingE2ETest`.

**Granting is idempotent under races, via the `ConnectionReportService` pattern.** `share()` is
look-then-write, so two identical grants can both miss the lookup and both insert; the repository's
`saveAndFlush` is `REQUIRES_NEW` (a violation aborts the transaction it runs in), so
`uq_connection_shares_scope` fails only the insert's own transaction and the loser re-reads the
winner's row and applies the requested level — the promised update, not a 500. The catch is narrow on
purpose: a violation with no row behind it rethrows, because answering 200 for a grant never stored
would be worse. Guarded by `ConnectionShareConcurrencyIT`.

**Recipients never get credentials.** The secret key never leaves the server;
`S3ConnectionDto.fromSharedConnection` returns both credential fields null. The access key *id* is
still visible inside presigned URLs (`X-Amz-Credential`) — an accepted trade, since proxying sharee
traffic would put every byte of their uploads and downloads through the backend.

**A recipient never reads the owner's account in a provider's refusal.** A recipient acts with the
owner's credentials, and AWS names the requesting principal in an AccessDenied (`User:
arn:aws:iam::123456789012:user/app is not authorized to perform: s3:GetObject ...`), so the
`provider.message` every storage error carries would hand them the owner's 12-digit account id and
IAM user or role name. Not a credential, but the owner's private detail. The decorator masks it,
not the advice: the advice cannot tell who is asking, and the decorator is the one place every
recipient call already passes, REST and MCP alike, so a new operation is covered by construction.
`OwnerAccountMask` turns the account and every principal name in an IAM/STS ARN into `***`
(`arn:aws:iam::***:user/***`, `assumed-role/***/***`, `root` kept), the account in any other ARN,
and a bare 12-digit account id; S3 resource ARNs carry no account and stay readable. The message is
masked, not dropped: a bare code is what the storage-failure rule exists to avoid. Both the
client-facing message and `provider.message` are masked, so a log line built from `getMessage()`
is masked too; `summary()` reads the unmasked original and is what a log line should use. A public
link's visitor gets the same masking from the same decorator (`masksOwnerAccount`, see
`public-links.md`); an explicit deny's Organizations ARN loses its organization and policy ids the
same way an IAM ARN loses its names.

What stays out of reach: a presigned URL's refusal comes from the provider straight to the browser,
and nothing here sees it. MCP never relays the provider's text at all (`McpStorageErrors` answers
code and status), and a bulk delete's per-key refusal text is only logged.

## The API speaks the web app's vocabulary, not the share table's

Two rules keep scope-matching out of the client, and both matter more than they look.

A shared connection reports **`bucketPath`** (`bucket/prefix/`), collapsed from the grant by
`Grant#bucketPath` — one scope → that folder, several in one bucket → the bucket, across buckets →
absent. The explorer already parses this field to root itself, so a prefix-scoped share needs no new
client concept. Don't make clients derive a root from `scopes[]`.

Every listing row carries **`S3ObjectBrief.permission`** — the caller's level there, from
`StorageGateway#permissionAt` (`FULL` unscoped, null on a browse-only folder above a grant). A client
gating actions off `scopes[]` would have to reimplement prefix matching and most-permissive-wins, and
that logic drifting from the server is a security bug, not a UI bug. `scopes[]` is for display only.

A listing also carries a row for **the folder being listed**, keyed by the listed prefix — the empty
string at a bucket root. Without it a client learns only what it may do to the *rows*, and has to
guess for the folder it is standing in, which is what gates Create folder, Upload and Paste. A folder
created through the app has a zero-byte marker object that already answered this and is used as-is; a
folder that exists only because objects live under it has none, and a bucket root can never have one,
having no object to be keyed `""` — and the root is the first thing a share recipient sees. Clients
skip the row whose key equals the listed prefix, which they already had to do for real markers, so
the row is additive either way. Only `mode=children` of `GET /api/s3/list/page` gains it, and only
on its first page. `mode=folders`, what the folder sidebar reads, does not need the row; `mode=all`,
the recursive listing behind search, would carry it into every result.

**Shared connections are opt-in: `GET /api/s3/connections?include=shared`.** The default response is
owned-only, because a client that predates sharing renders Edit/Delete on every row it receives —
dead buttons and 404s on someone else's connection. Every pre-sharing field keeps its old value; the
new response-only fields are `@JsonInclude(NON_NULL)` so an owned row gains just `owned: true`.
`GET /api/s3/connections/{id}` always resolves shared access, since deep links into a shared
connection need `bucketPath`.

**A non-empty scope prefix is normalised to end with `/`.** That slash is the whole defence keeping a
grant on `projects/alpha` out of `projects/alpha-secret/`. Listing *above* a grant returns only the
folders leading down to it, so a deeply-scoped share stays browsable.

**Presign TTL is capped at 60 min for recipients** — revocation can't retract a URL already issued,
and `getInternalPresignedLink` hands out links that outlive this cap. The cap covers multipart part URLs too, cutting
them from 12 h to 1 h: an expired part URL costs a re-presign, not a re-upload, while a 12-hour write
window outliving a revoked share costs rather more.

## Lifecycle and ownership

Shares have an independent lifecycle: deleting a connection deliberately does *not* delete its
shares. An orphaned row is inert (connection ids are generated UUIDs, never reused), but any listing
must skip shares whose connection no longer resolves.

Owner-only for anyone else: revoking/updating shares, editing the connection, CORS config
(`POST /connections/{id}/cors`, with or without `?bucket=`),
creating a bucket (`POST /connections/{id}/buckets`) and connection test all **404** (not 403 — that would confirm the row exists). `DELETE /connections/{id}`
is the odd one: `deleteByIdAndUserId` is a scoped no-op, so it **200s without deleting**. A recipient
cannot re-share onward.

## Consent: a grant is an offer, not access

**A grant creates a pending invitation.** `share_invitations` (V017) holds one row per
`(connection_id, recipient_email)`, separate from `share_recipients`: `status` is `PENDING`,
`ACCEPTED` or `DECLINED`, and only `ACCEPTED` grants anything. The two recipient-side share reads —
`resolveAccess` and `findReceived` — both require an `ACCEPTED` row via an `EXISTS` subquery in
`ConnectionShareRepository`, gated on `status`, never on `accepted_at`: a withdrawal (a decline after
acceptance) leaves `accepted_at` in place, so gating on the timestamp would keep access live after a
decline.

**Accept and decline are per connection, resolved through `share_invitations`** — the ledger table
carries no bucket, prefix or permission and has no delete verb, so it was never where consent could
live.

- `POST /shares/received/{connectionId}/accept` flips `PENDING` or `ACCEPTED` to `ACCEPTED`. The
  `status IN` filter is load-bearing: without it, accepting a `DECLINED` row would make this endpoint
  `restore` under another name, the verb this design removed. 404 both when the caller holds no
  invitation and when it is `DECLINED` — otherwise the endpoint becomes a share-existence probe.
- `DELETE /shares/received/{connectionId}` (decline) applies no status filter at all: one row updated
  means an invitation existed and is now declined (204), zero means none did (404) — one statement
  answers both, with no follow-up read for a concurrent grant to race into. `accepted_at` is never
  cleared, so an owner can never watch it flip back and learn someone withdrew; that indistinct state
  — declined, never looked at, and no account, all look the same — is exactly what protects the
  population that needs it.
- `GET /shares/received/pending` lists invitations awaiting an answer, projected off
  `ConnectionShareRepository` (not a new repository — `ConnectionShareRepositoryGuardTest` reflects
  over that one class only) into a strings-only `PendingShareRow` that can never be handed to
  `toGrant` or `ConnectionAccess`. Unlike the removed declined listing, it deliberately shows the
  connection name and every scope's bucket and prefix — an exception to the rule against showing such text, safe on narrower ground:
  one decline clears the row, and the list is bounded by `maxConnectionsPerOwnerPerRecipient`, unlike
  the declined list, which nobody could clear and which is not rendered. A recipient also cannot answer an invitation
  it cannot identify.
- `POST /shares/received/{connectionId}/restore` and `GET /shares/received/declined` are **removed**.
  Decline stopped being terminal by itself — a later grant can re-offer it, below — so there is
  nothing left for a separate restore verb to do.

**The owner sees `acceptedAt`, never a decline.** `ConnectionShareDto` and `PendingShareDto` both
carry `acceptedAt` rather than a boolean "has access" flag — it is stamped once and never cleared, so
it means *when this person first accepted*, not *whether they can use it now*. An owner can therefore
see an `acceptedAt` for a recipient who has since declined and holds no access; that is the accepted
cost of carrying the field at all. It is otherwise the one deliberate exception to `POST
/api/s3/shares` reporting no fact about the recipient (below): accepting is an affirmative act, so it
cannot be used to enumerate anyone the account-existence check could.

**A re-grant re-offers a declined invitation; it never restores access by itself.**
`ShareInvitationService.grant` is one Postgres upsert (`INSERT ... ON CONFLICT DO UPDATE ... WHERE`):
insert `PENDING`, or flip `DECLINED` back to `PENDING`, or leave the row alone. One statement leaves
no gap for a concurrent decline to land in, and an existing row is never a constraint violation — a
refused insert would make Hibernate log the statement with the recipient's address in it. It runs
`REQUIRES_NEW`: the invitation records the attempt and must survive a later rollback of the share,
and `DO UPDATE` locks the row even when its `WHERE` is false, which must not last the whole grant.
`maxInvitationsPerPair` (default 5) bounds the flip, counted by `invitation_count` and incremented
only on a `DECLINED → PENDING` flip — ordinary multi-scope sharing never touches it. **The refusal
is silent, on purpose**: it is reachable only after several declines from the same recipient, so a
429 here would tell the owner "this person keeps saying no" — exactly the fact a decline must never
reveal. On refusal the share still writes and the response is still normal; only the invitation
write is skipped, and it is logged at WARN with no recipient address.

**Consent survives a revoke, deliberately.** Revoking every scope leaves the invitation `ACCEPTED`, so
a re-grant a year later restores access at once, with no fresh invitation — the person did consent to
this connection, once, and can still decline it. The revoke itself mails when it actually lowers the
recipient's effective access (below); the re-grant that later restores what it removed does not, and
stays that way. This is about `ACCEPTED` pairs: a `PENDING` invitation whose scopes were all removed is
mailed again when the owner shares again (below).

**A re-grant after a revoke is silent, deliberately — a known asymmetry, not an oversight.** It takes
the same code path as any other re-grant to an already-`ACCEPTED` pair: no fresh `share_invitations`
row, so nothing for a mail to hang off. We considered mailing it anyway, since the owner's earlier
revoke told the recipient their access was gone and the restore quietly makes that untrue again. Left
silent: the recipient already consented to hearing from this owner about this connection, so a restore
is not a new fact needing consent the way a first invitation is, and the alternative — mailing every
re-grant to an already-accepted pair — reopens exactly the retry/oracle problem the invitation-insert
gate above exists to close, since a re-grant is indistinguishable from an owner toggling access back and
forth. The gap this leaves: a recipient told their access was removed gets no signal it came back unless
they check. Accepted, on the same grounds the decline stays unreported to the owner — this design already
trades an information gap for not turning routine access changes into more mail than the ceilings intend.

**Migration (`V017`) grandfathers what was live at cut-over, not what was consented to.** Three
backfill populations, in an order forced because population 1 must win on overlap — a pair that
declined still usually has live `connection_shares` rows, since declining never deleted them:

1. every `share_recipients` row with `declined_at` set → `DECLINED` (`declined_at` itself is dropped
   from `share_recipients` by `V018`, once this population has read it)
2. every distinct pair still present in `connection_shares` → `ACCEPTED`, `ON CONFLICT DO NOTHING` so
   population 1 stands
3. every other pair, present only in `share_recipients` → **no invitation row at all** — a later grant
   inserts a fresh `PENDING` invitation and, per the notification rule below, mails them

Population 2 is the deliberate compromise: every share live at cut-over becomes `ACCEPTED` and stays
live, including one originally pushed at a stranger who never asked for it — revoking access people
already use would be worse. Population 3 is who this design exists for: a pair whose shares were all
revoked and who never declined gets no free pass and no silent access — the owner's next grant
re-invites them, and this time it notifies them too.

## Recipient notification and the account oracle

`share_recipients` (V009) is the notification and rate-limit ledger — one row per
`(connection_id, recipient_email)`. It no longer carries decline: that column (`declined_at`) is gone
(`V018`), and consent lives entirely in `share_invitations` above. **It is keyed the same way, and
never deleted on revoke, because `connection_shares` is the only other record and `DELETE
/shares/{id}` erases it** — anything stored on the ledger row is reset by a revoke-and-re-grant loop,
a loop that would mail one person without limit. `share_notification_sends` is a second, purgeable table:
the windowed mail ceilings count *sends*, and one recipient row can send more than once, so counting
rows by `notified_at` under-counts every send after the first.

**`POST /api/s3/shares` reports no fact about the recipient.** `recipientRegistered` and *both*
queries behind it are deleted — `UserRepository.findRegisteredEmails` and the entirely uncalled
`UserService.emailExists` / `existsByEmailIgnoreCase`. Removing the lookups rather than filtering
their output is what leaves no field, no query and no branch whose timing could differ. The owner's
real question is answered by `notifiedAt` / `notifyStatus`, a fact about our own sending history.

It works because sign-in and sign-up are one flow (`resolveOrCreateByEmail`), so **one mail template
serves everyone** — branching on registration would move the oracle into the mail. Guarded by
`ConnectionShareDtoTest`, an allowlist of the DTO's record components: the e2e test compares field
sets and null-ness, which a re-added `recipientRegistered` would pass.

**`record()` runs after `requireOwnedConnection` and after every argument validation, on the
normalised email, and its ceilings run before its `REQUIRES_NEW` insert.** Hoisted above the ownership
check it becomes a probe that writes rows against someone else's connection; run after the insert, a
429 cannot roll it back. Guarded by two `ConnectionShareServiceTest` cases, because every existing
404/400 test still passes if the order is wrong.

**The ledger records the attempt, not the success.** A grant that fails after the row is written
leaves it behind deliberately — a ledger reset by its own failure path is the hole
revoke-and-re-grant opens.

**A grant mails the invitation while it is pending and still news to the recipient.**
`ConnectionShareService#invitationMail` decides it after the invitation upsert, and answers one of
three `InvitationMail` values. Nothing is mailed unless the invitation is `PENDING` afterwards.

- `FIRST_INVITATION`, no daily limit: this grant inserted the invitation.
- `REPEAT_INVITATION`, counted against the same daily resends as Resend (below), in two cases. The
  owner shared nothing with this pair on this connection just before: every scope was removed, then
  shared again, and the old `PENDING` row survives the revoke, so nothing is inserted. Or no
  invitation mail has reached them yet (`notifiedAt` is null: the first send failed, was suppressed,
  or the grant failed after the invitation write), so this grant retries it. Without the limit,
  removing and sharing again, or re-posting a share to an address the provider rejects, would call
  the provider on every turn.
- `NOT_DUE` otherwise: a further scope on an invitation already mailed, or an `ACCEPTED` pair (see the
  re-grant-after-revoke rule above).

**A grant's re-offer of a declined invitation is not a reason to mail.** The grant still flips
`DECLINED` back to `PENDING`, but the flip plays no part in the decision above, so a declined pair and
an ignored one get the same mail, or none, from the same grant. Mailing the flip would let an owner
tell them apart: re-share, then watch the recipient's per-recipient daily cap fill up. A declined
pair can still be mailed by a grant for the reasons above, exactly when an ignored one would be.

**`POST /shares/{shareId}/notify` re-offers a declined invitation, then resends, at most
`maxInvitationResendsPerDay` (5) times in 24 hours per pair.** `ConnectionShareService#prepareResend`
runs `ShareInvitationService#reofferIfDeclined` (one `UPDATE`, whatever the pair's state, under
`maxInvitationsPerPair`), then `claimForResend` counts the resend in the same statement as the claim:
`invitation_resend_window_start` and `invitation_resend_count` (V053). A window opens at the first
resend after the last one ended and lasts 24 hours; the claim fails once the count reaches the limit
inside it. So a recipient who declined by mistake gets the invitation back when the owner presses
Resend, and one owner cannot mail one person more than 5 times a day, by Resend or by sharing again,
whether they declined or ignored it. Once the day's resends are spent nothing is re-offered, so a
refused resend spends none of the pair's re-offers; that check reads the count alone, accepted or not,
before the claim, and only the owner's own presses move it. A dispatch the recipient's daily cap held
back keeps its count, so every pair reads the same to the owner, five presses then a 429, whatever
others mailed that address. One the provider failed keeps it too, so an outage is bounded by the same
5 a day. Only the global budget gives it back (`releaseResend`), and only while the window it was
counted in is still current. A re-offer committed before a dispatch that is then held back stays;
the recipient sees the invitation again with no mail. There is no lifetime cap per
pair: the daily limit, the recipient's 5 mails a day across owners and the global budget bound the
mail, and a lifetime wall would only lock out a real owner whose invitee keeps missing it. The web app
offers Resend on every invitation not yet accepted.

**The owner is told when a limit stops the email; the share stays.** `ConnectionShareDto` carries
`invitationResendAvailableAt` while the pair's resends for today are used up, and Resend then
answers 429 with `errorCode` `InvitationResendsUsedUpToday` and `Retry-After`. It is reported
because only the owner's own sends fill it, the same for a declined pair as an ignored one.
The recipient's cap across owners and the global hourly budget stay silent: reporting the first would
show the owner what others send that person. Null once accepted. The grant's own answer also carries
`invitationEmailWithheld`: this grant was due the email (a repeat) and the daily limit held it back, so
the web app says so only then. Such a grant dispatches nothing.

The corner left: a pair whose re-offer the per-pair ceiling refused (five declines) stays `DECLINED`,
so it is never claimed, while a pending pair would be mailed by a resend or by sharing again. An owner
watching the recipient's daily cap could tell the two apart. It needs five declines from the same
person first. Accepted.

**Sending is `@Async` on a dedicated `shareNotificationExecutor`, and that is a security property**,
not a latency one: a synchronous send costs a visible HTTPS round trip while a suppressed or declined
one returns at once. It is a **pool with a bounded queue, never `SimpleAsyncTaskExecutor`'s
concurrency limit** — that limit blocks the *caller* in `wait()`, so a degraded Resend would park
request threads inside a committed grant. A rejected task is caught in the controller and leaves the
row claimable. `@Profile("!e2e")`, so the e2e tier substitutes a synchronous executor by name without
a bean-override flag.

**`ConnectionShareController.notifyQuietly` tolerates `DataAccessException` too, not only a rejected
task or a vanished connection.** `describeNotification`/`describeChangeNotification` run after the
write's own transaction has committed, and both hit the database again — a re-read of the connection,
in `describeChangeNotification`'s case also a re-read of every scope the pair holds. A transient
failure there (a dropped pooled connection, a lock timeout, a query that timed out) is exactly the
same shape as a full notification queue: the grant, downgrade or revoke already succeeded, so nothing
about *describing* the mail may turn that success into a 500 the caller would retry, having already
gotten what it asked for. The line is `DataAccessException` itself, not `RuntimeException`: it covers
the infrastructure noise a re-read can hit without covering a bug in the describing logic itself — a
`NullPointerException` from a real defect still propagates and still 500s, because that failure has
nothing to do with the write having already committed.

**Known, accepted gap: a decline landing between a claim committing and the provider call can still
mail once.** `claim`/`recordChangeAttemptIfAccepted` are one atomic statement each, but the provider call that
follows is not part of that transaction — it cannot be, `@Async` never propagates one across the
HTTPS round trip. A decline that commits in the instant after the claim or gate but before
`mailer.send`/`sendAccessChanged` runs is invisible to either: the row is already past the point that
checks. The result is one stray mail to someone who, a moment later, is no longer a party to the
share — never an information leak, since the mail says nothing the decline itself would have hidden,
just a mail arriving slightly after someone left. Inherent to sending asynchronously rather than a
bug in either gate, and true of the invitation path exactly the same way; left as a known limit
rather than "fixed" by, say, a second check right before the provider call, since that check would
have the identical gap one step later.

**The send decision is claimed atomically** (`claim`, the `spendAttempt` shape). It moves
`notifyStatus` to `SENDING` only when the row starts in the grant path's claimable set —
`PENDING`/`FAILED`/`SENT`/`SKIPPED`, every status but `SENDING` itself — **and** no
`share_invitations` row for the pair is `DECLINED`, checked with a `NOT EXISTS` inside the same
`UPDATE`. Without the atomic claim, two scopes granted seconds apart would both read a claimable
status mid-send and both mail. The `NOT EXISTS` has to live inside the `UPDATE` rather than a
service-side check before it: a read-then-update gap is exactly where a decline landing between the
two would both mail the recipient and move `notifyStatus` — the leak `releaseClaim` exists to
prevent. A declined pair is never claimed; a grant or resend that re-offers it makes it `PENDING`
first, so it is mailed exactly as an ignored pair would be. The grant path claims through
`claimIfNotMailedSince` (`claimRepeatIfNotMailedSince` for a repeat), which also requires
`notifyCount` to be what the grant read: a second scope granted while the first mail was in flight
cannot mail again once that mail lands. `SENDING` is claimable by **resend only**: it is the sole
recovery path if the process dies mid-send, since no other set admits it.

**A downgrade or a revoke passes through `recordChangeAttemptIfAccepted`, which does not touch
`notifyStatus`.** `notifyStatus` and `notifiedAt` describe the invitation's delivery, one mail, ever.
An access-changed mail is a different event that can happen several times on one row, and two close
together each deserve a mail. A gate built on `notifyStatus` let a downgrade still `SENDING` drop a
revoke's mail seconds later, and stamped `notifiedAt` for a mail that was not the invitation. One
`UPDATE` checks the pair's invitation is `ACCEPTED` and counts the attempt in the same statement, so
a withdrawal cannot land in a read-then-write gap; nothing exclusive is set, so two events each pass.
`recordChangeSent` increments `notifyCount` only. `ConnectionShareConcurrencyIT` pins the gate
(`anAcceptedPairPassesTheAccessChangedGate`, the pending, declined, no-invitation and mid-withdrawal
refusals), the decoupling (`recordingAnAccessChangedSendNeverTouchesNotifyStatusOrNotifiedAt`) and two
events in a row (`twoAccessChangedEventsOnTheSameRowBothPassTheGate`).

**`releaseClaim` restores `SENT` rather than flatly `PENDING`.** A flat release would demote an
already-notified row on a suppressed resend — incoherent beside a non-null `notifiedAt`, and a status
that visibly moves after `/notify` would prove the recipient had not declined.

**`GRANT_CLAIMABLE` is every status but `SENDING`.** `SENT` is in it because a grant may mail again (a
repeat, or an invitation whose mail never arrived); the claims' `notifyCount` check is what stops a
second scope mailing twice. A backfilled `SKIPPED` row is in it, or a population-3 pair's first real
invitation (above) would mail nothing and tell the owner nothing. `SENDING` stays out: a send is
already under way for this pair, so a grant has nothing to add, and including it would give up the
one-claim-wins guarantee. Pinned by `ConnectionShareConcurrencyIT.aBackfilledRowIsClaimableByEitherGrantOrResend`
and `aSuppressedResendStillReleasesABackfilledRowToPending`.

**`notify_count` counts successes only; `notify_attempts` counts sends that succeeded or failed.** Both count every
kind of mail the row sends. They are statistics: no ceiling reads them since the lifetime caps were
removed.

**A downgrade or a revoke decides at the touched share's own path, not the connection-wide
maximum.** A pair can hold several scopes on one connection, and two scopes can be disjoint, so the
mail a single changed row would justify is not always the mail the recipient's real access justifies:
revoking one of two disjoint scopes leaves the other untouched, but the recipient still loses
everything the revoked one covered, and the connection-wide maximum would miss that entirely.
`Grant#effectivePermission(bucket, key)` — the same per-path lookup `ScopedStorageGateway` decides a
request with — is the right tool here, evaluated at the touched share's own `bucket`/`keyPrefix`;
`Grant#highestPermission()`, the connection-wide badge `resolveAccess` and `findReceived` build, is
not. `describeChangeNotification` compares that per-path level immediately before the change against
a fresh read of it now, and mails only when it dropped: nothing left anywhere on the connection →
"removed" (naming the connection), still something elsewhere but not at this path → "changed" (naming
the touched scope, which may itself now grant nothing there), unchanged at this path → nothing,
because a wider surviving scope already covered it. The "before" half can only be read once, by the
caller, ahead of the write that would otherwise erase it: `revoke` reads it before deleting the row,
`updatePermission` before overwriting the share's permission (skipped entirely for an upgrade or a
no-op, which cannot lower the effective permission at that row's own path), and both hand it to
`describeChangeNotification` as a plain `Grant` (`Revocation.before()` / `PermissionChange.before()`)
rather than re-deriving it from a second, later read that could no longer see it.

**The touched-path comparison cannot see a narrower survivor, so `describeChangeNotification` checks
for one separately.** `effectivePermission` at the touched path only ever sees an *ancestor* scope —
a wider one whose prefix is a string-prefix of the touched key — never a *descendant* one, because a
narrower prefix can never `startsWith` a wider one. Revoking `s3://bucket/projects/` while
`s3://bucket/projects/alpha/` is separately shared hits exactly that blind spot: the effective
permission *at* `projects/` really is gone, so the existing "changed" branch fires — but the mail it
used to send, "you no longer have any access there, though the rest of what was shared with you is
unaffected," reads as a total loss of the folder just named, when the recipient still reaches
everything under it. `narrowerScopeSurvives` (a `Grant`/`ShareScope` scan, not a rule folded into
`effectivePermission` itself — the two questions are genuinely different) answers "does some other
scope the pair holds sit strictly inside the touched one," and the mailer appends one sentence
naming that when it does, for both the removed-at-this-path and the downgraded-at-this-path cases.
Chosen over enumerating every surviving descendant scope by name: a touched folder can have several,
at different levels, and naming all of them risks the mail becoming exactly the kind of scope-by-scope
detail `scopes[]` was kept out of the client for — one sentence that the recipient is unaffected there
is enough to not overstate the loss, without turning the mail into a diff of the sharing table.

**Access is enforced inside two `@Query`s**, not at call sites, so `resolveAccess` and `findReceived`
inherit it — see the invitation section above for the predicate itself (`ACCEPTED`, never a decline
filter). **`findScope` must stay unfiltered**: filtered, a re-grant to anyone not yet `ACCEPTED`
misses the row, inserts, violates `uq_connection_shares_scope`, and misses it again in the recovery
re-read — a 500 on every re-grant made before the recipient answers, a case that used to threaten
only a re-grant after a decline and now threatens every first re-grant.
`ConnectionShareRepositoryGuardTest` is an allowlist naming all **five** recipient-scoped methods with
a reason each — `findPendingByRecipientEmail` joined the other four for the pending listing — and
asserts the two access reads still require `InvitationStatus.ACCEPTED`, plus that only those two and
the upsert lookup may return the raw entity rather than a projection.

**The new-recipient alarm counts on every notified grant and windows only the mail**, exactly as the
suppression digest does. `notifyOnGrant` now runs only when a grant inserts a fresh invitation, but
its counter (`countByCreatedAtAfter` over `share_recipients`) was already a first-grant-only signal,
so narrowing when the alarm runs does not blind it — the one gap is a population-3 pair's re-invite,
whose `share_recipients` row already exists, so mail goes out without moving the counter; accepted as
noise on a compensating control rather than a hole in the ceiling itself. Windowing the count instead
of the mail — an obvious-looking saving — would let a burst inside an already-spent window go unseen,
because the rolling hour drains before the window reopens. `idx_share_recipients_created` is what
makes the per-call count cheap.

**Ceilings** (`app.share.*`, defaults in `ShareProperties`, raised in the test properties): the grant
path refuses with 429 per owner and per `(owner, recipient)` — the latter counting **live shares**, so
a revoke frees a slot rather than being a lifetime wall. `maxInvitationsPerPair` (default 5) bounds
re-*offering* the same connection to the same address after a decline, and never 429s — see the
invitation section above for why that refusal has to be silent. The global new-recipient ceiling
**alarms and never refuses**: signup is open, so a global 429 would let a handful of throwaway accounts
break first-time sharing for everyone. The mail ceilings suppress rather than refuse, and the global
budget sends one digest per window, for the same reason `ConnectionReportService` does.
There is no lifetime mail cap per pair: it locked out real owners for good once spent, and the
daily resend limit, the per-recipient daily cap and the global budget already bound the mail.

Accepted and worth stating: the per-recipient daily mail ceiling counts across **all** owners, so one
attacker can burn a specific address's budget for 24h and legitimate grants to it go unnotified while
their owners see `PENDING`.
