# Log ingest — design notes

The backend half of the log agent. A customer's log agent (the OTel Collector
distribution in `streamvessel/collector`, or a Cloudflare Worker acting as one) trades a client id
and secret for short-lived tokens, then asks for presigned PUT URLs into a server-chosen key under
its own folder in the customer's own bucket. **The server signs; it never handles log bytes.**

Rules first — what a change must not break. The sections after them carry the argument.

## Rules that are load-bearing

- **`/ingest/**` has its own security chain**, `IngestSecurityConfig`, at
  `@Order(HIGHEST_PRECEDENCE + 4)` (on the `@Bean` method). Its matcher is
  `PathPatternRequestMatcher` only — never `request.getRequestURI()`, which misses the `/be` context
  path in production and passes every unit test (see `client-token-auth.md`). If the matcher is ever
  composed, it is `allOf(x, anyOf(a, b))`; there is no varargs form and `allOf(x, a, b)` matches
  nothing. `IngestE2ETest` is the tier that proves the matcher under `/be`.
- **Inside that chain `POST /ingest/oauth/token` is `permitAll` and CSRF is off.** Without it the
  token route falls through to `OAuthSecurityConfig`'s catch-all, which 403s it for want of a CSRF
  token. Every other `/ingest/**` route needs an `svla_` bearer.
- **The chain answers JSON, never a login redirect**: 401 `invalid_token` (with
  `WWW-Authenticate: Bearer error="invalid_token"`), 403 `agent_revoked`, 403 `scope_changed`.
  `IngestScopeGuardTest` walks the routing table: the chain claims `/ingest/**` and nothing else, and
  no other chain accepts an `svla_` token — an agent token reaches nothing but `/ingest/**`.
- **Separate token endpoint, not the MCP Spring Authorization Server.** An agent token must never be
  able to reach `/mcp`; a token minted by a different issuer into a different table cannot.
- **Never lock a client id out.** It is public — baked into config shared by many containers — so a
  failure limit keyed on the client id alone lets anyone deny service to a customer. Failures are
  limited per `(client id, source IP)`; successes are limited separately and generously per client
  id (only secret holders can spend that budget). A client id that cannot be one (`sva_` plus 22
  base64url characters) is refused before the limiter, and failures are counted only for client ids
  that name a live agent — the limiter's keys come from callers, and a flood of invented ones would
  otherwise fill it until it fails open. Secret hashes are compared with `MessageDigest.isEqual`,
  against every live secret of the agent, without an early exit.
- **Revocation is checked on every request** — one indexed read joining the token to its agent and
  its secret, so a token minted while its secret was being deleted, or one whose secret has since
  expired, stops authenticating.
  Tokens of a revoked agent are kept until they expire, so the answer is 403 `agent_revoked` rather
  than a 401 that would only make the agent retry the token endpoint.
- **The server chooses the key**:
  `<prefix>/<agentId>/<instance>/YYYYMMDD/<start>Z_<end>Z_<sha8>.log.gz`, start/end as
  `yyyyMMdd'T'HHmmss` UTC. That is the log viewer's Logpush pattern (`log-files.ts` in the web app), which
  reads each file's time window from its name. The agent **id**, never its editable name. The key is
  built from the batch's **own** start and end; a window that starts more than 30 days back, ends
  more than 5 minutes ahead of server time, or ends before it starts is **refused (400), never
  clamped**. A clamped key would move with every retry, so a batch older than the window would be
  filed again under a new name on each attempt — defeating the `If-None-Match` dedupe — and under a
  window that is not its own. (This is why it is not clamped to −24 h.)
- **The instance name is validated before it becomes a key segment**: `[A-Za-z0-9._-]{1,63}`, not
  `.` or `..`; at most 50 instances per agent. **Do not add another key level** — "View logs" opened
  on the agent folder reads exactly two levels down (instance, then date).
- **The gateway comes from `S3ClientProvider` with an extra grant equal to the agent folder**
  (`<bucket>/<prefix>/<agentId>/`), so `ScopedStorageGateway` enforces the boundary; nothing in
  `ingest/` checks a key against the prefix by hand.
