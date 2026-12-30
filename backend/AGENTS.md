# AGENTS.md

Rules for anyone changing this repository, people and coding agents alike. `CLAUDE.md` only imports
this file.

## This code is public

Nothing private lands here: no secrets, real hosts, production settings or links to private
repositories. Add no new issue references in code, comments or docs.

## Enterprise code lives in `ee/`

`ee/` holds the Enterprise features, under the Stream Vessel Enterprise License; everything else is
AGPL. Read `ee/README.md` before working there. `build.gradle` adds `ee/src` to the server's source sets.

- Nothing in `src/`, tests included, uses a class from `ee/`: `src/` declares an interface and `ee/`
  implements it. CI builds and tests with `ee/` deleted.
- Its package is `com.streamvessel.be.ee`; below that, packages follow `src/`. Docs name them without the
  prefix and say "in `ee/`".
- Every bean in `ee/` carries `@ConditionalOnEnterprise` or `@ConditionalOnBridgeMode`.
- A new Enterprise feature starts in `ee/`: code released under the AGPL cannot be taken back.
- Migrations stay in `src/`, so every install has one schema.

## Project overview

StreamVessel backend — Spring Boot 4.1.0 / Java 25. A web-based **file manager over user-owned,
S3-compatible cloud storage**: users connect their own storage accounts (AWS S3, MinIO, IDrive e2)
with encrypted credentials, then browse, upload, download, copy/move, delete and share the objects in
their own buckets. The app configures bucket CORS so the browser can talk to S3 directly.

- **Storage connections** (`/api/s3/connections`) — register/manage S3-compatible accounts (encrypted
  creds), list and create buckets, configure bucket CORS. Creating one is owner-only and refused on
  a scoped connection (see `docs/design-notes/scoped-connections.md`).
- **File browser & object operations** (`/api/s3`) — list by prefix, presigned upload/download links,
  object content + metadata, copy/move, delete. Presigned **multipart upload**
  (`/api/s3/object/multipart`) for files over S3's 5 GiB single-`PUT` cap: the backend runs
  `CreateMultipartUpload`/`CompleteMultipartUpload`/`AbortMultipartUpload` itself and presigns only
  `UploadPart`, so file bytes go browser→S3 directly without the backend ever holding them.
- **MCP server** (`/mcp`, tokens at `/api/mcp/tokens`) — the same object operations as MCP tools for
  AI clients, on user-minted bearer tokens holding up to six independent file permissions (List, Open, Write,
  Replace and delete, See history, Purge history).
- **Auth** — Google/GitHub OAuth2 login; passwordless email login (magic link + OTP, `/auth/otp/*`);
  bearer-token sign-in for packaged clients (the Chrome extension and the desktop app, `/auth/token/*`). No billing or
  payments.
- **Public links** (`/api/public-links`, visitors at `/public/links/{token}`) — an owner publishes
  one file or folder as a link anyone can read, with an optional expiry and password.
- **Automations** (`/api/webhooks`, behind `app.automations.enabled`) — watch a folder and send each
  new file to the user's app (n8n first), on the web session or an MCP bearer holding the
  automations permission; a new destination host waits for the user to approve it.
- **Dedicated install** (Enterprise; `provider.dedicated`, `GET /api/install/config`) — a storage provider runs
  Stream Vessel as its own bucket console: no Google/GitHub/email login (`docs/configuration.md`).
- **Version history** (`/api/s3/object/versions`) — the connection's
  owner, and a recipient whose share has history, lists a file's old versions, reads one, restores one by copying it on top, undeletes
  files and deletes a version forever; turns versioning on or suspends it at
  `/api/s3/connections/{id}/versioning`. Each of these changes is recorded in the connection's
  activity, which its owner reads at `/api/s3/activity`.
- **Feature switches** (`app.share.enabled`, `app.public-links.enabled`, `app.mcp.enabled`, ...) — each
  optional feature answers 404 when off, and `GET /api/install/config` reports which are on.

Deploys as a Docker image. PostgreSQL in production; tests use H2 for the unit/context tier and a
real PostgreSQL container via Testcontainers for the integration (`*IT`) and e2e (`*E2ETest`) tiers.

## Build & run

