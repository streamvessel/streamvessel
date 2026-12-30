# Database and migrations

PostgreSQL 16 in production, schema managed by **Flyway**
(`src/main/resources/db/migration/V001__baseline.sql` is the baseline).

Some tables have no `@Entity`, such as the HTTP session tables of `V032`, so they appear in no entity
list. They are why the dev example keeps Flyway enabled despite `ddl-auto=update`.

- **prod** (default): `spring.flyway.enabled=true` + `baseline-on-migrate=true`, `ddl-auto=validate`.
- **dev**: `ddl-auto=update`, Flyway disabled — fast entity iteration.
- **test**: H2 with `ddl-auto=create-drop`, Flyway disabled.

**V001 is frozen — it records the prod schema as it stood at baseline time, and is never executed on
prod.** `baseline-on-migrate=true` means Flyway *records* it on any database that already has tables,
so editing V001 changes nothing on prod while silently diverging the fresh-database path.

**Every schema change — addition or removal — lands as a new versioned migration.** That is the only
thing that reaches prod. Hand-editing V001 to reflect an entity change means the column never appears
on prod and the app fails Hibernate `validate` on boot, rolling the deploy back. Watch the
`CamelCaseToUnderscoresNamingStrategy` underscore rules, `@Enumerated(ORDINAL)` → `smallint`, and
identity/default columns. Guarded by `FlywayMigrationValidationIT`, which boots a real Postgres via
Testcontainers, runs the migrations, then lets Hibernate validate.

The one case for touching V001 is correcting it where it *misdescribes* what prod already had — it is
documentation of the baseline, not a lever on it.

V001 still creates tables that later migrations drop — `zoom_accounts`, `zoom_account_users` and
`transfer_logs` (dropped by `V002__drop_zoom_tables.sql`), `shared_s3_objects` (dropped by
`V006__drop_shared_s3_objects.sql`, the public-sharing removal) and `oauth2_authorized_client`
(Google's and GitHub's sign-in tokens; dropped by `V062`). That split is the pattern, not an oddity:
V001 is frozen, so a removal is a new migration, never an edit to the baseline.

