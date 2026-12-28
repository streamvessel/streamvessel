# Automations API (`/api/webhooks`)

**Status: served behind `app.automations.enabled` (off by default); the worker checks folders and
delivers what they find.** The REST surface for automations ("webhooks" on the wire, "automations"
in the UI), which the web app and the n8n node build on. The folder
checks run on the worker (*Folder checks*, below) and queue new files in the outbox; the
delivery worker (*Delivery*, below) signs and sends them. Stage 1 only: an automation watches a folder on a schedule and sends `object.created`
for every file added or replaced since the previous check.

**Exact shapes live in code, not here.** Request and response bodies are the records in
`com.streamvessel.be.webhook.dto`, with their bounds in `Limits`. `docs/openapi/webhooks.json` is
the OpenAPI 3.1 spec of every call, the error body and the payload a target gets (under `webhooks`),
for the web app and the n8n node to generate types and mocks from. It is the `webhooks` group of
the generated OpenAPI specs (see "OpenAPI specs" in `docs/testing.md` for how it is generated and
regenerated); `WebhookOpenApiCustomizer` adds the error codes and the payload.
`WebhookJsonShapeTest` pins how Jackson 3 actually writes the records, and
`WebhookRequestValidationTest` the constraints. This note says what the records cannot: who may
call what, what each call does, and why.

## Rules that are load-bearing

- **Every bean `app.automations.enabled` leaves out is gated by
  `@ConditionalOnSwitch(FeatureSwitch.AUTOMATIONS)`**, never `@ConditionalOnBooleanProperty`, which
  reads only `true` and would disagree with the install config on `yes`. With `app.mcp.enabled`
  off, an MCP bearer is refused here with 401 (`WebhookBearerSecurityConfig` mounts no token
  filter); the web session keeps working.
- **The records are the contract.** Renaming a field or an enum value breaks the web app and the
  n8n node at once; change the record, `WebhookJsonShapeTest` and the regenerated
  `docs/openapi/webhooks.json` together, and tell both clients.
- **No response carries a secret or a header value** except reveal, rotate and the `secret` of a
  create. Every reveal writes an activity row; reveal and rotate are `POST` for that reason.
- **Managed automations are edited in n8n.** `PUT`, the secret and the header endpoints answer
  409 `AutomationManaged` on one (rotate excepted for the token that created it, so the node can
  rotate in place). Pause, resume, test and delete work on both kinds.
- **Only the user's web session approves or removes an address**: a token gets 403
  `WebSessionRequired`. A token that could approve hosts would make approval no defence, so a
  token's test, of a saved automation or a draft, goes only to an address already approved
  (409 `AddressNotApproved`).
- **Another user's id, or one outside the caller's reach, is 404**, through the repo-wide
  `ResponseStatusException(NOT_FOUND)` path, never 403.
- **Errors use the shared `CodedErrorResponse`** (`ErrorResponse` plus a top-level `errorCode`,
  repeated in `fieldErrors[0]` with `field: null`). The feature adds codes (`WebhookErrorCode`),
  never a second shape.
- **`McpCallContext` decides a token's automations permission** (`allowsAutomations`), as it
  decides every other MCP permission; `WebhookCallers` only asks it. The permission
  (`mcp_access_token.automations`) never follows from the file permissions, nor they from it.
- **An automation ends with the token that made it.** Revoking the token deletes them in the same
  transaction (`McpTokenRevocationListener`); `WebhookTokenSweeper` deletes those whose token
  expired, every 10 minutes. One made from a web session binds to no token.
- **A token's target host is checked at create and edit** (`WebhookTargetPolicy`: https, no
  credentials or fragment, only public addresses). The delivery worker checks the address again
  on every send, because DNS can change in between.
- **Only the worker checks folders** (`webhook/check/`, *Folder checks* below); the API never
  lists a watched folder or sends anything.
- **Times are ISO-8601 UTC strings**; absent values are `null` in API responses, but left out of
  the webhook payload.

## Authentication

Every endpoint takes the web session (cookie + CSRF) **or** an MCP bearer (`svmcp_`, `svmcpa_`).
The bearer reaches `/api/webhooks/**` and nothing else, through a chain of its own
(`WebhookBearerSecurityConfig`) selected on the header, as the client-token chain is; the MCP
endpoint's own chain is unchanged. The extension's client token (`svcs_`) is refused with
`AutomationsNotAllowed`: automations are for the web app and MCP clients.

