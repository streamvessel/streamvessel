# MCP server — design notes

Why the MCP surface is built the way it is. Rules first — what a change must not break. The
sections after them carry the argument.

## Rules that are load-bearing

- **Switches (`docs/configuration.md`, Feature switches).** `app.mcp.enabled` off answers 404 on
  `/mcp` and `/api/mcp/**` ahead of Spring Security, and refuses MCP tokens on `/api/webhooks` too.
  `app.maintenance.enabled` off leaves `check_bucket_exposure` and `measure_bucket` out
  (`@ConditionalOnSwitch(FeatureSwitch.MAINTENANCE)`); `list_multipart_uploads` and
  `abort_unfinished_uploads` stay, as upload recovery. `McpInstructionsTrimmer` drops each
  instructions sentence naming a tool a switch left out: add a new switched tool to its table.
- **A tool finds its caller through `ToolCaller`, passed explicitly.** Each `@McpTool` method reads
  the MCP token once (`McpCallContext#caller`) and calls its overload that takes the caller; that
  overload and everything under it ask `McpCallContext` with the caller in hand, never the security
  context. So a tool does not depend on the thread it runs on. The caller carries the user, the file
  permissions, the scopes, the rate-limit key and the audit marker (`CallerKind`, token id).
  `McpTokenCaller` is the only implementation today. `McpToolCallRecorder` budgets by
  `rateLimitKey` and writes `audit_log.caller_kind` (`V056`, not backfilled: an older row with a
  `token_id` was an MCP token's; a row no tool call wrote leaves it null).
  The automation tools, resources and completions stay on the request's token: they are MCP-only.
- `McpCallContext` owns the whole authorization decision. Don't add checks elsewhere. That includes
  a token's **automations permission** (`allowsAutomations`, `mcp_access_token.automations`:
  `NONE`/`VIEW`/`MANAGE`), which is apart from the file permissions: neither implies the other, and
  every token and grant made before it holds `NONE`. `/api/webhooks` asks it too (`webhook-api.md`).
  Ask `FilePermissions#allows(FileOperation)`, **never** a granted authority.
- **A token holds up to six file permissions, and none includes another** (`mcp_access_token.scope`,
  `V052`, `V066`; § File permissions). List, Open, Write, Replace and delete, See history and Purge
  history (`FilePermission`: `LIST`, `OPEN`, `WRITE`, `REPLACE_AND_DELETE`, `HISTORY`,
  `PURGE_HISTORY`; OAuth `files:list|read|write|delete|history|purge`). A tool asks
  for operations (`FileOperation`), never for a permission:
  - `LIST`: names, sizes, dates, search by name, total a folder. Needs List.
  - `OPEN`: content, metadata, download links. Needs Open.
  - `WRITE`: create a new file — upload, upload link, multipart, copy into, discard its own
    unfinished upload. Needs Write.
  - `REPLACE`: overwrite an existing file (`overwrite=true`, `ifMatch`) or edit its metadata. Needs
    Write **and** Replace and delete.
  - `DELETE`: needs Replace and delete.
  - `HISTORY`: list, read and copy from old versions. Needs See history. `PURGE`: delete a version
    forever. Needs Purge history. `mcp:full` holds neither (`McpScope.FULL` names its four).
    The tools that use them: `versioning.md` § MCP tools.
  - Copy is `OPEN` at the source and `WRITE` at the destination (plus `REPLACE` when it overwrites);
    move is a copy plus `DELETE` at the source.
  One set per token, for all its places. Full, Read only and the rest are presets in the web app,
  never stored. An empty set is refused at mint and at consent.
- **`scope` is the token's one permissions column.** `V052` rewrote it in place: READ became
  `LIST,OPEN`, WRITE `LIST,OPEN,WRITE`, FULL all four. Write means create only, so a key that held
  WRITE no longer overwrites or edits metadata; that needs Replace and delete too, versioned bucket
  or not. The token API still answers `scope` as the highest old tier whose shorthand set it
  includes (null when none is), computed and never stored, for a web app built before this.
- **A share's level is a set of operations too, and a caller holds both.** READ is `LIST`+`OPEN`,
  WRITE adds `WRITE`+`REPLACE`, FULL adds `DELETE` (`FileOperation#allowedBy`). The token's set is
  refused first in `McpCallContext#requireOperations`, then again inside `ScopedStorageGateway` with
  the share's level at that key, and the share's History for `HISTORY` and `PURGE`. Every token is
  wrapped but an owner's whole-account token holding all six permissions
  (`S3ClientProvider#getStorageGateway(access, extra, operations, …)`; `docs/design-notes/versioning.md`).
- **Write-only really is write-only.** Without `LIST` every listing is refused in the gateway, not
  just listings outside the place. `doesObjectExist`, the "name is free" check before a write,
  needs `LIST`, `OPEN` or `WRITE`, and answers only whether the name is taken. Without `REPLACE` the
  gateway runs that check itself before a PUT, a copy or a multipart completion and refuses an
  occupied name (`NameTakenException`, "name taken"), refuses `ifMatch` and metadata edits, and an
  upload link is signed `If-None-Match: *` whatever `overwrite` says. That condition holds only
  where the provider honours it (`ProviderCapabilities`; AWS does): elsewhere a link minted for a
  free name can still replace a file created after the mint. The token screen says so.
- **An automation needs List and Open from the key that sets it up.** It lists its folder and
  sends a link to every new file, so a key without both would gain a reader by proxy.
  `WebhookSubscriptionService` refuses such a key on create and update (`AutomationsNotAllowed`), and
  `AutomationGateways` stops an existing automation whose key no longer holds both
  (`FILE_UNREADABLE`).
- `spring.ai.mcp.server.type=SYNC` is security-critical, not a preference. `ASYNC` contributes no
  sync tool specifications at all.
- The bearer filter must **save** the security context to a `RequestAttributeSecurityContextRepository`
  — a tool call ends in a servlet ASYNC dispatch where `SecurityContextHolder` is empty.
- Throw `McpToolException` with **no cause**; Spring AI unwraps to the root cause and would relay raw
  SDK text to the model.
- Don't narrow `spring.ai.mcp.server.capabilities.*` — `mcp-core` registers handlers only for
  advertised capabilities, so un-advertising one turns a routine probe into a permanent connection leak.
- Don't add a `McpSyncServerCustomizer` bean; the autoconfiguration already contributes the
  security-critical one and a second candidate breaks startup.
- Both security chains declare `@Order` on the `@Bean` method, **not** the `@Configuration` class.
- All three MCP filters are constructed inline in `McpSecurityConfig` and are never beans — a `Filter`
  bean is auto-registered into the main servlet chain, application-wide.
- Tools return records under `mcp/dto`, never service entities, which carry credentials.
- Don't reintroduce a per-call-site bucket check. That was `McpBucketBoundary`, enforcing a
  `bucketList` the UI could not set, at the cost of a live `ListBuckets` per call. What a connection
  may reach is its `bucketPath`, applied where the gateway is built.
- MCP reaches shared connections. `McpCallContext` resolves through
  `ConnectionShareService#resolveAccess`, the same path REST takes, and wraps a recipient's
  gateway in `ScopedStorageGateway` — so a share is enforced by the decorator, and the recipient
  inherits the 60-minute presign cap. `list_connections` returns received shares alongside owned
  connections, **not** opt-in as REST's `?include=shared` is: an agent has no query parameter, and
  a tool argument it must know to pass is one it will not pass. A caller holds only the operations
  both the token's file permissions and the share's level allow — the token's are refused in
  `requireOperations`, the share's inside the gateway, and neither substitutes for the other.
- Owner-only operations stay owner-only by asking for the connection *row*
  (`S3ConnectionService#getConnection`), not for access to it. Anything handing back credentials
  must keep doing that.