```bash
gradle build              # full build + all test suites (unit + integration + e2e via `check`)
gradle bootRun --args='--spring.profiles.active=dev'  # local dev (starts docker-compose services)
gradle test               # unit / slice / context tests only (H2, no Docker)
gradle integrationTest    # *IT — service-level, real backend via Testcontainers (needs Docker)
gradle e2eTest            # *E2ETest — HTTP over a real socket via Testcontainers (needs Docker)
gradle assemble           # build the deployable artifact without running any tests
gradle test --tests "com.streamvessel.be.security.EncryptorServiceTest"
gradle spotlessApply      # reformat Java (Spotless + Palantir); CI runs spotlessCheck and fails on drift
```

Test suites are partitioned by class-name convention (`*IT` / `*E2ETest`; everything else is unit).
CI runs the three suites as **parallel jobs** (`.github/workflows/ci.yml`); `gradle check`/`build`
still runs all three locally.

## Git worktrees

Create all git worktrees under `.worktrees/` at the project root (e.g.
`git worktree add .worktrees/<name>`). That folder is git-ignored.

## Architecture

Layered: Controllers → Services → Repositories → Entities → PostgreSQL.

**S3 integration flow:** `AuthService` → `S3ConnectionService` (decrypts credentials via
`EncryptorService`) → `S3ClientProvider` (builds the gateway) → `S3Service` / `CorsService`.

`StorageGateway` is the SDK-agnostic seam; `V2StorageGateway` is the AWS SDK v2 implementation.
`S3ClientProvider` and `V2StorageGateway` are where the SDK is used (`StoredObjectContent` also
references it, for `Abortable`).

## Where the details live

Each file below opens with a **Rules that are load-bearing** section — the invariants a change must
not break — followed by the argument behind them. **Read the relevant file before changing that
subsystem**; every rule there is expensive to rediscover and cheap to break.

| Working on | Read |
|---|---|
| MCP server — `/mcp`, tools, tokens, scopes, audit rows | `docs/design-notes/mcp-server.md` |
| Reading the audit log — `/api/mcp/audit-log`, the web app's Activity log and its CSV download | `docs/design-notes/audit-log.md` |
| MCP OAuth — sign-in for the Connectors Directory, `/oauth/*`, grants | `docs/design-notes/mcp-oauth.md` |
| Connection sharing — `/api/s3/shares`, recipients, notification | `docs/design-notes/connection-sharing.md` |
| Public links — `/api/public-links`, `/public/links/**`, passwords, grants | `docs/design-notes/public-links.md` |
| Azure Blob connections — connector `azure`, `service/storage/azure/`, relayed links at `/azure/blob/**` | `docs/design-notes/azure-connections.md` |
| Scoped connections — `s3_connections.bucket_path` | `docs/design-notes/scoped-connections.md` |
| Bridge mode's RustFS lookup, the check before each trade, the gone-user report, `provider/lookup/`, `provider/rustfs/lookup/` | `ee/docs/design-notes/provider-lookup.md` |
| Assume-role connections — `s3_connections.assume_role`, `role_arn`, `external_id`, `sts_endpoint` | `docs/design-notes/assume-role.md` |
| Federated connections in every build — `s3_connections.credential_mode`, `identity_issuer`, the locked provider connection | `docs/design-notes/federated-connections.md` |
| Making federated connections, trading their keys, `/api/s3/connections/federated/resolve`, `provider/federation/` | `ee/docs/design-notes/federated-connections.md` |
| Transfers — `/api/s3/transfers`, the worker, both byte paths | `docs/design-notes/transfer-engine.md` |
| Client-token sign-in — the `svcs_` bearer of the extension and the desktop app, OAuth for packaged clients | `docs/design-notes/client-token-auth.md` |
| Passwordless email login — `/auth/otp/*`, magic links | `docs/design-notes/passwordless-login.md` |
| Finding the signed-in user; provider identities (`user_identities`); users with no email | `docs/design-notes/user-identities.md` |
| Connection reports — `POST /support/connection-report` | `docs/design-notes/connection-reports.md` |
| Assistant — `/api/assistant/**`, AI services, tool-call errors, thinking models, `max_tokens`, its tools, what it may do without asking (`assistant/permission/`) | `docs/design-notes/assistant.md` |
| Log ingest — `/ingest/**`, `/api/ingest/agents`, agent credentials, `svla_` tokens | `docs/design-notes/log-ingest.md` |
| Automations — `/api/webhooks`, `webhook/`, approval, the automations permission, the payload | `docs/design-notes/webhook-api.md` |
| Zoom connector — `/api/zoom/**`, `/zoom/webhook/*`, Zoom tokens | `docs/design-notes/zoom-connector.md` |
| Webex connector — `/api/webex/**`, `/webex/webhook`, Webex tokens | `docs/design-notes/webex-connector.md` |
| Recording archive — the worker, `RecordingSource`, archive rules and items (Zoom and Webex) | `docs/design-notes/recording-archive.md` |
| Provider token signer — bridge mode, `provider/signer/`, `/provider/issuer/*`, signing keys | `ee/docs/design-notes/provider-token-signer.md` |
| Console sign-in — bridge mode, `provider/pickup/`, `provider/rustfs/pickup/`, `/auth/console/*`, the console session | `ee/docs/design-notes/console-session-pickup.md` |
| The assistant's list of models — `POST /api/assistant/ai-services/models`, `ModelSource`, a deployment that chooses the models | `docs/design-notes/assistant-model-list.md` |
| Version history — `/api/s3/object/versions/**`, `FileOperation.HISTORY` and `PURGE`, restore, undelete, the toggle | `docs/design-notes/versioning.md` |
| A connection's activity — `/api/s3/activity`, `connection_activity`, `ConnectionActivityRecorder` | `docs/design-notes/connection-activity.md` |
| Secrets, encryption, object/user metadata, storage endpoints (the SSRF guard) | `docs/design-notes/secrets-and-storage.md` |
| Profiles, the two-domain split, env vars, actuator, health probes, a provider's dedicated install | `docs/configuration.md` |
| Branding a provider's dedicated install — the deployer's guide to `provider.branding.*` and what the web app shows | `ee/docs/provider-branding.md` |
| The transfer worker — its environment, secrets, migrations, sizing | `docs/worker-deployment.md` |
| Any schema change; Flyway, entities | `docs/database.md` |
| Test tiers, harnesses, where to run verification | `docs/testing.md` |