A token needs the **automations permission** (`mcp_access_token.automations`), separate from its
file permissions: `NONE` is 403 `AutomationsNotAllowed` everywhere, `VIEW` allows the `GET`s, `MANAGE`
everything but the web-session-only calls. It is chosen when a token is minted (`automations` on
`POST /api/mcp/tokens`, with `purpose` `AGENT` or `AUTOMATION` for where the token is listed).
Every token and OAuth grant that existed before holds `NONE`. An OAuth grant holds what the user
chose on the consent screen's automations line (`automations` on the consent `POST`, `mcp-oauth.md`).
The same permission gates the MCP automation tools (`mcp-server.md`), which call this service.
A token's places (`mcp_token_scope`) still bound it: it sees, manages and creates only automations
whose folder its places reach, and it must hold List files and Open files: an automation lists the folder and links each new file. An automation created with a token is bound to it and ends with it; one created from
a web session binds to none.

## Endpoints

Under the context path (`/be/api/webhooks`). Every endpoint can also answer 401, 403
`AutomationsNotAllowed` and, on `{id}` paths, 404.

| Method and path | Needs | Answers | Refusals beyond the common ones |
|---|---|---|---|
| `GET /` | VIEW | `AutomationPage` | |
| `POST /` | MANAGE | 201 `CreatedAutomationResponse` | 400 validation, URL, `PrivateAddress`, `HeaderNotAllowed`, `ManagedNeedsToken`; 404 connection or folder; 409 `AutomationLimit` |
| `GET /{id}` | VIEW | `AutomationResponse` | |
| `PUT /{id}` | MANAGE, custom | `AutomationResponse` | as create, plus `ReceiverAuthRequired`, `AutomationManaged` |
| `DELETE /{id}` | MANAGE | 204 | |
| `POST /{id}/pause`, `/resume` | MANAGE | `AutomationResponse` | 409 `AddressNotApproved` |
| `POST /{id}/test` | MANAGE | `TestResult` | 409 `AddressNotApproved` (token), `FolderTooLarge`; 400 `PrivateAddress` |
| `POST /test` | MANAGE | `TestResult` | as create, plus 409 `AddressNotApproved` (token), `FolderTooLarge` |
| `GET /{id}/deliveries` | VIEW | `DeliveryList` | |
| `GET /{id}/activity` | VIEW | `ActivityResponse` | |
| `POST /{id}/secret/reveal`, `/secret/rotate` | MANAGE, custom | `SecretResponse` | 409 `AutomationManaged`, `SignatureDisabled` |
| `PUT /{id}/secret` | MANAGE, custom | 204 | 409 `AutomationManaged`, `SignatureDisabled` |
| `PUT /{id}/header` | MANAGE, custom | `AutomationResponse` | 400 `HeaderNotAllowed`; 409 `AutomationManaged` |
| `DELETE /{id}/header` | MANAGE, custom | 204 | 400 `ReceiverAuthRequired`; 409 `AutomationManaged`, `NoHeader` |
| `POST /{id}/header/reveal` | MANAGE, custom | `HeaderResponse` | 409 `AutomationManaged`, `NoHeader` |
| `GET /addresses` | VIEW | `ApprovedAddressList` | |
| `POST /addresses` | web session | 201 `ApprovedAddressResult` | 400 `ConfirmationMismatch` |
| `DELETE /addresses/{id}` | web session | `RemovedAddressResult` | |

## What the calls do

- **List** takes `filter` (`all`, `attention` = pending approval, failing or too large,
  `inactive` = paused or disabled), `q` (name or prefix), `page` and `size` (25, at most 100);
  attention first, then by name. `counts` covers every automation whatever the filter. With at
  most 25 per user, page, `total` and `counts` come from one load, not separate count queries.
- **Create** fills absent fields with the form's defaults (subfolders on, `5m`, 60-minute link,
  signature on with a generated secret). It needs a signature or a header. The answer's `secret`
  is the generated one, else `null`. On an unapproved host the automation is `pending_approval`
  and `approvalUrl` is the web app's Automations page (`app.front-end.base-url` + `/automations`).
  From a web session the host is approved in the same step. `managedBy` comes only from a token:
  the n8n node. The 25 limit is checked before the insert without a lock, so two creates at the
  same moment can pass it; accepted, since the cost is one extra row.
- **Update** is the whole form. Changing connection, bucket, prefix, `recursive` or `glob` starts
  the watch over (the next check sends nothing). Only a changed host goes through approval: saving
  with the same URL never re-approves an address the user removed. A new host is approved from a web session and
  goes `pending_approval` from a token. Turning the signature off with no stored header is
  `ReceiverAuthRequired`, checked by the service because only it knows the header.