- A token may be scoped to connections/buckets/prefixes (`mcp_token_scope`, `V013`); an OAuth
  grant's rows come from its consent screen, checked by the same `TokenScopeRows`
  (`mcp-oauth.md`). **No rows means whole-account** — every token minted before this — so the table is additive by construction; don't
  give it a "matches everything" row, and never leave a scoped token with none: removing its last
  place is refused (§ Changing a key's places). `TokenScopes` is built in the bearer filter and
  carried on `McpTokenAuthentication` rather than read per tool body — one indexed read per MCP
  request, not one per tool call. Composition is
  `tokenGrant ∩ (bucketPath | share grant)` in `ConnectionAccess#effectiveGrant`, and enforcement is
  still only `ScopedStorageGateway` — which is why a copy/move destination is covered without a
  second check.
- **A connection that is neither S3 nor Azure is dropped from `list_connections` and refused in words
  on a call.** Every tool here is an object operation, so a row of another connector is not an entry
  the listing shows and every call refuses — the same rule as an inert share. The per-call refusal
  carries its own sentence rather than travelling as a status: this layer echoes a reason only for a
  404 and flattens everything else to "the request could not be completed", which tells a model
  nothing and invites a retry. Both readings must stay one question asked in one place; a guard in
  the listing alone leaves a direct call 500ing, and a guard on the call alone leaves the listing
  advertising a row nothing can serve.
- A connection outside the token's scope is a **404, never a 403**: a scoped token must not be able
  to tell a connection it was not given from one that does not exist, or `list_connections` stops
  being the whole answer to what it reaches. Same rule as an inert share — a token scoped somewhere
  its connection no longer reaches is dropped from the listing rather than shown as an entry every
  call refuses.
- **A newly minted token always expires.** An omitted `expiresAt` takes 90 days, and past a year the
  mint is refused rather than quietly shortened. Both live in `McpTokenService#resolveExpiry`, at
  mint, so no other caller can skip them. The ceiling carries a day of slack — the instant was
  computed on the caller's clock, and "1 year" from a machine seconds ahead must not be refused.
  `@Future` on the request stays and is the only guard on the *past* side. `expires_at` is NOT NULL
  since V016 and `verify` refuses a null rather than reading it as forever — do not restore that
  branch.
- **A storage class is read, never assumed** (§ Storage classes). `get_storage_class` reads the
  HEAD, then a one-key listing (`StorageGateway#listedStorageClass`), and answers `NOT_REPORTED`
  or `LISTING_REFUSED` with its reason rather than a guessed `STANDARD`. `set_storage_class`
  copies the object onto itself pinned to the ETag it read, writes nothing when the class is
  already the one asked for, and answers with the class read back. Its refusal text ("Nothing was
  changed") is only for a refusal the provider gave (a 4xx, a 501): a copy with no answer or a 5xx
  may have landed, so the class is read back and the answer says it may or may not have applied,
  and a read-back that fails after the copy answers `NOT_CONFIRMED`. It is the only path that sets a class from caller input:
  `replaceObjectMetadata` still takes it from a HEAD alone.
- `set_object_metadata` **merges** — it reads the object first, and the write must carry the
  current system headers back across. The gateway copies the object onto itself with
  `MetadataDirective.REPLACE`, which keeps only the headers it is handed, so sending the user
  entries alone strips `Content-Type` as a side effect of adding a tag. It validates only the
  entries being written (`UserMetadataRules`), never the ones merged through: values stored before
  those rules existed would otherwise make an object uneditable, which is the same reason
  `POST /object/metadata` validates nothing.
- **`create_upload_link` hands back the headers it signed, and the uploader must send them.** The
  content headers and `userMetadata` it takes (the same set `start_multipart_upload` takes) reach
  the object only by being signed into the URL, so `McpUploadLink.headers` is read back from the
  SDK's own signed set (`PresignedPut`), never rebuilt in the tool. A header the PUT leaves out or
  changes fails the signature. Values are refused in words before signing, by `ContentHeaderRules`
  (`service/storage`), which the REST multipart path applies too as a 400. A signed header is held
  to printable ASCII, and its disposition filename is rescued into the RFC 6266 form even when
  Latin-1 could carry it: past ASCII the uploader's client chooses the bytes, and the signature
  covers only one choice (`ContentHeaderRules#firstViolationWhenSigned`). For the same reason a
  signed metadata value past ASCII is sent as an RFC 2047 encoded-word
  (`UserMetadataCodec#encodeForSigning`), which reads back as the value it was. A direct write keeps
  the Latin-1 the SDK sends intact (`ContentHeaderRules#firstViolation`). The encoded-word grows a
  value by about a third, so `S3Service#presignUpload` holds a link's metadata to the 2048-byte
  ceiling as signed (`UserMetadataRules#firstViolationWhenSigned`), not as stored: 900 Latin-1
  characters fit stored but not signed. The tool's refusal points at `start_multipart_upload`, which
  sends the metadata from the server in the stored form.
  A blank header is unset by `ObjectAttributes` itself, for every write that carries one, because a
  header sent or signed empty is one most clients drop. There is no
  free-form header map on purpose — it would let an agent sign `x-amz-acl: public-read`,
  `x-amz-website-redirect-location` or an SSE-C key.
- **Without `overwrite`, the link is create-only where the provider honours it.** On AWS it signs
  `If-None-Match: *`, so a key created after minting answers 412 instead of being replaced; elsewhere
  only the mint-time check holds. Which providers honour it is `ProviderCapabilities`, the one
  decision log ingest makes too (`S3ClientProvider#capabilitiesOf`, `secrets-and-storage.md`
  § Conditional writes by provider) — never guessed per call,
  because a provider that ignores the header would make the signed condition a promise nothing keeps.
- `write_object`'s `ifMatch` replaces the object only if it is still that revision: the condition
  rides on the PUT itself (`StorageGateway#putObject` with an ETag, on the multipart completion for
  a large write), never on a HEAD before it, which would leave the gap the condition exists to
  close. It implies the object exists, so it skips the `overwrite` check rather than asking for
  both. A lost condition (`WriteConflictException`, which `S3Service` raises only for a write that
  carried `ifMatch`) and a key deleted since (404) are refused in words that say to read again, and
  logged here, since the mapper passes a curated refusal on unlogged; without `ifMatch` a 412 stays
  the storage error it is. On a provider not known to honour `If-Match` (`ProviderCapabilities`),
  `S3Service` compares the ETag with a HEAD just before the PUT and still sends the header; the
  result's `ifMatchCheck` says `CHECKED_BY_PROVIDER` or `CHECKED_BEFORE_WRITE`, and the tool
  description tells the agent what the second leaves open (`secrets-and-storage.md` § Conditional
  writes by provider). The result's `etag`
  is the ETag the PUT (or completion) answered, so the next conditional write needs no metadata read.
- `create_download_links` **refuses** more than `McpObjectTools.MAX_LINKS_PER_CALL` (20) keys rather
  than signing the first twenty, for the reason `presign_upload_parts` refuses: a caller handed links
  for a different set than it named finds out only when it looks for the missing ones. A blank key
  refuses the whole call before anything is signed; a duplicate collapses to one entry. Past that, a
  key is its own outcome: a folder prefix (ending `/`) or a key the scope or share refuses gets a
  `reason` and no `url`, and its neighbours' links are still handed back — each is exactly the URL
  `create_download_link` would sign for it, so failing the batch for one key buys nothing. Existence
  is **not** checked, the same as the single tool: a HEAD per key would be twenty provider requests
  to answer what the URL's own 404 answers. Every URL shares one `expiresInMinutes`, the clamped
  and share-capped lifetime, reported once. The cap is a constant, not an `app.mcp` property, so the
  parameter description states it: a model told the number plans its batches, where one told nothing
  learns it only by being refused.
- `delete_objects` refuses more than `StorageGateway.MAX_DELETE_KEYS` rather than splitting the
  list — the gateway sends one `DeleteObjects` and S3 caps it there, and half a delete reported as a
  whole one is the worse answer. The cap lives on the gateway contract, not in the tool, because it
  describes that method. It answers `McpBatchDeleteResult`, whose field is `accepted` and not
  `deleted`: its keys came from the caller rather than from a listing, and S3 accepts a delete for a
  key that never existed exactly as it accepts a real one. Reusing `McpDeleteResult` put a request
  count in a field a client renders as objects removed. Same rule as `delete_object`'s wording.
- `abort_unfinished_uploads` **refuses an entry started in the last 24 hours** (`refused`, reason
  `recent`) unless `includeRecent` is true, and treats an upload with no start time as recent: one
  of them may be a transfer still running, and an agent has no confirm dialog. An id that is not
  open at its key is `failed`, never `aborted`, with the same reason `abort_multipart_upload`
  gives, because an id from a transcript can be wrong and "discarded" would leave its parts
  billing. The lookup goes through the gateway under the exact key, not through
  `S3Service.listUnfinishedUploads`, whose error mapping is shaped for HTTP and would reach the
  model as "the provider rejected the parts". The batch cap is `app.mcp.multipart.max-aborts-per-call`,
  a context budget of its own (one outcome row per distinct entry), refused rather than trimmed. A
  `(key, uploadId)` named twice collapses to one entry before the cap and the loop see it.
- `list_multipart_uploads`' `olderThanDays` **filters the page the provider returned**, never the
  bucket: the provider lists by key, so a truncated page can hold none of the old uploads while the
  bucket holds many past the boundary. The note says how many the filter removed, that a truncated
  page may hide older ones, and, when the filtered answer is empty, that this does not mean nothing
  old is open. An upload with no start time is left out of a filtered answer, since its age cannot
  be claimed.
- A link tool's `expiresInMinutes` is **clamped**, not refused, because `McpLink` reports the
  lifetime the URL actually got — so an over-long ask cannot be misreported to the user. The ceiling
  is 60, matching the cap a share recipient already gets on every presign.
- The `app.mcp` size ceilings are a **context budget, not a transport limit**: a tool result is
  re-read on every later turn of the conversation, the server pays nothing for it and the caller pays
  repeatedly. `read.max-bytes` is 64 KiB and `list.max-keys` 500, both below what one request could
  carry. `read_object`'s per-call `maxBytes` may only **lower** the configured ceiling — an argument
  that could raise it would let a model outspend the deployment.
- `read_object` has two sampling modes and they are mutually exclusive: `head`/`tail` return whole
  lines from an end, `offset`/`length` a raw byte window anywhere. The window is not line-aligned, so
  either edge can split a multi-byte character; the answer says so rather than trying to detect it.
- The server serves **prompts and their completions** (`McpPrompts`), because it advertises
  a `prompts` and a `completions` capability and cannot stop: `mcp-core` registers request handlers
  only for advertised capabilities, so un-advertising one turns a routine client probe into a
  permanently leaked connection. Satisfy a capability rather than withdraw it.
- **A completion's values come from `list_connections` and nowhere else.** It must not be a way to
  learn the name of a connection the token was not given, which would leave `list_connections` a
  partial description of what the token reaches — the same rule that hides an inert share. Calling
  the tool rather than a repository is what makes that true by construction.
- A prompt's connection argument is a **name**, not an id: completion hands back values the client
  inserts verbatim, and a list of UUIDs is a dropdown nobody can read. The model resolves the name
  through `list_connections`, so an id stays the only way a *tool* addresses a connection. Names are
  neither unique nor mandatory, which is why nothing resolves one server-side except bucket
  completion, and that counts every match.
- **`@McpArg(required = true)` is advertised to the client and enforced by nobody.** Spring AI
  passes null for an argument the request omitted and `mcp-core` validates only the prompt's name,
  so every prompt guards its own. Unguarded, `safe_cleanup` renders "delete everything under
  'null'" — or, with a blank prefix, titles itself "Cleanup of the whole bucket".
- Completions are budgeted, but against **`McpPrompts`' own `McpRateLimiter` instance**, never the
  shared bean. A typeahead firing per keystroke would otherwise spend a destructive call's
  allowance — and with it the single "first refusal" slot `McpToolCallRecorder` uses to decide a
  refusal is worth an audit row, so a refused delete would go unrecorded because someone was typing.
  Only the branches that read are charged: `prefix` is a declared argument, so every keystroke in
  that box arrives at the completer, and charging for a structurally empty answer spends a real
  allowance on nothing.
- A completion answers `CompleteCompletion`, not a bare `List` — the framework labels a list
  complete (`hasMore: false`, `total` = the truncated size), so a capped answer would be presented
  to the client as the whole of it.
- `bucket` completion answers only from a connection's reported `bucketPath`. Naming an unscoped
  connection's buckets means a live `ListBuckets` against the user's provider, once per keystroke;
  `list_buckets` answers that on demand instead.
- An object is addressable as a resource at `s3://{connection}/{bucket}/{key}`, and **a resource
  handler is another entry point, not an exemption** — it authorizes through `McpCallContext`
  exactly as a tool does, *and* runs through `McpToolCallRecorder#recordedCall`. A resource read
  arrives on its own JSON-RPC method, so the `BeanPostProcessor` that wraps the tool specifications
  never sees it: unwrapped it would have no audit row, no metric and no rate limit, and an audit log
  would stop describing what a token did the moment a client preferred resources. `{key}` is **percent-encoded**: MCP's URI templates compile every variable
  to `([^/]+)`, so a raw key with slashes matches nothing. Encode and decode with `UriUtils`, never
  `URLEncoder`/`URLDecoder`: those are form rules, under which a bare `+` is a space — so a client
  that encoded a key correctly would be handed a *different object* under the name it asked for. A
  half-typed escape (`reports%`, which a picker sends on the way to `reports%2F`) is a curated
  refusal, not the JDK's own exception text. `{connection}` takes a name or an id, and
  an ambiguous name is refused rather than guessed, because names are neither unique nor mandatory.
- Template variables bind to the resource method's parameters **by position**, not by name. Reorder
  the parameters and the values silently swap.
- `resources/list` stays empty and only the template is advertised: a bucket can hold millions of
  objects, and no listing of them is an answer. The key completion is what makes the template
  usable, and it is the one completion on this server that reaches the provider — one bounded
  `ListObjectsV2` whose prefix is what the caller has typed, so the request narrows as they type.
  It answers nothing rather than failing, or a typo in a bucket name becomes a red box in a picker.
- The key completion asks the provider for one more than an answer carries, so a prefix with more
  objects than fit reports `hasMore` rather than presenting its first hundred as the whole of it. It
  applies no prefix filter of its own either — the provider already narrowed by that prefix, and
  re-filtering the *encoded* keys against the raw typed text drops every match whose encoding differs
  from what was typed.
- `resources/read` **refuses** an object past the read ceiling instead of truncating it: a resource
  has no link to hand back, and half a file returned as if it were the file is the worse answer.
  Text comes back as text and everything else as base64, decided by `TextTypes` — the same rule
  `read_object` uses, so one object cannot come back in two shapes.
- Every completion on this server goes through `McpCompletions`, which is the single place the rule
  "values come from `list_connections` and nowhere else" lives. Prompts and resource templates share
  it deliberately: a second copy is what would eventually reach past a token's scope.
- The four multipart tools presign **part URLs at the MCP ceiling, not the REST path's twelve
  hours**. A part URL is an unauthenticated write to the user's bucket that lands in a model's
  context and its host's chat log; an expired one costs another presign, never a re-upload of what
  already landed. `S3Service#presignUploadParts` gained an overload for that — the browser keeps its
  own window.
- The overwrite check runs **at the start and again at completion**. The start check saves an upload
  that could never land; the completion check is the one that matters, because an upload of a file
  these tools exist for runs for hours and something else can write the key in between — and
  completing is the moment it would be replaced.
- `list_multipart_uploads` is what makes an interrupted upload recoverable at all. Its parts are
  billed until something removes them and the `uploadId` is the only handle that can, so an id lost
  from a transcript used to strand them where nothing in the application could name them. Scoped
  like a listing **and then filtered per key** at WRITE: an upload the caller could not abort is one
  whose key they were never given.
- A completion that fails with `NoSuchUpload` is salvaged only when the object at the key is
  **provably** the one those parts assemble into — `MultipartETag` recomputes it from the parts' own
  MD5s. Comparing the part *count* in the ETag suffix, as it used to, matches any other upload of any
  other file with the same number of parts.
- `abort_multipart_upload` **reports** an upload it did not find rather than swallowing it. The
  browser can treat "no such upload" as success — it always replays the key it opened — but a caller
  working from a transcript can mistype the key or truncate the uploadId, and both answer the same
  way. Told "discarded", it stops looking, and the real upload keeps billing its parts where nothing
  in this product can list or reach it again.
- Part rules live in `MultipartRules`, answering with the violation, because a rule enforced only in
  `S3Service` reaches a model as **"the request could not be completed"** — `McpStorageErrors` echoes
  a `ResponseStatusException`'s reason for a 404 and nothing else. A duplicate part number is a
  mistake an agent makes by re-presigning a part and appending it twice, and it was a blank wall.
  `MultipartUploadException` gets its own branch there too: `EntityTooSmall` is futile to retry and
  `InvalidPart` is not, which is the whole reason the code is carried that far.
- The start note reports **both** ceilings. At the 5 MiB floor the 10,000-part limit caps a file at
  about 48.8 GiB, so advice that gave only the floor would have a caller upload 48.8 GiB of a 60 GB
  file before being refused at part 10,001.
- `presign_upload_parts` **refuses** more part numbers than one answer carries rather than trimming
  the list. A caller handed URLs for a different set of parts than it asked for uploads against
  numbers it never planned, and finds out at completion.
- `spring.ai.mcp.server.instructions` is the model's orientation at `initialize` and must be
  restated in both test properties files like the rest of `spring.ai.mcp.server.*`.
- `McpToolCallRecorder` wraps every tool call with the audit row, the `mcp.tool.calls` timer and the
  per-token rate limit. It takes its collaborators as `ObjectProvider` and resolves them per call:
  a `BeanPostProcessor` is built before most of the context, and injecting a `MeterRegistry` into one
  creates it before Micrometer's binders run, which costs the application every `jvm.*` metric.
  `ActuatorMetricsE2ETest` is what catches that.
- Audit rows are written only for a user with `audit_log_enabled` — **on by default** for every
  account (`V030` switched existing accounts on); `PUT /api/mcp/settings` turns it off, from a web
  session only. The flag is resolved once per request on the
  bearer path, so a call by an account with it off pays nothing at tool time. Nothing
  in the audit or metric path may fail a call: the tool has already run, and reporting a bookkeeping
  failure would tell the model a delete failed when it did not.
- Reading the rows back: `audit-log.md`.
- Every walk of a whole prefix goes through `PrefixScan` — `delete_prefix`, `find_objects`,
  `stat_prefix`, `copy_prefix` and `move_prefix` — and there must not be a sixth loop. It bounds **requests as well as keys**: a
  page may come back empty while still carrying a continuation token, so a budget spent only on keys
  returned bounds nothing and never terminates against a backend that repeats one.
- A truncated walk must say so, and **every caller must relay it** — a count, a total or a match
  list from a capped walk describes a fraction of the prefix, and reporting it as the whole is a
  wrong answer, not an incomplete one. For the same reason a truncated `find_objects` reports what
  it *listed* and never a match total: it stops matching at the limit, so any total would be a floor.
- `app.mcp.scan.max-keys` and `app.mcp.delete-prefix.max-objects` share a default and are **not** the
  same knob: one bounds what a read costs, the other the blast radius of a destructive call.
- `app.mcp.copy-prefix.max-objects` is a third knob and much smaller (500): a copy is one request
  **per object** where a batch delete is one per thousand, so it bounds the wall-clock of a single
  tool call rather than a blast radius. A truncated run tells the caller to take the sub-folders
  rather than repeat the call, which restarts at the beginning of the prefix.
- `copy_prefix` and `move_prefix` refuse two prefixes **nested in either direction** in one bucket,
  and refuse it before the occupied-destination check, which `overwrite=true` skips. Destination
  inside source would walk what it just wrote; source inside destination is worse — moving `data/`
  to the root rewrites `data/data/x` onto `data/x`, a key the walk already listed and will move in
  turn, so the original is replaced and then deleted.
- `move_prefix` asks `permissionAt` whether it may **delete** under the source before it copies
  anything. The operation gate covers the token, not the share: a connection shared at WRITE copies
  happily and is refused at the first delete — which lands *after* that page's copies have. Left
  unchecked, the whole folder is duplicated onto the owner's bill and the answer reports a bare
  permission error.
- The occupied-destination check is **one listing, not a HEAD per object**, and it ignores an object
  keyed exactly as the prefix: a console-created folder is a zero-byte marker, and refusing on it
  would call an empty folder occupied and send the caller to `overwrite=true`, which switches the
  check off for every real key in the run.
- A **copy** failure ends the run, unlike a batch delete's per-key refusals: each copy is its own
  request, so a failure is a real error rather than one key the provider singled out. The counts
  leave on `PartialPrefixCopyException` — **not** `PartialDeleteException`, whose `getDeleted()`
  would then mean "copied". A `ScopeDeniedException` is caught alongside a storage failure, for the
  WRITE-share reason above. A **move**'s delete refusals are collected instead and reported as
  `sourcesKept` — those objects exist in both places, which is half done, not lost.
- A half-done run must not claim the sources are gone. A page's sources go only after every copy in
  it lands, and at the shipped ceiling one page is the whole run, so a failure part-way has usually
  removed **nothing** — the answer reports the count it actually deleted. For the same reason a
  truncated **move** tells the caller to repeat the call (its sources are gone, so the repeat
  continues) where a truncated **copy** sends them to the sub-folders (a repeat restarts and is
  refused by its own destination check).
- **`openWorldHint` is `false` on every storage tool**, asserted in `McpToolReturnTypeTest` outside
  the hint table: it is the same answer for all of them and a table entry would invite someone to
  vary it. These reach one configured storage account, and the annotation defaults to `true`. The
  exceptions are named in the test's `OPEN_WORLD_TOOLS`: `create_automation`, `update_automation`
  and `test_automation`, which send the user's file details to an address of the caller's choosing
  or arrange for it, so a client that asks before open-world calls asks there.
- **The automation tools (`McpAutomationTools`) call `WebhookSubscriptionService`, never their own
  copy of its rules**, and resolve their caller through `WebhookCallers`, so an agent and a REST
  call by the same token are one actor in the activity rows. Each refuses on the token's
  automations permission first (`McpCallContext#requireAutomations`, VIEW for the five reads,
  MANAGE for the rest), before any argument is validated, and runs the REST records' Bean Validation by
  hand, since no `@Valid` reads a tool argument. They are listed whatever the permission: the
  refusal tells the agent what the user can change, where a hidden tool tells it nothing. Off with
  `app.automations.enabled`, like the REST surface.
- **`update_automation` changes only the fields it is given, and saves only while the settings
  still read as they did when it filled in the rest.** It reads the automation, builds the whole
  form from that read and its arguments, and calls `WebhookSubscriptionService#update` with the
  read form as `expected`. Under the row lock the service compares the stored settings with it and
  refuses with `OptimisticLockingFailureException` when they differ, which the tool answers as
  "changed while this call ran; call get_automation", not as a failure to retry blindly. Without it
  the tool would write its stale copy of every field it was not given over an edit made in between.
  It compares the settings, not the row's version: a folder check's save moves the version but
  changes no setting, and the URL is still checked before the lock (`webhook-api.md`). The audit
  row's `target` for it names the automation and, when given, the new `targetUrl`: where the
  user's files now go is the part of the edit worth having afterwards.
- **No tool approves a destination host**, the rule `webhook-api.md` sets for tokens. An automation
  an agent creates on an unapproved host is `pending_approval`; the answer, every listing of it and
  the refusal of a resume or test say that only the user can approve it, signed in, and give the
  Automations page's address, because an agent told only "not approved" retries or looks for a tool.
- **The automation tools that hand back a target credential are named** in
  `McpToolReturnTypeTest` (`create_automation`, `reveal_automation_secret`,
  `rotate_automation_secret`, `reveal_automation_header`): the secret is the user's own, for their
  target, as the web app's reveal button shows it, and each reveal writes an activity row. A
  `secret` or `headerValue` field on any other tool still fails the walk. The reveal tools
  are not `readOnlyHint`, so a client does not run them unasked.
- **A tool's title goes in `@McpTool.McpAnnotations(title = …)`, never `@McpTool(title = …)`.** The
  Connectors Directory reads `annotations.title`, and Spring AI fills the top-level `title` from it,
  not the other way round. `McpToolReturnTypeTest` refuses a top-level one; `McpServerBootE2ETest`
  checks both arrive equal on the wire.
- Progress is emitted once per page by the prefix walkers, through `McpProgress`, which checks the
  client's progress token itself — Spring AI logs a warning and drops the notification when there is
  none, which per page is a log line for every client that never opted in. It reports **no total**: a
  walk does not know how many objects it will see, and one invented from the ceiling renders a run
  that finished early as one that stalled. Nothing in the progress path may fail a call.
- `find_objects` takes a caller-supplied pattern, which is two separate hazards. `KeyPattern` meters
  **every** way the matcher reads a key — `toString` and `subSequence` included, since under
  CANON_EQ (reachable from inside the pattern via the undocumented `(?c)`) the engine reads the
  whole sequence at once and a `charAt`-only meter buys ~30x the CPU per budget unit. Separately,
  `Pattern.compile` is superlinear and runs before any metering, so the pattern is length-capped at
  `KeyPattern.MAX_LENGTH`. Java's engine absorbs the textbook `(a+)+$`; judge the guard against
  `((a+)+)+$`.
- On a scoped or shared connection a flat walk above the grant is **refused, not narrowed** — a
  narrowed walk would report figures for a prefix the caller never named. The model is told to
  descend with a non-recursive `list_objects` first, and that guidance lives in
  `spring.ai.mcp.server.instructions`, not in each tool description: `Grant.bucketPath()` collapses
  a multi-prefix grant to the bucket root, so "start from `bucketPath`" is advice back to the
  refusal.
- **`GET /mcp` is answered 405** by `McpListeningStreamRefusalFilter`: this server offers no
  listening stream. It sits **after** the authorization filter, so an anonymous GET is still the
  401 challenge an OAuth client discovers sign-in from. See *No listening stream*.
- **`notifications/roots/list_changed` is answered 202** by `McpRootsNoticeFilter`: the SDK would
  ask for roots over the stream that does not exist and answer 500. See *Roots notice*.
- `McpResponseStreamTimeoutFilter` caps POST streams only. Were GET ever served again it would be a
  listening stream, and capping it would re-pin it.
- `McpSessionCapFilter` caps concurrent sessions per token and must run **after** the bearer filter,
  or an anonymous caller fills its map with slots for tokens that do not exist. A full budget
  **ends the least recently used idle session, in the count and the transport, rather than refusing
  the new one**; a session with a request or stream running is never ended. See *Session lifetime*.
- `McpTransportConfig` replaces the auto-configured streamable transport to turn on idle eviction,
  and `McpIdleSessionSweeper` reruns its sweep every minute because upstream's schedule dies on one
  exception. On a Spring AI upgrade, restate any builder setting the auto-configuration has gained,
  or that setting is silently dropped.
- `spring.ai.mcp.server.*` must be restated in `src/test/resources/application.properties` and
  `application-e2e.properties` — test resources replace rather than merge, and the defaults mount the
  deprecated SSE transport outside `McpSecurityConfig`'s matcher.

- **`compare_objects` reads each side under a ceiling and diffs on its own small pool**
  (`ObjectComparisonService`, `TextDiffRunner`). Each side needs `OPEN`, and `HISTORY` too when it
  names a `versionId`, checked by the same `McpCallContext` path and each side's gateway; every
  refusal starts `from:` or `to:`. Never read a side whole, never diff on a request thread, and keep
  `identical` decided by bytes, not ETags. See *Comparing files*.

## Authorization

`/be/mcp` exposes the S3 operations to AI clients as tools, plus prompts and their argument
completions (see below), over Spring AI's streamable-HTTP transport. Each tool asks for the
operations it performs (§ File permissions):

| Operations | Tools |
|---|---|
| none | `list_connections`, `list_buckets` |
| `LIST` | `list_objects`, `find_objects`, `stat_prefix`, `measure_bucket`, `check_bucket_exposure`, the resource key completion |
| `OPEN` | `get_object_metadata`, `get_storage_class`, `read_object`, `create_download_link`, `create_download_links`, `resources/read` |
| `WRITE` | `write_object`, `create_upload_link`, `start_multipart_upload`, `presign_upload_parts`, `complete_multipart_upload`, `abort_multipart_upload`, `abort_unfinished_uploads`, `list_multipart_uploads` |
| `WRITE` + `REPLACE` | `write_object`, `create_upload_link`, `start_multipart_upload` and `complete_multipart_upload` with `overwrite` or `ifMatch` |
| `OPEN` + `WRITE` + `REPLACE` | `set_object_metadata`: the merge reads the object's metadata first and answers with it; `set_storage_class`, which reads the class first and back afterwards |
| `OPEN` + `WRITE` | `copy_object` (`REPLACE` too with `overwrite`) |
| `LIST` + `OPEN` + `WRITE` | `copy_prefix` (`REPLACE` too with `overwrite`) |
| `DELETE` | `delete_object`, `delete_objects` |
| `LIST` + `DELETE` | `delete_prefix` |
| `OPEN` + `WRITE` + `DELETE` | `move_object` (`REPLACE` too with `overwrite`) |
| `LIST` + `OPEN` + `WRITE` + `DELETE` | `move_prefix` (`REPLACE` too with `overwrite`) |

`list_connections` and `list_buckets` name only where the token may go, never a file, so every token
calls them. `list_multipart_uploads` asks for `WRITE`, as its share filter already did: an unfinished
upload is a write in progress, and only a token that may write can finish or discard it.

The automation tools sit outside the file permissions, under the token's automations permission: VIEW
(`list_automations`, `get_automation`, `list_automation_deliveries`, `list_automation_activity`,
`list_approved_addresses`) and MANAGE (`create_automation`, `update_automation`,
`pause_automation`, `resume_automation`, `delete_automation`, `test_automation`,
`reveal_automation_secret`, `rotate_automation_secret`, `set_automation_secret`,
`set_automation_header`, `remove_automation_header`, `reveal_automation_header`). The file permissions
grant none of them, and a token holding only List and Open with MANAGE can manage automations on
the folders its places reach.

**`McpCallContext` owns the whole authorization decision** — the operations, the connection and
the buckets — in the three shapes the tools need: `requireOperations` (operations alone, for
`list_connections`), `authorize(operations, connectionId)` (for `list_buckets`) and
`authorize(operations, connectionId, bucket)`, which returns the gateway.

It asks `FilePermissions#allows(FileOperation)`, **never** a granted authority.

`requireOperations` stays a separate call at the top of each tool because the token's permissions
must be refused before a tool's own argument validation, while the resource half must run after
it: a self-move onto an excluded bucket has to report the self-move.

MCP's `destructiveHint` only drives the client's confirmation prompt and is never trusted
server-side. Because it is static per tool it must describe the worst reachable outcome, which is
why every overwrite-capable tool — `copy_object` included — declares it true.

Authentication is a user-minted bearer token (`svmcp_…`, SHA-256 hashed, `mcp_access_token`, minted
and revoked through `/be/api/mcp/tokens`) resolved by `McpTokenAuthenticationFilter` on a dedicated
stateless chain in `McpSecurityConfig`. The session/OAuth2 chain does not govern `/mcp`, and a
logged-in session does not authenticate it.

OAuth 2.0 sign-in for the Connectors Directory is described in `mcp-oauth.md`. An OAuth grant is a
row in `mcp_access_token`, so everything in this note keyed on the token id applies to it
unchanged.

Both chains declare `@Order` **on the `@Bean` method, not the `@Configuration` class** — Spring
reads a chain's order from the factory method, so annotating the class leaves it unordered; the
catch-all chain is pinned last (`OAuthSecurityConfig` on the `server` role, `NoLoginSecurityConfig`
otherwise — see `docs/configuration.md`).

## Invariants that are expensive to rediscover

**`spring.ai.mcp.server.type=SYNC` is security-critical, not a preference.** It is the
`@ConditionalOnProperty` that contributes `servletMcpSyncServerCustomizer`, which sets
`immediateExecution(true)` so tool bodies run on the request thread with a populated
`SecurityContext`. Under `ASYNC` the sync tool specifications are never contributed at all.

**A tool call ends in a servlet ASYNC dispatch.** `tools/call` answers as `text/event-stream`, so
the chain re-runs on a trailing dispatch where `SecurityContextHolder` is empty and
`OncePerRequestFilter` will not rebuild it. The bearer filter therefore *saves* the context to a
`RequestAttributeSecurityContextRepository`; without it every tool call dies mid-stream with
`AuthorizationDeniedException` and a truncated body.

**An unhandled JSON-RPC method leaks its connection** — `mcp-core` 2.0.0 omits `closeGracefully()`
on the handler-missing branch and the transport sets an async timeout of 0 (= never), so
`spring.mvc.async.request-timeout` cannot reach it. `McpResponseStreamTimeoutFilter` caps POST
streams; GET never reaches the transport (*No listening stream*). This is also why narrowing
`spring.ai.mcp.server.capabilities.*` is trapped: `mcp-core` registers handlers only for
*advertised* capabilities, so un-advertising one turns a client's routine probe into a permanent
leak.

**Throw `McpToolException` with no cause.** Spring AI's tool callback writes the exception's
message, a newline, and its *root* cause's message, so a cause relays raw SDK text to the model
after the curated message. Without one the model reads the curated message twice; since 2.0.1 it
rethrows the tool's own exception rather than wrapping it in `Error invoking method: <name>`.
`McpStorageErrors` maps `StorageException` to a provider code (`Storage error NoSuchBucket
(HTTP 404).`) and keeps the detail in a server-side WARN.

**Unknown tool arguments are dropped unless the schema forbids them.** `validateToolInputs` defaults
to true and `ToolInputValidator` already runs before dispatch — which is what rejects a *missing*
required argument — but JSON Schema permits unknown properties, so an `overwrite:false` a model
passes to protect itself was accepted and ignored. `McpStrictToolSchemas` is a `BeanPostProcessor`
stamping `additionalProperties: false` onto each tool's input schema, identified by element type
rather than bean name.

A `McpSyncServerCustomizer` bean is **not** an alternative: the autoconfiguration injects
`Optional<McpSyncServerCustomizer>` and already contributes the security-critical
`immediateExecution(true)` one, so a second candidate breaks startup and a `@Primary` one would
silently displace `type=SYNC`'s effect — reintroducing the empty-`SecurityContext` bug above.

## Session lifetime

Out of the box the transport's session map has one `put` (`initialize`), one `remove`
(`DELETE /mcp`) and a global ceiling of 100000 sessions (2.0.1's `maxSessions`), past which every
`initialize` is refused; it is `private final` with no accessor. So one authenticated client could
fill it for everyone, and an abandoned `GET /mcp` keeps its async context and connection pinned
because nothing ever writes to it. The containments:

**`spring.ai.mcp.server.streamable-http.keep-alive-interval=30s`** pings idle streams, so a peer
that vanished becomes a failed write and the stream closes. Restated in all three properties files
and guarded by `McpKeepAliveConfigurationTest`, which binds each file through upstream's own
properties class. Since GET is refused (*No listening stream*) no session has a stream, so every
tick's ping fails at once and silently (`KeepAliveScheduler=ERROR`); it stays as the containment
for the day GET is served again.

*The interval is not a window any test can dodge*: one `KeepAliveScheduler` ticks a single fixed
cadence for *all* sessions at once, built with `initialDelay == interval` and started with the
transport — so a stream opening late in the cycle is pinged almost immediately, and no observation
of a listening stream can be timed to fall between pings. 30s is the SDK's own default; shortening
it buys little, since a failed ping only logs a warning and does not end the session
(https://github.com/modelcontextprotocol/java-sdk/issues/1022); ending it is the idle timeout's job, below.

**`McpSessionCapFilter`** caps concurrent sessions per token (`app.mcp.session.*`, default 8,
uncounted after 10m idle). It recognises a session-creating request by shape — per the spec, a POST
with no `Mcp-Session-Id` — and never by reading the body. That holds only because the transport
(2.0.1 on) answers an `initialize` carrying a session id with 400; 2.0.0 created a session for it,
which bypassed the cap.

It keeps **its own** counts with an idle TTL rather than counting the transport's map, which it
cannot read and which drops a session only on `DELETE` or after `end-after-idle`. A slot is freed
by `DELETE`, by falling idle, by an `initialize` that created no session, or by eviction; any
request naming the session renews it, and holds it in flight until the request ends, which for a
tool call or a listening stream is when its SSE stream completes. It runs *after* the bearer
filter, or an anonymous caller could fill its map with slots for tokens that do not exist.

**A full budget evicts; it does not refuse.** A new session at the cap ends the token's least
recently used idle session. The spec lets a server end a session at any time, and a client answered
404 on it MUST initialize again. Refusing instead broke ChatGPT outright: its connector initializes
before every tool call, never sends the session id back and never sends `DELETE`, so eight calls
filled the budget and the ninth failed until slots aged out. A session with a request or stream in
flight, or one still mid-`initialize`, is never ended, so a token whose every slot is busy is the
one case refused.

**The evicted session leaves the transport too, once the new one exists.**
`TransportSessionCloser` dispatches a `DELETE` naming it through the transport's own router (taken
from the `WebMvcStreamableServerTransportProvider` bean), the one public path to the `remove` above,
on its own request attributes and without the caller's credentials. It waits for the new session,
so a malformed or refused `initialize` costs the client nothing; the cost is that the client may
hear back a moment before the old session stops answering. A close the transport refuses is
logged, since the count has already let the session go. Eviction bounds the sessions still counted:
a client that churns sessions churns its own oldest out, and concurrent `initialize`s can
overshoot the cap only by the number in flight.

**An idle session leaves the count after 10m and is ended 10-11m after its last request began.**
The cap evicts only sessions it still counts, so every session that went idle past its TTL without
a `DELETE` stayed in the map until the next deploy, without bound for a client that initializes per
call with gaps between calls, and the keep-alive scheduler logged a `Stream unavailable` warning
for each every 30s. Spring AI 2.0.1 added idle eviction to the transport but no property for it,
so `McpTransportConfig` replaces the auto-configured bean (which backs off on
`@ConditionalOnMissingBean`) and sets `sessionIdleTimeout(app.mcp.session.end-after-idle)`, default
10m. Apart from the client's own `DELETE`, this is the only thing that ends a session the cap has
stopped counting.

Upstream's rule is last request only: a session is stamped when a `GET` or `POST` naming it
begins, not renewed by a stream staying open or a call running long. A listening stream held past
the timeout with no request is closed too. Nothing is lost by that: this server pushes nothing on
the listening stream, since progress travels on each call's own response stream; a call still
running finishes on its own stream; and a client that comes back is answered 404 and initializes
again, as it already must after every deploy. 10m matches the cap's TTL: an abandoned session
costs memory and a failed ping every 30s until it is ended, and sparing a person who pauses one
re-initialize is not worth that.

**`McpIdleSessionSweeper` runs upstream's sweep every minute, not upstream's own schedule alone.**
Upstream runs `evictIdleSessions()` from a bare `Flux.interval(t, t).subscribe(...)`, once per
timeout, and the sweep throws a `NullPointerException` when a `DELETE` (a client's, or
`TransportSessionCloser`'s) removes a session between the sweep reading it and removing it. The
exception cancels the interval, and eviction would stop until the next restart
(https://github.com/spring-projects/spring-ai/issues/7133). The sweeper calls the same private method reflectively from
`@Scheduled`, so a failed run costs one minute, and the bound tightens from one-to-two timeouts to
one timeout plus a minute. Upstream's schedule keeps running alongside, and a sweeper run that
overlaps it can trip the same exception and stop it, so a dead upstream interval is expected, not a
regression; when that Spring AI issue is fixed, the
sweeper can go, which `McpIdleSessionSweeperTest`'s control test will show. It fails startup if the
method is renamed.

The failed pings are not logged: `KeepAliveScheduler` is set to ERROR in `application.properties`.
A failed ping ends nothing, and at WARN it was one line per session without a listening stream
(ChatGPT's connector, any client that only POSTs) every 30s. `McpTransportConfigTest` pins the
wiring, and `McpProtocolE2ETest` asserts an ended session answers 404 over a socket.

## No listening stream

**`GET /mcp` is answered `405 Method Not Allowed` with `Allow: POST, DELETE`.** The streamable-HTTP
spec gives a server exactly this answer for "I offer no SSE stream at this endpoint", and clients
fall back to request-response on it: the Java SDK's `HttpClientStreamableHttpTransport` logs it at
DEBUG and carries on, and the TypeScript and Python SDKs do the same. ChatGPT's connector never
opens the stream at all.

Nothing was ever pushed on the stream. Progress travels on each call's own response stream, no
`listChanged` or `subscribe` capability is advertised, and no tool sends a sampling, elicitation or
roots request. So the stream's whole cost was the stream itself: an async context and a connection
pinned per session, which is why *Session lifetime* needed the keep-alive to find dead ones. The
keep-alive found one every time a client left without `DELETE` — a script that initializes, calls
a few tools and exits, say — and the transport logged the failed write as
`ERROR ... i.m.spec.McpTransport : Failed to send message to session ...: Broken pipe`, one line per
abandoned session, about a minute after the client had gone. The logger is the SDK interface's
(the session transport inherits `McpTransport`'s `logger` field), so silencing it by level would
have hidden the transport's other send failures too; refusing the stream removes the failure.

**The filter runs after `AuthorizationFilter`**, not beside the bearer filter: an anonymous GET has
to stay a 401 carrying `resource_metadata`, or a client that probes with GET is never told to sign
in. `McpSessionCapFilter` runs earlier and sees a GET naming a session as one short request on it,
which renews the slot and finishes at once; the transport never sees it, so its idle clock is not
renewed.

**What it gives up** is any message the server would start outside a request: list-changed
notifications, resource-update subscriptions, and server-to-client requests not tied to a call.
Adding one of those means serving GET again: remove the filter. The
2026-07-28 revision of the spec goes the same way: it drops protocol sessions and makes the
long-lived stream an opt-in subscription that nothing in the request path depends on.

## Roots notice

`mcp-core` answers `notifications/roots/list_changed` by asking the client for its roots over the
listening stream, unconditionally (https://github.com/modelcontextprotocol/java-sdk/issues/1061). This server has no such stream, so the ask
fails and the notice became a 500. The server uses no roots, so 202 is the whole answer the
protocol asks for. It is given before the transport checks the session, so a notice naming a dead
session is 202 too; the client learns of it on its next request.

Remove the filter when that SDK issue is fixed, or if GET is ever served again (*No listening stream*).

## `bucketList` is not a boundary

The write tools used to refuse a bucket outside the connection's `bucketList` while the read tools
did not — an asymmetry argued at length here, and since removed.

It was enforcing a value nobody can set. The field is commented out of the web app's connection
form and was never bound in the extension's, so only pre-existing rows carry one — and on a row
without one, the check admitted everything the credentials reached, because the list came from a
live `ListBuckets`. It charged an S3 round trip per write to do that.

What survives is the argument's premise: `list_buckets` advertises a set, so nothing else may
quietly widen it. That holds because `list_buckets` now reports what the *gateway* reaches rather
than a list kept beside it.

The column is gone (`V014`). Its last reader was `S3ConnectionService.getConnectionBuckets`, where
it saved a live listing for a connection whose credentials cannot list — a job `bucketPath` already
does, and does as a boundary rather than as a preference.

## File permissions

A token used to hold one tier, READ < WRITE < FULL. That could not say "may upload into this folder
and nothing else": WRITE also listed, read and replaced. The tier became four permissions that stand
alone — List, Open, Write, and Replace and delete — and the old tiers became presets that tick
several. The rules are at the top of this note; this is the argument.

**Operations, not permissions, are what a tool asks for.** Overwriting needs two permissions (Write
and Replace and delete) and a copy needs two places (Open at the source, Write at the destination),
so a tool that asked for permissions would restate those rules at every call site. `FileOperation`
names the things that can happen to a file, and `FilePermissions#operations` is the one place
the permissions turn into them. A share level turns into the same five file operations
(`FileOperation#allowedBy`), so composing a token with a share is a set intersection. A share's
History adds `HISTORY` and `PURGE` the same way.

**History is two permissions of their own, and no older key gains them.** See history and Purge
history (`V066`) are ticked only by choice. `mcp:full` and a stored Replace and delete key keep
exactly what they held: an old version is often the one copy of what a delete removed, so reading
it or purging it is a grant nobody made when they made the key. Purge is apart from See history so
a cleanup app can be given the one without reading old content, but a purge of a file's newest
entry still needs what deleting the file needs (`versioning.md`).

**Replace and delete is one permission.** Replacing a file destroys its old content as surely as
deleting it does, so a key that may not delete must not overwrite either. Write alone creates new
files only.

**The gateway enforces create-only itself.** The tools check before they write, as they always did
for `overwrite=false`, but a write-only key reaches the gateway through paths a tool does not guard
one by one: a prefix copy, a multipart completion hours after the start. So `ScopedStorageGateway`,
without `REPLACE`, asks the provider whether the name is taken before a PUT, a copy and a completion,
and refuses an occupied one. That costs one HEAD per write for those keys only; a whole-account key
holding all six is not wrapped. It leaves the same race the `overwrite=false` check always had
(something else writes the name between the HEAD and the PUT). Where the provider honours
`If-None-Match`, the direct paths close it: an upload link is signed with it whatever `overwrite`
says.

**The name check needs no Open.** A write-only app has to be told a name is taken, or it learns by
overwriting. `doesObjectExist` answers only yes or no, which a List key could learn by listing and a
Write key by trying, so it needs any of the three. Nothing else about the object comes back.

**An old WRITE key becomes List, Open and Write, and stops replacing.** Under the tier, WRITE could
overwrite and edit metadata but not delete. No set of the four says that, and Write means create
only, whether or not the bucket keeps versions: a replaced version is still gone from where the app
reads it. So an app that overwrites with an old WRITE key is refused, told it needs Replace and
delete, and the user makes a new key with it. Mapping WRITE to all four instead would have given
those keys a delete nobody granted.

**The permissions replace the tier in the same column, and nothing is added beside it.** A second
column would have kept two answers to one question until a later migration dropped one. `V052`
rewrites `scope` instead, as above. Code from before the rewrite cannot read the new
values and fails closed on them during a deploy. The token API still accepts and answers the old
`scope` field, as the preset and as the nearest tier at or below the set, so a web app built before
this keeps working.

## Scoped tokens

A token can be restricted at mint time to connections, buckets and key prefixes. No rows means
whole-account, which every token minted before this is — so the feature is additive and an unchanged
client keeps getting exactly the token it got before.

**Rows, not a JSON blob on the token**, matching `connection_shares`, and `connection_id` is NOT NULL
rather than nullable-means-any: Postgres treats NULLs as distinct, so a nullable column would let
duplicates past the unique constraint. "Any connection" is having no rows, which is also the shape
that needs no row read.

**Rows carry no permission of their own.** The token's one set of file permissions applies to all
of its places. Per-place sets are a later change; a place without its own set will then use the
token's.

`TokenScopes` says only *where*: each row is a FULL scope, and the token's operations are applied
beside the grant, by `requireOperations` first and by the gateway on every call. They are not
folded into the grant because a share level cannot express them: no `SharePermission` lists without
opening, or writes without listing.

Enforcement adds nothing new. `ConnectionAccess#effectiveGrant` composes
`extra ∩ (the connection's bucketPath, or the recipient's share grant)`, and
`S3ClientProvider#getStorageGateway(access, extra, bucket)` decides whether to wrap — the one factory
both object-operation surfaces build through, where REST passes `Grant.UNRESTRICTED` and MCP passes
the token's scope. (`setCorsForAllBuckets` carries no second restriction and keeps the two-argument
overload.)
Both sides of a copy or move are covered because the decorator already covers them.

Whether to wrap is asked of the caller and of `extra`, never of the composed grant: a whole-connection
FULL share composes to exactly `Grant.UNRESTRICTED`, so a value test hands a recipient the unwrapped
gateway, losing the presign ceiling and the refusal of bucket administration.

**A connection outside the token's scope is a 404, not a 403.** A 403 would confirm it exists, and
`list_connections` would stop being the whole answer to what the token reaches. The listing drops it
for the same reason, and drops a connection the token names but can no longer reach — the token was
given `archive/` and the connection has since been narrowed to `live/` — on the same rule that makes
an inert share read as no share at all.

### Changing a key's places

A key or app that names places can gain or lose one after it was made:
`POST /api/mcp/tokens/{tokenId}/scopes` and `DELETE /api/mcp/tokens/{tokenId}/scopes/{scopeId}`
(`McpTokenScopeService`). Each answers the token as the listing shows it, scope ids included.

- **Web session only** (`AuthService#requireWebSession`): no bearer can widen what a key reaches.
- Live agent keys and grants of the caller's only; anything else is 404.
- A place is checked as at mint (`TokenScopeRows`), at most 50.
- **A whole-account key gains no place** (409 `TokenUnscoped`): one row would narrow it. A place it
  has already, once normalised, is 409 `TokenScopeDuplicate`.
- **The last place never goes** (409 `LastTokenScope`): no rows is the whole account. The token row
  is locked for the change, so two removals at once cannot leave none.
- It applies from the key's next MCP call: the bearer filter reads the rows on every request.
- Every change writes a row to `mcp_token_scope_change` (`V054`), the place copied. No API reads it yet.

### The owner's view

`GET /api/mcp/tokens/on-my-connections` lists other users' live agent keys and apps that name a
connection the caller owns, each with only its places there and the holder's email. A whole-account
key names no place, so it is not listed. Read-only: the owner cuts access by revoking the share.

### Suggested place

`PUT`, `GET` and `DELETE /api/mcp/suggested-place` keep the place a user last picked to share with an
AI app, so the consent screen can offer it first (`mcp/suggestion/`). One row per user
(`mcp_suggested_place`, `V055`), served for 15 minutes. It is checked as a token's place and grants
nothing: the consent screen checks it again. The extension picks it and the browser reads it, so
both may use it; an MCP token gets 403 (`AuthService#refuseMcpToken`).

## Token lifetime

`expiresAt` was optional and absent meant never. That is the wrong default for this credential in
particular: it is copied out of a dialog and pasted into a third-party AI client's config file on a
laptop, where nothing is watching for it to outlive the reason it was made. A never-expiring token is
also the most valuable thing on the account — `list_connections` plus all four file permissions is every object in
every connected bucket.

An omitted expiry now takes **90 days**, and anything past **a year** is refused. Refused, not
shortened: a caller told it has a decade and given a year finds out when the token stops working,
which is the failure the expiry existed to prevent.

The ceiling carries a day of slack. The expiry arrives as an absolute instant the caller computed on
its own clock, so a UI whose "1 year" button runs a few seconds ahead of this server would otherwise
be refused — and told to ask for at most exactly what it asked for. A day is nothing against a year
and covers any clock a person would notice.

Both live in `McpTokenService`, at mint, rather than as bean validation on the request. Validation
binds one controller; the mint is what every caller goes through, so a wider
`ClientTokenSecurityConfig` matcher cannot put a caller past these bounds. `@Future` on the request stays, and is the only thing refusing an expiry
in the *past*: `resolveExpiry` bounds the future side alone, so removing that annotation would let a
mint store an already-dead token.

`McpTokenService` takes the `Clock` bean rather than calling `Instant.now()`, like every other
time-dependent service here. Without it the boundary this change is about is not assertable — a test
can only sample a tolerance window, which is how a one-second-off ceiling would survive a green
suite.

**Existing tokens were left alone at the time**: `expires_at` stayed nullable and `verify` read a
null as unexpiring, so nothing minted earlier stopped working. V016 closed that afterwards: the column is now NOT NULL and `verify` refuses a null instead.

The mint response carries `expiresAt` back, because the server now picks a date the caller never
sent — without it the only way to learn when the token dies is to list the tokens again.

## Three gaps in the tool surface

### `set_object_metadata` merges, and the merge is the hard part

A model cannot be asked to re-send an object's whole metadata to change one entry — it would have to
read it first and would drop whatever it failed to echo. So the tool takes `set` and `remove`, reads
the object, and writes the result.

Reading first is not only for the merge. The gateway does this with a self-copy under
`MetadataDirective.REPLACE`, which keeps **only** the headers it is handed. A write carrying just the
user entries silently resets `Content-Type` to `application/octet-stream`, and nothing in the answer
would say so. `S3Service#mergeUserMetadata` carries `ObjectMeta#rawMetadata` back across for that
reason, and the E2E test asserts the content type survives rather than asserting the entries changed.

Names are lower-cased on the way in. S3 stores them that way and hands them back that way, so
`Stage` has to land on the stored `stage` rather than beside it — otherwise a model that read
`stage` and wrote `Stage` would create a second entry and report success.

**Only what is being written is validated.** The entries merged through are not, on purpose: a value
stored before these rules existed comes back on read and goes out again on write, and refusing it
would make that object uneditable — exactly the trap that made `POST /object/metadata` validate
nothing. A merge that ends up over S3's own ceiling is refused by S3, and destroys nothing on
the way there.

The rules moved out of `S3Service` into `UserMetadataRules`, which answers with the first violation
instead of throwing. Its two callers report a violation differently — REST as a 400, the tool as text
the model reads, since a `ResponseStatusException` with a non-404 status reaches the model as "the
request could not be completed" — and two copies of the rules would drift.

## Storage classes

A user asked an agent whether a file on Cloudflare R2 was in Infrequent Access, and
`get_object_metadata` answered `storageClass: null`. A HEAD leaves `x-amz-storage-class` out for
the default class on AWS and on several S3-compatible providers, so null meant "the default" there
and "the provider never says" elsewhere, and the agent could not tell which.

`get_storage_class` tells them apart. It reads the HEAD first, and only when that names no class
asks a listing for the one key: `ListObjectsV2` with the key as the prefix and one entry, which is
the key itself, since it sorts ahead of every key it prefixes. Listings name a class on every entry
on AWS, R2 and MinIO. `reportedBy` says which answered (`OBJECT_HEADERS`, `BUCKET_LISTING`), and
`NOT_REPORTED` comes with a note: the class cannot be read from here. A listing the provider
refuses (403, or 501) answers `LISTING_REFUSED` the same way: keys allowed to read one object but
not to list the bucket are common, and they are exactly where the HEAD names no class. `get_object_metadata` keeps
its HEAD alone, so it costs no extra listing on every AWS object in the default class.

`set_storage_class` moves one object by `CopyObject` onto itself with `x-amz-storage-class`, the
directive left at `COPY` so content type and user metadata stay. That is how both AWS and R2 change
a class. It needs `OPEN`, `WRITE` and `REPLACE`, as a metadata edit does, since it rewrites the
object in place. The copy is pinned to the ETag read, so a file replaced in between is refused
(412) rather than rewritten from older bytes. Past 5 GiB it goes through `ServerSideMultipartCopy`
with the new class on the create, its parts and its completion (`If-Match`) pinned to the same
ETag, and tags are not carried
(a multipart copy starts bare). On a versioned bucket the copy adds a version and the old one stays
in its old class. Both are in the tool's description, since the model is the one to tell the user. An object already in the class is not rewritten: leaving
Infrequent Access is itself a billed retrieval.

The answer is read back, never echoed: `CHANGED`, `ALREADY_IN_CLASS`, `PROVIDER_KEPT_CLASS` (the
copy was accepted and the old class is still reported) or `NOT_CONFIRMED` (no class is reported to
check, or the read-back failed). A refusal is read by the provider's error code, never its wording: `InvalidStorageClass`
says the provider does not offer the class, `InvalidObjectState` that an archived object must be
restored first, 501 that the provider cannot change classes at all. The backend keeps no list of
which provider offers which class; the tool description names the common ones for the model.

The assistant offers both tools. `set_storage_class` asks first, like any change: its card's action
is `SET_STORAGE_CLASS` and names the class asked for (`storageClass`).

### `delete_objects` reports acceptance, not deletion

The gateway sends one `DeleteObjects` request and S3 caps that at 1000 keys, so a longer list is
refused rather than split. Half a delete reported as a whole one is the worse failure, and the
caller has the key list and can split it.

It answers `McpBatchDeleteResult`, not `McpDeleteResult`, and its count is `accepted` rather than
`deleted`. That is not pedantry: S3 answers a delete for a key that never existed exactly as it
answers a real one, and these keys came from the caller rather than from a listing — so
`{"deleted": 2}` for two keys that were never there is a client rendering "2 objects deleted" for a
call that removed nothing. `delete_prefix` keeps `deleted` because its keys came out of a walk and
demonstrably existed. It is the same reason `delete_object` answers "Delete request accepted for X".

Refused keys are named in the note, up to five, because with an explicit key list the caller can
retry them — and the note is the only place they appear at all, since `DeleteFailure#message` never
reaches a caller. The call goes through `S3Service#deleteObjects` rather than the gateway directly,
so a refusal is logged the way both prefix paths log theirs.

The 1000-key ceiling is `StorageGateway.MAX_DELETE_KEYS`, on the contract it describes, rather than a
constant in the tool. It is a property of that method — one request, sent unsplit — so a second
caller should find it there.

It carries `idempotentHint`, which `delete_prefix` does not: the same key list names the same
objects, so a repeat destroys nothing the first call did not already name.

### A link's lifetime is clamped rather than refused

`expiresInMinutes` is bounded to 1-60 and out-of-range values are clamped. That is safe here and
nowhere else in these tools, because `McpLink` reports `effectivePresignMinutes` — what the URL
actually got — so a model asking for a day is told it has an hour rather than telling the user it has
a day. The ceiling matches the cap a share recipient already receives on every presign.

## Prompts and completions

The server advertised a `prompts` and a `completions` capability from the day it shipped and
registered neither. `prompts/list` at least answered an empty list; `completion/complete` had nothing
to dispatch to.

**Withdrawing the capability is not the fix.** `mcp-core` registers a request handler only for a
capability that is advertised, so un-advertising one turns a well-behaved client's routine probe into
a request with no handler — and a permanently leaked connection. The only
invariant-compatible direction is to satisfy the capability.

Three prompts, each a plan the model carries out with the tools rather than anything that reaches
storage itself: `audit_prefix`, `safe_cleanup` and `summarise_bucket`. `safe_cleanup` is the one that
earns its place — it puts `stat_prefix`, a listing, and an explicit confirmation in front of
`delete_prefix`, in that order, and says why the trailing slash matters. A prompt is the only place
that ordering can be stated once rather than hoped for.

They return a `GetPromptResult` carrying a **USER** message. A bare `String` return would become an
ASSISTANT message, which a client renders as something the model already said — and will not act on.

### The connection argument is a name

A completion result is `values: string[]` with no separate label, so whatever comes back is what the
client inserts. Completing a `connectionId` therefore means offering UUIDs, which is a dropdown
nobody can read. The argument is a connection *name* instead, and the prompt text tells the model to
resolve it through `list_connections`.

That keeps the id the only way a **tool** addresses a connection. Nothing server-side resolves a name
into an id, which matters because `connection_name` is nullable and carries no unique constraint —
two connections can share one. The single exception is `bucket` completion, which counts every match
rather than picking one.

### Where the values come from is the whole authorization story

Completion calls `McpConnectionTools#listConnections` — the tool — and nothing else. A completion
must not be a way to learn that a connection exists which the token was never given; that would leave
`list_connections` a partial description of what the token reaches, the same failure an inert share
avoids by reading as no share at all. Reusing the tool makes it true by construction; a repository
query beside it would be the regression, which is what `completionAsksTheListingToolAndNothingElse`
pins.

`bucket` completion answers from the `bucketPath` the listing already reported, so it costs nothing
beyond that call. An unscoped connection completes to **nothing** on purpose: naming its buckets
means a live `ListBuckets` against the user's provider, and a completion fires per keystroke.
`list_buckets` answers that question on demand, once.

### Budgeting a typeahead

The rest of the metadata surface — `initialize`, `tools/list`, `prompts/list` — is answered from
memory and needs no budget. A completion reads the database, so an unbudgeted one is a way around the
per-token ceiling.

It is budgeted against **its own `McpRateLimiter` instance**, though, not the bean every tool call
shares. Two things go wrong on a shared bucket. A typeahead spends a destructive call's allowance, so
the model's next `delete_prefix` is refused because someone was typing. Worse, `Bucket.refusing` is
per-token and `McpToolCallRecorder` writes an audit row only for the *first* refusal: a completion
that trips it writes nothing itself, and the refused delete that follows is then a repeat and writes
nothing either. A second, unrecorded producer on that bucket makes the audit log quietly wrong.

Only the branches that read are charged. `prefix` is a declared argument of two prompts, so every
keystroke in that box reaches the completer; `mcp-core` short-circuits only *undeclared* names.
Charging for an answer that is structurally empty would spend twenty allowances on a twenty-character
prefix.

A refused completion answers empty, which is indistinguishable from "this token reaches nothing" —
the unavoidable cost of refusing a typeahead, and the reason the budget must not be one a tool call
can exhaust.

### Two things the framework does not do

**`@McpArg(required = true)` is enforced by nobody.** It is advertised to the client, and then Spring
AI passes null for an argument the request omitted while `mcp-core` validates only the prompt's name.
Every prompt guards its own arguments. Unguarded, `safe_cleanup` renders "delete everything under
'null'"; with a blank prefix it titles itself "Cleanup of the whole bucket" and its own step 2
degenerates to comparing `''` with `'/'`.

**A bare `List` return is labelled complete.** The callback wraps it as
`CompleteCompletion(values, values.size(), false)`, so a list capped at 100 arrives at the client as
`total: 100, hasMore: false` — a truncated answer presented as the whole of it. Returning
`CompleteCompletion` directly is the only way to report the real total.

### The unregistered-reference error was already gone

The HTTP 500 that issue reports is not reachable on `mcp-core` 2.0.0: an unregistered reference
answers `INVALID_PARAMS` as a JSON-RPC error. Verified by running the regression test with
`McpPrompts` removed from the source tree, so the refusal owes nothing to the prompts registered
beside it. The test stays, because the failure it guards is what un-advertising a capability would
bring back.

## Azure connections

The tools reach Azure through the same `StorageGateway` and the same scope check, a container standing
for a bucket (`azure-connections.md`). `list_connections` says which entries are Azure (`storageType`)
and what does not work there (`limits`), so a model knows before it calls.

| Tools | On Azure |
|---|---|
| List, search, read, write, copy, move, delete, metadata, links, `measure_bucket` | As on S3 |
| `start_multipart_upload`, `presign_upload_parts`, `complete_multipart_upload` | Work. A block has no `ETag` of its own, so each part URL comes with the `eTag` to report |
| `abort_multipart_upload` | Answers, and changes nothing: Azure drops the blocks after a week |
| `get_storage_class` | The access tier |
| `set_storage_class`, `list_multipart_uploads`, `abort_unfinished_uploads`, `check_bucket_exposure` | Refused in words |
| `get_bucket_versioning` | `NOT_REPORTED`, or `NOT_SUPPORTED` with a hierarchical namespace; the history is `NONE` |
| Old versions and deleted files | Refused in words. A key's history permissions stay out of `allowed` |
| Automations | Refused in words |

- **A key for "All connections" reaches Azure too**, also one made before Azure was supported. Such a key
  has no place rows, and its page says it reaches connections added later.
- **A path with a whole `.` or `..` segment is refused**, in a listing's prefix too: a URL drops the
  segment, so it could name a folder outside the key's own.
- **A link outlives the key that made it**, by at most the link's own 60 minutes, as on S3. A relayed link
  also ends with the connection.
- **On an account with a hierarchical namespace** a folder is a real directory. Deleting or moving a folder
  removes its emptied directories last, and the answer's note says when one stays.
- **A completed upload is known by its block list**, not its `ETag` (`StorageGateway.isResultOf`): Azure's
  `ETag` says nothing about the parts.

## Moving a folder

`copy_prefix` and `move_prefix` walk `PrefixScan` like the other three, and differ from it in one
way that shapes everything else: **a copy is one request per object**, where a batch delete is one
per thousand. `delete_prefix` spends 20 round trips on 10,000 objects; a copy of the same prefix
would spend 10,000. So they carry their own ceiling — `app.mcp.copy-prefix.max-objects`, 500 — and it
bounds the wall-clock of one tool call rather than a blast radius.

A truncated run says so, and its note tells the caller to run the sub-folders rather than repeat the
call: a repeat starts from the beginning of the prefix, and with `overwrite=false` it would be
refused by its own destination check.

**A copy failure ends the run.** Where a batch delete gets per-key refusals in one response — some
keys the provider singled out, the rest fine — each copy is its own request, so a failure is a real
error and the next five hundred would almost certainly fail the same way. The counts leave on
`PartialPrefixCopyException`, deliberately not `PartialDeleteException`: that one counts removals,
and reusing it would make `getDeleted()` mean "copied" at these call sites — the shared-field-whose-
name-lies problem `McpBatchDeleteResult` exists to avoid.

**And it must not claim the sources are gone.** A page's sources are deleted only after every copy in
that page has landed, which is the right ordering — but it also means a failure part-way through a
page has removed nothing from it, and since the ceiling (500) is below `PrefixScan`'s page size
(1000), one page is normally the whole run. The first draft said "their sources are gone"
unconditionally; on a 300-object folder failing at object 120 that reported a folder destroyed which
was still entirely in place. The answer now carries the count actually deleted.

A move's *delete* refusals are different again and are collected rather than thrown: those objects
exist in both places, which is half done, not lost, and the answer reports them as `sourcesKept`.

**A move checks it may delete before it copies anything.** `requireOperations` gates the token's
permissions; the share's permission is enforced inside `ScopedStorageGateway`, which needs only READ+WRITE
to copy and FULL to delete. So a connection shared at WRITE copies the entire folder and is then
refused at the first delete — and `ScopeDeniedException` is not a `StorageException`, so it escaped
the partial-run catch entirely and reported a bare permission error with no mention of the duplicate
folder now on the owner's bill. `permissionAt` is asked up front, and the catch takes both types.

**Two prefixes nested in either direction are refused**, before the occupied-destination check, which
`overwrite=true` skips. Destination inside source is the obvious case: the walk keeps finding what it
wrote. Source inside destination is the dangerous one — `move_prefix(data/ → "")` rewrites
`data/data/report.csv` onto `data/report.csv`, a key the same page already listed and is about to
move in turn, so the original is replaced and then deleted and its content exists nowhere. The same
prefix in another bucket is a different place and is allowed.

**The occupied-destination check is one listing.** A HEAD per object would double the requests of the
entire run to answer a question about the folder, so `overwrite=false` asks whether anything is under
the destination prefix at all. It ignores an object keyed exactly as the prefix: a console-created
folder is a zero-byte marker, and refusing on it would call an empty folder occupied and offer
`overwrite=true` — which turns the check off for every real key in the run. The remaining cost is the
window `create_upload_link` documents off AWS: a key written after the check can still be replaced.

## Two hints, and progress

`openWorldHint` defaults to **true** in Spring AI, so every tool was advertising that it might touch
an open-ended external world. These reach one configured storage account. It is now `false`
on every storage tool, asserted in `McpToolReturnTypeTest` *outside* the hint table — it is the same answer for
every tool, and a table entry would invite someone to vary it. `destructiveHint` and
`idempotentHint` stay in the table, because those genuinely differ per tool.

Every tool also carries a title, so a client renders something better than `set_object_metadata`.
Where it is declared is a rule (above): a top-level title alone left `annotations.title` empty, and
the Connectors Directory flagged all 26 tools for it. When both are blank Spring AI falls back to the
tool's name, so a wire check that only asks for a non-blank `title` cannot fail.

The five prefix walkers emit progress once per page. `McpProgress` checks the client's progress token
itself rather than calling through and letting Spring AI drop the notification — Spring AI logs a
warning when no token was sent, which once per page is a log line for every client that never opted
in.

It reports **no total**. A walk does not know how many objects it will see until it has seen them,
and a total invented from the ceiling would render a run that finished early as one that stalled. The
running count lives in `McpProgress`, so a caller does not keep a second one purely to report it —
the service walks hand it each page's own size.
Nothing in the progress path may fail a call: the work is already done, and a client that cannot be
told about it must not turn a finished delete into an error — the same rule the audit path follows.

## Objects as resources

A host with a file picker can offer an object directly, instead of making the model find it with
`list_objects` and `find_objects` first. That is the whole value, and it is worth little to a client
like Claude Code that only calls tools.

**The key has to be percent-encoded.** MCP's URI templates compile every variable to `([^/]+)`
(`DefaultMcpUriTemplateManager`), so `s3://conn/bucket/reports/q3.csv` cannot bind `{key}` to
`reports/q3.csv`. Encoded, it is one segment and binds. The cost is that the URI is less readable;
the alternative is that the feature does not work for any key in a folder.

**Percent-encoding, not form-encoding.** `URLEncoder`/`URLDecoder` implement form rules, where a
bare `+` means a space. `+` is legal unencoded in an RFC 3986 path segment, so a client expanding the
template correctly for the key `a+b.txt` would have been handed `a b.txt` — a different object, under
the name it asked for, with no error. `UriUtils.encodePathSegment` and `UriUtils.decode` are actual
inverses. A half-typed escape is a curated refusal rather than the JDK's message, because a picker
sends `reports%` and `reports%2` on the way to `reports%2F`.

**`{connection}` takes a name or an id.** A completion result carries no labels, so a dropdown of
UUIDs is unusable — the same reason prompt arguments take names. Unlike a prompt, though, a resource
URI has to *resolve*, and `connection_name` is nullable and not unique. An ambiguous name is
therefore refused with a message naming the fix, rather than resolved to the first match: addressing
the wrong account's bucket is worse than being asked to use the id. Both answers come from one
listing — a second one to tell "none" from "several" reads the account twice, and two snapshots can
disagree.

**It is accounted for like a tool call.** `McpToolCallRecorder` is a `BeanPostProcessor` over the
tool *specifications*, and a resource read never becomes one — so it would have had no audit row, no
`mcp.tool.calls` sample and no rate-limit admission at all. The recorder gained an entry point for
callers that are not specifications; without it, "another entry point is not an exemption" would have
been true of authorization and false of all three controls.

**Variables bind to method parameters by position**, not by name. Reordering the parameters swaps the
values with no compile error and no test failure until something asserts on content.

**`resources/list` is empty on purpose.** Only the template is advertised. A bucket can hold millions
of objects, and enumerating them is neither possible nor an answer; the key completion is what makes
the template usable instead.

That completion is the one on this server that reaches the provider — one bounded `ListObjectsV2`
whose prefix is the text typed so far, so the request narrows as the caller types rather than paging
a bucket. It runs under the same completion budget as the others and answers nothing on failure: a
typo in a bucket name should not become a red box in someone's file picker.

**A read refuses rather than truncates.** `read_object` answers a too-large object with a download
link; a resource has nowhere to put one, so the ceiling is a refusal that names `read_object` and
`create_download_link` instead. Truncating would return half a file in a shape that claims to be the
file.

**Nothing returns a resource link from a tool.** That would widen `McpToolReturnTypeTest`'s
`mcp/dto` return-type allowlist, which the issue asked to be a deliberate decision rather than a side
effect. It is still open as one.

## Uploading past the single-PUT cap

S3 refuses a single PUT over 5 GiB, and `create_upload_link` presigns exactly one — so an agent
holding a large file could not put it in a bucket at all. Four tools open an upload, presign its part
URLs, assemble it, and discard it.

**The server never handles a part's bytes.** It opens the upload, signs the URLs, and assembles what
the caller reports back — the same division the web app uses, and the reason a 5 GiB upload does not
pass through this process.

**Part URLs take the MCP presign ceiling, not the REST path's twelve hours.** That window is sized
for a browser working through a large file; here the URL lands in a model's context and its host's
chat log, which is the hazard `app.mcp.link` exists for. The cost is that a long upload re-presigns —
and an expired part URL costs another call, never a re-upload of the parts that already landed. This
is the complexity the issue warned about, and it is the whole of it.

**The overwrite check runs at the start.** Nothing appears at the key until the complete, so the
natural place to look would be there — but an upload opened against a key it may not replace bills
for its parts until someone notices, and the caller would have uploaded the whole file first. The
window `create_upload_link` documents applies here too: a key written between the check and the
complete is replaced.

**A batch of part numbers is refused rather than trimmed.** `app.mcp.multipart.max-parts-per-call` is
20 against the REST path's 100, because a presigned URL is several hundred characters and a hundred
of them is most of what a model can afford to read in one result. Handing back URLs for a subset of
what was asked for would have the caller upload against numbers it never planned.

**The overwrite check runs twice.** At the start it saves an upload that could never land. At
completion it does the thing the argument promises: these uploads run for hours, something else can
write the key in that window, and the complete is the moment it would be replaced — unversioned.
Checking only at the start would have let a caller say "do not overwrite" and overwrite anyway.

**An abort that found nothing says so.** `S3Service` swallows `NoSuchUpload` as "already gone", which
is right for the browser: it fires abort from both an explicit cancel and beforeunload, which race,
and it always replays the key it opened. A model works from a transcript, where a mistyped key or a
truncated uploadId answers identically — and being told "discarded" is how an 80 GB upload keeps
billing parts that nothing in this product can list or reach again.

**Part rules moved into `MultipartRules` because of where the message goes.** `McpStorageErrors`
echoes a `ResponseStatusException`'s reason only for a 404, so every rule left to `S3Service` — a
duplicate part number, a blank uploadId, the count ceilings — reached the model as "the request could
not be completed". A duplicate part number is what an agent produces by re-presigning part 3 and
appending it to the manifest twice; it deserves a sentence, not a wall. `MultipartUploadException`
gained a branch for the same reason: `EntityTooSmall` is futile to retry where `InvalidPart` is not.

**The note reports both ceilings, not just the floor.** 5 MiB × 10,000 parts is about 48.8 GiB. A
caller that read "at least 5242880 bytes" as advice and uploaded a 60 GB file would pay to transfer
48.8 GiB of it before part 10,001 was refused, and could then only abort.

`start_multipart_upload` validates user metadata in full, where `set_object_metadata` validates only
what it is given. The asymmetry is the same one `POST /object/multipart` and `POST /object/metadata`
already have: this creates an object, so nothing here was written before the rules existed.

## Recovering an upload that went wrong

Two failures that both ended with parts billing quietly.

### A salvaged completion has to prove the object is ours

S3 answers a complete with 200 early and can take minutes to finalise, so a lost response leads a
caller to retry — and the retry gets `NoSuchUpload`, because the id is consumed. Failing there would
report an upload that actually succeeded as failed, and the browser's abort contract would then
delete it. So a `NoSuchUpload` is salvaged: look at the key, and if the object there is this upload's
own result, answer success.

The test for "this upload's own result" was the **part count** in the ETag suffix. A multipart ETag
ends `-N`, so any other upload of any other file with N parts satisfied it. Last week's 3-part
`db.dump` was indistinguishable from today's 3-part `db.dump`, and a retry reported last week's size
and date as the new upload's while the new parts stayed unassembled — and, before there was a tool to list them, unfindable.

The suffix is not the only thing computable. A multipart ETag is the MD5 of the parts' own MD5s
concatenated, and the part ETags the caller reports *are* those MD5s — so `MultipartETag` works out
what ours would have been and compares the whole thing. An ETag that is not an MD5 (SSE-KMS, or a
provider computing its own) answers **no match**: an unknown is not a match, because claiming success
wrongly is worse than making a caller check. The cost is real and worth stating: on an SSE-KMS bucket
every lost-response retry now fails where the count match used to salvage it, and the caller
re-uploads. Nothing is lost; a transfer is paid for twice.

The same identity check decides the overwrite guard at completion. An object at the key that *is*
this upload's own result is not a replacement — it is what a lost answer looks like — so it goes
through without `overwrite`. Refusing there would tell a caller its upload had failed and send it to
abort the one thing that had worked.

For a key without Replace and delete the ETag is not enough: a second upload of the same parts has
the same ETag, and completing it would replace the file and its metadata. So the gateway also asks
the provider for the upload's parts. A gone upload is the retry and answers done without completing
again; an upload still open is another one, and its name is taken.

**Only an end-to-end test can prove the provider agrees.** The unit tests show the code implements
S3's documented formula; they cannot show MiniStack computes it the same way, and if it did not,
every genuine retry would fail with nothing turning red. Completing an upload for real and then
completing it again is the deterministic form of a lost response — the second call gets a genuine
`NoSuchUpload`, and the object at the key genuinely is the first call's result. That test failed the
first time it ran, which is how the overwrite-guard interaction above was found.

### An upload whose id is lost has to be findable

There was no `ListMultipartUploads` anywhere — not on the gateway, not in REST, not as a tool. An
upload whose id a caller lost therefore billed for its parts with nothing in the application able to
name it, let alone remove it. The only route was the provider's own console.

That is reachable in ordinary use here: a caller works from a transcript, and a truncated uploadId is
enough. `list_multipart_uploads` closes it, and its boundary is the interesting part — filtered **per
returned key** at WRITE, because the provider answers for whatever prefix it was given and a grant
covering part of that must not have the rest come back. WRITE rather than READ deliberately: an
upload the caller cannot abort is one whose key they were never given a reason to see.

A prefix *above* the grant is listed and then filtered, rather than refused as `listablePrefix` would
have it. The tool's own documented call passes no prefix at all, and refusing that would make "the
whole bucket" a boundary error on exactly the scoped and shared connections whose owner cannot
inspect them from the provider console either. Beside the grant is still refused; the per-key filter
is what makes listing above it safe.

**Truncation is the provider's flag, not a count.** Asking for one more row than the answer carries
is the idiom elsewhere here, and it is wrong on this path: the rows are filtered after the provider
returns them, so a count taken afterwards says nothing about what is still out there. A grant that
covers half a prefix would report `truncated: false` over hundreds of hidden uploads.

**Results are in key order, not by date.** S3 orders `ListMultipartUploads` by key, so sorting the
page it chose would make "newest first" true of the page and false of the bucket — a bucket holding
sixty old `archive/*` uploads would hide the one opened an hour ago, which is the case the tool
exists for. The description says key order and the note says to narrow the prefix.

**An empty listing never says nothing is open.** A read-only grant filters every row out, and the
note is relayed to the user verbatim: "nothing is holding parts" would tell someone with fifty open
uploads that nothing is billing.

**The age filter composes with all three.** `olderThanDays` keeps only entries whose `ageDays`
reaches it, on the page the provider chose. A bucket whose old uploads sort after the page boundary
answers zero rows with `truncated: true`, so the note carries the warning the empty-listing rule
demands, in three parts: how many the filter removed, that older uploads may sit past the boundary,
and that an empty filtered answer is not "nothing old". The REST listing behind the Maintenance page
drains every page instead, up to ten thousand rows, because a web page can afford the answer that a
model's context cannot.

## Refusals reach the model by type

`ScopedStorageGateway` raises `ScopeDeniedException`, which carries the `Scoping` it came from.
`McpStorageErrors` matches on that type to choose between "outside what this connection reaches" and
"not permitted at the level this was shared at", and every other `403` keeps the fixed line, since
its reason was never vetted for disclosure.

It matched the reason *string* first. That worked and was wrong in a way nothing would have caught:
rewording either message silently dropped the model back to "The request could not be completed",
which is the line the whole exercise existed to remove. The strings themselves do not change —
`OUT_OF_SCOPE` is what REST clients read off the wire — they are simply no longer what the MCP
decision rests on.

## What a token did

An MCP token is a credential handed to a language model, and before the audit log nothing could say what one
had done with it: `last_used_at`, stamped at most hourly, was the whole trail, failures logged the
user and connection but never the token, and Boot's `http.server.requests` saw one URI for every
tool call.

`McpToolCallRecorder` wraps each tool specification with three things at once, because all three
need the same hook — one that runs per call and knows which token is calling. It is the seam
`McpStrictToolSchemas` already uses, for the reasons in the rules above: a `Filter` bean would be
registered application-wide, and a second `McpSyncServerCustomizer` breaks startup.

**The audit row is on by default.** `users.audit_log_enabled` defaults to true, and `V030` turned
it on for every account that existed before (it began opt-in, in `V015`). The flag stays per user:
`GET`/`PUT /api/mcp/settings` (`McpSettingsController`) reads and sets it, and the frontend's MCP
page shows it as a switch. Switching it off needs the web session (`requireWebSession`), so a
packaged client's stolen bearer cannot silence the trail; switching it on is allowed from anywhere. A row per call is a real write and records
`object_key`. The flag is resolved once per request alongside the token and
its scopes, so an account with it off pays nothing at tool time. Full keys, not folders: "deleted something under `invoices/`" is not an answer.

**Nothing here may fail the call.** The tool has already run and its effect on storage is done;
turning a failed audit write into a tool error would tell the model a delete failed when it
succeeded. The writer swallows and logs, and the recorder wraps the whole bookkeeping block.

**The rate limit is a token bucket per token, plus an in-flight cap.** `McpSessionCapFilter` bounds
sessions and nothing capped calls, so a model in a retry loop could drive the user's
storage as fast as the network allowed. Rate and concurrency are separate ceilings: a token well
inside its rate can still hold enough calls open to pin the connection pool. A token bucket rather
than a fixed window, because an agent session opens with a legitimate burst and then goes quiet,
where a fixed window refuses the burst and allows twice the rate across a boundary.

**A refusal is returned, not thrown.** An `McpToolException` becomes `isError` because Spring AI
catches it inside its own tool callback; the recorder wraps that callback from outside, so a throw
there escapes as a JSON-RPC error the client raises rather than a result the model can read and act
on. `McpRateLimitE2ETest` drives a one-call ceiling over the real transport, which is the only
vantage point that settles it.

Every refusal is metered; only the first of an episode is recorded. A refused call takes no in-flight slot, so a row
per attempt would be an unbounded write against the very pool the ceiling exists to protect — the
limit would have created a cheaper version of the problem it prevents. Getting through again starts
a fresh episode, so a token that keeps hitting the wall still leaves a trail, bounded by the grant
rate rather than by the attempt rate. The timer has none of the row's cost and a hammering token is
exactly what an operator needs to see, so it counts every attempt.

The row is written before the in-flight slot is handed back. It is the one phase that takes a pooled
connection after the tool's own work, and the in-flight cap exists to bound how many of those run at
once.

Idle buckets are swept on every admission, not only when someone is refused: a fleet of one-shot
tokens never trips a ceiling, and would otherwise grow the map for ever. A bucket with a call still
running is never evicted — its in-flight count is the only record that the call exists.

The row is truncated to the column widths on the way in. Nothing bounds a tool argument, and an
over-long key would fail the insert, losing the whole row for exactly the malformed call worth
recording.

**Collaborators are resolved per call, never injected.** A `BeanPostProcessor` is constructed before
most of the context, and whatever it holds is built that early too — early enough that Micrometer's
binders have not run. Injecting the `MeterRegistry` directly silently cost the application every
`jvm.*` metric; `ActuatorMetricsE2ETest` caught it.

## Searching a prefix

`list_objects` shipped with a hard-coded `/` delimiter, so it could only ever see one folder level.
"Every CSV under `data/`" cost one call per sub-folder, which an agent either got wrong or gave up
on, and there was no way to ask what a prefix held before deleting it. `recursive` swaps the
delimiter for null — the gateway and the scope decorator both handled that case already — and
`find_objects` and `stat_prefix` answer the other two questions.

**All three of the flat walks share `PrefixScan`, and there must not be a fourth.** `delete_prefix`
had the only paged walk in the codebase; extracting it was cheaper than writing two more loops that
would drift from it. The walk spends its ceiling on keys the *backend* returned, not on keys the
caller liked, so a scan that matches nothing still ends.

**The walk bounds requests as well as keys, because bounding keys bounds neither.** A page may come
back short — empty, even — while still carrying a continuation token: `ListObjectsV2` guarantees
only that it will never return *more* than `MaxKeys`, and a prefix filter skipping a large internal
range legitimately returns nothing with `IsTruncated=true`. A budget spent only on keys returned
therefore buys the caller nothing, and against a backend that repeats a token it never terminates at
all — a request thread spinning where the POST-stream timeout can cancel the response but not the
work. Users point connections at arbitrary S3-compatible endpoints, so that is reachable. Hence
`maxKeys / 1000 + 10` requests: ten spare pages absorb a backend that answers short without cutting
a walk that is making progress, and the walk reports truncation when it stops either way.

**Truncation is part of every answer, not a detail.** A walk is capped at `app.mcp.scan.max-keys`
(10,000) and a bucket is routinely larger than that. A match list, a count or a byte total from a
capped walk describes a fraction of the prefix; handed over without the flag it is a *wrong* answer
rather than an incomplete one — the model will tell the user there are 40 objects under a prefix
holding 400,000. Both tools also carry the fact in a `note` the model relays verbatim, because a
boolean beside a number is easy to serialize and easy to ignore.

For the same reason a truncated `find_objects` reports what it **listed** and never a match total.
The scan stops matching once the limit is met, so any total it could give would be a floor — and a
floor presented as a total is exactly the failure the note exists to prevent. Only an exhaustive
search says "matched N".

`find_objects` matches one entry past the requested limit and then trims. That one extra match is
what distinguishes "there are exactly this many" from "there are more", so `truncated` is the scan's
answer **or** the overshoot, never the scan's alone.

`app.mcp.scan.max-keys` and `app.mcp.delete-prefix.max-objects` share a default and are deliberately
not the same knob: one is a ceiling on what a read costs, the other a ceiling on the blast radius of
a destructive call. An operator lowering the second to make deletes safer must not thereby shorten
every search.

### A caller-supplied pattern is a denial-of-service primitive

Two costs, and the second is not where anyone looks first.

**Matching.** The walk runs the pattern once per key, so bounding keys bounds nothing: one pattern
that backtracks for effectively ever on one long key is enough. `KeyPattern` counts the characters
the matcher reads and aborts past a budget — the only way to interrupt `java.util.regex`, which has
no timeout and honours no interrupt.

Do not judge that guard against the textbook `(a+)+$`: Java 25's engine absorbs it, and the other
classic examples (`(a+)+b`, `(a|a?)+$`, `(.*,)*P`) all finish in a few hundred character reads.
`((a+)+)+$` does not — one more level of nesting and a 41-character key runs for minutes. The budget
is 50 million characters for the whole search, about 1.3 seconds of pathological backtracking. The
false-positive side fixes the size: a deliberately greedy `.*reports.*finance.*[.]csv$` over 10,000
realistic keys — a full scan at the ceiling — spends 2.6 million, so an ordinary pattern has about
twenty times the headroom it needs.

**Every way the matcher can read the key is metered, not just `charAt`.** Under `CANON_EQ` the
engine normalises through `seq.toString().substring(...)` instead of reading character by character,
and a pattern turns `CANON_EQ` on for itself with the undocumented inline `(?c)` flag. With only
`charAt` charged, `(?c)(?s)[^&]*zzz` against a key carrying a run of combining marks spends about
4,000 budget units where the real work is 121,000 — the same budget buying roughly thirty times the
CPU, and the ratio grows with key length. `toString` and `subSequence` therefore charge for what
they hand over. The JDK's *compile-time* `CANON_EQ` hazard is not reachable here: `Pattern.compile`
runs its normalisation pass off the constructor flags before parsing, so an inline `(?c)` arrives
too late. Passing `CANON_EQ` explicitly would open it.

**Compilation.** This is the cost the character budget cannot reach, because it happens before a
single key is read. `Pattern.compile` is superlinear in the pattern's length: 10,000 characters
costs 45 ms, 40,000 costs 1.5 s, and 160,000 costs 49 s — for a pattern of one repeated character,
with no storage call and no key examined. One such call pins a core for as long as the rate limiter
takes to admit the next. Hence `KeyPattern.MAX_LENGTH`, 1024, matching `ShareScope`'s prefix ceiling.
The search prefix is capped at the same number, which is also the longest key S3 accepts, so a
longer one could match nothing anyway.

A glob is translated with only `*` and `?` special and everything else quoted: a key legitimately
contains `.`, `+` and `(`, and a glob quietly behaving as a regex would match the wrong objects
rather than fail — which, feeding a listing a user is about to delete from, is the worse of the two.
`*` crosses `/`, deliberately: shell semantics, where it stops at a separator, would make `*.csv`
find nothing under `data/2024/`, which is the request that motivated the tool.

### Above the grant, a flat walk is refused rather than narrowed

`ScopedStorageGateway.listPage` synthesises the "paths toward scopes" listing only when the
delimiter is `/`. `PrefixScan` always passes null, so on a scoped or shared connection a search
starting above the grant is denied where the one-level listing would have navigated down to it.

That is the right answer, and not only because the same decorator serves delete-by-prefix. A
narrowed walk cannot report what it measured: `ObjectPage` carries no record of a prefix the
decorator rewrote, so `stat_prefix` would interpolate the prefix the caller *asked for* — "4
objects, 900 bytes under the bucket root" for a bucket holding millions — and `delete_prefix` would
answer "deleted 40 objects" under a prefix it never touched. Under-deleting is safe; misreporting a
destructive run is not. Teaching `ObjectPage` and `PrefixScan.Result` to carry the prefix actually
listed is the deep fix, and it would still leave multi-scope grants without a resumable continuation
token. Declined.

What the model is told about it lives in `spring.ai.mcp.server.instructions`, once, rather than in
each tool description: descend with a non-recursive `list_objects` to a granted prefix before
starting a flat walk. It has to say that rather than "use the connection's `bucketPath`", because
`Grant.bucketPath()` collapses several prefixes in one bucket to the bucket root — advice to start
there would send the model straight back to the prefix that was just refused.

## What an answer costs the caller

An MCP tool result is spent twice over: once when the model reads it, and again on every later turn
of that conversation, because it stays in the transcript. The server pays nothing for a large answer
and the caller pays for it repeatedly, which is why the ceilings here are set from what a context
window can afford rather than from what a request can carry.

The inline read cap was 256 KiB — roughly 65k tokens in a single tool result — and is now **64 KiB**.
`list_objects` clamped a page at S3's own 1000 keys and now clamps at **500**. Neither is a transport
limit; both are budgets.

`read_object` also takes a per-call `maxBytes`, which may only **lower** the configured ceiling. A
tool argument that could raise it would let a model spend more of the deployment's budget than the
deployment allowed, and the deployment is the party that cannot answer back.

### The byte window

`head` and `tail` sample whole lines from either end and cannot reach anything between them, so a
line 400 MB into a log was unreachable even though `StorageGateway#getObjectRange` was already there
for `tail`. `offset` and `length` open that window.

It is deliberately **not** line-aligned — the caller asked for bytes — which means either edge can cut
a multi-byte character in half, decoding as U+FFFD. That caveat is stated in the answer rather than
detected: an object may legitimately contain a replacement character, and guessing which one this is
would be worse than saying it might have happened. A window covering the whole object has no edge to
cut on and carries no caveat.

Mixing it with `head` or `tail` is refused rather than resolved by precedence. The two answer
different questions, and picking one silently answers a question the caller did not ask. The five
knobs travel as one `ReadOptions`, which is where those exclusions are checked — they are rules
about the combination, not about any one field.

Two edges are worth knowing. An **empty object** answers `""` here as it does on every other read
path; a bare `length` defaults the offset to zero, so a caller that bounds all its answers with
`length` would otherwise hit a hard error on every empty file. And the end of the range is computed
by subtracting from the ceiling rather than as `offset + window`: with a backend that reports no
`Content-Length` nothing bounds the offset, the sum wraps negative, and a malformed `Range` is one
the server is entitled to **ignore** — answering 200 with the start of the object under a label
naming the far end of it.

Two things were deliberately not done. The range path still pays a `HEAD` before its ranged `GET`,
because the content type is what decides whether bytes may be inlined at all, and the length is what
makes `truncated` and the past-the-end refusal answerable; collapsing it would mean widening
`StoredObjectContent`, which is the gateway seam. And `read_object`'s fallback link takes no lifetime
argument, unlike the two link tools — a ninth parameter on this tool costs more than the gap, and the
answer already states how long that URL lasts.

**A keys-only listing was considered and not built.** The saving is the `size` and `lastModified` of
each entry; the cost is a second output shape for `list_objects`, which either returns a record full
of nulls or makes the schema conditional. A smaller page is the cheaper lever and it was already
there.

## Comparing files

`compare_objects` answers "what changed?" between two files, on one connection or two, or between
a file and an old version of it, or two versions. An AI app would otherwise read both files whole
into its context and diff them itself, paying for both on every later turn.

Every part of it is bounded, because both inputs come from a caller:

- **Each side is read up to `app.mcp.read.max-bytes`** (64 KiB, the `read_object` cap). The HEAD's
  `Content-Length` over it answers `TOO_LARGE` with no GET. With no length, or a wrong one, the GET
  reads at most limit + 1 bytes and is aborted: one byte past the limit is the proof.
- **The current file's GET is pinned to its HEAD's ETag** (`If-Match`). A 412, or a length that
  differs from the HEAD on a provider that ignores `If-Match`, reads the file once more, then
  refuses: there is no one revision to compare. A version is read by its id, which never changes.
- **The diff runs on `TextDiffRunner`**: 2 platform threads, a queue of 4, a 2 second deadline
  counted from submission. A full pool refuses at once, as the rate limiter does ("Wait a few
  seconds and retry"). The Myers diff stops at 2,000 edits or the deadline and answers
  `TOO_DIFFERENT` with the line counts. 2,000, not more, because a worst-case diff at 5,000 edits
  holds 16-24 MB live, and two of them must fit beside the server in a 128 MB heap. The common
  prefix and suffix are trimmed first, so a small change in a big file costs little; more than
  20,000 lines left on a side is too different.
- **The answer is capped by `maxBytes`** (only lowering the read cap). Whole hunks are left out from
  the end, and `hunksShown` says how many are in. A line over 1,000 characters is cut around where
  it first differs, so a minified one-line file shows its changed region.

The answer is honest about what it knows:

- `identical` compares the bytes. `sameEtag` is a fact only: a multipart or encrypted upload can
  give equal bytes different ETags, and a provider's ETag may not be an MD5 at all.
- Text is UTF-8. A side is text by its content type or its name (an `.env` uploaded as
  `application/octet-stream` is text) and when its bytes decode: no NUL byte, no UTF-16 BOM, and
  at most 10% invalid UTF-8. Any other declared type, an image or an archive, is not text unless
  its name is. Otherwise `NOT_TEXT`, with `identical` still answered.
- When only line endings, the final newline or a UTF-8 BOM differ, `onlyDiffersIn` names them
  (`LINE_ENDINGS`, `TRAILING_NEWLINE`, `BOM`). Line endings and a BOM leave the diff empty; a final
  newline shows, as in git, as the last line removed and added with "\ No newline at end of file".
  Line endings beside real changes are noted, not shown on every line. Bytes that differ where no
  line does (endings mixed within a file, invalid UTF-8) get a note saying so.
- The diff deadline counts from when a thread starts the diff. A diff still queued after the
  deadline and its grace is refused as retryable, like a full pool, not answered `TOO_DIFFERENT`.
- A missing side says which: "to: There is no file at …".

The audit row keeps the from side in its connection, bucket and key columns, and the to side in
`target` as `connection/bucket/key`, with `@versionId` when it names one, and `(from @versionId)`
when the from side names a version. Every compare has a target, a version against the current
file included. Both sides of a two-connection compare are in the one row.

`compare_objects` sits behind no switch but MCP's own, so `McpInstructionsTrimmer` has nothing to
drop. The web app compares files in the browser (`FileDiffComponent`); this tool shares no code with
it.

## Properties

`spring.ai.mcp.server.*` is pinned rather than defaulted in `application.properties` **and restated
in `src/test/resources/application.properties` and `application-e2e.properties`** — test resources
replace rather than merge, so without the restatement every full-context test boots Spring AI's
defaults, which mount the deprecated SSE transport at `/sse`, outside `McpSecurityConfig`'s matcher.

The tool limits and the session cap (`app.mcp.*`) are the opposite case and appear in no properties
file at all: `McpProperties` carries each default via `@DefaultValue`, so a missing property
degrades to the documented value instead of failing startup, and there is one place to change it.

## Return types and filters

Tools return records under `mcp/dto`, never service entities, which carry credentials
(`McpToolReturnTypeTest` walks the whole return-type graph). `McpErrorMixin` strips `stackTrace`
from the SDK's own `McpError` responses — they are response *bodies*, so
`server.error.include-stacktrace` does not apply.

All three MCP filters are constructed inline in `McpSecurityConfig` and are never beans: Boot
auto-registers a `Filter` bean into the main servlet chain, application-wide.

The MCP surface was owner-only: the bearer path resolved through `findByIdAndUserId`, so a
connection shared *with* the token's owner 404s rather than yielding a scoped gateway. Fail-closed
by construction, and recorded here as a deliberate follow-up rather than a bug.

That follow-up landed. `McpCallContext` resolves through `ConnectionShareService#resolveAccess` —
the same path the REST API takes — and wraps a recipient's gateway in `ScopedStorageGateway`. The
reason it could be done cheaply is that enforcement had already moved into the decorator: there
was no second set of checks to teach about shares.

What a recipient may do is what both the token and the share allow, and they are enforced in
different places. The token's operations are refused in `requireOperations`, before a tool
validates its own arguments, and again in the gateway; the share's level and prefix are refused
inside the gateway. A token holding all four permissions on a READ share may only list and open
there. Recipients also inherit the 60-minute presign cap that `Scoping.SHARE` already
applies, which matters more here than over REST: an MCP link lands in a model's context and a
client's chat log.

`AuthService.getS3Client(Long, …)` — the overload this note used to name as the bearer path — had
no production caller and is gone.

An owner-only operation must ask for the connection *row* rather than for access to it.
`check_bucket_exposure` is the first tool that does: the probe is unsigned and never confirms a
credential, so it must not run against a connection merely shared with the caller. It resolves
through `S3ConnectionService#getConnection(userId, connectionId)` directly, never through
`McpCallContext#authorize` — the same shape `AuthService#getConnection` gives the REST endpoint
(`S3Controller#checkBucketExposure`), but not `AuthService` itself, whose `getUser()` reads
session/OAuth2 authentication and has no branch for an MCP bearer token. Every other tool on the
surface still wants a gateway, so this binds what gets added next, not what is there.

`list_buckets` answers from the composed grant's `grantedBuckets()`, falling back to
`getAccessibleBuckets` only when a scope names no bucket, which genuinely means all of them. That
fallback is why a scoped token cannot enumerate buckets it was not given.

`measure_bucket` sits on the other side of the line `check_bucket_exposure` drew: it is share-aware,
modelled on `McpMultipartTools#listMultipartUploads` rather than on the exposure tool, because a
count — unlike a CloudWatch reading — narrows cleanly to a prefix. It calls
`McpCallContext#authorize(Set, UUID, String)` for a `LIST` gateway and hands the walk to
`S3Service#measureBucketChunk`, the same bounded, resumable count the REST `/object/bucket/size`
endpoint and the device path both drive, so a scoped or shared caller's total reflects only their
grant. There is no MCP tool over `BucketMetricsService#read`: CloudWatch answers for the whole
bucket, cannot be narrowed to a prefix, and stays REST-only and owner-only for exactly the reason
`/object/bucket/metrics` is.

Its continuation token travels differently on the two transports, and that is a consequence of what
the token *is*, not a style choice. On MinIO, Ceph and other providers that are not AWS itself, an
S3 continuation token is a recoverable encoding of the last key the previous page saw — a customer
object key, sitting in something that looks opaque. `/object/bucket/size` accepts it as a query
parameter anyway, because `key=` and `prefix=` already travel that way on every neighbouring
endpoint in this controller; a continuation token joining them adds no new exposure. MCP never faces that choice: `measure_bucket`'s
arguments — `connectionId`, `bucket`, `prefix`, `continuationToken` alike — travel in the JSON-RPC
request body, not a URL, so the question of what a proxy's access log records does not arise for
this transport at all.