## Rules that apply to any change

- **Every schema change — addition or removal — lands as a new versioned migration.** `V001` is
  frozen and is never executed on prod; hand-editing it means the column never reaches prod and the
  app fails Hibernate `validate` on boot. See `docs/database.md`.
- **Default to pushing the branch and letting CI verify.** `integrationTest` and `e2eTest` each start
  their own containers. Locally run `gradle test` (H2, no Docker) and `gradle assemble`. See
  `docs/testing.md`.
- **Open a draft PR as soon as the branch exists** (`gh pr create --draft --fill`) — CI triggers on
  PR→main and push→main only, so a bare branch push starts nothing.
- **A PR title and description say why and what**, in clear, concise, simple words.
  - The title names the outcome for the product or its users, not the task or the code changed
    ("Files over 5 GiB upload from the browser", not "Add multipart upload endpoints").
  - The description opens with **Motivation**: the problem or need, told from the user's side, in
    two or three sentences, then the issue links ("Part of #<epic>, closes #<issue>").
  - Then **What changes, and why**: one short line per change, each naming the change and, in the
    same line, the reason for it. Group related details as sub-bullets rather than long sentences.
  - Then **What stays the same**: what a reader might fear is affected but is not.
  - Not how the work went, not the review history, not the full design argument (that belongs
    in `docs/design-notes/` or the commit message; link the note at the end).
  - Keep both current: when a later push changes what the PR does, rewrite them to match.
- **Clients list through `GET /api/s3/list/page`** (one huge folder took the 128 MB heap
  down). It answers at most 1000 entries per request plus a `nextContinuationToken`, in one of three
  `mode`s: `children` (one level), `folders` (one level, sub-folders only) and `all` (every object at
  any depth). `StorageGateway` has no follow-the-paginator-to-the-end listing any more; don't add one back.