- **Delete** works on either kind. n8n recreates a managed one when its workflow is turned on.
- **Pause** stops checks and sends; pending deliveries wait. **Resume** returns `paused`,
  `disabled` or `too_large` to `active` and clears `failingSince`. Neither works while the host
  is unapproved.
- **Test** sends the newest file in the folder that the automation would send, as
  `object.created` with `source: test` and a fresh download link. It lists the folder for each
  test, so the file is the newest there now; over 10 000 objects is `FolderTooLarge`. With no match
  it sends `automation.test` with no file. It waits for the target (10 s, no retries); a 4xx/5xx,
  or no answer, is still a 200 with `delivered: false`, and the test is kept as a test delivery.
  From a web session it approves the host; from a token the host must be approved already. The
  address is checked again first (`PrivateAddress`), as at every send.
- **Draft test** (`POST /test`) tests an automation that isn't saved: the form's "Send a test
  file" before saving, and the n8n node's "Listen for test event". From a web session it approves
  the host; from a token the host must be approved already. It is signed only when the body
  carries its own `secret`, and nothing is recorded: `deliveryId` is `null`, as is the payload's
  `subscriptionId`. The n8n node passes n8n's test URL and a secret it made, and checks the
  signature itself, so "Listen for test event" leaves no automation behind to expire.
- **Deliveries** are the latest 20, `status=failed` for pending-after-failure and dead. Six attempts
  back off 1 min, 5 min, 30 min, 2 h, 6 h. **Activity** is the latest 50 rows; `actor` is `null`
  when the server acted.
- **Rotate** keeps the old secret signing for 24 hours (`previousSecretValidUntil`). Only one old
  secret is kept, so rotating again inside the overlap ends the older one's overlap at once.
  **Set** replaces the secret at once and ends any overlap. A secret is in Standard Webhooks form,
  `whsec_` and the padded base64 of 24 to 64 bytes, and the key is the decoded bytes. One form only:
  a secret that might or might not be base64 leaves the sender and a target's library to guess,
  and a wrong guess fails every signature.
- **Header** names that steer the request (`Host`, `Content-Length`, `Transfer-Encoding`,
  `Connection`, `Expect`, `Upgrade`, `TE`, `Trailer`, `Keep-Alive`, the `webhook-*` three,
  `Proxy-*`) are `HeaderNotAllowed`. Removing the header with
  the signature off is `ReceiverAuthRequired`.
- **Approve** needs `confirmation` equal to `host` ignoring case; the host is lowercased, port kept
  when not 443. Approval is read from `webhook_trusted_host`, never stored on an automation: one
  whose host isn't approved shows `pending_approval` over its own status, and is not checked.
  Approving a host, here or by the web form, starts its automations with their next check, each in
  its own state (a paused one stays paused); `automationsStarted` says how many. **Remove** sends
  them back to `pending_approval` (`automationsWaitingForApproval` counts the running ones);
  approving again restores them. Neither changes an automation
  row. A token's address counts include only automations it can see.

## Status

`active` checks and sends. `failing` is `active` with deliveries failing since `failingSince`, and
still checks and sends. The rest are not checked:

| `status` | Means | Leaves it by |
|---|---|---|
| `pending_approval` | target host not approved (shown, never stored) | the user approving the host |
| `paused` | paused by the user or a token | resume |
| `too_large` | folder over 10 000 objects | update to a narrower folder, or resume to retry |
| `disabled` | its target answered 410, deliveries or checks failed for 3 days, or it lost access to its folder | resume |

## Folder checks

`webhook/check/` on the worker, present only where `app.automations.enabled` and
`app.automations.check.enabled` (set by the worker profile) are both on. `FolderCheckLoop` takes due
checks every `check.poll-interval` and whenever a check finishes, at most `check.max-concurrent` (4)
at once; `FolderCheckRunner` runs one; `WatchedFolderRepository` takes and saves them. Limits are in
`FolderCheckProperties`.

Rules that are load-bearing:

- **Whoever changes an automation locks that one row first, and never waits for a second.** API
  changes read it with `findToChange`, a folder check's save with `findByIdAndUserIdAndLock`, so
  each waits for the other instead of overwriting or failing as stale. Approval lives on
  `webhook_trusted_host`, so approving or removing an address touches no automation. Only two
  paths hold several rows, and neither can deadlock: taking due checks skips locked rows instead of
  waiting, and a delete removes its automations one at a time in sorted order, before their child
  rows. Approving an address inserts in its own transaction (`AddressApprovals`), so two requests
  approving it at once both succeed.
