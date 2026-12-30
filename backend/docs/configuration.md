# Configuration, deployment and observability

Profiles, serving on more than one host, the environment variables a deployment sets, the actuator
and health checks.

## Profiles

- **default** (production): secrets from environment variables; Flyway on, `ddl-auto=validate`.
- **dev**: copy `application-dev.properties.example` → `application-dev.properties` (git-ignored —
  real secrets never live in the repo); docker-compose services; Flyway off, `ddl-auto=update`.
- **test**: H2 in-memory, hardcoded `app.password=test-password`.

Test-only profiles live under `src/test/resources/`: `flyway-it` (backs
`FlywayMigrationValidationIT`) and `e2e` (backs the `*E2ETest` suite).

### `server` and `worker` are composable roles, not environments

`server` and `worker` sit alongside the profiles above rather than replacing them — `dev`, `e2e`
and friends are *environments*, and each one still has to pick a role (`spring.profiles.group.dev`
and `.group.e2e` both add `server`, since neither name means it on its own). A process activates
either role, both (`server,worker`, one container), or neither is named at all, in
which case `spring.profiles.default=server` makes it behave exactly as it always did.

- **`server`** owns the HTTP API and the login surface: `application-server.properties` sets
  `server.port` (unset elsewhere it is `-1`, so no role means no connector) and carries the
  Google/GitHub OAuth2 client registrations. `OAuthSecurityConfig` (`@Profile("server")`) is the
  session-based catch-all chain — `oauth2Login`, the OTP/`/auth/**` permits, `/register`,
  `/dashboard`, `/api/**` — plus the OAuth-only beans it alone needs
  (the `OAuth2AuthorizedClientRepository` that discards the providers' tokens, the
  GitHub-email-enriching `OAuth2UserService`).
- **`worker`** turns on `transfer.worker.enabled`, claims transfer jobs, and serves no HTTP API at
  all — not even a firewalled one. It still runs a servlet container (actuator's health/metrics need
  one, and so does the security chain guarding them). Actuator gets the same chain as on `server`
  (`ManagementSecurityConfig`, below), and `NoLoginSecurityConfig` (`@Profile("!server")`) is the
  catch-all in place of the OAuth2 chain: it denies everything outright, with no login redirect. A
  worker-only process needs **no** OAuth2 environment variables — the credentials, the registration
  beans, and everything downstream of them live only under `@Profile("server")`.
- `PasswordEncoder` (`SecurityConfig`) is the one security bean every role needs regardless —
  `LoginChallengeService` (the OTP login path) depends on it — so it stays unconditional rather than
  following the OAuth beans into the server-only class.
- `RoleProfileTest` asserts the property placement (OAuth registrations absent from the base file
  and from `application-worker.properties`, present in `application-server.properties`);
  `WorkerRoleContextTest` boots a full context under `worker` alone as a wiring regression guard.
