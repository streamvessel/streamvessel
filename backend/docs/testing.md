# Testing and verification

The three test tiers, their harnesses, and where a change should actually be verified.

## Test tiers and harnesses

- JUnit 5 + Mockito; H2 backs lightweight context-load tests (default `test` profile, e.g.
  `StreamVesselApplicationTests`).
- `StartWithoutEncryptionKeyTest` boots the whole app with a blank `app.password` and expects it to
  refuse.
- Integration tests (`*IT`) use Testcontainers: real PostgreSQL (`AbstractPostgresIT`) and a real
  S3-compatible backend via MiniStack (`MiniStackSupport` / `MiniStackTestConfiguration`).
  The MiniStack version is pinned once, as the image tag in `compose.yaml`: `MiniStackSupport` reads
  it from there, so the tests and local dev run the same emulator, and Dependabot bumps it.
  Azure connections run on Azurite the same way (`AzuriteSupport`), one per JVM, with a second account that keeps
  versions; `AZURITE_ENDPOINT` points the tests at one already running where there is no Docker, started with
  the same accounts and `--accountConfigAsJson` as `AzuriteSupport` gives it. Azurite has no SAS for one version,
  no hierarchical namespace, and no soft delete together with versions: `AzureSignaturesTest` checks the first
  against a signature the Azure SDK made, and `AzureHierarchicalAccountTest` answers for the second.
- E2E tests (`*E2ETest`) drive the running app over a real HTTP socket (rest-assured) against a real
  Postgres; OAuth2 login is stubbed with `mock-oauth2-server` via `TestLoginConfiguration`. Shared
  harness: `AbstractS3E2ETest` + `S3TestFixtures`, profile `application-e2e.properties`. Coverage:
  S3 connection lifecycle, object lifecycle, connection testing, security, Google login, actuator
  health and metrics — `ActuatorHealthE2ETest` / `ActuatorMetricsE2ETest` **extend `AbstractPostgresIT`
  directly; no S3/MiniStack**, which is the pattern for any e2e test that needs no storage backend.
- **`SecurityMockMvcRequestPostProcessors.csrf()` mutates the shared test context and leaves it
  mutated** — it swaps in a session-backed `CsrfTokenRepository`, and `@SpringBootTest` contexts are
  cached across classes, so every later request in that context carries an `HttpSession`. `user()`
  does the same to the `SecurityContextRepository`. Lethal for any session assertion, which then
  fails against correct code, ordering-dependently — and a mutation proof run in a poisoned context
  is worthless. See `ClientTokenSessionInvarianceTest` (`@DirtiesContext(BEFORE_CLASS)`, calls
  neither).
- Testcontainers use the **singleton-container pattern** — one shared Postgres, one shared
  MiniStack and one shared RustFS per JVM, started once and reaped at exit. Don't spin up per-class
  containers; the one exception is the RustFS of each `AbstractBridgeModeIT` class, which must
  trust an issuer that only exists once that class's app is up.