- **A check saves only if nothing changed meanwhile.** `watch_revision` goes up with every saved
  check and every edit to what is watched (`restartWatch`). A check keeps the value it was taken
  with (`WatchedFolder#isUnchangedIn`) and saves only if it still matches, the automation is still
  checked and its address still approved (removing an address changes no automation, so the
  revision can't show it); otherwise the result is dropped, which loses nothing because the floor
  did not move.
- **No transaction spans the listing.** Taking selects due `active`/`failing` rows on approved
  hosts with `FOR UPDATE SKIP LOCKED` and marks them taken until now + `check.taken-for` (15 min,
  column `check_lease_until`), which only keeps other workers from listing the same folder. A
  check slower than that may be listed twice; the revision lets one result save. A worker that dies
  mid-check saved nothing and the mark runs out.
- **New files, their deliveries and the new floor are one transaction.** One `webhook_event`
  (`ObjectCreatedEvent#toJson`, `source: scan`) and one `PENDING` delivery per file; at most
  `check.max-waiting-deliveries` (10 000) pending per automation, past which a file only adds to
  `missedEvents`. The count is taken before the lock, so overlapping checks can pass it slightly.
  The delivery worker must lock the automation row before changing its deliveries, and check
  on every send that `webhook_trusted_host` still holds the automation's address: deliveries queued
  before an address was removed must not go out.
- **Access is re-checked every check** through `AutomationGatewayFactory`, by the rule creating one
  follows (`AutomationFolderAccess#resolve`). A gone token deletes the automation; any other lost
  access turns it `disabled` (`access_lost`).
- **The first check sends nothing**, including after a change to what is watched. "First" means
  nothing is remembered yet (`scan_seen` null), so a first check that finds the folder too large is
  still a first check after resume.
- **More than `check.max-objects` (10 000) objects is `too_large`**, never half-checked. Without
  subfolders only one level is listed; its sub-folders count against the cap, as S3 counts them.
- **Only storage failures count.** A failed listing keeps the floor and backs off 1, 5, 15, then 60
  minutes, storing the provider's code (never its message, which can quote a key); failing for
  `check.give-up-after` (3 days) turns the automation `disabled` (`checks_failed`). Any other error is
  ours: logged and retried when the mark runs out, never held against the user.
- **Owners are told through `UserNotifier`.** After a save turns an automation off,
  `AutomationNotifications.turnedOff` sends topic `automation.turned_off`; the notifier decides if
  and how. Automations never send email themselves.
- **Logs carry ids, never keys.** Metrics: `automations.checks` by `result`,
  `automations.check.lag` (seconds the oldest due check nobody has taken has waited; an
  automation approved long after it was created reads as waiting since its own `next_check_at`),
  `automations.check.objects` (objects listed per check).

## Errors

`message` is for people; branch on `errorCode`. `ValidationFailed` has one `fieldErrors` entry
per failing field, its code the constraint's name. The cross-field rules report as
`linkMinutesValid`, `receiverAuthenticated`, `secretWithSignature` and `managedComplete`. An
unknown enum value or a malformed id, in the body or the path, fails before Bean Validation; the
feature's advice maps it to `ValidationFailed` with that field's code `InvalidValue`, so clients see
one shape.

| `errorCode` | Status | When |
|---|---|---|
| `ValidationFailed` | 400 | a field missing or out of bounds |
| `TargetUrlInvalid` | 400 | not an absolute https URL, or carries credentials or a fragment |
| `PrivateAddress` | 400 | the target resolves to a non-public address (the outbound guard) |
| `HeaderNotAllowed` | 400 | a header name that would steer the request |
| `ConfirmationMismatch` | 400 | the typed host differs from the one being approved |
| `ManagedNeedsToken` | 400 | `managedBy` from a web session |
| `ReceiverAuthRequired` | 400 | neither a signature nor a header would be left |
| `AutomationsNotAllowed` | 403 | no automations permission, or VIEW where MANAGE is needed |
| `WebSessionRequired` | 403 | a web-session-only call from a token |
| `AutomationManaged` | 409 | edit, secret or header on a managed automation |
| `AddressNotApproved` | 409 | a token's test or draft test, or pause or resume, while the host is unapproved |
| `FolderTooLarge` | 409 | a test that had to list over 10 000 objects |
| `AutomationLimit` | 409 | the user already has 25 |
| `SignatureDisabled` | 409 | secret reveal, rotate or set with the signature off |
| `NoHeader` | 409 | header reveal or removal with none set |

The 404 and 409 `SecretKeyUnreadable` (`RefusalAdvice`, a stored secret or header value
that will not decrypt) come from the app-wide handlers. `AutomationsNotAllowed` reads "This token
isn't allowed to manage automations. The user can allow it on the MCP access page", which an agent
can relay.

## The webhook payload

Kept in full here because targets outside this repo read it. A `POST` with
`Content-Type: application/json`, signed per Standard Webhooks (`webhook-id` = `id`,
`webhook-timestamp`, `webhook-signature: v1,<base64 HMAC-SHA256 of "{id}.{timestamp}.{body}">`),
plus the extra header when one is set:

```json
{
  "type": "object.created",
  "id": "evt_01JC…",
  "occurredAt": "2026-11-04T12:00:00Z",
  "subscriptionId": "0b6f1d2e-3c4a-4b5c-8d6e-7f8091a2b3c4",
  "connectionId": "5e1c9a40-2b7d-4f3e-9a10-1c2d3e4f5a6b",
  "bucket": "media",
  "key": "inbox/invoice-42.pdf",
  "name": "invoice-42.pdf",
  "folder": "inbox/",
  "size": 182044,
  "etag": "\"9b2c…\"",
  "contentType": "application/pdf",
  "lastModified": "2026-11-04T11:58:40Z",
  "source": "scan",
  "viewUrl": "https://app.streamvessel.com/s3-explorer?open=…",
  "downloadUrl": "https://media.s3.amazonaws.com/inbox/invoice-42.pdf?X-Amz-…",
  "downloadUrlExpiresAt": "2026-11-04T13:00:00Z"
}
```

- `id` is stable across retries; dedupe on it. Delivery is at-least-once and unordered.
- `automation.test` (a test that found no file) carries no file fields. `object.deleted` and
  `object.metadata_updated` come with stage 2.
- `source` is `scan` or `test` in stage 1; stage 2 adds the write paths, so targets should
  accept values they do not know.
- `downloadUrl` is signed at send time for each attempt and lives `linkMinutes`; both download
  fields are left out when the link is off.
- No content, no user email, no connection name, no endpoint.

## Delivery

The worker (`webhook.delivery`, on when `app.automations.enabled` and
`app.automations.delivery.enabled` are both set, as the `worker` profile does) drains the outbox the folder checks fill: one `webhook_event` per file, one `webhook_delivery` per event and
automation. The API never sends, except a test the user is waiting on. `WebhookDeliveryLoop` decides
when to claim and holds the slots; `WebhookDeliverer` claims, sends one delivery and records it.

Rules that are load-bearing:

- **The outbox contract.** `webhook_event.payload` is `ObjectCreatedEvent#toJson`, and the delivery
  is queued `pending`, `attempt` 0, `next_attempt_at` now (*Folder checks*, above). The worker reads
  it back with `ObjectCreatedEvent.fromJson` and builds the payload with the link made at send time.
  A test stores its file the same way; event ids come from `EventIds`.
- **Claimed under a lease, sent outside any transaction.** A claim (`FOR UPDATE SKIP LOCKED`) moves
  `next_attempt_at` 2 minutes ahead as the lease; the attempt is recorded only while
  `next_attempt_at` still equals it. A worker that dies mid-send leaves the lease to run out, and
  the delivery goes again with the same `webhook-id`: at least once. No lease column: the due time
  is the lease, so V040 serves as it is. Leases are stamped with the claiming worker's clock, so the worker
  instances' clocks must agree to well within 2 minutes (NTP); a worker far behind would hand out
  leases another sees as lapsed, and the delivery would go twice, still under one `webhook-id`.
- **The target's answer is kept, without our secrets.** The reason phrase and up to 200
  characters of a non-2xx answer go into the delivery log, with the extra header's value and the
  signatures taken out first, since a target that echoes the request would otherwise put them
  where any VIEW token reads.
- **Re-checked before every send.** The automation must still be `active` or `failing` and its
  address still approved (`webhook_trusted_host`); otherwise the delivery is not claimed, or is
  handed back, and waits: a paused automation's until it resumes, a removed address's until it is
  approved again. Its access must still reach the file (`AutomationGateways`: the owner's connection or
  share, narrowed by the token, as MCP composes it; the same check runs when the automation is
  saved and before a test). A file the automation no longer watches (another connection, bucket or
  folder, subfolders off, a pattern it doesn't match: `AutomationFiles`, the rule the folder check
  uses too) is not sent. A delivery that fails these ends `dead` with the reason and
  counts as missed; it is not an attempt against the target. One that can't be prepared on our side
  (storage, a secret that no longer decrypts) is retried on the schedule without marking the
  automation failing.
- **The payload names the automation it is sent to** (`subscriptionId` is set at send time).
- **The link is made at send time**, through the scoped gateway, for the automation's
  `linkMinutes` (at most 60, and a share's cap applies), so a retry hours later still carries a
  working link.
- **Retries.** 2xx is delivered. Anything else, or no answer, is tried again 1 min, 5 min, 30 min,
  2 h and 6 h later, each wait stretched by up to 20% at random (`RetrySchedule`); after the sixth
  attempt the delivery is `dead` and counts in `missedEvents`. A busy guard (no free slot) is not
  an attempt. A failure sets the automation `failing` from `failingSince`; any 2xx returns it to
  `active`, and so does a delivered test of the automation while its URL is the one tested, so a
  quiet folder whose target was fixed is not turned off for the outage 3 days later.
- **Turned off by the server**, as `disabled`, with an activity row whose actor is `null`, its
  pending deliveries ended, and the owner told once through `AutomationNotifications.turnedOff`
  with the same reason: `target_gone` at once on `410 Gone`, `deliveries_failed` when it has been
  failing for 3 days, found at send time or by housekeeping.
- **The automation's row is locked before anything about it changes**, as every writer locks it
  (*Folder checks*): recording an attempt and turning off take `findByIdAndUserIdAndLock` first,
  then change the delivery and the automation's delivery columns (`status` between `active` and
  `failing`, `failingSince`, `lastSentAt`, `lastStatusCode`, `missedEvents`). One row each, so no
  deadlock with a delete. The claim is the exception: it locks only due delivery rows, skipping
  locked ones, and only moves their due time. The worker leaves `watch_revision` and `version`
  alone, except that turning off bumps `version`.
- **The 3-day turn-off is decided on the row**, in the update itself (`failing` since 3 days
  before now), so a success that cleared `failingSince` meanwhile is never undone.
- **Limits.** `app.automations.delivery.max-concurrent` (16) sends at once on virtual threads, at
  most `per-host` (4) to one target host, so one slow target can't take every slot. A host at its
  limit is left out of the claim, including one that fills up during it: the claim reads due
  deliveries again without it until the slots are full or nothing else is due, so one host's
  backlog can't hide other hosts' work. When due deliveries were left behind, or a host was left out
  as full, the loop claims again as each send finishes rather than at its next poll, so a backlog
  drains at the targets' speed. Each attempt
  waits 15 s. The guard checks the address on every send.
- **Housekeeping**, every `app.automations.housekeeping-interval` (1 h), as two independent steps:
  the 3-day turn-off above, and the purge. Deliveries that finished (by their last attempt) more
  than `app.automations.retention` (7 days) ago are deleted, and events no delivery points at. A pending delivery stays, however old: it waits
  for a paused automation.
- **Metrics:** `automations.deliveries` (tags `outcome`: delivered, retrying, dead, gone, dropped, not_prepared;
  `status`: 2xx to 5xx or none), `automations.delivery.backlog` (pending rows),
  `automations.delivery.latency` (event to delivered), `automations.turned_off`. Logs name ids,
  never a key, URL or secret.

## Open questions

- **What a token sees.** Here, every automation its file scope reaches. The alternative, only the
  ones it created, is tighter for an agent but stops the n8n node from listing automations another
  n8n token made on the same account.
- **The draft test's signature.** With no automation there is no secret, so a draft test is
  unsigned unless the user typed their own. The alternative is creating the automation `paused`
  and testing that.
- **Synchronous test.** Waiting for the target (10 s) lets the form show its answer at once; the
  design's queued `ping` would need the web app to poll deliveries.
- **`update` validates before it locks.** The URL (a DNS lookup) and the folder are checked before
  the row is locked, so a folder check's save never waits on DNS. So a bad URL is a 400 even for an
  unknown id (404) or a managed automation (409 `AutomationManaged`).
- **Pause while `pending_approval`.** Refused here, so pausing reads as the user's own choice on a
  working address.