- **Signed like the web app's uploads, plus one condition.** `presignPut(bucket, key, minutes,
  ifNoneMatch)` (`StorageGateway`, `V2StorageGateway`, `ScopedStorageGateway`) signs `Host` and,
  where the provider honours it, `If-None-Match: *`, and returns the headers the SDK actually signed
  — the agent sends exactly those, which today is nothing or that one header. Whether the provider
  honours it comes from `ProviderCapabilities`, keyed on the connection's provider — never
  guessed per call. Size, type and integrity are deliberately not signed: there is
  no byte quota to enforce and no checksum promise to keep. Upload URLs last 5 minutes.
- **Offline slots** (`POST /ingest/leases`) are signed the same way. At most 8 unexpired per
  instance, 1 hour each; every slot counts against the upload quota, and a lease grants as many as
  this minute's budget allows rather than all or nothing; lease calls are rate-limited.
- **Limits are in memory and best-effort** — per process, reset on deploy — and **per
  instance**: uploads per minute (120), lease calls per minute (6) and unexpired slots (8). Per
  instance because one agent is shared by a whole fleet (a DaemonSet); per-agent budgets would make
  every node starting at once lease into 429s. The 50-instance cap bounds an agent's total. Over a
  limit is 429 with `Retry-After`.
- **`app.ingest.enabled`** (default false) gates the whole feature: off, every `/ingest/**` route
  answers 404 from the chain itself, and the controllers are not registered, so `/api/ingest/agents`
  is 404 to a signed-in caller too. The frontend's `LOG_AGENTS` flag can be flipped from the URL, so
  it is not a gate.
- **`LogAgentTokenService` and `LogAgentService` are not `@Transactional`**, and their callers must
  not be: the token purge is `REQUIRES_NEW`, and nesting it holds two pooled connections per call —
  the deadlock at three callers against `maximum-pool-size=5` described in `client-token-auth.md`.
  The one exception is agent creation, a `TransactionOperations` block writing only the agent and
  its first secret, so neither exists without the other.
- **Agent creation and second-secret creation are session-only.** A `svcs_` bearer reaches
  `/api/ingest/agents` (the client-token chain claims `/api/**`) and may list, delete a secret and
  revoke, but minting a credential needs the web session (`AuthService#requireWebSession`).
- **Deleting a connection revokes its agents** through a `ConnectionDeletedEvent` that
  `LogAgentConnectionListener` handles inside the delete's transaction — the connection service
  knows nothing of ingest. An upload whose connection is gone answers `agent_revoked` regardless.
- **Check before the work, charge after it.** On `/ingest/uploads` and `/ingest/leases` a new
  instance name is refused past the cap before any quota or limiter key is spent on it (the cap is
  what bounds an agent's limiter keys), the rate limit is checked before the connection lookup and
  the presign, and quota is charged only once a URL has been signed.

## Credentials

| Value | Shape | Stored as |
|---|---|---|
| client id | `sva_` + 128 random bits | plaintext, unique — it is public |
| secret | `svas_` + 256 random bits | SHA-256 hex; shown once; at most two live per agent |
| access token | `svla_` + 256 random bits | SHA-256 hex; 900 s; no refresh token |

The prefixes exist for secret scanning: a leaked `svas_` in a repository is recognisable on sight.
Two live secrets is what rotation needs — add the new one, roll it out, delete the old one — and a
third is refused so a leaked session cannot quietly add a credential beside the ones the customer
knows about; the count is repeated after the insert, so two concurrent requests cannot both slip a
second secret in. Deleting a secret deletes its tokens, and token verification joins to the secret,
so a rotation takes effect on the next request, not within 15 minutes.

The token endpoint is RFC 6749 §4.4: `grant_type=client_credentials`, client authentication by HTTP
Basic (`client_secret_basic`, form-urlencoded id and secret per §2.3.1) or form fields
(`client_secret_post`) — the stock `oauth2clientauthextension` uses either. A `client_secret` in the
query string is refused (§2.3.1): it would land in access logs. Unknown client, revoked
agent and deleted or expired secret are all `invalid_client`: distinguishing them says which client
ids exist.

## Errors

Every `/ingest/**` refusal is `{error, error_description}`.

| Status | `error` | Meaning | Agent should |
|---|---|---|---|
| 400 | `invalid_request` | malformed body, bad `sha256`, window outside the accepted range | fix the request; retrying the same one never succeeds |
| 400 | `invalid_instance` | instance name not `[A-Za-z0-9._-]{1,63}` | fix its configuration |
| 400 | `unsupported_grant_type` | token request without `client_credentials` | fix the request |
| 401 | `invalid_client` | token request with bad credentials | check its client id and secret |
| 401 | `invalid_token` | missing, unknown, expired token, or its secret deleted | get a new token |
| 403 | `agent_revoked` | agent revoked, or its connection deleted | stop |
| 403 | `scope_changed` | the connection no longer reaches the agent's folder | stop; an operator must act |
| 404 | `not_found` | `app.ingest.enabled` is off | stop |
| 409 | `too_many_instances` | the agent already reports 50 instance names | an operator must act; back off long, keep the data |
| 409 | `connection_unreadable` | the connection's stored secret cannot be decrypted | an operator must act; back off long, keep the data |
| 503 | `connection_keys_unavailable` | a federated connection's keys could not be fetched from the provider | back off long, keep the data |
| 429 | `rate_limited` | a per-instance limit | wait `Retry-After` |
| 502 | `storage_unavailable` | signing needed the provider (an AWS bucket's region) and it failed | retry with backoff |

## Uploads

`POST /ingest/uploads` takes `{instance, startTs, endTs, sha256}` and answers
`{url, headers, key, expiresAt}`. `sha256` is hex and required: its head names the file, but nothing
checks it against the body. The agent PUTs the gzip body to `url` with exactly `headers`.

A repeated upload of the same batch maps to the same key. Where the provider honours `If-None-Match`
the second PUT answers 412, which the agent treats as already done; elsewhere it overwrites the
identical object.

### Provider capabilities

Whether `If-None-Match: *` is signed comes from `ProviderCapabilities#honoursIfNoneMatch`: AWS only,
since nothing in a connection row identifies another provider that honours it (MinIO does;
SeaweedFS ignores it silently). The table of providers and the rule for adding one are in
`secrets-and-storage.md` § Conditional writes by provider. The MCP `create_upload_link` asks the same
question for its create-only link; both go through `S3ClientProvider#capabilitiesOf`.

### What the emulator does and does not prove

MiniStack (the IT backend) does **not** verify SigV4 signatures, but it does honour
`If-None-Match: *`. So `IngestIT` first shows a second unconditioned PUT overwriting freely — without
that, the 412 on the conditioned one could be MiniStack refusing every second write — and asserts
the signed header set from the URL itself.

## Offline slots

`POST /ingest/leases` takes `{instance}` and answers `{slots: [{url, headers, key, expiresAt}], max}`.
A lease mints up to the cap (`max`) minus the instance's unexpired slots, each a presigned PUT valid for one
hour under a key whose window is the slot's own validity hour and whose last segment is random
rather than a checksum. The window is approximate — an agent spooling through an outage may fill a
slot with older lines — and that is the price of a key fixed before the data exists. The server never
learns which slots were used, so "outstanding" means minted and unexpired.