- `.github/workflows/guardrails.yml` (at the repository's root, like every `.github/` path here) runs
  pinned binaries (`.github/guardrails/install.sh`) on every pull request: jactionlint over the workflows (every `uses:` a commit SHA; an exception is
  a `# jactionlint ignore=<rule>` comment with its reason), Betterleaks over the tree and the pull
  request's commits (`.betterleaks.toml`), Hadolint over the root `Dockerfile`, squawk over the
  migrations a pull request adds (`.squawk.toml` says how to accept a finding), and OSV-Scanner over the resolved Gradle graph, the project's plugins included,
  failing only on vulnerabilities the pull request adds. A pinned Semgrep image runs `p/default`
  and fails only on findings the pull request adds; a reviewed false positive carries
  `nosemgrep: <rule-id>` on the flagged line or the line above it, under a `// Security:` line
  saying why it is safe.
- Requests find the account by the user id in the session (`UserService#findSignedIn`), never by
  email. An identity provider's sign-in finds it by `(issuer, subject)` in `user_identities`, and
  such an account may have no email. See `docs/design-notes/user-identities.md`.
- Google and GitHub accounts are still keyed by email, so their sign-in resolves to an account only
  when its principal carries `email_verified: true` (`PrincipalEmail`). Google's comes from its ID
  token, GitHub's is set after checking `/user/emails`. `VerifiedEmailUserService` wraps both
  sign-in paths and fails any principal without it; a new email-keyed login provider must set the
  flag and sit behind that wrapper. Identity-provider sign-ins use `user_identities` instead.
- Never store a plaintext secret: `EncryptorService` encrypts S3 secret keys before DB storage.
- Every HTTP client that connects to a user's storage endpoint is built from
  `GuardedHttp.clientBuilder()`, so it refuses non-public addresses. A client built any other
  way lets users reach this deployment's own network. See `docs/design-notes/secrets-and-storage.md`.
  The assistant's calls to a user's AI service go through `AiServiceHttp` only, which resolves
  through `AiServiceEndpointPolicy` the same way (`docs/design-notes/assistant.md`).
- `POST /api/s3/connections` answers `{connection, corsOutcomes}`. `PUT` and `POST
  /{id}/cors` still answer the bare outcome array — their caller already holds the id. With
  `?bucket=`, `POST /{id}/cors` (owner-only) and `GET /{id}/cors` (owner or share recipient) answer
  that one bucket's `CorsOutcome`. `GET /{id}/versioning?bucket=` (owner or recipient) and `POST`
  (owner-only) read and set one bucket's versioning (`scoped-connections.md`).
- Repository lookups are scoped by `userId`; a missing or cross-user id resolves to **404**
  (`ResponseStatusException(NOT_FOUND)`), never a bare 500 — e.g. `S3ConnectionService#getConnection`.
- A stored secret that will not decrypt resolves to **409** with `errorCode: SecretKeyUnreadable`.
  Same principle as the 404: a state only the user can fix must not read as a server fault.
- Storage failures map in `StorageExceptionAdvice`: the provider's 403, 404 and 429 keep their
  status; a write sent with `If-Match` that lost it (412, or AWS's 409
  `ConditionalRequestConflict`) reaches the advice as a `WriteConflictException` and stays **412**
  with `errorCode: WriteConflict`, which the web editor answers with Reload or Overwrite. Only
  `S3Service`'s conditional save and `ObjectVersionService`'s restore raise it: a 412 from a copy pinned to its source's ETag is no
  conflict of the caller's making. Any other provider 4xx, and a 501 (not supported, so retrying
  cannot help), is **422**;
  a provider 5xx is **502**. Never answer a provider's
  4xx with a 5xx: the web app retries 5xx, so the user would wait for an answer that cannot
  change. Every provider answer carries `provider: {status, message}` (the
  provider's own text, without the SDK's suffix) so the user is never left with a bare code; the
  connection test's 422 carries it too. Only the connection's owner reads that text whole: a share
  recipient (`ScopedStorageGateway` under `Scoping.SHARE`) and a public link's visitor get it with
  the owner's account id and IAM principal names masked (`OwnerAccountMask`), since AWS names the
  requesting principal in an AccessDenied. A call the provider never answered is **502** with
  `errorCode: UnknownHost` (address does not resolve), `StorageTlsFailed` (certificate refused) or
  `StorageUnreachable` (refused, timed out). On the connection test these name no field: an AWS
  endpoint is usually empty, and an error on it would block the retry.
  A blank `bucket` is a **400** before any storage call. The backend knows nothing about
  individual providers' key formats or wording; that lives in the web app.