- `ManagementSecurityConfig` (actuator's chain) is unconditional too, so health and metrics behave
  the same on either role.
- `ClientTokenSecurityConfig` (the extension's `svcs_` bearer chain) and `McpSecurityConfig` (the
  `/mcp` bearer chain) stay unconditional: neither depends on `ClientRegistrationRepository` or any
  other OAuth-only bean, so both wire on a worker-only process exactly as on `server`. They are
  reachable on the management port too (the app's filter chain governs that port as well), so a
  request there would authenticate through them and then 404 in the management child context — no
  exposure, but only because that port is internal-only (see below), not because there is nothing to
  reach.

## Hosts

One deployment can serve the web app and backend on more than one host at once (for example an old
and a new domain during a move).

- **`server.tomcat.remoteip.*`** — Tomcat's `RemoteIpValve` resolves `X-Forwarded-Proto` and
  `X-Forwarded-Host` (Boot defaults its `host-header`), so `{baseUrl}` (hence the OAuth2
  `redirect_uri` and every `sendRedirect`
  Location) follows whichever domain the user arrived on. **No `forward-headers-strategy` is needed.**
  Nothing may pin an absolute host, and removing the `remoteip` config would pin the app to the
  container's own host. Guarded by `ForwardedHeaderConfigurationTest` (reads the prod properties off
  disk) and `OAuth2RedirectUriE2ETest` — restate the `remoteip` props in any test profile that needs
  them, or the e2e test silently runs against a proxy setup prod doesn't have.
Every default that names a host is a local one; production sets its own through the variables
under *Required environment variables*.

- **`app.web-app.origins`** (`APP_WEBAPP_ORIGINS`, default `http://localhost:8080`) — the exact origin list
  `CorsService` writes into every connected bucket's CORS rule. **Not** derived from the request
  `Origin` header: the caller doesn't get to choose what lands in a user's bucket policy. `checkCors`
  requires the full origin set *and* `ETag` in `ExposeHeaders` (case-insensitively; the browser needs
  it to read each part's ETag during multipart upload), so a bucket carrying a pre-split
  single-origin rule reports "not configured" and the front end re-applies it. Serving from a
  different origin (dev, preview) → set this per environment (the dev example uses
  `http://localhost:4200`). Guarded by `CorsServiceTest`.
- **`app.ingest.enabled`** (`APP_INGEST_ENABLED`, default `false`) — log ingest: `/ingest/**` and
  `/api/ingest/agents` answer 404 while it is off. The per-agent limits (`app.ingest.*`) default in
  `IngestProperties`. See `docs/design-notes/log-ingest.md`.

- **`app.assistant.enabled`** (`APP_ASSISTANT_ENABLED`, default `false`) — the assistant
  (`docs/design-notes/assistant.md`). **`app.assistant.private-hosts`** names AI service hosts a
  dedicated install may call on a private address and over plain http, such as its own vLLM; every
  other AI service URL must be https at public addresses (`AiServiceEndpointPolicy`).
  Each call to an AI service is held to `app.assistant.ai-service.*` (`AiServiceProperties`):
  `max-tokens` (16000) of output per step on any AI service, thinking included; `answer-timeout` (3m) with no data, which is
  also how long the model has to write a whole answer since the call is not streamed; and
  `call-deadline` (5m) for the whole call. A zero or negative value stops startup.

- **`app.automations.enabled`** (`APP_AUTOMATIONS_ENABLED`, default `false`) — automations:
  `/api/webhooks/**` answers 404 and accepts no MCP bearer while it is off, and `/mcp` serves no
  automation tools.
  **`app.webhooks.allow-private-targets`** (`APP_WEBHOOKS_ALLOW_PRIVATE_TARGETS`, default `false`)
  lets a target resolve to a private address, for a self-hosted deployment whose targets live on its
  own network; `app.storage.allow-private-endpoints` does not. On the worker, where the `worker`
  profile also sets `app.automations.delivery.enabled`, it turns on the delivery worker:
  `app.automations.delivery.max-concurrent` (16) sends at once, `per-host` (4) of them to one
  target host, each waiting `timeout` (15s); it looks for due deliveries every `poll-interval`
  (5s). Every `app.automations.housekeeping-interval` (1h) it turns off automations failing for 3
  days and deletes events and deliveries older than `app.automations.retention` (7d). Set `APP_AUTOMATIONS_ENABLED` on the API and the worker alike. See
  `docs/design-notes/webhook-api.md`.

- **`app.zoom.*`** — the Zoom connector. `app.zoom.personal.*` and `app.zoom.company.*` each take
  `client-id`, `client-secret` and `webhook-secret-token` (`APP_ZOOM_PERSONAL_CLIENT_ID`, …,
  `APP_ZOOM_COMPANY_WEBHOOK_SECRET_TOKEN`); a kind is offered once its id and secret are set, and with
  neither every `/api/zoom/**` route but `availability` answers 404. The company kind also needs
  `app.enterprise.enabled`. `app.zoom.redirect-uris`
  (`APP_ZOOM_REDIRECT_URIS`, comma-separated) is the exact list a client may ask to be redirected to,
  each also registered on the Zoom app. See `docs/design-notes/zoom-connector.md`.

- **`app.webex.*`** — the Webex connector. Unlike Zoom, one Webex integration serves both kinds:
  `app.webex.client-id` and `app.webex.client-secret` (`APP_WEBEX_CLIENT_ID`,
  `APP_WEBEX_CLIENT_SECRET`), registered with the admin scopes; a personal sign-in asks for the user
  scopes only. The personal kind is offered once the id and secret are set, the company kind once
  `app.enterprise.enabled` is on too, and without the id and secret every
  `/api/webex/**` route but `availability` answers 404. `redirect-uris` (`APP_WEBEX_REDIRECT_URIS`) is the exact allow list, as Zoom's.
  `webhook-url` (`APP_WEBEX_WEBHOOK_URL`, this server's public `https://…/be/webex/webhook`) and
  `webhook-secret` (`APP_WEBEX_WEBHOOK_SECRET`) make each connection register a webhook for new
  recordings; blank, the archive runs on its interval only. See `docs/design-notes/webex-connector.md`.

- **`app.archive.*`** — the Zoom and Webex archive worker. `app.archive.enabled` (default `false`,
  `true` in the `worker` profile and in `dev`) runs it; `app.archive.poll-interval` (default `60s`) is
  how often it looks for a due rule. Their names before Webex, `app.zoom.archive.*`, still apply when
  the new ones are unset. See `docs/design-notes/recording-archive.md`.

- **`app.mcp.public-url`** (`APP_MCP_PUBLICURL`, default blank: no dedicated host) — the one
  host the backend is *told* rather than reading it from the request: the dedicated MCP host, whose
  requests arrive through an ingress rewrite. Its authorization server is `app.front-end.base-url`
  plus the context path. See `docs/design-notes/mcp-oauth.md` § The dedicated MCP host.

- **`app.mcp.audit-log.export-max-rows`** (default `100000`) — the most rows one Activity log CSV
  download writes, newest first; the response says when it cut the file. See
  `docs/design-notes/audit-log.md`.

## Feature switches

Each optional feature is on unless switched off here. Off, its paths answer 404 to everyone, signed
in or not, ahead of Spring Security (`feature/FeatureSwitchConfiguration`), and
`GET /api/install/config` reports it off so every app hides it. Each switch's property and default
are written once, in `feature/FeatureSwitch`, and every reader (the filters, the install config,
`@ConditionalOnSwitch`) reads it as a converted boolean, so `yes`, `on` and `1` count too.

| Property (variable) | Default | Paths |
|---|---|---|
| `app.share.enabled` (`APP_SHARE_ENABLED`) | `true` | `/api/s3/shares/**` |
| `app.public-links.enabled` (`APP_PUBLIC_LINKS_ENABLED`) | `true` | `/api/public-links/**`, `/public/links/**` |
| `app.mcp.enabled` (`APP_MCP_ENABLED`) | `true` | `/mcp/**`, `/api/mcp/**`, `/oauth/**`, both `/.well-known/oauth-*` documents, the authorization server's `/oauth2/par` and device endpoints |
| `app.ingest.enabled` (`APP_INGEST_ENABLED`) | `false` | `/api/ingest/**`, `/ingest/**` |
| `app.automations.enabled` (`APP_AUTOMATIONS_ENABLED`) | `false` | `/api/webhooks/**` |
| `app.assistant.enabled` (`APP_ASSISTANT_ENABLED`) | `false` | `/api/assistant/**` |
| `app.zoom.enabled` (`APP_ZOOM_ENABLED`) | `true` | `/api/zoom/**` (also needs its client id, below) |
| `app.webex.enabled` (`APP_WEBEX_ENABLED`) | `true` | `/api/webex/**` (also needs its client id, below) |
| `app.maintenance.enabled` (`APP_MAINTENANCE_ENABLED`) | `true` | The maintenance reads `GET /api/s3/object/multipart/uploads` and `.../uploads/parts`, `/api/s3/object/bucket/exposure`, `/bucket/size` and `/bucket/metrics`, and the MCP tools `check_bucket_exposure` and `measure_bucket`. Upload recovery stays: aborting an upload and the MCP tools `list_multipart_uploads` and `abort_unfinished_uploads` |

Zoom's and Webex's `GET .../availability` still answer while switched off, naming no kind, so an
older app says the connector is not set up instead of showing an error. With MCP off, an MCP bearer
is refused on `/api/webhooks` too, so switching MCP off cuts every MCP client; automations stay on
the web session.

Set each switch the same on every process, the API and the worker alike: both read these properties.

A switched-off feature's data is kept but unused, and resumes as it was once switched back on.

- Sharing off: every share grants its recipient nothing and drops out of their listing
  (`ConnectionShareService`). A share added from a public link also needs `app.public-links.enabled`,
  as the link does. Removing it and seeing who added it are sharing's routes, so
  `POST /api/public-links/added` answers 404 while sharing is off.
- MCP off: every MCP token is refused, on `/mcp` and on `/api/webhooks`.
- Zoom or Webex off: the archive worker runs none of that connector's rules (`ArchiveWorker`).
  The provider's webhook (`/zoom/webhook/**`, `/webex/webhook`) stays on: Zoom sends
  `app_deauthorized` there, which deletes the user's tokens, and a provider disables a webhook that
  keeps failing. An event only marks a rule due, which waits until the connector is back on.
- Automations off: the folder checks and deliveries stop.
- Public links and log ingest are reached only through their own routes, so the 404 is enough.

A provider's dedicated install sets these properties too.

## The owner

Who runs the server, for a self-hosted install. All blank by default. Code: `owner/`.

- **`app.auth.sign-up.enabled`** (`APP_SIGN_UP_ENABLED`, default `true`). `false` lets only the owner
  and people with a share in their name create an account (`SignUpRule`). Existing accounts sign in as
  before. The refusal is a 403 with `errorCode: SignUpClosed`, given only after the caller has proven
  the address is theirs, so it tells a stranger nothing about other addresses. With sharing off, a
  share does not count.
- **`app.owner.email`** (`APP_OWNER_EMAIL`): the owner. It gives no right other than signing up.
- **`app.owner.storage.*`** (`APP_OWNER_STORAGE_ENDPOINTS`, comma-separated, `_ACCESS_KEY`,
  `_SECRET_KEY`, `_NAME`): S3 storage the server connects to the owner's account at start-up, one
  connection per endpoint, CORS included (`OwnerStorageConnector`). A connection with the same endpoint
  and access key is left alone. Storage that refuses is tried for half a minute, then logged; the
  server starts anyway. Remove the settings after that start, so the key is stored only encrypted.
  `deploy/digitalocean/` uses it to connect Spaces.

## Dedicated install (provider console)

**`provider.dedicated`** (`PROVIDER_DEDICATED`, default `false`) turns an install into a storage
provider's own bucket console. The code is in `ee/`; the
settings, their start-up checks and the errors an app reads stay in `src/` (`provider/`).

- **An Enterprise feature.** Every `provider.*` setting, branding included, needs
  **`app.enterprise.enabled`** (`APP_ENTERPRISE_ENABLED`, default `false`) as well, the same on the
  server and the worker, in a build that has the `ee/` folder. Start-up fails without either. The
  code in `ee/` is under the Stream Vessel Enterprise License (`LICENSE_ENTERPRISE` in the public
  repository), and turning the switch on accepts it: free in production for up to 10 users. No key is asked for and nothing
  stops at the limit; the start-up log names the license and the number of accounts.
  **Upgrading an existing dedicated install: set the variable first, or it will not start.**

- **Sign-in only through the provider.** Start-up fails (`DedicatedInstallCheck`, every problem
  named at once) when a dedicated install also has an OAuth2 login registration (Google, GitHub,
  any `spring.security.oauth2.client.registration.*`, from a file or the environment) or email
  login on: they would create accounts the provider never vouched for.
  - Email login is **`app.auth.email-login.enabled`** (`APP_EMAIL_LOGIN_ENABLED`, default
    `true`); off, `/auth/otp/*` and `/auth/token/otp/*` answer 404 (`EmailLoginConfiguration`). A
    dedicated install sets it to `false` on the worker as on the API (the check runs in every role).
  - The server role's properties declare no registration, not even GitHub's scope (Boot refuses a
    registration without a client id), and `OAuthSecurityConfig` leaves `oauth2Login` out when Boot
    registered none. GitHub's `user:email` scope is asked for by
    `CustomOAuth2AuthorizationRequestResolver`.
- **No terms to accept.** The provider's terms cover its users, so `GET /api/users/me/registration`
  answers true for everyone. The stored `accepted_terms_of_service` is not changed.
- **Users can add their own connections**, held to the same rule: public addresses only.
- **Features** are set per feature (*Feature switches* above); being dedicated switches none off.
- **`provider.storage-hosts`** (`PROVIDER_STORAGE_HOSTS`, comma-separated) are the provider's S3
  and STS host names. Only the install's own clients for the provider's storage (the token trade,
  the connections the provider sets up) may reach them on a private address, through
  `StorageEndpointPolicy#providerStorageDnsResolver`; a user's connection never can (*Storage
  endpoints* in `secrets-and-storage.md`). Exact names or IPv4 addresses, no scheme, port or
  wildcard. Start-up fails when a shared install sets them, or a dedicated install sets
  `app.storage.allow-private-endpoints`, which would let every user reach every private address.
- **`provider.storage-endpoint`** (`PROVIDER_STORAGE_ENDPOINT`) is the provider's S3 endpoint URL,
  which every federated connection uses (`docs/design-notes/federated-connections.md`). An absolute
  http(s) URL; start-up fails when a shared install sets it.
- **Bridge mode, `provider.bridge.enabled`** (`PROVIDER_BRIDGE_ENABLED`, default `false`; only `true`
  turns it on, and start-up fails on `on`, `yes` or `1`) is the mode in which Stream Vessel signs the token it trades for each user's storage keys, and
  signs users in by picking up the provider console's session. Whoever runs a signer can mint a
  token for any user, so start-up fails when it is on without `provider.dedicated=true`, or beside
  any OAuth2 login registration or email login. Anything that signs is built only while it is on.
  - The token signer reads `provider.bridge.signer.*`, checked at start-up while bridge mode is on:
    `issuer` (`PROVIDER_BRIDGE_SIGNER_ISSUER`, required: the public base then `/be/provider/issuer`),
    `audience` (`PROVIDER_BRIDGE_SIGNER_AUDIENCE`, required: the client id the storage registered),
    `token-lifetime` (5m, from 1s to 5m), `policy-claim` (`policy`), `key-lifetime` (30d) and
    `publish-ahead` (1h, at least 2m). Set them on the API and the worker alike: both sign. The server serves the issuer's discovery document and JWKS. See
    `ee/docs/design-notes/provider-token-signer.md`.
  - The check before each trade reads the provider's users as `provider.bridge.lookup.*` says: the provider's storage address
    and the read-only lookup policy's name. No key is stored; start-up fails without the address.
    See `ee/docs/design-notes/provider-lookup.md`.
  - The storage's root account signs in only when `provider.bridge.root.username` is root's name
    (RustFS: the value of `RUSTFS_ACCESS_KEY`). Its keys hold only `provider.bridge.root.policy`.
    See `ee/docs/design-notes/console-session-pickup.md`, *The root account*.
  - Sign-in picks up the console's session (`/auth/console/start`, `/auth/console/pickup`) and
    reads `provider.bridge.sign-in.*`: `pickup-page` (`PROVIDER_BRIDGE_SIGN_IN_PICKUP_PAGE`,
    required: the pickup page's absolute URL on the console's origin, the only origin the pickup
    accepts), `watcher-page` (`PROVIDER_BRIDGE_SIGN_IN_WATCHER_PAGE`, required: the console
    watcher's absolute URL on the console's origin, reported to the web app as `signIn.consoleWatcher`)
    and `state-lifetime` (5m, from 30s to 10m). A sign-in lands on
    `app.front-end.app-path`, as a Google or GitHub one does. It also needs `provider.storage-endpoint`. Server role only. See
    `ee/docs/design-notes/console-session-pickup.md`.
- **`GET /api/install/config`** (anonymous, both installs, `install/`) is what an app reads
  about its server: `{dedicated, branding, signIn, features}`. A dedicated install's `branding` and
  `signIn` come from the Enterprise code (`ProviderFront`). The web app reads it before sign-in;
  the extension and desktop app while a user is signed in.
  - `branding` (null in the shared install): `provider.branding.name`, `logo-url`,
    `colors.primary`, `colors.accent` (CSS hex) and `console-url`, the "Back to console" link
    (`PROVIDER_BRANDING_NAME`, ...). The URLs must be absolute http(s), checked at start-up. How to
    choose and check them, and what the web app does with each: `ee/docs/provider-branding.md`.
  - `signIn.mode`: `stream-vessel-login` in the shared install, `console-session` in a dedicated
    install in bridge mode, `none` in a dedicated install with no sign-in path. `signIn.google`,
    `github` and `email` say which buttons the
    sign-in page offers (`SignInMethods`: a registration configured, email login on); all false in a
    dedicated install.
  - `features`: `{sharing, publicLinks, mcp, logIngest, automations, zoom, webex, connectionReports,
    maintenance, assistant, shareHistory, keyHistory}`, each switch above. `zoom` and `webex` are
    `{personal, company}`: switched on and that kind's app configured, and for `company` the
    Enterprise features on. `connectionReports` is `app.support.report.enabled`. `shareHistory` is
    `sharing` on a server whose shares carry History, so an app offers History on a connection's
    first invite. `keyHistory` is `mcp` on a server whose keys can hold See history and Purge
    history, so the key form offers them.

`app.front-end.base-url` (`APP_FRONTEND_BASEURL`) is the base for links handed back to users — since
the public-sharing removal that means every magic link `MagicLinkBuilder` sends, and nothing else, so
a wrong value breaks sign-in rather than sitting unused. Defaults to `http://localhost:8080`.
`app.email.site-url` (`APP_EMAIL_SITEURL`) is the one link that points at a marketing site instead:
the logo and footer of every email, labelled by its host. Blank, they link the web app.
`app.email.logo-url` (`APP_EMAIL_LOGOURL`) is the logo image itself: a PNG or other raster image,
not SVG, which mail clients do not show (and the web app serves only the SVG). Blank uses the PNG
streamvessel.com serves.

## Environment variables

| Variable | Purpose |
|----------|---------|
| `APP_PASSWORD` | Required: the master key that encrypts stored secrets. A long random value, the same on the API and the worker. The server refuses to start without it. Keep a copy: with it lost or changed, every stored secret is unreadable |
| `SPRING_DATASOURCE_URL` | PostgreSQL connection URL |
| `SPRING_DATASOURCE_USERNAME` | DB username |
| `SPRING_DATASOURCE_PASSWORD` | DB password |
| `APP_EMAIL_RESEND_APIKEY` | Resend API key — unset, sends fail (logged, not surfaced to the caller) |
| `APP_EMAIL_FROM` | Sender address for sign-in emails and internal/support mail — connection reports, the two share-notification budget alarms (default `auth@localhost`) |
| `APP_EMAIL_NOTIFICATIONS_FROM` | Sender address for the share invitation and the access-changed/access-removed mail (default `notifications@localhost`) |
| `APP_EMAIL_FROM_NAME` | Sender display name, applied to whichever of the two addresses above a given mail uses (default `Stream Vessel`) |
| `APP_EMAIL_PROVIDER` | `logging` (default), `resend` or `smtp` — `logging` only logs, never sends, so a deployment that signs people in by email must set one of the other two |
| `APP_EMAIL_SMTP_HOST` | The relay `smtp` sends through — required by that provider, which refuses to start without it |
| `APP_EMAIL_SMTP_SECURITY` | `starttls` (default: STARTTLS is required, and a relay that does not offer it is refused rather than spoken to in plaintext), `ssl` (implicit TLS) or `none` (no encryption, for a relay on the same host or a private network) |
| `APP_EMAIL_SMTP_PORT` | Relay port (default blank: 587, 465 or 25 to match the security mode) |
| `APP_EMAIL_SMTP_USERNAME` / `APP_EMAIL_SMTP_PASSWORD` | Relay sign-in (default blank: send without signing in) |
| `APP_EMAIL_SITEURL` | Where the logo and footer of every email link (default blank: the web app) |
| `APP_EMAIL_LOGOURL` | The email logo, not SVG (default blank: `https://streamvessel.com/images/sv-logo-refined.png`) |
| `APP_FRONTEND_BASEURL` | Base of every magic link (default `http://localhost:8080`) |
| `APP_WEBAPP_DIR` | A built web app to serve at the root of the app port, beside the API under `/be` (default blank: the API only). Tomcat serves it as its own context, outside Spring and its security; a path with no file and no extension gets `index.html`. `WebAppConfiguration` |
| `APP_WEBAPP_ORIGINS` | Origins written into bucket CORS rules (default `http://localhost:8080`) |
| `APP_MCP_PUBLICURL` | The dedicated MCP host (default blank: none) |
| `APP_SUPPORT_INBOX` | Where connection reports and the share alarms are mailed (default blank: logged, not mailed) |
| `APP_SUPPORT_REPORT_ENABLED` | `true` turns on `/support/connection-report` (default `false`: 404) |
| `APP_AUTOMATIONS_ENABLED` | `true` turns on `/api/webhooks` on the API and the delivery worker on the worker (default `false`: 404, nothing sent) |
| `APP_WEBHOOKS_ALLOW_PRIVATE_TARGETS` | `true` lets an automation send to a private address (default `false`) |
| `APP_SESSION_JDBC_ENABLED` | `true` stores HTTP sessions in Postgres so a redeploy keeps users signed in (default `false`: Tomcat's memory). See *HTTP sessions* below |
| `APP_ZOOM_PERSONAL_CLIENT_ID` / `APP_ZOOM_PERSONAL_CLIENT_SECRET` / `APP_ZOOM_PERSONAL_WEBHOOK_SECRET_TOKEN` | The user-managed Zoom app (default blank: no personal Zoom connections). Needed by the worker too: it refreshes tokens |
| `APP_ZOOM_COMPANY_CLIENT_ID` / `APP_ZOOM_COMPANY_CLIENT_SECRET` / `APP_ZOOM_COMPANY_WEBHOOK_SECRET_TOKEN` | The admin-managed Zoom app (default blank: no company Zoom connections). Needs `APP_ENTERPRISE_ENABLED`. Needed by the worker too |
| `APP_ZOOM_REDIRECT_URIS` | Redirect URIs a Zoom sign-in may use, comma-separated (default blank) |
| `APP_WEBEX_CLIENT_ID` / `APP_WEBEX_CLIENT_SECRET` | The Webex integration, registered with the admin scopes, for both kinds (default blank: no Webex connections). Company connections also need `APP_ENTERPRISE_ENABLED`. Needed by the worker too: it refreshes tokens |
| `APP_WEBEX_REDIRECT_URIS` | Redirect URIs a Webex sign-in may use, comma-separated (default blank) |
| `APP_WEBEX_WEBHOOK_URL` / `APP_WEBEX_WEBHOOK_SECRET` | The public `https` URL of `/be/webex/webhook` and the secret Webex signs events with (default blank: no webhooks, the archive runs on its interval) |
| `APP_ENTERPRISE_ENABLED` | `true` turns the Enterprise features on and accepts their license (default `false`). Any `PROVIDER_*` setting that turns something on needs it, and so do company-wide Zoom and Webex connections; set it the same on the API and the worker. See *Dedicated install* above |
| `PROVIDER_DEDICATED` | `true` makes this install a storage provider's console (default `false`). See *Dedicated install* above |
| `PROVIDER_BRIDGE_ENABLED` | `true` turns on bridge mode, solution A′ (default `false`); dedicated install with no other login only |
| `PROVIDER_BRIDGE_SIGNER_ISSUER` / `_AUDIENCE` / `_TOKEN_LIFETIME` / `_POLICY_CLAIM` / `_KEY_LIFETIME` / `_PUBLISH_AHEAD` | The bridge-mode token signer; issuer and audience required in bridge mode. See *Dedicated install* above |
| `PROVIDER_STORAGE_ENDPOINT` | The provider's S3 endpoint URL, which federated connections use; dedicated install only (default blank) |
| `PROVIDER_BRIDGE_LOOKUP_ENDPOINT` | The provider's storage address, whose admin API and STS the lookup uses; its host must be in `PROVIDER_STORAGE_HOSTS`; required in bridge mode, in the server and worker roles alike. See `ee/docs/design-notes/provider-lookup.md` |
| `PROVIDER_BRIDGE_LOOKUP_POLICY` | The provider's policy the lookup's token names, allowing only reading users and groups (default `lookup-only`) |
| `PROVIDER_BRIDGE_LOOKUP_CHECK_INTERVAL` | How often the gone-user report runs (default `5m`) |
| `PROVIDER_BRIDGE_ROOT_USERNAME` / `_POLICY` | Root's name, which lets root sign in, and the one policy its keys hold. Defaults: blank (root refused) and `readwrite`. See *Dedicated install* above |
| `PROVIDER_STORAGE_HOSTS` | The provider's S3 and STS host names, which the install's own clients may reach on private addresses; dedicated install only (default blank) |
| `PROVIDER_BRANDING_NAME` / `_LOGO_URL` / `_COLORS_PRIMARY` / `_COLORS_ACCENT` / `_CONSOLE_URL` | What `GET /api/install/config` hands every app in a dedicated install (default blank). See `ee/docs/provider-branding.md` |
| `APP_SHARE_ENABLED` / `APP_PUBLIC_LINKS_ENABLED` / `APP_MCP_ENABLED` / `APP_ZOOM_ENABLED` / `APP_WEBEX_ENABLED` / `APP_MAINTENANCE_ENABLED` | `false` switches that feature off (default `true`). See *Feature switches* above |
| `APP_EMAIL_LOGIN_ENABLED` | `false` turns off email login, `/auth/otp/*` and `/auth/token/otp/*` (default `true`); a dedicated install requires `false` |
| `APP_SIGN_UP_ENABLED` / `APP_OWNER_EMAIL` / `APP_OWNER_STORAGE_*` | Who may create an account, and storage to connect for the owner. See *The owner* above |
| `APP_STORAGE_ALLOW_PRIVATE_ENDPOINTS` | `false` (default): a connection's service endpoint must resolve to public addresses, checked on save and again on every connect, so users cannot point the backend at its own network. `true` only where storage really lives on a private network, such as self-hosted MinIO on a LAN. The `dev` profile turns it on for MiniStack (a profile document at the end of `application.properties`) |

Google/GitHub OAuth2 client credentials are also set via env vars — needed only by a process running
the `server` role (see above); a worker-only process needs none of this table's OAuth-adjacent
entries either, since it never reaches the login surface at all.

## HTTP sessions

**Off by default.** With `APP_SESSION_JDBC_ENABLED` unset, sessions live in Tomcat's memory and a
restart signs everyone out, which suits a single self-hosted instance. Set it to `true` and Spring
Session JDBC stores them in Postgres (`spring_session`, `spring_session_attributes`, created by `V032`), so a redeploy, restart or a second instance keeps
every browser signed in.

Boot has no property that switches its JDBC session auto-configuration off, so `JdbcSessionSwitch`
(an auto-configuration import filter, registered in `META-INF/spring.factories`) leaves it out
unless `app.session.jdbc.enabled` is set, and `SessionStoreConfiguration` follows the same property.
`V032` runs either way; the tables sit empty while it is off. The H2 test tier runs with it off,
`flyway-it` and `e2e` with it on.

With it on:

- **Everything put in the session is Java-serialized**, today Spring Security's own types (the
  `SecurityContext`, saved OAuth2 authorization requests, saved requests). Anything new stored there
  must be `Serializable` and should stay small: ids, not entities. Changing a stored class's shape
  signs out everyone whose session holds one (below).
- **Flyway owns the tables** (`spring.session.jdbc.initialize-schema=never`).
- **The cookie is still `JSESSIONID` on path `/be`, carrying the bare session id**, as Tomcat's did
  (`server.servlet.session.cookie.*`, and `SessionStoreConfiguration` turns off Spring Session's
  Base64 encoding), so it matches the `sessionId` the OTP sign-in answers.
- **An attribute that no longer deserializes reads as absent** (`SessionStoreConfiguration`), so
  after an upgrade that breaks a stored class the browser is signed out rather than answered 500.
- Timeout is `server.servlet.session.timeout` (14 days). Expired rows are purged hourly
  (`spring.session.jdbc.cleanup-cron`) by Spring Session's own job, on every process that runs the
  web stack, the worker included.

## Health check & observability

Actuator runs on a **separate, internal-only management port** (`management.server.port`, default
**8081**) — *not* the public app port. So `https://<host>/be/actuator/*` returns 401/404: **actuator
is never on the public surface.** On the management port there is **no `/be` context path** — health
is at `/actuator/health`, liveness at `/actuator/health/liveness`.

`health` and `metrics` are exposed (`exposure.include=health,metrics`), health's
`show-details=never`, `probes.enabled=true` adds the liveness/readiness groups. The aggregate includes
the auto-configured `db` indicator, so a DB outage → **503**. The platform's health probe should reach the
management port internally — it probes the container, not the public ingress.

`ManagementSecurityConfig` is actuator's own chain, on every role, ordered ahead of the catch-all and
matched by `EndpointRequest.toAnyEndpoint()` (the app's filter chain governs the management port too,
so without it the catch-all chain would decide). `health` and `metrics` are anonymous; any other
exposed endpoint is denied, so adding one to `exposure.include` does not open it by accident.
Unexposed endpoints do not match this chain, and the catch-all refuses them (401 on `server`, 403
on a worker). The chain is stateless and has no CSRF: actuator here is
read-only.

Metrics carries no credentials of its own: the internal-only port is the boundary, which is the usual
practice for a pull endpoint on a private network. This is acceptable **only** while the deployment
keeps 8081 off the public network (an internal port on the platform, or bound to loopback). If it
cannot, put metrics behind the platform's own credentials (a scraper token, mTLS or a proxy) or push
them out instead of exposing a pull endpoint. No Prometheus export today — reads only.
`ActuatorMetricsE2ETest` asserts a 200 plus real metric names.

**Health probes:** point them at port 8081, with a generous initial delay (boot takes 30–90s) and a
5s timeout. Liveness must point at the DB-independent liveness group, never the aggregate, or a DB
outage restart-loops the container. For the `worker` role's environment and sizing, see
`docs/worker-deployment.md`.

⚠️ Moving actuator to another port means repointing the platform's health check in the **same**
deploy.

## Docker image

Multi-stage build with `gradle:9.6.1-jdk25` (build) and `amazoncorretto:25-al2023-headless`
(runtime). The runtime tag floats to pick up Corretto's security builds; the first `RUN` of the
runtime stage fails the build on a JDK below a floor (25.0.5.1, Java4Shell / CVE-2026-114938), so a
stale cached base image cannot ship. The runtime runs as an unprivileged user (uid/gid 10001), declared numerically so a
platform's `runAsNonRoot` check can verify it; `/app` stays root-owned and read-only to that user,
and the app writes only under `java.io.tmpdir`. The AOT training step still runs as root at build
time, and the CI docker job checks that the runtime user can read what it produced.

The Gradle wrapper matches the build image's Gradle; the Java version is pinned by the toolchain
block in `build.gradle` (`verifyRuntimeImageMatchesToolchain` fails the build if the runtime image
and toolchain majors drift apart).