- **RustFS** (`RustFsSupport`, `RustFsAdmin`; `*IT` only; they and every IT that runs on RustFS live in
  `ee/src/test`, `integration/rustfs/`) backs the provider console's tests: the key trade
  at RustFS's STS, the lookup's traded keys, links presigned with session keys (`SessionKeyPresignIT`),
  and the check before each trade (`FederatedAccessCheckIT`). Pinned to RustFS
  1.0.6 by image digest, because a release
  image embeds whichever rustfs/console release was newest when it was built (v0.1.41 for 1.0.6), so
  a tag alone would not pin the console. A bump moves the digest and the console together; re-read
  the settings below against that release.
  - **The shared container has no OpenID sign-in**; `ProviderLookupKeyIT` uses it.
  - **Tokens come from the real signer** in every test that trades one
    (`ProviderWebIdentityTradeIT`, `SessionKeyPresignIT`), through `AbstractBridgeModeIT`. It boots
    this app in bridge mode on a fixed port (`DEFINED_PORT`, on Postgres, profiles `flyway-it`,
    `server`, `dedicated-install`; `flyway-it`'s stub logins are off in a dedicated install), then
    starts the class's own container with `RustFsSupport.trusting(issuer, port)`.
    `Testcontainers.exposeHostPorts` makes the port reachable as `host.testcontainers.internal`,
    which is in the configured issuer. The app is up before the container: RustFS discovers the
    provider while it boots. Tokens the signer would never sign (a `groups` claim, an untrusted
    audience) are signed with its own key through `TestSigningKeys`.
  - **`FederatedKeyTradeIT` trades from a second context in the `worker` role**, started with
    `SpringApplicationBuilder` on the same Postgres (Flyway off, schema validated) and so the same
    signing keys, with the lookup endpoint and policy, `provider.storage-hosts` and
    `provider.storage-endpoint` pointing at the class's container. It shows the worker trades, two
    users never share keys, each error code in its case, and pins RustFS's `DurationSeconds` clamp.
  - **RustFS refuses outbound calls to private addresses**, and `host.testcontainers.internal` is
    one, so `RUSTFS_OUTBOUND_ALLOW_ORIGINS` names exactly the issuer's origin. Without it the
    discovery fetch fails and every trade answers 403.
  - `RUSTFS_IDENTITY_OPENID_CLIENT_ID` is the audience RustFS accepts (`stream-vessel`); a token
    for any other audience, or one also naming an audience RustFS does not trust, is refused (403).
  - `RUSTFS_IDENTITY_OPENID_CLAIM_NAME=policy`, with no `CLAIM_PREFIX`. **RustFS grants every name
    in the claim as it is**, built-in policies such as `readwrite` included. When one name does not
    resolve, the whole trade is refused (400).
  - **A `groups` claim naming an existing RustFS group gets that group's policies**, whatever the
    policy claim says. Each `groups` value is also read as a policy name. The trade IT pins this; it
    is why the signer never writes `groups` and the caller resolves groups to policy names itself.
  - The STS endpoint is the S3 port: an unsigned form `POST /`. `RustFsSupport.sts(container)` and
    `s3(...)` build clients on `GuardedHttp.clientBuilder` with private addresses allowed, as
    production does for a storage endpoint. The admin API (`RustFsAdmin`) is RustFS's own
    `/rustfs/admin/v3`, SigV4 signed with plain JSON bodies; the MinIO-compatible `/minio/admin` path
    wants madmin-encrypted bodies instead.
  - **A good trade is checked first.** RustFS answers the same 403 for a token it rejects and for a
    provider it never reached, so the trade IT trades a signed token in `@BeforeAll` before any
    refusal can count. Refusals assert the status, RustFS's error code and a fragment of its reason;
    the wording is pinned with the image. RustFS logs to stdout at `info` here
    (`RUSTFS_OBS_LOG_STDOUT_ENABLED`), and `RustFsSupport.logTail(container)` puts the end of that
    log in a failed trade.
  - **Rotation.** The trade IT's methods run in order: a key published ahead before the container
    booted signs with no fetch; the last test waits out RustFS's one-minute refresh cooldown
    (`ee/docs/design-notes/provider-token-signer.md`), then trades a token signed with a key RustFS has
    never seen. The signer's clock is set to the real time once RustFS is up, since RustFS checks
    `exp` against its own clock.
- **Hosts and addresses in tests are on the reserved `.test` domain**, never a real one, so no test
  can reach a live host or read as a production value. The web app's address is
  `TestHosts.HTTPS_APP_STREAMVESSEL_TEST` (its host is `APP_STREAMVESSEL_TEST`), each named after
  its value; use them rather than the literal. The URL is also `app.front-end.base-url` in
  `src/test/resources/application.properties`, which a constant cannot feed, so change the two
  together. Other hosts (the MCP host, mail addresses) stay local literals or
  per-file constants: each is used by a handful of tests, and a shared constant would only tie
  them together.
- **Test naming**: name test classes by subject + level, never by the backing infrastructure.
  HTTP-over-socket → `<Subject>E2ETest`; service-level with a real backend → `<Subject>IT`. Never
  encode the testcontainer brand in a *test* name — infra *config* classes are the exception.

## OpenAPI specs

`docs/openapi/<group>.json` is the OpenAPI 3.1 spec of one API area, for clients to generate types
and mocks from. `config/OpenApiSpecTest` generates each group from the controllers with springdoc
(`/v3/api-docs/<group>`) and fails when a committed file differs from the code. springdoc is a
`testImplementation` dependency only: its swagger-core needs Jackson 2, which must stay off the
runtime classpath, and production serves no `/v3/api-docs`. The test properties keep it off;
the test turns it on for its own context.

- **Regenerate** after a contract change, and commit the diff with it:
  `UPDATE_OPENAPI_SPEC=true gradle test --tests '*OpenApiSpecTest'`. The Enterprise code's routes have
  a spec of their own, in `ee/docs/openapi/` (`EnterpriseOpenApiSpecTest`).
- **Add an area**: a `GroupedOpenApi` bean in `config/OpenApiGroups`, built with its `group(...)`
  helper (name, title, description, customizer, then its `pathsToMatch` patterns), then
  regenerate to create the file; the test runs once per group bean. Every group shares the fixed
  header there (version, server `/be`, so no file names a test host). Anything only one area needs
  (error codes, payloads) goes in that group's `OpenApiCustomizer`, as
  `webhook/WebhookOpenApiCustomizer` does; what depends on the handler (security, refusals per
  call) goes in an `OperationCustomizer` keyed on it, as `publiclink/PublicLinkOpenApiCustomizer`
  does, so a moved route keeps its description. Checks on what the file says go in the area's own
  test, reading the committed file, as `WebhookOpenApiContentTest` does (enums under their wire
  names, for one).
- **`assistant.json` is the exception: written by hand.** The web panel was built against it before
  the code, and springdoc cannot describe the AG-UI event stream. `AssistantOpenApiContractTest`
  keeps it in step instead: every `/api/assistant/**` route and method is in it and nothing more,
  and each payload record's fields and each enum's values match its schema. Change the code and
  the file together.
- **Shared pieces** live in `config/OpenApiSupport`: `$ref`/JSON-content builders, nullable
  marking, the committed-spec reader, and `DefaultErrorResponse`, Boot's error page. A signed-out
  session's 401 and a refused CSRF token's 403 answer that page; a bad client token's 401 has no
  body (`SignedOutErrorBodyE2ETest`). A group whose calls need sign-in registers it and says so.

## Where verification runs

`integrationTest` and `e2eTest` each start their own Postgres and MiniStack containers, and
`integrationTest` also RustFS with Testcontainers' sshd sidecar for its host port (no `withReuse`), so
several runs at once on one machine thrash it and make timings unreliable. **Default to pushing the branch and letting CI
verify** — the full matrix finishes in under 3 minutes as parallel jobs.

Local: `gradle test` (H2, no Docker), `gradle test --tests "<Fqcn>"`, `gradle assemble`.
Formatting: CI runs `gradle spotlessCheck` first and fails on any drift; `gradle spotlessApply` fixes it.
CI: `gradle build` / `check`, `gradle integrationTest`, `gradle e2eTest`, the Docker image build
(assemble, unit, integration, e2e, Docker image as parallel jobs).

**Open a draft PR as soon as the branch exists** — `ci.yml` triggers on PR→main and push→main only, so
a bare feature-branch push starts nothing. Once the PR is open every later push re-runs CI on its own,
and `concurrency` cancels the superseded run.

```bash
gh pr create --draft --fill
gh pr checks --watch          # blocks, then exits non-zero if any check failed
```

Without `--watch` it exits non-zero merely because checks are still pending — that is not a failure.
Markdown-only changes are skipped via `paths-ignore`, so a docs PR runs no checks at all; anything
else runs the whole matrix, so batch fixups into one push rather than pushing per edit.

On red, read the job log — no suite uploads a report artifact, and per-test output plus stack traces
stream into the step via `testLogging`:

```bash
id=$(gh run list --workflow=ci.yml --branch "$(git branch --show-current)" \
       --limit 1 --json databaseId --jq '.[0].databaseId')
gh run view "$id" --log-failed
```

The matrix runs `fail-fast: false`, so read all three suite jobs before concluding; then
reproduce locally only the single test the log names (`gradle integrationTest --tests "<Fqcn>"`).

The real-provider suites (`gradle realBackendTest`) need credentials and hit the network. They run by
hand only and are not part of ordinary verification.