- RustFS-specific code lives in `provider/rustfs/`: anything that names a RustFS URL path, JSON
  field or token claim, parses RustFS wording, or holds a RustFS limit. Code built on a standard
  (OIDC, STS, SigV4, S3) or on Stream Vessel's own model stays outside it, says "the provider" in
  its logs, and reaches RustFS only through an interface: `ProviderUserLookup`,
  `ConsoleSessionOwnerCheck`, `ProviderStorageFacts`. Only RustFS code and its tests import from
  it. All of it is in `ee/`: tests of the RustFS side live in `provider/rustfs/`, the RustFS-backed ITs in
  `integration/rustfs/`. Generic tests stub the interfaces (`TestProviderStorageFacts`).
- A security feature owns its entity **and** its repository inside its own package — `mcp/token/`,
  `security/client/`. `LoginChallengeEntity` in `repository/entity/` is the outlier, not the pattern.

## Naming

- A name says exactly what the thing is or does, in the words the product and its users use. If a
  name needs a comment to explain what it holds, rename it.
- A generic word (Helper, Manager, Store, Data, Info, Job, Outcome, Access, Handler) may end a name
  only when the words before it say exactly what it helps with, manages or holds, and only when no
  more precise name exists. Look for that name first.
- One vocabulary per feature: name each concept once and use that word in packages, classes,
  methods, variables, columns, metrics, logs, comments and docs. No synonyms for the same thing.
- A rename is complete only when the old word is gone everywhere: comments, docs, test names, log
  text, metric names and configuration keys.
- No one-letter or abbreviated names outside a loop index.
- Packages are organised by feature, named with one singular word for the feature or concept. A
  sub-package names a part of the feature by what it does there, never a technical layer or
  util/common.
- Name data for what it is, and code that does work for that work.
- `@Service` only for what the API (controllers, MCP tools) calls. Anything only a worker or
  another component calls is a `@Component` named for its job.
- Enum values explain themselves without their enum's name.
- A field holding a metric ends in `Metric`.

## Conventions

- **Comments**: only when they add non-obvious value. Don't restate the code; explain the *why* when
  it isn't obvious. Design rationale belongs in `docs/design-notes/` or the commit message, not in
  source.
- **Comments and notes are clear, concise and in simple words.** This covers code comments,
  Javadoc, migration comments and design notes. Say the rule or the reason once, in short plain
  sentences. Leave out the history of a change, repetition and filler. When you touch one, trim it.
- **Javadoc**: never HTML — no `<p>`, `<em>`, `<ul>`, no entities. Plain sentences, with `{@code}`
  and `{@link}` where they help. Existing files predate this; the rule binds what you write or touch.
- **Test naming**: name test classes by subject + level, never by the backing infrastructure.
  HTTP-over-socket → `<Subject>E2ETest`; service-level with a real backend → `<Subject>IT`.
- `CorsService` swallows **only** the provider-doesn't-implement-CORS signal (HTTP 501
  `NotImplemented`/`XNotImplemented`, via `StorageException#isNotImplemented`); every genuine failure
  (`AccessDenied`, network, unknown host) surfaces as a per-bucket `CorsStatus.FAILED`. IDrive e2 now
  *does* implement the CORS API — don't reintroduce the old blanket `SdkClientException` swallow,
  which was a v1-era workaround.
- Lombok: `@Data`, `@Slf4j`, `@RequiredArgsConstructor`, `@SneakyThrows`.
- Virtual threads enabled (`spring.threads.virtual.enabled=true`).
- Context path: `/be` (all endpoints prefixed). Session timeout: 14 days.
- Files upload from the browser to the storage directly. Only `POST /api/s3/object/content`, the web
  editor's save, takes a file, up to 20 MB, as the raw request body. It still accepts a multipart
  form from older clients, and `MultipartBodyFilter` answers 415 to any other multipart body
  before it is read. Parsing one writes it to disk, so nothing may do that before sign-in.