Key entities: `User`, `S3ConnectionEntity` (encrypted credentials, plus the `connector` the row
describes — `V024`, lowercase `s3`/`github`/`drive` through an attribute converter, defaulting to
`s3` so every pre-existing row keeps its meaning, and `CHECK`-constrained because the converter
throws on a word it does not know and that failure is the whole list rather than the one row; a
new connector therefore needs its migration deployed before any code that writes its value; the
signing `region` the user chose, `V033`, nullable, beside the learned `region_hints` of `V031`),
`ConnectionShareEntity` (scoped
grants, `V008__connection_shares.sql`), `LoginChallengeEntity` (one row per in-flight passwordless
login, holding both the OTP code hash and the magic-link token hash), `ClientAccessToken` (`V010`,
the extension bearer token: hash only, 30-day absolute expiry, revocable), `ClientAuthCode`
(`V012`, the one-shot code an OAuth sign-in hands a packaged client: hash only, 60-second expiry,
single use, carrying a mandatory PKCE challenge), `McpTokenScope` (`V013`, where one MCP token may
operate; no rows means the whole account) and `AuditLogEntry` (`V015`, what a token did; on for every
account since `V030`). `V034` adds `zoom` to the connector constraint and the Zoom connector's
`OAuthConnectionToken`, `ArchiveRule` and `ArchiveItem` (in `recording/token/` and
`recording/archive/` since Webex shares them; see `docs/design-notes/recording-archive.md`); `V035`
gives `ArchiveItem` the open multipart upload a large copy resumes from (`upload_id`). `V036` adds
`McpTrustedRedirectUri` (`mcp/oauth/`), the redirect URIs a user trusts for their own MCP OAuth
sign-ins. `V037` adds `PublicLink` (`publiclink/`, `public_links`: token hash and ciphertext,
optional bcrypt password, optional expiry; see `docs/design-notes/public-links.md`); `V038` gives
`connection_shares` the `public_link_id` and `expires_at` of a share a visitor made by adding a
link, and indexes the first. Not with `CREATE INDEX CONCURRENTLY`: Flyway keeps a transaction open
on its own connection while it migrates, and a concurrent build waits on it for ever, even from a
`.conf` with `executeInTransaction=false`. `V039` adds `webex` to the connector constraint. `V040` adds automations (`webhook/`):
`webhook_subscription` (with its check state: `next_check_at`, `check_lease_until`, `scan_floor`,
`scan_seen`, `version`; whoever writes a row locks it first, so `version` is only a safety net),
`webhook_trusted_host`, `webhook_activity` (the details panel's rows,
reveals included), `webhook_event` and `webhook_delivery` (the outbox the delivery worker drains),
and `automations` and `purpose` on `mcp_access_token`, `CHECK`-constrained and defaulting to `NONE`
and `AGENT` so no existing token gains anything; see `docs/design-notes/webhook-api.md`. `V042` gives `webhook_subscription` the folder check's
failure state (`check_failures`, `check_failing_since`, `check_error`), `watch_revision` (a check
saves only if it is unchanged), moves stored `PENDING_APPROVAL` rows to `ACTIVE` (approval is now
read from `webhook_trusted_host`), a partial index on
pending deliveries per subscription for the backlog cap, and widens the activity
action `CHECK` with the worker's `TOO_LARGE`, `CHECKS_FAILED` and `ACCESS_LOST`. `V043`
gives `archive_rules` the emails of its users (`source_user_emails`), in the order of
`zoom_user_ids`, which holds the provider ids. `V044` widens the activity action `CHECK` with the
delivery worker's turn-off reasons, `TARGET_GONE` and `DELIVERIES_FAILED`. The
archive's entity fields are provider-neutral (`sourceUserIds`, `sourceUserId`, `recordingId`) over
V034's column names (`zoom_user_ids`, `zoom_user_id`, `meeting_uuid`), mapped with
`@Column(name = …)`: a rename would be a contract migration and a dual-write window for no
behaviour. `V045` added `leads`, one row per submission of the marketing site's lead form. `V046` adds
`consent_automations` to `mcp_oauth_authorization`, the consent screen's automations choice until
the code is exchanged (null reads as `NONE`; `docs/design-notes/mcp-oauth.md`). `V048` drops
`notify_signups` (`V019`) and `leads` (`V045`), a release after the marketing site's forms left the
code: `V019` and `V045` stay, unchanged, because a database that ran them fails `validate` if they
disappear, the same create-then-drop split as `V001` and `V002`. `V049` makes `users.email`
nullable and adds `user_identities` (`security/identity/`): one row per identity-provider identity,
unique on `(issuer, subject)`; see `docs/design-notes/user-identities.md`. `V050` gives
`s3_connections` its `credential_mode` (`stored-key` by default, or `federated`, `CHECK`-constrained
and written lowercase through `CredentialModeConverter`, as `connector` is) and the
`identity_issuer` a federated connection trades with, unique per user among federated rows; see
`docs/design-notes/federated-connections.md`. `V051` adds
`provider_signing_keys` (`provider/signer/` in `ee/`), the bridge-mode token signer's keys: the private JWK
encrypted, the public JWK, and a unique `generation` so two instances cannot both add the next key;
see `ee/docs/design-notes/provider-token-signer.md`. `V052` rewrites `mcp_access_token.scope`
from one tier to the token's file permissions (a comma-separated list, widened to 64 and
`CHECK`-constrained): READ to `LIST,OPEN`, WRITE to `LIST,OPEN,WRITE`, FULL to all four; no column is added; see `docs/design-notes/mcp-server.md` § File permissions. `V054` adds
`mcp_token_scope_change`, one row per place added to or removed from a token after it was made, and
indexes `mcp_token_scope` by `connection_id` for the owner's view. `V055` adds `mcp_suggested_place`,
one row per user, the place to offer first on the consent screen until `expires_at`; see
`docs/design-notes/mcp-server.md` § Changing a key's places and § Suggested place. `V056` adds
`audit_log.caller_kind` (`MCP_TOKEN`, `ASSISTANT`, by name), not backfilled so no statement rewrites
the table: an older row with a `token_id` was an MCP token's, one without was the signed-in user's. `V063` adds
`connection_shares.history_access` (`NONE`, `SEE`, `PURGE`, by name, default `NONE`,
`CHECK`-constrained), a share's History setting; see `docs/design-notes/versioning.md`. `V064`
adds `ConnectionActivity` (`activity/`, `connection_activity`), the owner's record of changes to a
connection's history, with an identity id that orders the page; see
`docs/design-notes/connection-activity.md`. `V065`
adds `azure` to the connector constraint and widens `s3_connections.secret_key` to 4096 characters, for
an encrypted SAS token. `V066` widens `ck_mcp_access_token_scope` to two more key permissions,
`HISTORY` and `PURGE_HISTORY`; no stored key changes (`docs/design-notes/mcp-server.md` § File
permissions). `V067` adds `assistant_bucket_permissions`, one row per bucket the
assistant may read for one AI service, its `file_permissions` named as `mcp_access_token.scope`
names them; see `docs/design-notes/assistant.md` § Assistant rules. `V068` drops
`assistant_consents`, the assistant's old "don't ask again" answers, which nothing reads after `V067`.

A security feature owns its entity **and** its repository inside its own package — `mcp/token/`,
`security/client/`. `LoginChallengeEntity`/`LoginChallengeRepository` in `repository/entity/` +
`repository/` is the outlier, not the pattern; put the next one beside its service.

**No FOREIGN KEY constraints, with one deliberate exception.** Every entity maps a related id as a
plain column (`Long`/`UUID`, never `@ManyToOne`), stated in `V001`'s header and restated in `V002`,
`V005`, `V006`, `V008`, `V010`, `V012`, `V013` and `V015`. `V021` (`transfer_job_objects.job_id`) and
`V023` (`transfer_job_object_uploads.job_id`), both `ON DELETE CASCADE` to `transfer_jobs`, and
`V032` (`spring_session_attributes.session_primary_id`, `ON DELETE CASCADE` to `spring_session`) are
the tables that break this, because a row in any of them has no meaning once its parent is gone — an orphaned row
is pure waste, never a state worth keeping around the way an orphaned `connection_shares` row might
be. Follow the no-FK default for anything else; a table whose rows are similarly meaningless without
their parent is the only case for reaching for a real FK again. As of this writing nothing in the
application ever deletes a `transfer_jobs` row, so neither transfer cascade is exercised by any
production path today. The `V032` one is: Spring Session deletes sessions by the parent row alone.
